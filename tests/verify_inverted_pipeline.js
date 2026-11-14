/**
 * Verification Test Suite for the Inverted Clinical Pipeline & Deduplicated Surveillance
 */

const assert = require('assert');
const http = require('http');
const { app } = require('../services/api-backend/src/app');
const { connectDB } = require('../services/api-backend/src/config/db');
const { isCommunicable, detectSurges } = require('../modules/pharmacy-alerts');
const ChatQueryLog = require('../services/api-backend/src/models/ChatQueryLog');

async function runInversionVerification() {
  console.log('================================================================');
  console.log('   INVERTED CLINICAL PIPELINE & SURVEILLANCE VERIFICATION SUITE ');
  console.log('================================================================\n');

  // Connect in-memory DB
  await connectDB('mongodb://127.0.0.1:27017/test_inverted_pipeline');

  const server = http.createServer(app);
  const TEST_PORT = 8998;
  await new Promise((resolve) => server.listen(TEST_PORT, resolve));

  async function chat(message, opts = {}) {
    const res = await fetch(`http://localhost:${TEST_PORT}/api/chat/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        pincode: opts.pincode || '560001',
        userId: opts.userId || 'patient-test',
      }),
    });
    return await res.json();
  }

  // ─────────────────────────────────────────────────────────────
  // Test 1: Conversational Greeting (No Unsolicited Clinical Cards)
  // ─────────────────────────────────────────────────────────────
  console.log('▶ [1/5] Verifying Conversational Greeting ("Hello")...');
  const greetingRes = await chat('Hello');
  assert.strictEqual(greetingRes.success, true);
  assert.strictEqual(greetingRes.sections, null, 'Clinical cards MUST be suppressed (sections: null) on greetings');
  assert.strictEqual(greetingRes.condition_title, 'Clinical AI Assistant');
  assert.strictEqual(greetingRes.surgeAlertCreated, false);
  console.log('  ✔ Greeting correctly routed with sections: null (no unsolicited OTC or Care Guidance cards).\n');

  // ─────────────────────────────────────────────────────────────
  // Test 2: Kanglish Dialect Query ("nang tali nusatet")
  // ─────────────────────────────────────────────────────────────
  console.log('▶ [2/5] Verifying Vernacular Kanglish Understanding ("nang tali nusatet")...');
  const kanglishRes = await chat('nang tali nusatet');
  assert.strictEqual(kanglishRes.success, true);
  assert.strictEqual(kanglishRes.detected_condition, 'headache', 'Kanglish dialect mapped to headache protocol');
  assert(kanglishRes.sections !== null && kanglishRes.sections.length > 0, 'Sections hydrated for headache');
  assert.strictEqual(kanglishRes.isVernacular, true, 'Flagged as vernacular');
  console.log('  ✔ "nang tali nusatet" mapped directly to headache protocol with verified clinical cards.\n');

  // ─────────────────────────────────────────────────────────────
  // Test 3: Negation Handling ("I did not fall down, stomach hurts from spicy food")
  // ─────────────────────────────────────────────────────────────
  console.log('▶ [3/5] Verifying Negation Handling ("I did not fall down, my stomach is just hurting after eating spicy food")...');
  const negationRes = await chat('I did not fall down, my stomach is just hurting after eating spicy food');
  assert.strictEqual(negationRes.success, true);
  assert.strictEqual(negationRes.detected_condition, 'stomach', 'Correctly identified digestive issue, NOT blunt trauma');
  assert.notStrictEqual(negationRes.detected_condition, 'trauma_abdominal', 'Negation correctly prevented blunt trauma misclassification');
  console.log('  ✔ Negation respected: stomach ache without trauma classified as digestive gastroenteritis.\n');

  // ─────────────────────────────────────────────────────────────
  // Test 4: Physical Trauma Contraindication Guard
  // ─────────────────────────────────────────────────────────────
  console.log('▶ [4/5] Verifying Physical Trauma Protocol & NSAID Contraindication Guard...');
  const traumaRes = await chat('I fell down hard on the stairs and my abdomen hurts badly');
  assert.strictEqual(traumaRes.success, true);
  assert.strictEqual(traumaRes.detected_condition, 'trauma_abdominal', 'Physical fall on abdomen matched trauma_abdominal');
  const otcSection = traumaRes.sections.find((s) => s.heading.includes('Over-The-Counter'));
  assert(otcSection, 'OTC section present');
  const hasContraindication = otcSection.items.some((item) => item.includes('CONTRAINDICATED') || item.includes('Do NOT take Aspirin, Ibuprofen'));
  assert.strictEqual(hasContraindication, true, 'NSAIDs strictly contraindicated in abdominal trauma response');
  console.log('  ✔ Blunt trauma correctly identified with strict NSAID contraindication guard enforced.\n');

  // ─────────────────────────────────────────────────────────────
  // Test 5: Outbreak Surveillance Deduplication & Non-Communicable Filtering
  // ─────────────────────────────────────────────────────────────
  console.log('▶ [5/5] Verifying Outbreak Surveillance: Deduplication & Non-Communicable Filtering...');
  // 5a. Non-communicable: trauma must NOT trigger surge
  assert.strictEqual(isCommunicable('trauma_abdominal'), false, 'Trauma is non-communicable');
  assert.strictEqual(isCommunicable('migraine'), false, 'Migraine is non-communicable');
  assert.strictEqual(isCommunicable('dengue'), true, 'Dengue is communicable');
  assert.strictEqual(isCommunicable('fever'), true, 'Fever is communicable');

  // 5b. Session amplification test: 5 queries from the SAME user should NOT trigger a surge
  const PINCODE = '560099';
  for (let i = 0; i < 5; i++) {
    await ChatQueryLog.create({
      queryText: `My stomach is hurting message #${i + 1}`,
      detectedCondition: 'stomach',
      pincode: PINCODE,
      detectedLanguage: 'English',
      userId: 'anxious-patient-single-session',
      createdAt: new Date(),
    });
  }

  const singleUserAlerts = await detectSurges({
    ChatQueryLog,
    threshold: 5,
    windowHours: 24,
  });
  const singleUserSurge = singleUserAlerts.find((a) => a.pincode === PINCODE && a.condition === 'stomach');
  assert.strictEqual(singleUserSurge, undefined, 'Single user session amplification must NOT trigger surge alert');
  console.log('  ✔ Session amplification prevented: 5 queries from 1 patient counted as 1 distinct case.');

  // 5c. True multi-patient outbreak: 5 queries from 5 DIFFERENT users SHOULD trigger a surge
  const OUTBREAK_PINCODE = '560088';
  for (let i = 0; i < 5; i++) {
    await ChatQueryLog.create({
      queryText: `Fever query from distinct patient #${i + 1}`,
      detectedCondition: 'fever',
      pincode: OUTBREAK_PINCODE,
      detectedLanguage: 'English',
      userId: `distinct-patient-${i + 1}`,
      createdAt: new Date(),
    });
  }

  const multiUserAlerts = await detectSurges({
    ChatQueryLog,
    threshold: 5,
    windowHours: 24,
  });
  const multiUserSurge = multiUserAlerts.find((a) => a.pincode === OUTBREAK_PINCODE && a.condition === 'fever');
  assert(multiUserSurge !== undefined, '5 distinct patient cases must trigger surge alert');
  assert.strictEqual(multiUserSurge.queryCount, 5, 'Count reflects 5 distinct patients');
  console.log('  ✔ True multi-patient outbreak verified: 5 distinct patient cases triggered regional surge alert.\n');

  server.close();
  console.log('================================================================');
  console.log('🎉 ALL INVERTED PIPELINE VERIFICATIONS PASSED SUCCESSFULLY (5/5)!');
  console.log('================================================================\n');
}

runInversionVerification().catch((err) => {
  console.error('❌ Verification Failed:', err);
  process.exit(1);
});
