/**
 * Module 2: Clinical AI Scribe & Extraction
 * File: severityTriage.js
 * 
 * 4-Level Medical Severity Triaging Engine
 * Categorizes cases into: Low, Medium, High, Critical
 */

const { fetchWithTimeout } = require('./speechToText');

const SEVERITY_LEVELS = {
  LOW: 'Low',           // Minor ailments (cold, mild headache, simple abrasions)
  MEDIUM: 'Medium',     // Non-urgent conditions (rashes, controlled chronic issues, moderate aches)
  HIGH: 'High',         // Urgent conditions requiring prompt attention (high fever with confusion, suspected fractures, persistent vomiting)
  CRITICAL: 'Critical', // Life-threatening emergencies (chest pain radiating to arm, stroke signs, severe hemorrhage, respiratory arrest)
};

const TRIAGE_PROMPT = `
You are a clinical triage decision system. Categorize the severity of this medical consultation into EXACTLY ONE of four levels:
- "Low": Minor ailments that are not urgent (e.g. common cold, mild fatigue, mild seasonal allergies).
- "Medium": Non-urgent conditions requiring routine doctor attention (e.g. skin rash, controlled hypertension review, mild sprain).
- "High": Urgent conditions requiring prompt intervention to avoid significant decline (e.g. high fever >=103F with disorientation, severe dehydration, suspected deep vein thrombosis).
- "Critical": Life-threatening medical emergencies needing immediate hospital emergency room intervention (e.g. acute chest pain, facial drooping/stroke signs, severe anaphylaxis, cyanosis/unresponsive).

Rules:
1. Err on the side of caution. Only classify as 'High' or 'Critical' if clear indicators exist.
2. Return ONLY a single JSON object in this format:
{"severity": "Low" | "Medium" | "High" | "Critical", "rationale": "One sentence clinical reasoning", "recommendedUrgencyHours": number}
`;

function parseTriageJson(text) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { severity: SEVERITY_LEVELS.MEDIUM, rationale: 'Standard clinical evaluation', recommendedUrgencyHours: 24 };
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (_e) {
    return { severity: SEVERITY_LEVELS.MEDIUM, rationale: 'Parsing fallback', recommendedUrgencyHours: 24 };
  }
}

/**
 * Heuristic clinical triage based on vitals and symptoms
 */
function heuristicTriage(data) {
  const text = typeof data === 'string' ? data : JSON.stringify(data || '');

  // Critical indicators
  if (/chest pain|unresponsive|stroke|facial drooping|severe hemorrhage|cardiac arrest|cyanosis|anaphylaxis/i.test(text)) {
    return {
      severity: SEVERITY_LEVELS.CRITICAL,
      rationale: 'Severe emergency symptoms requiring immediate emergency hospital evaluation.',
      recommendedUrgencyHours: 1,
    };
  }

  // High indicators: SpO2 < 93% or temp >= 103F or dengue or platelet or bleeding or severe asthma
  if (/spo2.*?(?:8\d|9[0-2])%|temperature.*?(?:10[3-6]|107)|103|104|dengue|platelet|disorientation|bleeding|severe wheezing|asthma attack/i.test(text)) {
    return {
      severity: SEVERITY_LEVELS.HIGH,
      rationale: 'Abnormal vitals or acute severe symptoms requiring prompt in-person clinical attention within 4 hours.',
      recommendedUrgencyHours: 4,
    };
  }

  // Medium indicators: fever, bronchitis, severe cough
  if (/fever|cough|bronchitis|vomiting|infection/i.test(text)) {
    return {
      severity: SEVERITY_LEVELS.MEDIUM,
      rationale: 'Active symptomatic infection with stable hemodynamic markers; routine medical monitoring.',
      recommendedUrgencyHours: 24,
    };
  }

  // Default Low
  return {
    severity: SEVERITY_LEVELS.LOW,
    rationale: 'Mild localized symptoms with reassuring physiological vitals.',
    recommendedUrgencyHours: 48,
  };
}

async function classifyWithTokenLab(text, tokenlabApiKey, tokenlabApiBase = 'https://api.tokenlab.amd.com/v1', model = 'Qwen3.8-27B') {
  if (!tokenlabApiKey) return null;
  const endpoint = `${tokenlabApiBase.replace(/\/$/, '')}/chat/completions`;

  try {
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tokenlabApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: model,
        messages: [
          { role: 'system', content: TRIAGE_PROMPT },
          { role: 'user', content: `CONSULTATION DATA:\n${text}` },
        ],
        max_tokens: 150,
        temperature: 0.1,
        reasoning_effort: 'none',
      }),
    }, 15000);

    if (!res.ok) return null;
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '';
    const parsed = parseTriageJson(raw);
    const validSeverity = Object.values(SEVERITY_LEVELS).includes(parsed.severity)
      ? parsed.severity
      : SEVERITY_LEVELS.MEDIUM;

    return {
      severity: validSeverity,
      rationale: parsed.rationale || 'Clinical review completed by Qwen NLU',
      recommendedUrgencyHours: parsed.recommendedUrgencyHours || (validSeverity === 'Critical' ? 1 : validSeverity === 'High' ? 4 : 24),
    };
  } catch (_e) {
    return null;
  }
}

async function classifyConsultationSeverity(input, apiKeyArg, modelArg = 'gemini-2.5-flash') {
  let transcriptText = '';
  let tokenlabApiKey = process.env.TOKENLAB_API_KEY || '';
  let tokenlabApiBase = process.env.TOKENLAB_API_BASE || 'https://api.tokenlab.amd.com/v1';
  let tokenlabModel = process.env.TOKENLAB_MODEL || 'Qwen3.8-27B';
  let geminiKey = apiKeyArg;
  let geminiModel = modelArg || 'gemini-2.5-flash';
  let fallbackData = input;

  if (typeof input === 'object' && input !== null) {
    const hasEnvelope = 'transcript' in input || 'clinicalData' in input || 'apiKey' in input || 'googleApiKey' in input || 'tokenlabApiKey' in input;
    if (hasEnvelope) {
      const parts = [];
      if (input.transcript) parts.push(String(input.transcript));
      if (input.clinicalData) parts.push(JSON.stringify(input.clinicalData));
      transcriptText = parts.join('\n') || JSON.stringify(input);
      fallbackData = parts.length > 1 ? transcriptText : (input.clinicalData || input.transcript || input);
    } else {
      transcriptText = JSON.stringify(input);
    }
    if (input.tokenlabApiKey !== undefined) tokenlabApiKey = input.tokenlabApiKey;
    if (input.tokenlabApiBase) tokenlabApiBase = input.tokenlabApiBase;
    if (input.tokenlabModel) tokenlabModel = input.tokenlabModel;
    if (input.apiKey || input.googleApiKey) geminiKey = input.apiKey || input.googleApiKey;
    if (input.model || input.geminiModel) geminiModel = input.model || input.geminiModel;
  } else {
    transcriptText = String(input || '');
  }

  // 1. Primary: Use AMD TokenLab Qwen3.8-27B (the chat engine)
  if (tokenlabApiKey) {
    try {
      const qwenTriage = await classifyWithTokenLab(transcriptText, tokenlabApiKey, tokenlabApiBase, tokenlabModel);
      if (qwenTriage && qwenTriage.severity) {
        return qwenTriage;
      }
    } catch (_tlErr) {}
  }

  // 2. Secondary: Google Gemini (if configured)
  if (geminiKey) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${geminiKey}`;
    const payload = {
      contents: [
        {
          parts: [
            { text: TRIAGE_PROMPT },
            { text: `CONSULTATION DATA:\n${transcriptText}` },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
      },
    };

    try {
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }, 15000);

      if (response.ok) {
        const data = await response.json();
        const raw = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        const parsed = parseTriageJson(raw);

        const validSeverity = Object.values(SEVERITY_LEVELS).includes(parsed.severity)
          ? parsed.severity
          : SEVERITY_LEVELS.MEDIUM;

        return {
          severity: validSeverity,
          rationale: parsed.rationale || 'Clinical review completed',
          recommendedUrgencyHours: parsed.recommendedUrgencyHours || (validSeverity === 'Critical' ? 1 : validSeverity === 'High' ? 4 : 24),
        };
      }
    } catch (_geminiErr) {}
  }

  // 3. Fallback: Fast deterministic heuristic triage
  return heuristicTriage(fallbackData);
}

module.exports = {
  classifyConsultationSeverity,
  heuristicTriage,
  SEVERITY_LEVELS,
};
