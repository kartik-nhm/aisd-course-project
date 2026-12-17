/**
 * Module 4: Multilingual Medical AI Chatbot
 * Entry point for Node.js services & integration tests.
 */

const {
  CLINICAL_KNOWLEDGE_BASE,
  PROTOCOL_MAP,
  MEDICAL_PROTOCOLS,
  normalizeQueryAndExtractEntities,
  retrieveClinicalVectorDocs,
  generateRAGResponse,
  buildSafeClinicalPayload,
  semanticFallbackMatcher,
  detectEmergencyIndicators,
} = require('./vectorRAGEngine');
const { detectRedFlags } = require('./redFlags');

module.exports = {
  CLINICAL_KNOWLEDGE_BASE,
  PROTOCOL_MAP,
  MEDICAL_PROTOCOLS,
  normalizeQueryAndExtractEntities,
  retrieveClinicalVectorDocs,
  generateRAGResponse,
  buildSafeClinicalPayload,
  semanticFallbackMatcher,
  detectEmergencyIndicators,
  detectRedFlags,
};
