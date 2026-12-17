/**
 * Module 2: Clinical AI Scribe & Extraction
 * Entry Point: index.js
 */

const { transcribeConsultationAudio, fetchWithTimeout } = require('./speechToText');
const { extractClinicalEntities, normalizeClinicalData, heuristicClinicalExtraction } = require('./entityExtractor');
const { mergeTracks } = require('./mergeTracks');
const { TranscriptionUnavailableError } = require('./speechToText');
const { classifyConsultationSeverity, heuristicTriage, SEVERITY_LEVELS } = require('./severityTriage');

/**
 * End-to-end clinical consultation processing pipeline:
 * Audio Buffer -> Speech-to-Text -> TokenLab Qwen3.8-27B Extraction & Triage -> Electronic Health Record
 */
async function processConsultationAudio({
  audioBuffer,
  assemblyAiApiKey,
  assemblyAiBaseUrl,
  sarvamApiKey,
  audioMimeType,
  googleApiKey,
  geminiModel,
  tokenlabApiKey,
  tokenlabApiBase,
  tokenlabModel,
  transcript: inputTranscript,
}) {
  // Step 1: Speech-to-Text (Sarvam, then AssemblyAI, then a supplied transcript; never invented)
  const transcriptionResult = await transcribeConsultationAudio(
    audioBuffer,
    assemblyAiApiKey,
    assemblyAiBaseUrl,
    inputTranscript,
    { sarvamApiKey, mimeType: audioMimeType }
  );

  const transcript = transcriptionResult.text;

  // Step 2: Parallel Extraction of Entities and Triage Classification using TokenLab Qwen3.8-27B
  const [entities, triage] = await Promise.all([
    extractClinicalEntities({
      transcript,
      apiKey: googleApiKey,
      model: geminiModel,
      tokenlabApiKey: tokenlabApiKey || process.env.TOKENLAB_API_KEY,
      tokenlabApiBase,
      tokenlabModel,
    }),
    classifyConsultationSeverity({
      transcript,
      apiKey: googleApiKey,
      model: geminiModel,
      tokenlabApiKey: tokenlabApiKey || process.env.TOKENLAB_API_KEY,
      tokenlabApiBase,
      tokenlabModel,
    }),
  ]);

  return {
    transcript,
    confidence: transcriptionResult.confidence ?? null,
    transcriptionProvider: transcriptionResult.provider || null,
    utterances: transcriptionResult.utterances || [],
    clinicalData: entities,
    extractionSource: entities?.extractionSource || 'rule-based',
    needsReview: true,
    triage,
    processedAt: new Date().toISOString(),
  };
}

module.exports = {
  processConsultationAudio,
  transcribeConsultationAudio,
  mergeTracks,
  TranscriptionUnavailableError,
  extractClinicalEntities,
  normalizeClinicalData,
  heuristicClinicalExtraction,
  classifyConsultationSeverity,
  heuristicTriage,
  fetchWithTimeout,
  SEVERITY_LEVELS,
};
