/**
 * Module 2: Clinical AI Scribe & Extraction
 * File: severityTriage.js
 * 
 * 4-Level Medical Severity Triaging Engine
 * Categorizes cases into: Low, Medium, High, Critical
 */

const { fetchWithTimeout, fetchWithRetry } = require('./speechToText');
const { parseVitals } = require('./entityExtractor');

const UNASSESSED_RATIONALE = 'Not assessed automatically. The doctor must set the urgency.';
const unassessed = () => ({ severity: SEVERITY_LEVELS.UNASSESSED, rationale: UNASSESSED_RATIONALE, recommendedUrgencyHours: null, source: 'rule-based', needsReview: true });

const SEVERITY_LEVELS = {
  UNASSESSED: 'Unassessed', // Automatic assessment not possible; the doctor must set the urgency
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
0. Base the answer ONLY on what the transcript states. If it does not give enough information to judge, return "Unassessed". Never assume or invent vitals.
1. Err on the side of caution. Only classify as 'High' or 'Critical' if clear indicators exist.
2. Return ONLY a single JSON object in this format:
{"severity": "Unassessed" | "Low" | "Medium" | "High" | "Critical", "rationale": "One sentence clinical reasoning", "recommendedUrgencyHours": number}
`;

function parseTriageJson(text) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { severity: SEVERITY_LEVELS.UNASSESSED, rationale: UNASSESSED_RATIONALE, recommendedUrgencyHours: null };
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (_e) {
    return { severity: SEVERITY_LEVELS.UNASSESSED, rationale: UNASSESSED_RATIONALE, recommendedUrgencyHours: null };
  }
}

const NEGATION = /\b(no|not|never|denies|denied|without|nor|neither|negative for)\b/i;

function mentioned(text, re) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  const g = new RegExp(re.source, flags);
  let m;
  while ((m = g.exec(text))) {
    const sentStart = Math.max(text.lastIndexOf('.', m.index), text.lastIndexOf('\n', m.index), text.lastIndexOf(';', m.index));
    const clause = text.slice(sentStart + 1, m.index);
    if (!NEGATION.test(clause.split(/\bbut\b|\bhowever\b/i).pop())) return true;
  }
  return false;
}

/**
 * Rule-based triage. Only escalates on stated danger signs. It never reports a
 * reassuring result: when nothing alarming is stated it returns 'Unassessed'
 * so the doctor must set the urgency.
 */
function heuristicTriage(data) {
  const text = typeof data === 'string' ? data : JSON.stringify(data || '');
  const reasons = [];
  let level = null;
  const raise = (lvl, why) => {
    reasons.push(why);
    const rank = { High: 1, Critical: 2 };
    if (!level || rank[lvl] > rank[level]) level = lvl;
  };

  if (mentioned(text, /chest pain|chest tightness|crushing chest/i)) raise('Critical', 'chest pain');
  if (mentioned(text, /unresponsive|unconscious\w*|passed out|loss of consciousness|not responding/i)) raise('Critical', 'unconsciousness');
  if (mentioned(text, /seizures?|convulsions?|fitting/i)) raise('Critical', 'seizure');
  if (mentioned(text, /stroke|facial drooping|face drooping|slurred speech|sudden weakness/i)) raise('Critical', 'stroke signs');
  if (mentioned(text, /severe (?:bleeding|hemorrhage|haemorrhage)|heavy bleeding|cardiac arrest|cyanosis|anaphylaxis|blue lips/i)) raise('Critical', 'life-threatening emergency sign');
  if (mentioned(text, /shortness of breath|breathlessness|difficulty breathing|trouble breathing|cannot breathe|can'?t breathe|gasping/i)) raise('High', 'breathlessness');
  if (mentioned(text, /bleeding|hemorrhage|haemorrhage|vomiting blood|blood in (?:stool|urine)|coughing (?:up )?blood/i)) raise('High', 'bleeding');
  if (mentioned(text, /disorientation|confusion|confused|severe wheezing|asthma attack|dengue|platelet/i)) raise('High', 'acute severe symptom');

  const v = parseVitals(text);
  if (v.bloodPressure) {
    const [sys, dia] = v.bloodPressure.replace(/\s*mmHg/i, '').split('/').map(Number);
    if (sys > 180 || dia > 120) raise('Critical', `blood pressure ${v.bloodPressure}`);
  }
  if (v.spo2) {
    const n = parseInt(v.spo2, 10);
    if (n < 90) raise('Critical', `SpO2 ${v.spo2}`);
    else if (n < 92) raise('High', `SpO2 ${v.spo2}`);
  }
  if (v.temperature) {
    const n = parseFloat(v.temperature);
    const isF = /(?:f|fahrenheit)$/i.test(v.temperature.trim());
    if ((isF && n >= 103) || (!isF && n >= 39.4)) raise('High', `temperature ${v.temperature}`);
  }

  if (level) {
    return {
      severity: level,
      rationale: `Danger sign stated in the consultation (${[...new Set(reasons)].join(', ')}). Needs prompt clinical review; the doctor must confirm.`,
      recommendedUrgencyHours: level === 'Critical' ? 1 : 4,
      source: 'rule-based',
      needsReview: true,
    };
  }
  return unassessed();
}

async function classifyWithTokenLab(text, tokenlabApiKey, tokenlabApiBase = 'https://api.tokenlab.amd.com/v1', model = 'Qwen3.8-27B') {
  if (!tokenlabApiKey) return null;
  const endpoint = `${tokenlabApiBase.replace(/\/$/, '')}/chat/completions`;

  try {
    const res = await fetchWithRetry(endpoint, {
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
        max_tokens: 200,
        temperature: 0.1,
        reasoning_effort: 'none',
      }),
    }, 30000);

    if (!res.ok) return null;
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '';
    const parsed = parseTriageJson(raw);
    const validSeverity = Object.values(SEVERITY_LEVELS).includes(parsed.severity)
      ? parsed.severity
      : SEVERITY_LEVELS.UNASSESSED;

    return {
      severity: validSeverity,
      rationale: parsed.rationale || UNASSESSED_RATIONALE,
      recommendedUrgencyHours: parsed.recommendedUrgencyHours || (validSeverity === 'Critical' ? 1 : validSeverity === 'High' ? 4 : null),
      source: 'llm',
      needsReview: true,
    };
  } catch (e) {
    console.warn('[Triage] TokenLab classification failed, falling back:', e.message);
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
          : SEVERITY_LEVELS.UNASSESSED;

        return {
          severity: validSeverity,
          rationale: parsed.rationale || UNASSESSED_RATIONALE,
          recommendedUrgencyHours: parsed.recommendedUrgencyHours || (validSeverity === 'Critical' ? 1 : validSeverity === 'High' ? 4 : null),
          source: 'llm',
          needsReview: true,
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
  UNASSESSED_RATIONALE,
};
