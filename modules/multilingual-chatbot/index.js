/**
 * Module 4: Multilingual Medical AI Chatbot
 * Entry point for Node.js services & integration tests.
 */

const {
  CLINICAL_KNOWLEDGE_BASE,
  PROTOCOL_MAP,
  normalizeQueryAndExtractEntities,
  retrieveClinicalVectorDocs,
  generateRAGResponse,
  buildSafeClinicalPayload,
  semanticFallbackMatcher,
} = require('./vectorRAGEngine');

module.exports = {
  CLINICAL_KNOWLEDGE_BASE,
  PROTOCOL_MAP,
  normalizeQueryAndExtractEntities,
  retrieveClinicalVectorDocs,
  generateRAGResponse,
  buildSafeClinicalPayload,
  semanticFallbackMatcher,
};
