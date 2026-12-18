/**
 * Module 2: Clinical AI Scribe & Extraction
 * File: speechToText.js
 * 
 * Speech-to-text for doctor-patient consultations: Sarvam AI (see sarvamStt.js) and AssemblyAI.
 */

const DEFAULT_FETCH_TIMEOUT_MS = 15000;
const MAX_POLL_WAIT_MS = 30000;

/**
 * Performs a fetch() call bounded by an AbortController timeout.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * fetchWithTimeout, retried once when the connection itself failed
 * (connect timeout / reset). A request that ran out of time is not retried.
 */
async function fetchWithRetry(url, options = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  try {
    const res = await fetchWithTimeout(url, options, timeoutMs);
    if (![429, 502, 503, 504].includes(res.status)) return res;
    // The model service is briefly unavailable or rate limited: wait and try once more.
    await new Promise((r) => setTimeout(r, 1500));
    return await fetchWithTimeout(url, options, timeoutMs);
  } catch (err) {
    const connectFailure = err?.name !== 'AbortError'
      && /fetch failed|ECONNRESET|ETIMEDOUT|ConnectTimeout|UND_ERR/i.test(`${err?.message} ${err?.cause?.code || ''} ${err?.cause?.message || ''}`);
    if (!connectFailure) throw err;
    await new Promise((r) => setTimeout(r, 500));
    return fetchWithTimeout(url, options, timeoutMs);
  }
}

async function uploadAudioBuffer(buffer, apiKey, baseUrl = 'https://api.assemblyai.com/v2') {
  const response = await fetchWithTimeout(`${baseUrl}/upload`, {
    method: 'POST',
    headers: {
      authorization: apiKey,
      'content-type': 'application/octet-stream',
    },
    body: buffer,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`AssemblyAI audio upload failed (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  return data.upload_url;
}

async function requestTranscription(uploadUrl, apiKey, baseUrl = 'https://api.assemblyai.com/v2') {
  const response = await fetchWithTimeout(`${baseUrl}/transcript`, {
    method: 'POST',
    headers: {
      authorization: apiKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      audio_url: uploadUrl,
      speech_model: 'best',
      language_detection: true,
      speaker_labels: true, // Identify doctor vs patient dialogue turns
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`AssemblyAI transcript initialization failed (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  return data.id;
}

async function pollTranscriptResult(
  transcriptId,
  apiKey,
  baseUrl = 'https://api.assemblyai.com/v2',
  maxAttempts = 15,
  delayMs = 2000,
  maxWaitMs = MAX_POLL_WAIT_MS
) {
  const startedAt = Date.now();
  const hardCapMs = Math.min(Number(maxWaitMs) || MAX_POLL_WAIT_MS, 45000);

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const remainingMs = hardCapMs - (Date.now() - startedAt);
    if (remainingMs <= 0) break;

    const response = await fetchWithTimeout(
      `${baseUrl}/transcript/${transcriptId}`,
      {
        method: 'GET',
        headers: { authorization: apiKey },
      },
      Math.min(DEFAULT_FETCH_TIMEOUT_MS, remainingMs)
    );

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`AssemblyAI polling failed (${response.status}): ${errorText}`);
    }

    const data = await response.json();

    if (data.status === 'completed') {
      return {
        text: String(data.text || '').trim(),
        confidence: data.confidence,
        wordsCount: data.words?.length || 0,
        utterances: data.utterances || [],
      };
    }

    if (data.status === 'error') {
      throw new Error(`AssemblyAI transcription error: ${data.error || 'Unknown transcription fault'}`);
    }

    const nextRemainingMs = hardCapMs - (Date.now() - startedAt);
    if (nextRemainingMs <= 0 || attempt + 1 >= maxAttempts) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, nextRemainingMs)));
  }

  throw new Error('AssemblyAI transcription timed out');
}

/**
 * Raised when no provider could produce a transcript and none was supplied.
 * Routes turn this into a clear error; a transcript is never invented.
 */
class TranscriptionUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TranscriptionUnavailableError';
    this.code = 'TRANSCRIPTION_UNAVAILABLE';
  }
}

/**
 * End-to-end audio transcription pipeline.
 * Order: Sarvam AI, then AssemblyAI (each only if its key is set and audio was given),
 * then a transcript the caller supplied. If none of these works, it throws
 * TranscriptionUnavailableError rather than returning made-up text.
 *
 * options: { sarvamApiKey, mimeType, languageCode, mode }
 */
async function transcribeConsultationAudio(audioBuffer, apiKey, baseUrl, fallbackTranscript = '', options = {}) {
  const provided = String(fallbackTranscript || '').trim();
  const hasAudio = Boolean(audioBuffer && audioBuffer.length);
  const failures = [];

  if (hasAudio && options.sarvamApiKey) {
    try {
      const { transcribeWithSarvam } = require('./sarvamStt');
      const result = await transcribeWithSarvam(audioBuffer, {
        apiKey: options.sarvamApiKey,
        mimeType: options.mimeType,
        languageCode: options.languageCode,
        mode: options.mode,
        numSpeakers: options.numSpeakers,
        withTimestamps: options.withTimestamps,
      });
      return { ...result, confidence: null };
    } catch (err) {
      failures.push(`Sarvam: ${String(err.message).split('\n')[0]}`);
      console.warn('[Scribe] Sarvam transcription failed:', err.message);
    }
  }

  if (hasAudio && apiKey) {
    try {
      const uploadUrl = await uploadAudioBuffer(audioBuffer, apiKey, baseUrl);
      const transcriptId = await requestTranscription(uploadUrl, apiKey, baseUrl);
      const result = await pollTranscriptResult(transcriptId, apiKey, baseUrl);
      return { ...result, provider: 'assemblyai' };
    } catch (err) {
      failures.push(`AssemblyAI: ${String(err.message).split('\n')[0]}`);
      console.warn('[Scribe] AssemblyAI transcription failed:', err.message);
    }
  }

  if (provided) {
    return {
      text: provided,
      provider: 'provided-transcript',
      confidence: null,
      wordsCount: provided.split(/\s+/).length,
      utterances: [],
    };
  }

  throw new TranscriptionUnavailableError(
    failures.length > 0
      ? `Transcription failed. ${failures.join(' | ')}`
      : hasAudio
        ? 'Transcription is not set up. Add SARVAM_API_KEY or ASSEMBLYAI_API_KEY.'
        : 'No audio or transcript was provided.'
  );
}

module.exports = {
  TranscriptionUnavailableError,
  transcribeConsultationAudio,
  uploadAudioBuffer,
  requestTranscription,
  pollTranscriptResult,
  fetchWithTimeout,
  fetchWithRetry,
};
