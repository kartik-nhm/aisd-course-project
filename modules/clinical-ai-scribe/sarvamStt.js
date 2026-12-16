/**
 * Module 3: Clinical AI Scribe
 * File: sarvamStt.js
 *
 * Speech-to-text with Sarvam AI (Saaras v4) using its Batch API, which accepts
 * recordings up to 2 hours and separates speakers. A consultation is far longer
 * than the 30 seconds the REST endpoint allows, so Batch is always used here.
 *
 * Flow: write the audio to a temp file, create a job, upload, start, wait, then
 * download and read the result. The temp files are always removed.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 4 * 60 * 1000;

const MIME_TO_EXTENSION = [
  [/webm/i, 'webm'],
  [/ogg|opus/i, 'ogg'],
  [/mp4|m4a|aac/i, 'm4a'],
  [/wav|wave/i, 'wav'],
  [/mpeg|mp3/i, 'mp3'],
  [/flac/i, 'flac'],
];

function extensionForMime(mimeType = '') {
  const hit = MIME_TO_EXTENSION.find(([re]) => re.test(String(mimeType)));
  return hit ? hit[1] : 'webm';
}

function loadSdk() {
  try {
    return require('sarvamai');
  } catch (_err) {
    throw new Error('Sarvam SDK not installed. Run "npm install" so the "sarvamai" package is available.');
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Turns Sarvam's diarized entries into "Speaker N: text" lines.
 * Sarvam labels speakers by id only; who is the doctor is not known here, so the
 * labels stay neutral and the extraction model works out roles from the content.
 */
function formatDiarized(entries = []) {
  const speakers = new Set(entries.map((e) => String(e.speaker_id)));
  if (speakers.size < 2) return null;
  return entries
    .filter((e) => String(e.transcript || '').trim())
    .map((e) => `Speaker ${Number(e.speaker_id) + 1}: ${String(e.transcript).trim()}`)
    .join('\n');
}

const PAUSE_SPLIT_SECONDS = 1.5;

/**
 * Reads timing from the job output and returns [{text, start, end}] in seconds.
 * Sarvam's "segment" granularity can return one long segment for a whole utterance run,
 * so word-level timing is preferred and grouped into phrases wherever the speaker
 * pauses for PAUSE_SPLIT_SECONDS or more. Returns [] when the output carries no timing.
 */
function extractSegments(data, pauseSeconds = PAUSE_SPLIT_SECONDS) {
  const clean = (list) =>
    (Array.isArray(list) ? list : [])
      .map((x) => ({
        text: String(x?.text ?? x?.transcript ?? '').trim(),
        start: Number(x?.start ?? x?.start_time_seconds),
        end: Number(x?.end ?? x?.end_time_seconds),
      }))
      .filter((x) => x.text && Number.isFinite(x.start));

  const words = clean(data?.words);
  if (words.length > 0) {
    const groups = [];
    for (const w of words) {
      const last = groups[groups.length - 1];
      if (last && w.start - last.end < pauseSeconds) {
        last.text += ` ${w.text}`;
        if (Number.isFinite(w.end)) last.end = w.end;
      } else {
        groups.push({ ...w, end: Number.isFinite(w.end) ? w.end : w.start });
      }
    }
    return groups;
  }
  return clean(data?.segments);
}

/**
 * @param {Buffer} audioBuffer
 * @param {object} opts
 * @param {string} opts.apiKey         Sarvam API subscription key (required)
 * @param {string} [opts.mimeType]     Recording type, used to pick the file extension
 * @param {string} [opts.languageCode] BCP-47 code such as "hi-IN", or "unknown" to auto-detect
 * @param {string} [opts.mode]         transcribe | codemix | verbatim | translit | translate
 * @param {number} [opts.numSpeakers]  Expected speakers (default 2: doctor and patient)
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{text:string, provider:string, languageCode:string|null, utterances:Array, wordsCount:number}>}
 */
async function transcribeWithSarvam(audioBuffer, opts = {}) {
  const {
    apiKey,
    mimeType = '',
    languageCode = 'unknown',
    mode = 'transcribe',
    numSpeakers = 2,
    withTimestamps = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = opts;

  if (!apiKey) throw new Error('SARVAM_API_KEY is not set');
  if (!audioBuffer || !audioBuffer.length) throw new Error('No audio received to transcribe');

  const { SarvamAIClient } = loadSdk();
  const client = new SarvamAIClient({ apiSubscriptionKey: apiKey });

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarvam-stt-'));
  try {
    const inputPath = path.join(workDir, `consultation.${extensionForMime(mimeType)}`);
    fs.writeFileSync(inputPath, audioBuffer);
    const outputDir = path.join(workDir, 'out');

    const run = (async () => {
      const job = await client.speechToTextJob.createJob({
        model: 'saaras:v4',
        mode,
        languageCode,
        // One speaker (a single participant's own microphone) needs no diarization.
        withDiarization: numSpeakers !== 1,
        numSpeakers,
        ...(withTimestamps ? { timestampGranularity: 'word' } : {}),
      });
      await job.uploadFiles([inputPath]);
      await job.start();
      await job.waitUntilComplete();

      const results = await job.getFileResults();
      if (results.failed && results.failed.length > 0) {
        throw new Error(`Sarvam could not transcribe the recording: ${results.failed[0].error_message || 'unknown error'}`);
      }
      await job.downloadOutputs(outputDir);
      const outFile = fs.readdirSync(outputDir).find((f) => f.endsWith('.json'));
      if (!outFile) throw new Error('Sarvam returned no transcript file');
      return JSON.parse(fs.readFileSync(path.join(outputDir, outFile), 'utf8'));
    })();

    const data = await withTimeout(run, timeoutMs, 'Sarvam transcription');
    const entries = data?.diarized_transcript?.entries || [];
    const plain = String(data?.transcript || '').trim();
    const text = formatDiarized(entries) || plain;
    if (!text) throw new Error('No speech was detected in the recording');

    const segments = extractSegments(data);
    return {
      text,
      provider: 'sarvam',
      segments,
      languageCode: data?.language_code || null,
      utterances: entries.map((e) => ({
        speaker: `Speaker ${Number(e.speaker_id) + 1}`,
        text: String(e.transcript || '').trim(),
        start: e.start_time_seconds,
        end: e.end_time_seconds,
      })),
      wordsCount: text.split(/\s+/).length,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { transcribeWithSarvam, extractSegments, extensionForMime, formatDiarized };
