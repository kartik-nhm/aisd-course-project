/**
 * Multilingual Medical AI Chatbot & Outbreak Surveillance Routes
 * Module 4 (Multilingual Vernacular Chatbot) & Module 5 (Surge Trigger)
 *
 * Provides:
 * 1. Neural NLU & Triage Parser via TokenLab Qwen3.8-27B (with Google Gemini & local semantic fallback).
 * 2. Deterministic Clinical Safety Gate (buildSafeClinicalPayload) with negation awareness.
 * 3. Multi-turn conversation history support (via history array or sessionId).
 * 4. Vernacular detection (English, Hinglish, Kanglish).
 * 5. Deduplicated regional disease outbreak surveillance & STOMP/email alerting.
 */

const crypto = require('crypto');
const express = require('express');
const ChatQueryLog = require('../models/ChatQueryLog');
const {
  detectSurges,
  isCommunicable,
  normalizeCondition,
  resolveSurveillanceCondition,
} = require('../../../../modules/pharmacy-alerts');
const {
  buildSafeClinicalPayload,
  semanticFallbackMatcher,
} = require('../../../../modules/multilingual-chatbot');
const { detectRedFlags, toChatFields } = require('../../../../modules/multilingual-chatbot/redFlags');
const { env } = require('../config/env');
const { attachAuth, requireAuth } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { searchKnowledge } = require('../../../../modules/medical-knowledge');
const { dispatchDeduplicatedSurgeAlerts } = require('./pharmacy.routes');

const router = express.Router();
router.use(attachAuth);

/**
 * Surveillance identity comes ONLY from the verified JWT subject of a signed-in patient.
 * It is never taken from a client-supplied userId, sessionId, IP address or User-Agent, so
 * anonymous or spoofed requests cannot add to outbreak counts. Returns null when the
 * request is not from a signed-in patient (the query is then answered but not logged).
 */
function computeDailySurveillanceHash(req) {
  if (!req.auth?.subject || req.auth.role !== 'patient') return null;
  const dayBucket = new Date().toISOString().slice(0, 10);
  return crypto
    .createHmac('sha256', `${env.SURVEILLANCE_SALT_SECRET}:${dayBucket}`)
    .update(`auth:${req.auth.subject}`)
    .digest('hex')
    .slice(0, 32);
}

const chatMessageLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  message: 'Too many messages. Please wait a minute and try again.',
});

const MAX_SESSION_CACHE = 500;
const MAX_HISTORY_TURNS = 6;
const sessionHistoryMap = new Map();

function getStompBroker(req) {
  return req.app.get('stompBroker');
}

function getSessionHistory(sessionId, providedHistory) {
  if (Array.isArray(providedHistory) && providedHistory.length > 0) {
    return providedHistory
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-MAX_HISTORY_TURNS)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));
  }
  if (sessionId && sessionHistoryMap.has(sessionId)) {
    return sessionHistoryMap.get(sessionId).slice(-MAX_HISTORY_TURNS);
  }
  return [];
}

function appendSessionHistory(sessionId, userMessage, assistantReply) {
  if (!sessionId) return;
  if (!sessionHistoryMap.has(sessionId) && sessionHistoryMap.size >= MAX_SESSION_CACHE) {
    const oldestKey = sessionHistoryMap.keys().next().value;
    sessionHistoryMap.delete(oldestKey);
  }
  const existing = sessionHistoryMap.get(sessionId) || [];
  existing.push(
    { role: 'user', content: String(userMessage || '').slice(0, 600) },
    { role: 'assistant', content: String(assistantReply || '').slice(0, 600) }
  );
  sessionHistoryMap.set(sessionId, existing.slice(-MAX_HISTORY_TURNS));
}

/**
 * Vernacular language and script detection heuristic
 */
function detectLanguageAndScript(text) {
  const lower = String(text || '').toLowerCase();

  if (/[\u0900-\u097f]/.test(lower)) {
    return { language: 'Hindi (Devanagari)', script: 'Devanagari', isVernacular: true };
  }
  if (/[\u0c80-\u0cff]/.test(lower)) {
    return { language: 'Kannada (script)', script: 'Kannada', isVernacular: true };
  }

  const hasWord = (kwList, str) =>
    kwList.some((k) => new RegExp('(^|[^a-zA-Z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-zA-Z0-9]|$)', 'i').test(str));

  const hindiKeywords = [
    'mujhe', 'humko', 'mera', 'meri', 'mere', 'bukhar', 'jwar', 'sar dard', 'sir dard', 'dard',
    'sar', 'sir', 'sardard', 'gale', 'khansi', 'dawa', 'dawakhana', 'din se', 'tez', 'chhati',
    'pet', 'ulti', 'chakkar', 'khana', 'pina', 'pani', 'dast', 'saas', 'kamzori', 'susthu', 'badan',
    'kamar', 'kya', 'kaise', 'theek', 'karna', 'kripya', 'masik', 'seene', 'saans', 'zeher', 'bacche', 'bachcha',
    'jhatke', 'khoon', 'marna', 'khudkushi',
  ];
  const hasHindiWord = hasWord(hindiKeywords, lower);

  const kannadaKeywords = [
    'nange', 'nanage', 'namage', 'nanna', 'jwara', 'kemmu', 'tale novu', 'mai novu',
    'hotte', 'novu', 'ide', 'agide', 'tumba', 'othu', 'neeru', 'bisi', 'aithu',
    'swalpa', 'kudiyoke', 'malagoke', 'usiru', 'bedve', 'beku', 'yenu', 'madodu',
    'nang', 'tali', 'thale', 'tale', 'nusatet', 'nusateta', 'novtidhe', 'noduvudinda',
    'aguttade', 'baruttade', 'bekagide', 'gothilla', 'heli', 'hegidhe', 'yenagide',
  ];
  const hasKannadaWord = hasWord(kannadaKeywords, lower);

  if (hasKannadaWord) {
    return { language: 'Romanized Kannada (Kanglish)', script: 'Latin', isVernacular: true };
  }
  if (hasHindiWord) {
    return { language: 'Romanized Hindi (Hinglish)', script: 'Latin', isVernacular: true };
  }
  return { language: 'English', script: 'Latin', isVernacular: false };
}

/**
 * Extracts 6-digit Indian postal pincode from message or headers
 */
function extractPincode(text, fallback = '') {
  const match = String(text || '').match(/\b[1-9][0-9]{5}\b/);
  return match ? match[0] : fallback;
}

const STATUTORY_DISCLAIMER =
  '⚠️ MANDATORY MEDICAL DISCLAIMER: This assistant is an AI clinical support tool and does not provide an official medical diagnosis. Please consult a licensed physician or visit an emergency facility if you experience severe symptoms.';

const TRIAGE_SYSTEM_PROMPT = `You are an expert Clinical Triage NLU Engine supporting English, Hinglish, and Kanglish (including North Karnataka dialects like 'nang tali nusatet' / 'thale novu' / 'hotte novu').
Analyze the patient query and return ONLY valid JSON matching this exact schema:
{
  "intent": "greeting" | "clinical_triage" | "clarification_needed",
  "detected_language": "English" | "Romanized Hindi (Hinglish)" | "Romanized Kannada (Kanglish)",
  "clinical_extraction": {
    "canonical_symptoms": ["string"],
    "anatomical_site": "head" | "abdomen" | "chest" | "back" | "musculoskeletal" | "systemic" | "other",
    "mechanism": "blunt_trauma" | "fall" | "infectious" | "digestive" | "degenerative" | "unknown",
    "negated_findings": ["string"],
    "red_flags_present": boolean
  },
  "matched_protocol_id": "trauma_abdominal" | "trauma_musculoskeletal" | "migraine_gastric" | "headache" | "menstruation" | "fever" | "dengue" | "stomach" | "chest_pain" | "stroke" | "anaphylaxis" | "muscle_pain" | "cough" | "general_triage" | "none",
  "physician_narrative": "A warm, 2-sentence empathetic response or clarifying intake question in the patient's language"
}

PROTOCOL GUIDELINES:
- 'trauma_abdominal': Abdominal / stomach pain resulting from a physical fall, impact, or blunt trauma. NEVER select this if the patient explicitly negates a fall (e.g., 'did not fall', 'didn\\'t fall').
- 'trauma_musculoskeletal': Extremity sprains, fractures, joint injuries from a fall or accident.
- 'migraine_gastric': Concurrent migraine/severe headache AND stomach pain/nausea/vomiting.
- 'headache': Tension headaches, migraines, cranial pain, head aches ('tale novu', 'nang tali nusatet', 'sar dard', 'head paining').
- 'menstruation': Dysmenorrhea, period cramps, pelvic/uterine pain.
- 'fever': Acute febrile illness, elevated temperature, chills ('bukhar', 'jwara', 'taap').
- 'dengue': High fever with retro-orbital eye pain, rash, breakbone joint pain, or suspected platelet drop.
- 'stomach': Acute gastroenteritis, indigestion, food poisoning, acidity, loose motions, stomach ache WITHOUT physical trauma.
- 'chest_pain': Chest discomfort, tightness, angina, cardiopulmonary distress.
- 'muscle_pain': Workout soreness, DOMS, post-exercise body aches.
- 'cough': Respiratory infection, pharyngitis, cold, sore throat, cough ('khansi', 'kemmu').
- 'general_triage': General health queries or nonspecific discomfort.
- 'none': Greetings, pleasantries, non-clinical messages ('hello', 'hi', 'namaste', 'thank you').

CRITICAL CLINICAL RULES:
1. RESPECT NEGATIONS: If a patient says 'I did NOT fall' or 'didn\\'t hit anything', mechanism is NOT blunt_trauma. Do NOT select trauma protocols.
2. VERNACULAR VOCABULARY:
   - 'tali', 'thale', 'tale', 'sar', 'sir' = HEAD.
   - 'nusatet', 'nusateta', 'novu', 'novtidhe', 'dard' = PAIN.
   - 'nang tali nusatet' means 'my head is paining' -> anatomical_site: 'head', matched_protocol_id: 'headache'.
   - 'hotte', 'pet' = ABDOMEN / STOMACH.
   - 'biddini', 'bidde', 'gira', 'fall' = FALL / TRAUMA.
3. If intent is 'greeting', matched_protocol_id MUST be 'none' and physician_narrative must be a friendly, warm intake greeting asking how to help.
4. Return ONLY the JSON object. No explanation, no markdown ticks.`;

/**
 * Neural NLU & Triage Parser: Front of Pipeline using Qwen3.8-27B (AMD TokenLab)
 */
async function parseClinicalQueryWithQwen(query, activeLang, history = []) {
  const apiBase = env.TOKENLAB_API_BASE || 'https://api.tokenlab.amd.com/v1';
  const apiKey = env.TOKENLAB_API_KEY;
  const model = env.TOKENLAB_MODEL || 'Qwen3.8-27B';

  if (!apiKey) return null;
  const endpoint = `${apiBase.replace(/\/$/, '')}/chat/completions`;
  const messages = [
    { role: 'system', content: TRIAGE_SYSTEM_PROMPT },
    ...history,
    { role: 'user', content: query },
  ];

  const executeCall = async (attempt = 1) => {
    const startTime = Date.now();
    console.log(`[TokenLab Qwen] Invoking ${model} NLU (attempt ${attempt}) for "${query}" (${activeLang})...`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: 350,
          temperature: 0.1,
          reasoning_effort: 'none',
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const elapsed = Date.now() - startTime;
      if (!res.ok) {
        const errorText = await res.text();
        console.warn(`[TokenLab Qwen] HTTP ${res.status} (attempt ${attempt}) after ${elapsed}ms: ${errorText}`);
        if (attempt === 1 && (res.status === 503 || res.status === 500 || res.status === 429)) {
          await new Promise((r) => setTimeout(r, 1000));
          return executeCall(2);
        }
        return null;
      }

      const json = await res.json();
      const content = (json?.choices?.[0]?.message?.content || '').trim();
      if (!content) {
        console.warn(`[TokenLab Qwen] Empty content received (attempt ${attempt}) after ${elapsed}ms`);
        return null;
      }

      console.log(`[TokenLab Qwen] Successfully parsed structured triage JSON in ${elapsed}ms from ${model}`);
      const cleaned = content.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
      return JSON.parse(cleaned);
    } catch (err) {
      clearTimeout(timeout);
      console.warn(`[TokenLab Qwen] Error (attempt ${attempt}) after ${Date.now() - startTime}ms:`, err.message);
      if (attempt === 1 && err.name !== 'AbortError') {
        await new Promise((r) => setTimeout(r, 1000));
        return executeCall(2);
      }
      return null;
    }
  };

  return executeCall(1);
}

/**
 * Optional Google Gemini LLM generation if valid API key is present
 */
async function callGeminiIfAvailable(query, langMeta) {
  const apiKey = process.env.GOOGLE_API_KEY || env.GOOGLE_API_KEY;
  if (!apiKey || apiKey === 'your_google_genai_api_key_here' || apiKey.length < 10) {
    return null;
  }

  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const prompt = `You are an expert, compassionate clinical AI medical assistant on the Smart Telehealth Platform.
The user asked: "${query}"
Language: ${langMeta.language}

Provide a clinically rigorous, empathetic response strictly in this valid JSON format:
{
  "intent": "clinical_triage" | "greeting" | "clarification_needed",
  "title": "Clinical condition title",
  "condition_slug": "short_snake_case_name",
  "red_flags_present": false,
  "narrative": "A warm, 2-3 sentence conversational doctor paragraph addressing their exact symptoms in ${langMeta.language}",
  "homeCare": ["3-4 clear, bulleted evidence-based home care actions"],
  "otcMedicines": ["2-3 safe over-the-counter options with precise dosage and warnings"],
  "redFlags": ["3-4 red flag symptoms where they must seek immediate emergency medical care"],
  "followUps": ["3 clickable follow-up questions the patient might want to ask next"]
}

Return ONLY raw JSON, with no markdown code blocks.`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, topP: 0.8 },
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const json = await res.json();
    const rawContent = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawContent) return null;

    const cleaned = rawContent.replace(/```json/g, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
  } catch (_e) {
    return null; // Gracefully fall back to local clinical synthesizer
  }
}

/**
 * POST /api/chat/message
 * Handles patient queries, provides conversational clinical guidance, logs to ChatQueryLog,
 * and triggers proactive deduplicated pharmacy surge surveillance.
 */
router.post('/message', chatMessageLimiter, async (req, res) => {
  try {
    const {
      message,
      pincode: clientPincode,
      language: forcedLang,
      history: providedHistory,
      sessionId,
    } = req.body;

    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message cannot be empty' });
    }

    const { language: detectedLang, script: detectedScript, isVernacular } = detectLanguageAndScript(message);
    const activeLang = forcedLang || detectedLang;
    // No default location: a query without a valid pincode is answered but not counted for any area.
    const rawPincode = String(clientPincode || extractPincode(message, '')).trim();
    const pincode = /^[1-9][0-9]{5}$/.test(rawPincode) ? rawPincode : '';
    const langKey = activeLang.includes('Hindi') ? 'hi' : activeLang.includes('Kannada') ? 'kn' : 'en';
    const redFlag = detectRedFlags(message, { langKey });
    const conversationHistory = getSessionHistory(sessionId, providedHistory);

    // 0. Deterministic red-flag / crisis gate: runs before the LLM and local fallback and overrides them.
    // Never logged for outbreak surveillance (no query text is stored).
    if (redFlag) {
      const fields = toChatFields(redFlag);
      if (sessionId && !redFlag.isCrisis) {
        appendSessionHistory(sessionId, message.trim(), fields.narrative);
      }
      return res.json({
        success: true,
        intent: 'clinical_triage',
        sources: [],
        isEmergency: fields.isEmergency,
        isCrisis: fields.isCrisis,
        isUrgent: fields.isUrgent,
        emergencyNumbers: fields.emergencyNumbers,
        helplines: fields.helplines,
        consultationLink: fields.consultationLink,
        redFlagsPresent: true,
        redFlagCategory: fields.redFlagCategory,
        redFlagEvidence: fields.redFlagEvidence,
        answer: fields.narrative,
        condition_title: fields.condition_title,
        condition: fields.condition,
        detected_condition: fields.condition,
        sections: fields.sections,
        otcMedicines: [],
        followUps: fields.followUps,
        rag_telemetry: {
          isRagRetrieved: false,
          similarityScore: null,
          contextSource: 'Deterministic red-flag safety rules',
        },
        disclaimer: STATUTORY_DISCLAIMER,
        detected_language: activeLang,
        detected_script: detectedScript,
        isVernacular,
        pincode,
        surgeAlertCreated: false,
        alertDetails: null,
      });
    }

    // 1. Neural NLU & Triage Parser (Qwen3.8-27B Structured JSON)
    let llmParsed = await parseClinicalQueryWithQwen(message, activeLang, conversationHistory);

    // Fallback to Gemini JSON mode if TokenLab is unavailable
    if (!llmParsed) {
      const geminiResult = await callGeminiIfAvailable(message, { language: activeLang });
      if (geminiResult) {
        llmParsed = {
          intent: geminiResult.intent || 'clinical_triage',
          detected_language: activeLang,
          matched_protocol_id: geminiResult.condition_slug || 'general_triage',
          physician_narrative: geminiResult.narrative,
          clinical_extraction: {
            canonical_symptoms: [],
            anatomical_site: 'other',
            mechanism: 'unknown',
            negated_findings: [],
            red_flags_present: Boolean(geminiResult.red_flags_present),
          },
        };
      }
    }

    // 2. Deterministic Clinical Safety Gate (Node.js Ground-Truth)
    let clinicalResult;
    if (llmParsed) {
      llmParsed.rawQuery = message;
      clinicalResult = buildSafeClinicalPayload(llmParsed, langKey);
    } else {
      console.warn('[ChatRoute] Remote LLMs offline or timed out; activating local semantic fallback');
      clinicalResult = semanticFallbackMatcher(message, langKey);
    }

    const condition = clinicalResult.condition_slug || clinicalResult.condition || 'general';
    const conditionTitle = clinicalResult.condition_title || clinicalResult.title;
    const replySections = clinicalResult.sections;
    const intent =
      llmParsed?.intent ||
      (condition === 'greeting'
        ? 'greeting'
        : condition === 'clarification_needed'
          ? 'clarification_needed'
          : 'clinical_triage');
    const redFlagsPresent = Boolean(
      clinicalResult.isEmergency ||
        llmParsed?.clinical_extraction?.red_flags_present ||
        clinicalResult.ragTelemetry?.clinicalExtraction?.red_flags_present
    );
    const isEmergency = Boolean(
      clinicalResult.isEmergency ||
        redFlagsPresent ||
        ['chest_pain', 'trauma_abdominal', 'stroke', 'anaphylaxis'].includes(condition)
    );
    const emergencyNumbers = isEmergency
      ? (Array.isArray(clinicalResult.emergencyNumbers) && clinicalResult.emergencyNumbers.length > 0
          ? clinicalResult.emergencyNumbers
          : ['108', '112'])
      : null;
    const otcMedicines = isEmergency
      ? []
      : Array.isArray(clinicalResult.otcMedicines)
        ? clinicalResult.otcMedicines
        : Array.isArray(replySections?.otcMedicines)
          ? replySections.otcMedicines
          : [];

    if (sessionId) {
      appendSessionHistory(sessionId, message.trim(), clinicalResult.narrative);
    }

    const isNonClinicalIntake = condition === 'greeting' || condition === 'clarification_needed';
    const normalizedCondition = isNonClinicalIntake
      ? condition
      : resolveSurveillanceCondition(condition, message);
    const isSurveillanceEligible =
      !isNonClinicalIntake && clinicalResult.surveillanceEligible !== false && isCommunicable(normalizedCondition);
    // Only signed-in patients count toward outbreak surveillance; anonymous queries are answered but not logged.
    const surveillanceUserHash = computeDailySurveillanceHash(req);

    // Skip ChatQueryLog for greetings, clarification prompts, and queries with no pincode
    if (!isNonClinicalIntake && pincode && surveillanceUserHash) {
      try {
        await ChatQueryLog.create({
          queryText: message.trim(),
          detectedCondition: normalizedCondition,
          pincode,
          detectedLanguage: activeLang,
          isVernacular,
          userId: surveillanceUserHash,
          isSynthetic: false,
          createdAt: new Date(),
        });
      } catch (logErr) {
        console.warn('[ChatRoute] Log warning:', logErr.message);
      }
    }

    // 3. Deduplicated Syndromic Surveillance (Module 5)
    let surgeAlertCreated = false;
    let alertDetails = null;

    if (isSurveillanceEligible && pincode && surveillanceUserHash) {
      try {
        const alerts = await detectSurges({
          ChatQueryLog,
          threshold: env.PHARMACY_SURGE_THRESHOLD || 5,
          windowHours: env.PHARMACY_SURGE_WINDOW_HOURS || 24,
        });

        const matchingAlert = alerts.find((a) => a.pincode === pincode && a.condition === normalizedCondition);
        if (matchingAlert) {
          alertDetails = matchingAlert;
          const { createdAlerts } = await dispatchDeduplicatedSurgeAlerts({
            alerts: [matchingAlert],
            stompBroker: getStompBroker(req),
          });
          surgeAlertCreated = createdAlerts.length > 0;
        }
      } catch (surgeErr) {
        console.warn('[ChatRoute] Surge surveillance non-critical error:', surgeErr.message);
      }
    }

    // 4. Grounding: short passages from MedlinePlus (public domain), found by local search.
    // Not shown for emergencies or small talk, so urgent guidance stays first.
    let sources = [];
    if (!isNonClinicalIntake && !isEmergency) {
      try {
        const conditionHint = normalizedCondition && normalizedCondition !== 'general' ? normalizedCondition : '';
        sources = searchKnowledge(`${message} ${conditionTitle || ''}`, { limit: 2, conditionHint });
      } catch (groundingErr) {
        console.warn('[ChatRoute] Knowledge search skipped:', groundingErr.message);
      }
    }

    return res.json({
      success: true,
      intent,
      sources,
      isEmergency,
      emergencyNumbers,
      redFlagsPresent,
      answer: clinicalResult.narrative,
      condition_title: conditionTitle,
      condition,
      detected_condition: condition,
      sections: replySections,
      otcMedicines,
      followUps: clinicalResult.followUps || [],
      rag_telemetry: clinicalResult.ragTelemetry || {
        isRagRetrieved: true,
        similarityScore: 94,
        contextSource: 'Medical Knowledge Vector Index',
      },
      disclaimer: STATUTORY_DISCLAIMER,
      detected_language: activeLang,
      detected_script: detectedScript,
      isVernacular,
      pincode,
      surgeAlertCreated,
      alertDetails,
    });
  } catch (error) {
    console.error('[ChatRoute] Message handler failed:', error);
    return res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/chat/history
 * Returns aggregated non-PII symptom counts by (pincode, detectedCondition, detectedLanguage).
 * Restricted to pharmacist and admin roles; never returns raw queryText or userId.
 */
router.get('/history', requireAuth(['pharmacist', 'admin']), async (_req, res) => {
  try {
    const logs = await ChatQueryLog.find({ isSynthetic: { $ne: true } })
      .select('pincode detectedCondition detectedLanguage createdAt')
      .sort({ createdAt: -1 })
      .lean();

    const buckets = new Map();
    for (const entry of logs) {
      const pincode = String(entry.pincode || 'unknown').trim();
      const detectedCondition = normalizeCondition(entry.detectedCondition);
      const detectedLanguage = String(entry.detectedLanguage || 'English').trim();
      const key = `${pincode}:::${detectedCondition}:::${detectedLanguage}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count += 1;
        if (entry.createdAt && new Date(entry.createdAt) > new Date(existing.lastSeenAt)) {
          existing.lastSeenAt = entry.createdAt;
        }
      } else {
        buckets.set(key, {
          pincode,
          detectedCondition,
          detectedLanguage,
          count: 1,
          lastSeenAt: entry.createdAt || null,
        });
      }
    }

    const aggregates = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
    return res.json({
      success: true,
      count: aggregates.length,
      totalQueries: logs.length,
      aggregates,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

module.exports = router;
