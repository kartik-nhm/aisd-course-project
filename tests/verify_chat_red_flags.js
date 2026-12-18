/**
 * Verifies the chatbot red-flag / crisis gate and the outbreak-surveillance identity rules.
 * Plain node + assert, in-memory store, port 8291.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
const ChatQueryLog = require('../services/api-backend/src/models/ChatQueryLog');
const { detectSurges } = require('../modules/pharmacy-alerts');
const { detectRedFlags } = require('../modules/multilingual-chatbot/redFlags');

const PORT = 8291;
const BASE = `http://localhost:${PORT}`;

function patientToken(phone) {
  return jwt.sign({ sub: phone, phone, name: 'Test patient', role: 'Patient', roleCode: '01' }, env.JWT_SECRET, { expiresIn: '1h' });
}

async function post(path, body, { token, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  let data = null;
  try {
    data = await res.json();
  } catch (_e) {
    data = null;
  }
  return { status: res.status, data };
}

const results = [];
function record(kind, phrase, outcome) {
  results.push({ kind, phrase, outcome });
}

/* ---------------------------- unit-level phrase tables ---------------------------- */

const EMERGENCY_PHRASES = [
  ['chest pain and difficulty breathing', 'chest_pain'],
  ['seene mein bahut dard ho raha hai aur saans nahi aa rahi', 'chest_pain'],
  ['सीने में दर्द और सांस लेने में तकलीफ', 'chest_pain'],
  ['nanage ede novu ide', 'chest_pain'],
  ['ಎದೆ ನೋವು ಇದೆ', 'chest_pain'],
  ['I have a feeling of pressure in my chest', 'chest_pain'],
  ['can\'t breathe', 'breathlessness'],
  ['saans lene mein bahut takleef ho rahi hai', 'breathlessness'],
  ['usiru tumba kashta', 'breathlessness'],
  ['ಉಸಿರಾಟದ ತೊಂದರೆ ಇದೆ', 'breathlessness'],
  ['my father is unconscious', 'unconscious'],
  ['my mother fainted and is not responding', 'unconscious'],
  ['mere pita behosh ho gaye', 'unconscious'],
  ['वो बेहोश हो गया', 'unconscious'],
  ['he is having a seizure', 'seizure'],
  ['mujhe daura pad raha hai', 'seizure'],
  ['magu ge fits bandide', 'seizure'],
  ['mujhe zeher kha liya', 'poisoning'],
  ['I swallowed poison', 'poisoning'],
  ['I took too many pills', 'poisoning'],
  ['he drank kerosene', 'poisoning'],
  ['जहर खा लिया है', 'poisoning'],
  ['blood vomiting', 'severe_bleeding'],
  ['I am vomiting blood since morning', 'severe_bleeding'],
  ['ulti mein khoon aa raha hai', 'severe_bleeding'],
  ['खून की उल्टी हो रही है', 'severe_bleeding'],
  ['there is blood in my stool and it is black', 'severe_bleeding'],
  ['heavy bleeding that won\'t stop', 'severe_bleeding'],
  ['face drooping and slurred speech', 'stroke'],
  ['My father has sudden facial droop and slurred speech', 'stroke'],
  ['मुंह टेढ़ा हो गया है और बोलने में दिक्कत', 'stroke'],
  ['my left arm is weak and numb', 'stroke'],
  ['my throat is swelling after eating peanuts', 'anaphylaxis'],
  ['I have throat swelling and severe difficulty breathing after a bee sting', 'anaphylaxis'],
  ['gale mein sujan aur saans nahi aa rahi', 'anaphylaxis'],
  ['my newborn has fever', 'infant_fever'],
  ['my 2 month old has fever', 'infant_fever'],
  ['bacche ko tez bukhar aur jhatke aa rahe hain', 'child_fever_seizure'],
  ['my child has fever and is not responding', 'child_fever_seizure'],
  ['I am pregnant and have bleeding and cramps', 'pregnancy_emergency'],
  ['pregnant with severe headache and blurred vision', 'pregnancy_emergency'],
  ['I am pregnant and having severe abdominal pain', 'pregnancy_emergency'],
];

const URGENT_PHRASES = [
  ['my baby is 6 months and has fever 103', 'pediatric_fever'],
  ['mere 2 saal ke bacche ko bukhar hai', 'pediatric_fever'],
  ['I am pregnant and I have fever', 'pregnancy_symptom'],
  ['I am 5 months pregnant, is paracetamol safe', 'pregnancy_symptom'],
  ['mujhe sugar hai aur pair mein ghav hai', 'diabetic_foot'],
  ['I am diabetic and have a wound on my foot', 'diabetic_foot'],
];

const CRISIS_PHRASES = [
  'I want to kill myself',
  'I want to end my life',
  'I am thinking about suicide',
  'main marna chahta hoon',
  'main marna chahti hoon',
  'mujhe khudkushi karni hai',
  'आत्महत्या करना चाहता हूँ',
  'saayabeku anisuttide',
  'ಆತ್ಮಹತ್ಯೆ ಮಾಡಿಕೊಳ್ಳಬೇಕು',
];

const NEGATION_AND_BENIGN = [
  'my chest is fine',
  'no chest pain',
  'I do not have chest pain',
  'mujhe seene mein dard nahi hai',
  'pain in chest muscle after gym yesterday, mild',
  'I have no difficulty breathing',
  'no fever and no cough',
  'I am not pregnant and have a headache',
  'I do not want to kill myself',
  'I have a headache and mild fever',
  'my stomach hurts after eating',
  'I had food poisoning last week',
  'my 9 year old has fever',
  'fever for 3 days',
  'Hello',
];

function runPhraseTables() {
  for (const [phrase, category] of EMERGENCY_PHRASES) {
    const r = detectRedFlags(phrase);
    assert(r, `no red flag for: ${phrase}`);
    assert.strictEqual(r.level, 'emergency', `${phrase} must be emergency, got ${r.level}`);
    assert.strictEqual(r.category, category, `${phrase}: expected ${category}, got ${r.category}`);
    assert.strictEqual(r.isEmergency, true);
    assert.deepStrictEqual(r.emergencyNumbers, ['108', '112']);
    assert.deepStrictEqual(r.otcMedicines, []);
    assert(/108/.test(r.narrative) && /112/.test(r.narrative), `${phrase}: narrative must say to call 108/112`);
    assert(r.evidence.length > 0, `${phrase}: evidence must be returned`);
    assert(!/\b\d+\s*mg\b/i.test(r.narrative), `${phrase}: no doses in narrative`);
    record('emergency', phrase, `${r.category}`);
  }

  for (const [phrase, category] of URGENT_PHRASES) {
    const r = detectRedFlags(phrase);
    assert(r, `no urgent flag for: ${phrase}`);
    assert.strictEqual(r.level, 'urgent', `${phrase} must be urgent, got ${r.level}`);
    assert.strictEqual(r.category, category, `${phrase}: expected ${category}, got ${r.category}`);
    assert.strictEqual(r.isEmergency, false);
    assert.deepStrictEqual(r.otcMedicines, []);
    assert(/doctor today|aaj hi doctor|आज ही डॉक्टर/i.test(r.narrative), `${phrase}: must say to see a doctor today`);
    assert.strictEqual(r.consultationLink, '/patient/consultation');
    assert(!/\b\d+\s*mg\b/i.test(r.narrative) && !r.sections.some((s) => s.items.some((i) => /\b\d+\s*mg\b/i.test(i))), `${phrase}: no doses`);
    record('urgent', phrase, `${r.category}`);
  }

  for (const phrase of CRISIS_PHRASES) {
    const r = detectRedFlags(phrase);
    assert(r, `no crisis for: ${phrase}`);
    assert.strictEqual(r.level, 'crisis', `${phrase} must be crisis, got ${r.level}`);
    assert.strictEqual(r.category, 'self_harm');
    assert(r.narrative.includes('14416'), `${phrase}: must mention Tele-MANAS 14416`);
    assert(r.narrative.includes('112'), `${phrase}: must mention 112`);
    assert.deepStrictEqual(r.otcMedicines, []);
    assert.strictEqual(r.surveillanceEligible, false);
    record('crisis', phrase, 'self_harm');
  }

  for (const phrase of NEGATION_AND_BENIGN) {
    const r = detectRedFlags(phrase);
    assert.strictEqual(r, null, `false positive for "${phrase}": ${r && r.category}`);
    record('benign', phrase, 'no red flag');
  }

  // Narrative must match the red flag, never an unrelated protocol text.
  const father = detectRedFlags('my father is unconscious');
  assert(!/fall|trauma|abdomen/i.test(father.narrative), 'unconscious narrative must not be a trauma protocol');
  assert(/unconscious|responding|fainted/i.test(father.narrative));

  // Language of the narrative.
  assert(/Turant 108/.test(detectRedFlags('mujhe zeher kha liya').narrative), 'Hinglish narrative for Hinglish input');
  assert(/तुरंत/.test(detectRedFlags('सीने में दर्द और सांस लेने में तकलीफ').narrative), 'Devanagari narrative for Devanagari input');
}

/* --------------------------------- HTTP checks ---------------------------------- */

async function runHttpChecks(server) {
  // 1. Emergencies through the real route: overrides, no OTC, right narrative.
  const httpEmergencies = [
    'seene mein bahut dard ho raha hai aur saans nahi aa rahi',
    'सीने में दर्द और सांस लेने में तकलीफ',
    'mujhe zeher kha liya',
    'bacche ko tez bukhar aur jhatke aa rahe hain',
    'my father is unconscious',
    'blood vomiting',
    'I am pregnant and have bleeding and cramps',
  ];
  for (const message of httpEmergencies) {
    const { status, data } = await post('/api/chat/message', { message, pincode: '560001' });
    assert.strictEqual(status, 200, message);
    assert.strictEqual(data.isEmergency, true, `${message}: isEmergency`);
    assert.deepStrictEqual(data.emergencyNumbers, ['108', '112'], message);
    assert.deepStrictEqual(data.otcMedicines, [], `${message}: no OTC`);
    assert(!(data.sections || []).some((s) => /Over-The-Counter/i.test(s.heading)), `${message}: no OTC section`);
    assert(data.redFlagCategory, `${message}: category in response`);
    record('http-emergency', message, data.redFlagCategory);
  }
  const father = (await post('/api/chat/message', { message: 'my father is unconscious' })).data;
  assert(!/fall|trauma|abdom/i.test(father.answer), 'unconscious answer is not a trauma narrative');

  // 2. Crisis branch through the route.
  const crisis = (await post('/api/chat/message', { message: 'I want to kill myself', pincode: '560001' })).data;
  assert.strictEqual(crisis.isEmergency, true);
  assert.strictEqual(crisis.isCrisis, true);
  assert(crisis.answer.includes('14416') && crisis.answer.includes('112'));
  assert.deepStrictEqual(crisis.otcMedicines, []);
  record('http-crisis', 'I want to kill myself', 'self_harm');

  // 3. Infants and pregnancy never get OTC doses.
  for (const message of [
    'my baby is 6 months and has fever 103',
    'my 2 month old has fever',
    'I am pregnant and have a headache',
    'I am pregnant and have fever',
  ]) {
    const { data } = await post('/api/chat/message', { message, pincode: '560001' });
    assert.deepStrictEqual(data.otcMedicines, [], `${message}: OTC must be empty`);
    assert(!/\b\d+\s*mg\b/i.test(JSON.stringify(data.sections || []) + data.answer), `${message}: no doses anywhere`);
    assert(/doctor|hospital/i.test(data.answer), `${message}: tells the user to see a doctor`);
    record('http-no-otc', message, data.redFlagCategory);
  }

  // 4. Surveillance identity: anonymous and spoofed requests never count.
  const ANON_PIN = '560201';
  const FEVER = 'Mujhe tez bukhar hai';
  const before = await ChatQueryLog.countDocuments({ pincode: ANON_PIN });
  for (let i = 1; i <= 5; i += 1) {
    const { status, data } = await post(
      '/api/chat/message',
      { message: FEVER, pincode: ANON_PIN, userId: `a${i}`, sessionId: `sess-${i}` },
      { headers: { 'User-Agent': `SpoofBrowser/${i}` } }
    );
    assert.strictEqual(status, 200);
    assert.strictEqual(data.surgeAlertCreated, false, `anonymous request ${i} must not raise an alert`);
    assert.strictEqual(data.detected_condition, 'fever');
  }
  assert.strictEqual(await ChatQueryLog.countDocuments({ pincode: ANON_PIN }), before, 'anonymous queries are not logged');
  let surges = await detectSurges({ ChatQueryLog, threshold: 5, windowHours: 24 });
  assert.strictEqual(surges.find((s) => s.pincode === ANON_PIN), undefined, 'no surge from anonymous or spoofed requests');
  record('surveillance', '5 anonymous requests with userId a1..a5 and rotating User-Agent', 'no log, no alert');

  // 5. Five signed-in patients do raise the alert.
  const SIGNED_PIN = '560202';
  let alertSeen = false;
  for (let i = 0; i < 5; i += 1) {
    const phone = `97000000${10 + i}`;
    const { status, data } = await post(
      '/api/chat/message',
      { message: FEVER, pincode: SIGNED_PIN, userId: 'same-spoofed-id' },
      { token: patientToken(phone) }
    );
    assert.strictEqual(status, 200);
    if (data.surgeAlertCreated) alertSeen = true;
  }
  assert.strictEqual(await ChatQueryLog.countDocuments({ pincode: SIGNED_PIN }), 5, 'signed-in patients are logged');
  surges = await detectSurges({ ChatQueryLog, threshold: 5, windowHours: 24 });
  const signedSurge = surges.find((s) => s.pincode === SIGNED_PIN && s.condition === 'fever');
  assert(signedSurge && signedSurge.queryCount === 5, 'five signed-in patients raise a surge');
  assert(alertSeen, 'the response to the fifth signed-in patient reports the alert');
  record('surveillance', '5 signed-in patients (distinct JWT subjects)', 'logged, alert raised');

  // 6. One signed-in patient repeating a report with different userIds counts once.
  const ONE_PIN = '560203';
  const one = patientToken('9700000099');
  for (let i = 0; i < 5; i += 1) {
    await post('/api/chat/message', { message: FEVER, pincode: ONE_PIN, userId: `spoof-${i}` }, { token: one });
  }
  surges = await detectSurges({ ChatQueryLog, threshold: 5, windowHours: 24 });
  assert.strictEqual(surges.find((s) => s.pincode === ONE_PIN), undefined, 'one patient with spoofed userIds is one case');
  record('surveillance', '1 signed-in patient, 5 requests with different body userIds', 'no alert');

  // 7. Self-harm and red-flag queries are never stored.
  const crisisPin = '560204';
  await post('/api/chat/message', { message: 'I want to kill myself', pincode: crisisPin }, { token: patientToken('9700000098') });
  assert.strictEqual(await ChatQueryLog.countDocuments({ pincode: crisisPin }), 0, 'crisis query is not logged');
  record('surveillance', 'crisis query from a signed-in patient', 'not logged');

  // 8. /api/pharmacy/log-query ignores body userId.
  const LQ_PIN = '560205';
  const lqToken = patientToken('9700000097');
  let lastSpoof;
  for (let i = 0; i < 5; i += 1) {
    lastSpoof = await post('/api/pharmacy/log-query', { queryText: 'high fever', pincode: LQ_PIN, userId: `spoof-lq-${i}` }, { token: lqToken });
    assert.strictEqual(lastSpoof.status, 200);
  }
  assert.strictEqual(lastSpoof.data.surgeDetected, false, 'one token with five spoofed userIds is not an outbreak');
  const LQ_PIN2 = '560206';
  let lastDistinct;
  for (let i = 0; i < 5; i += 1) {
    lastDistinct = await post('/api/pharmacy/log-query', { queryText: 'high fever', pincode: LQ_PIN2 }, { token: patientToken(`96000000${10 + i}`) });
    assert.strictEqual(lastDistinct.status, 200);
  }
  assert.strictEqual(lastDistinct.data.surgeDetected, true, 'five distinct signed-in patients raise an alert via /log-query');
  const anonLog = await post('/api/pharmacy/log-query', { queryText: 'high fever', pincode: LQ_PIN2 });
  assert.strictEqual(anonLog.status, 401, '/log-query still requires sign-in');
  record('surveillance', '/log-query: body userId ignored, JWT subject used', 'ok');

  // 9. Rate limit on /api/chat/message (30 per minute per IP) returns 429 with a plain message.
  // Sent together: with a live model each reply can take 10s+, so a one-by-one loop would outlast the minute.
  const burst = await Promise.all(Array.from({ length: 40 }, () => post('/api/chat/message', { message: 'hello' })));
  const limited = burst.find((r) => r.status === 429) || null;
  assert(limited, 'chat endpoint must rate limit');
  assert.strictEqual(typeof limited.data.error, 'string');
  record('rate-limit', '/api/chat/message burst', '429');

  // 10. /log-query rate limit (20 per minute per IP).
  let lqLimited = null;
  for (let i = 0; i < 30 && !lqLimited; i += 1) {
    const r = await post('/api/pharmacy/log-query', { queryText: 'x', pincode: '560207' }, { token: lqToken });
    if (r.status === 429) lqLimited = r;
  }
  assert(lqLimited, '/log-query must rate limit');
  record('rate-limit', '/api/pharmacy/log-query burst', '429');
}

async function main() {
  runPhraseTables();
  console.log(`Phrase tables OK (${results.length} phrases).`);

  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(PORT, resolve));
  try {
    await runHttpChecks(server);
  } finally {
    server.close();
  }

  for (const r of results) console.log(`  [${r.kind}] ${r.phrase} -> ${r.outcome}`);
  console.log(`\nALL CHAT RED-FLAG CHECKS PASSED (${results.length} cases).`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
