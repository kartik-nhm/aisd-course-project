/**
 * Module 2: Clinical AI Scribe & Extraction
 * File: entityExtractor.js
 * 
 * Google Gemini API integration configured with strict JSON schema to extract
 * clinical entities from doctor-patient conversation transcripts, with a
 * rule-based heuristic clinical fallback for zero-API-key offline execution.
 */

const { fetchWithTimeout, fetchWithRetry } = require('./speechToText');

const CLINICAL_PROMPT = `
You are an expert clinical AI medical scribe. Analyze the following doctor-patient consultation transcript with precision.
Extract ONLY explicit medical findings discussed in the dialogue.

Return ONLY a valid, single-line JSON object adhering to this EXACT schema:
{
  "symptoms": ["string"],
  "diagnosis": ["string"],
  "prescription": [
    {
      "medicine": "string",
      "dosage": "string",
      "frequency": "string",
      "duration": "string",
      "instructions": "string"
    }
  ],
  "vitals": {
    "bloodPressure": "string",
    "pulse": "string",
    "temperature": "string",
    "spo2": "string",
    "respiratoryRate": "string"
  },
  "lifestyle_advice": ["string"],
  "tests_recommended": ["string"],
  "follow_up_plan": ["string"]
}

Rules:
1. Do not invent or hallucinate facts not mentioned in the transcript.
2. If any field or category was not discussed, provide an empty array [] or empty string "".
3. Copy medicine names, doses, frequencies and durations exactly as spoken. Never fill in a typical dose, frequency, duration, diagnosis or vital sign.
4. Return raw JSON only, with no Markdown ticks (\`\`\`json) and no conversational preamble.
`;

function extractJson(rawText) {
  const text = String(rawText || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('Gemini output does not contain a valid JSON object');
  }
  return text.slice(start, end + 1);
}

function normalizeClinicalData(raw) {
  const safeArray = (arr) => (Array.isArray(arr) ? arr.map((item) => (typeof item === 'object' ? item : String(item).trim())) : []);
  const safeString = (val) => String(val || '').trim();

  return {
    symptoms: safeArray(raw?.symptoms),
    diagnosis: safeArray(raw?.diagnosis),
    prescription: Array.isArray(raw?.prescription)
      ? raw.prescription.map((rx) => {
          if (typeof rx === 'string') return { medicine: rx, dosage: '', frequency: '', duration: '', instructions: '' };
          return {
            medicine: safeString(rx?.medicine || rx?.drug),
            dosage: safeString(rx?.dosage),
            frequency: safeString(rx?.frequency),
            duration: safeString(rx?.duration),
            instructions: safeString(rx?.instructions),
          };
        })
      : [],
    vitals: {
      bloodPressure: safeString(raw?.vitals?.bloodPressure || raw?.vitals?.bp),
      pulse: safeString(raw?.vitals?.pulse),
      temperature: safeString(raw?.vitals?.temperature || raw?.vitals?.temp),
      spo2: safeString(raw?.vitals?.spo2),
      respiratoryRate: safeString(raw?.vitals?.respiratoryRate || raw?.vitals?.rr),
    },
    lifestyle_advice: safeArray(raw?.lifestyle_advice),
    tests_recommended: safeArray(raw?.tests_recommended),
    follow_up_plan: safeArray(raw?.follow_up_plan),
  };
}

/* ------------------------------------------------------------------ *
 * Rule-based extraction. Contract: output ONLY what the transcript
 * states. Anything not stated stays empty. Never add defaults.
 * ------------------------------------------------------------------ */

const NEGATORS = /\b(no|not|never|denies|denied|without|nor|neither|none|negative for|absence of|free of)\b/i;
const CLAUSE_BREAK = /\b(but|however|although|except|also has|also have|and has|and have)\b|[.;?!]/i;

function splitSentences(text) {
  return String(text || '')
    .split(/(?<=[.?!])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Split into speaker turns. Unlabelled text becomes one turn with role null. */
function splitTurns(text) {
  const src = String(text || '');
  const re = /(?:^|\s)(Doctor|Dr\.?|Physician|Patient|Pt)\s*:\s*/gi;
  const marks = [];
  let m;
  while ((m = re.exec(src))) {
    marks.push({ role: /^(patient|pt)$/i.test(m[1]) ? 'patient' : 'doctor', start: m.index, bodyStart: m.index + m[0].length });
  }
  if (!marks.length) return [{ role: null, text: src }];
  return marks.map((mk, i) => ({
    role: mk.role,
    text: src.slice(mk.bodyStart, i + 1 < marks.length ? marks[i + 1].start : src.length).trim(),
  }));
}

function isNegatedAt(sentence, index) {
  const before = sentence.slice(0, index);
  // only look at the current clause
  const parts = before.split(CLAUSE_BREAK);
  const clause = parts[parts.length - 1] || '';
  return NEGATORS.test(clause);
}

const SYMPTOM_LEXICON = [
  'high fever', 'fever', 'dry cough', 'productive cough', 'cough', 'body aches', 'body ache', 'headache',
  'sore throat', 'scratchy throat', 'fatigue', 'chills', 'runny nose', 'nasal congestion',
  'chest congestion', 'chest tightness', 'chest pain', 'shortness of breath', 'breathlessness',
  'difficulty breathing', 'wheezing', 'nausea', 'vomiting', 'diarrhea', 'diarrhoea', 'constipation',
  'joint pain', 'muscle pain', 'back pain', 'abdominal pain', 'stomach pain', 'epigastric pain',
  'stomach ache', 'acid reflux', 'heartburn', 'skin rash', 'rash', 'itching', 'swelling',
  'retro-orbital pain', 'eye pain', 'ear pain', 'toothache', 'weakness', 'loss of appetite',
  'dizziness', 'palpitations', 'seizure', 'seizures', 'fainting', 'unconsciousness', 'bleeding',
  'burning urination', 'frequent urination', 'sneezing', 'limping', 'stiffness',
];
const BODY_PARTS = 'knee|knees|ankle|wrist|elbow|shoulder|neck|back|hip|leg|arm|foot|hand|finger|toe|chest|stomach|abdomen|belly|head|throat|ear|eye|tooth|jaw|calf|thigh|heel|spine';

function titleCase(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function extractSymptoms(turns) {
  const found = [];
  const add = (name) => {
    const n = titleCase(name.toLowerCase().trim());
    if (!found.some((f) => f.toLowerCase() === n.toLowerCase())) found.push(n);
  };
  const source = turns.some((t) => t.role === 'patient') ? turns.filter((t) => t.role === 'patient') : turns;
  for (const turn of source) {
    for (const sentence of splitSentences(turn.text)) {
      for (const sym of SYMPTOM_LEXICON) {
        const re = new RegExp(`\\b${sym.replace(/-/g, '[- ]')}\\b`, 'ig');
        let m;
        while ((m = re.exec(sentence))) {
          if (!isNegatedAt(sentence, m.index)) add(sym);
        }
      }
      const re1 = new RegExp(`\\b(?:my\\s+)?(${BODY_PARTS})\\s+(?:is\\s+|are\\s+)?(?:hurts?|hurting|aching|aches|ache|paining|painful|swollen)\\b`, 'ig');
      const re2 = new RegExp(`\\b(?:pain|ache|swelling)\\s+(?:in|on|at)\\s+(?:my\\s+|the\\s+)?(${BODY_PARTS})\\b`, 'ig');
      const re3 = new RegExp(`\\b(${BODY_PARTS})\\s+pain\\b`, 'ig');
      for (const [re, fmt] of [[re1, (b) => `${b} pain`], [re2, (b) => `${b} pain`], [re3, (b) => `${b} pain`]]) {
        let m;
        while ((m = re.exec(sentence))) {
          if (!isNegatedAt(sentence, m.index)) add(fmt(m[1]));
        }
      }
    }
  }
  // drop generic entries superseded by a more specific one (e.g. "Fever" next to "High Fever")
  return found.filter((f) => !found.some((o) => o !== f && o.toLowerCase().endsWith(f.toLowerCase()) && o.length > f.length));
}

function parseVitals(text) {
  const src = String(text || '');
  const vitals = { bloodPressure: '', pulse: '', temperature: '', spo2: '', respiratoryRate: '' };

  const bp = src.match(/\b(\d{2,3})\s*\/\s*(\d{2,3})\b(?:\s*mm\s?Hg)?/i);
  if (bp) {
    const sys = Number(bp[1]);
    const dia = Number(bp[2]);
    if (sys >= 60 && sys <= 300 && dia >= 30 && dia <= 200 && sys > dia) vitals.bloodPressure = `${sys}/${dia}${/mm\s?hg/i.test(bp[0]) ? ' mmHg' : ''}`;
  }

  const pulse =
    src.match(/\b(?:pulse(?:\s+rate)?|heart\s*rate|hr)\b\D{0,20}?(\d{2,3})\b/i) ||
    src.match(/\b(\d{2,3})\s*(?:bpm|beats\s+per\s+minute)\b/i);
  if (pulse && Number(pulse[1]) >= 20 && Number(pulse[1]) <= 300) vitals.pulse = `${pulse[1]} bpm`;

  const tempUnit = src.match(/\b(\d{2,3}(?:\.\d)?)\s*(?:°|º|degrees?\s*)?\s*(F|C|fahrenheit|celsius)\b/i);
  const tempWord = src.match(/\btemp(?:erature)?\b\D{0,20}?(\d{2,3}(?:\.\d)?)\b(?!\s*\/)/i);
  if (tempUnit) {
    const unit = /^f/i.test(tempUnit[2]) ? 'F' : 'C';
    const v = Number(tempUnit[1]);
    if ((unit === 'F' && v >= 90 && v <= 110) || (unit === 'C' && v >= 32 && v <= 44)) vitals.temperature = tempUnit[0].trim();
  } else if (tempWord) {
    const v = Number(tempWord[1]);
    if (v >= 95 && v <= 110) vitals.temperature = `${tempWord[1]}°F`;
    else if (v >= 34 && v <= 43) vitals.temperature = `${tempWord[1]}°C`;
  }

  const spo2 = src.match(/\b(?:spo\s?2|sp\s?o2|oxygen(?:\s+saturation)?|o2\s*sat\w*|saturation)\b\D{0,20}?(\d{2,3})\s*%?/i);
  if (spo2 && Number(spo2[1]) >= 50 && Number(spo2[1]) <= 100) vitals.spo2 = `${spo2[1]}%`;

  const rr = src.match(/\b(?:respiratory\s+rate|resp(?:iration)?\s+rate|breathing\s+rate|rr)\b\D{0,20}?(\d{1,2})\b/i);
  if (rr && Number(rr[1]) >= 4 && Number(rr[1]) <= 60) vitals.respiratoryRate = `${rr[1]}/min`;

  return vitals;
}

const CONDITION_TAIL = /(sprain|strain|fracture|infection|fever|flu|influenza|cold|asthma|bronchitis|pneumonia|gastritis|migraine|hypertension|diabetes|allergy|dermatitis|eczema|arthritis|tendonitis|tendinitis|\w+itis|\w+osis|\w+emia|dengue|malaria|typhoid|covid|anaemia|anemia|reflux|gerd|uti|injury|tear|dislocation|spasm|rhinitis|sinusitis|tonsillitis|pharyngitis|gastroenteritis)$/i;

function cleanDx(raw) {
  let d = String(raw || '').split(/\b(?:so|and you|and we|but|because|take|you should|we will|let'?s|i will|i'?ll)\b/i)[0];
  d = d.replace(/^(?:a|an|the|some)\s+/i, '').replace(/[,:;\-\s]+$/g, '').trim();
  return d;
}

function extractDiagnosis(turns) {
  const out = [];
  const source = turns.some((t) => t.role === 'doctor') ? turns.filter((t) => t.role === 'doctor') : turns;
  const add = (d) => {
    if (d && d.length > 2 && d.length < 80 && !out.some((o) => o.toLowerCase() === d.toLowerCase())) out.push(titleCase(d));
  };
  for (const turn of source) {
    for (const sentence of splitSentences(turn.text)) {
      const explicit = sentence.match(/\b(?:diagnos(?:is|ed)(?:\s+with|\s+is|\s+of)?|assessment|impression)\s*[:\-]?\s*(?:is\s+)?([^.\n]+)/i);
      if (explicit) {
        const d = cleanDx(explicit[1]);
        if (d && !NEGATORS.test(d.split(/\s+/)[0] || '')) add(d);
        continue;
      }
      const cue = sentence.match(/\b(?:this is|it is|it'?s|you have|you've got|you might have|you may have|looks like|seems like|suggests)\s+(?:a\s+|an\s+|the\s+|some\s+)?([^.\n]+)/i);
      if (cue && !isNegatedAt(sentence, cue.index)) {
        const d = cleanDx(cue[1]);
        if (CONDITION_TAIL.test(d)) add(d);
      }
    }
  }
  return out;
}

const DRUG_NAMES = [
  'amoxicillin', 'amoxil', 'augmentin', 'amoxiclav', 'azithromycin', 'zithromax', 'paracetamol', 'acetaminophen',
  'dolo', 'calpol', 'ibuprofen', 'brufen', 'combiflam', 'aspirin', 'ecosprin', 'bactrim', 'cotrimoxazole',
  'cetirizine', 'levocetirizine', 'montelukast', 'pantoprazole', 'omeprazole', 'ciprofloxacin', 'cefixime',
  'cephalexin', 'doxycycline', 'metformin', 'amlodipine', 'atenolol', 'losartan', 'atorvastatin', 'diclofenac',
  'naproxen', 'aceclofenac', 'ranitidine', 'domperidone', 'ondansetron', 'salbutamol', 'prednisolone',
  'loratadine', 'fexofenadine', 'metronidazole', 'levofloxacin', 'cefuroxime', 'ors', 'electral', 'benadryl',
  'grilinctus', 'saline',
];
const DRUG_RE = new RegExp(`\\b(${DRUG_NAMES.join('|')})\\b`, 'ig');
const DOSE = '(\\d+(?:\\.\\d+)?\\s*(?:mg|mcg|µg|g|ml|iu|units?|puffs?|drops?|tablets?|tabs?|capsules?|sachets?))\\b';
const GENERIC_DOSED_RE = new RegExp(`\\b([A-Za-z][A-Za-z\\-]{3,})\\s+${DOSE}`, 'ig');
const NOT_DRUGS = new Set(['take', 'give', 'about', 'every', 'around', 'since', 'weighs', 'weight', 'dose', 'only', 'daily', 'times', 'after', 'before', 'with', 'for', 'tablet', 'tablets', 'capsule', 'capsules', 'than', 'over', 'under', 'nearly', 'almost', 'approximately']);
const RX_CUE = /\b(prescrib\w*|take|start|starting|give|giving|have|use|apply|continue|tab|tablet|tablets|cap|capsule|syrup|inj|injection|advise\w*|recommend\w*|add|rx|medicine|medication)\b/i;
const PAST_USE = /\b(i|i've|i have|i had|already)\s+(?:been\s+)?(?:took|taken|taking|tried|using|used|had)\b|\ballergic\b|\ballergy\b/i;

function parseFrequency(win) {
  let m = win.match(/\b(SOS|OD|BD|BID|TDS|TID|QID|QDS|HS|PRN|STAT)\b/i);
  if (m) return m[1].toUpperCase();
  m = win.match(/\b(once|twice|thrice)\s+(?:a\s+|per\s+)?(?:day|daily)\b/i);
  if (m) return m[0].toLowerCase();
  m = win.match(/\b(\d+|one|two|three|four)\s+times\s+(?:a|per)\s+day\b/i);
  if (m) return m[0].toLowerCase();
  m = win.match(/\bevery\s+\d+(?:\s*-\s*\d+)?\s*hours?\b/i);
  if (m) return m[0].toLowerCase();
  m = win.match(/\b(?:as needed|when needed|if needed|if required|when required)\b/i);
  if (m) return m[0].toLowerCase();
  m = win.match(/\b(?:daily|every day|every morning|every night)\b/i);
  if (m) return m[0].toLowerCase();
  return '';
}

function parseDuration(win) {
  let m = win.match(/\b(?:for|x)\s+(?:the\s+next\s+)?(\d+(?:\s*-\s*\d+)?|one|two|three|four|five|six|seven|ten|fourteen)\s*(days?|weeks?|months?)\b/i);
  return m ? `${m[1].replace(/\s+/g, '')} ${m[2].toLowerCase()}`.replace(/^(\d)(?=\D)/, '$1') : '';
}

function parseInstructions(win) {
  const parts = [];
  const re = /\b(after (?:meals?|food|breakfast|lunch|dinner)|before (?:meals?|food|breakfast|sleep)|with (?:meals?|food|water|milk)|on an empty stomach|empty stomach|at (?:night|bedtime)|bedtime)\b/ig;
  let m;
  while ((m = re.exec(win))) if (!parts.includes(m[1].toLowerCase())) parts.push(m[1].toLowerCase());
  return parts.join(', ');
}

function extractPrescription(turns) {
  const source = turns.some((t) => t.role === 'doctor') ? turns.filter((t) => t.role === 'doctor') : turns;
  const meds = [];
  const sentences = [];
  for (const turn of source) sentences.push(...splitSentences(turn.text));

  for (const sentence of sentences) {
    if (PAST_USE.test(sentence) || /\b(?:do not|don'?t|avoid|stop)\b/i.test(sentence)) continue;
    if (!RX_CUE.test(sentence)) continue;

    const mentions = [];
    let m;
    DRUG_RE.lastIndex = 0;
    while ((m = DRUG_RE.exec(sentence))) mentions.push({ name: m[1], start: m.index, end: m.index + m[0].length });
    GENERIC_DOSED_RE.lastIndex = 0;
    while ((m = GENERIC_DOSED_RE.exec(sentence))) {
      const nm = m[1];
      if (NOT_DRUGS.has(nm.toLowerCase())) continue;
      if (mentions.some((x) => x.start <= m.index && m.index < x.end)) continue;
      if (mentions.some((x) => x.name.toLowerCase() === nm.toLowerCase())) continue;
      mentions.push({ name: nm, start: m.index, end: m.index + nm.length });
    }
    mentions.sort((a, b) => a.start - b.start);

    mentions.forEach((men, i) => {
      const nextStart = i + 1 < mentions.length ? mentions[i + 1].start : sentence.length;
      const after = sentence.slice(men.end, nextStart);
      const beforeWin = sentence.slice(Math.max(0, men.start - 14), men.start);
      const doseRe = new RegExp(DOSE, 'i');
      const doseAfter = after.match(new RegExp(`^\\s*[,(\\-]?\\s*${DOSE}`, 'i')) || after.match(doseRe);
      const doseBefore = beforeWin.match(new RegExp(`${DOSE}\\s*(?:of\\s*)?$`, 'i'));
      const dosage = doseAfter ? doseAfter[1].replace(/\s+/g, '') : doseBefore ? doseBefore[1].replace(/\s+/g, '') : '';
      const key = men.name.toLowerCase();
      const entry = {
        medicine: titleCase(men.name),
        dosage,
        frequency: parseFrequency(after),
        duration: parseDuration(after),
        instructions: parseInstructions(after),
      };
      const existing = meds.find((x) => x.medicine.toLowerCase() === key);
      if (existing) {
        for (const f of ['dosage', 'frequency', 'duration', 'instructions']) if (!existing[f] && entry[f]) existing[f] = entry[f];
      } else {
        meds.push(entry);
      }
    });
  }
  return meds;
}

function extractAdviceTestsFollowUp(turns, prescription) {
  const source = turns.some((t) => t.role === 'doctor') ? turns.filter((t) => t.role === 'doctor') : turns;
  const advice = [];
  const tests = [];
  const followUp = [];
  const pushUnique = (arr, v) => {
    const t = v.replace(/[.\s]+$/g, '').trim();
    if (t && !arr.some((x) => x.toLowerCase() === t.toLowerCase())) arr.push(t);
  };
  const medNames = prescription.map((p) => p.medicine.toLowerCase());
  for (const turn of source) {
    for (const sentence of splitSentences(turn.text)) {
      if (sentence.endsWith('?')) continue;
      const hasMed = medNames.some((n) => sentence.toLowerCase().includes(n));
      if (/\b(follow[\s-]?up|come back|see me|visit again|review (?:in|after|on)|check back|revisit|return (?:in|after|if)|call (?:me|us) (?:if|back))\b/i.test(sentence)) {
        pushUnique(followUp, sentence);
        continue;
      }
      if (/\b(blood test|x-?ray|cbc|mri|ct scan|ultrasound|ecg|ekg|urine (?:test|culture|routine)|culture|scan|lipid profile|hba1c|sugar test|test(?:s)?)\b/i.test(sentence) && /\b(get|do|need|advise|recommend|order|should|let'?s|will|have|undergo|please)\b/i.test(sentence)) {
        pushUnique(tests, sentence);
        continue;
      }
      if (!hasMed && /\b(rest|drink|fluids?|hydrat\w*|avoid|exercise|diet|elevate|elevation|ice|cold compress|hot compress|compress|steam|gargle|sleep|walking|physiotherapy|physio|salt|sugar|quit|smok\w*|alcohol|stretch\w*|weight|bed rest)\b/i.test(sentence)) {
        pushUnique(advice, sentence);
      }
    }
  }
  return { advice, tests, followUp };
}

/**
 * Rule-based clinical entity parser (used when no language model is available).
 * Output contains ONLY what the transcript states. Empty means "not stated".
 */
function heuristicClinicalExtraction(transcript) {
  const text = String(transcript || '');
  const turns = splitTurns(text);
  const prescription = extractPrescription(turns);
  const { advice, tests, followUp } = extractAdviceTestsFollowUp(turns, prescription);

  const result = normalizeClinicalData({
    symptoms: extractSymptoms(turns),
    diagnosis: extractDiagnosis(turns),
    prescription,
    vitals: parseVitals(text),
    lifestyle_advice: advice,
    tests_recommended: tests,
    follow_up_plan: followUp,
  });
  return tagSource(result, 'rule-based');
}

function tagSource(data, source) {
  return Object.assign(data, { extractionSource: source, needsReview: true });
}

/**
 * Extracts structured clinical entities using AMD TokenLab Qwen3.8-27B (same LLM key as Chatbot)
 */
async function extractWithTokenLab(transcript, tokenlabApiKey, tokenlabApiBase = 'https://api.tokenlab.amd.com/v1', model = 'Qwen3.8-27B') {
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
          { role: 'system', content: CLINICAL_PROMPT },
          { role: 'user', content: `TRANSCRIPT:\n${transcript}` },
        ],
        max_tokens: 700,
        temperature: 0.1,
        reasoning_effort: 'none',
      }),
    }, 60000); // the scribe is not latency-sensitive; the model streams ~17 tok/s

    if (!res.ok) {
      console.warn(`[ClinicalScribe] TokenLab HTTP ${res.status}. Falling back.`);
      return null;
    }

    const json = await res.json();
    const content = (json?.choices?.[0]?.message?.content || '').trim();
    if (!content) {
      console.warn(`[ClinicalScribe] TokenLab returned empty content (finish_reason=${json?.choices?.[0]?.finish_reason}). Falling back.`);
      return null;
    }

    const cleanedJson = extractJson(content);
    const parsed = JSON.parse(cleanedJson);
    console.log(`[ClinicalScribe] Successfully extracted clinical entities via TokenLab ${model}`);
    return tagSource(normalizeClinicalData(parsed), 'llm');
  } catch (err) {
    console.warn('[ClinicalScribe] TokenLab extraction error:', err.message);
    return null;
  }
}

/**
 * Extracts structured clinical entities.
 * Priority:
 * 1. AMD TokenLab Qwen3.8-27B (using TOKENLAB_API_KEY from env or options)
 * 2. Google Gemini GenAI (if GOOGLE_API_KEY configured)
 * 3. Rule-based heuristic clinical parser (100% offline fallback)
 */
async function extractClinicalEntities(firstArg, secondArg, thirdArg) {
  let transcript = '';
  let apiKey = null;
  let model = 'gemini-2.5-flash';
  let tokenlabApiKey = process.env.TOKENLAB_API_KEY || '';
  let tokenlabApiBase = process.env.TOKENLAB_API_BASE || 'https://api.tokenlab.amd.com/v1';
  let tokenlabModel = process.env.TOKENLAB_MODEL || 'Qwen3.8-27B';

  if (typeof firstArg === 'object' && firstArg !== null) {
    transcript = firstArg.transcript || '';
    apiKey = firstArg.apiKey || firstArg.googleApiKey;
    model = firstArg.model || firstArg.geminiModel || model;
    if (firstArg.tokenlabApiKey !== undefined) tokenlabApiKey = firstArg.tokenlabApiKey;
    if (firstArg.tokenlabApiBase) tokenlabApiBase = firstArg.tokenlabApiBase;
    if (firstArg.tokenlabModel) tokenlabModel = firstArg.tokenlabModel;
  } else {
    transcript = String(firstArg || '');
    apiKey = secondArg;
    if (thirdArg) model = thirdArg;
  }

  // 1. Primary: Use AMD TokenLab Qwen3.8-27B (the chat engine)
  if (tokenlabApiKey) {
    try {
      const qwenResult = await extractWithTokenLab(transcript, tokenlabApiKey, tokenlabApiBase, tokenlabModel);
      if (qwenResult) {
        return qwenResult;
      }
    } catch (_tlErr) {}
  }

  // 2. Secondary: Google Gemini (if GOOGLE_API_KEY is configured)
  if (apiKey) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const payload = {
      contents: [
        {
          parts: [
            { text: CLINICAL_PROMPT },
            { text: `TRANSCRIPT:\n${transcript}` },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        topP: 0.8,
      },
    };

    try {
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }, 15000);

      if (response.ok) {
        const json = await response.json();
        const rawCandidate = json.candidates?.[0]?.content?.parts?.[0]?.text;
        const cleanedJson = extractJson(rawCandidate);
        const parsed = JSON.parse(cleanedJson);
        return tagSource(normalizeClinicalData(parsed), 'llm');
      }
    } catch (_geminiErr) {}
  }

  // 3. Fallback: Fast deterministic heuristic clinical parser
  return heuristicClinicalExtraction(transcript);
}

module.exports = {
  extractClinicalEntities,
  normalizeClinicalData,
  heuristicClinicalExtraction,
  parseVitals,
  CLINICAL_PROMPT,
};
