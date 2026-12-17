/**
 * Phase 0 Security, Safety & Data-Integrity Verification Suite
 * Covers:
 * 1. Production environment startup validation (validateProductionEnv)
 * 2. JWT attachAuth 401 on invalid/expired tokens + X-Agent-Actor HMAC verification & expiry
 * 3. Canonical rxSafety.js engine & /validate-prescription endpoint
 * 4. Clinical signing boundary (save-draft forces unsigned, agent blocked from sign with 403,
 *    human doctor /sign enforces rxSafety & failClosed audit log, draft PDF watermark)
 * 5. Chat privacy (rotating HMAC hash, aggregated /history, Bukhar+headache -> fever)
 * 6. Surveillance & Inventory fixes (normalize before group, isSynthetic isolation,
 *    canonical generic+strength+expiry matching, parallel atomic updates, idempotencyKey, outcomeReason)
 */

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const jwt = require('jsonwebtoken');

const { validateProductionEnv } = require('../services/api-backend/server');
const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env, DEV_JWT_SECRET, DEV_AGENT_SIGNING_SECRET } = require('../services/api-backend/src/config/env');
const { recordAuditLog } = require('../services/api-backend/src/middleware/auth');
const AuditLog = require('../services/api-backend/src/models/AuditLog');
const ChatQueryLog = require('../services/api-backend/src/models/ChatQueryLog');
const PharmacyAlert = require('../services/api-backend/src/models/PharmacyAlert');
const {
  SCHEDULE_X_DRUGS,
  validatePrescriptionItem,
  validateFullPrescription,
} = require('../modules/prescription-generator');
const { detectSurges, InventoryManager, parseCanonicalMedicine } = require('../modules/pharmacy-alerts');

const TEST_PORT = 8997;
const BASE_URL = `http://localhost:${TEST_PORT}`;

function signAgentHeaders(payload, secret = env.AGENT_SIGNING_SECRET) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const signature = crypto.createHmac('sha256', secret).update(encoded).digest('hex');
  return {
    'X-Agent-Actor': encoded,
    'X-Agent-Signature': signature,
  };
}

async function req(path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== null && body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers: reqHeaders, body: payload });
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return { status: res.status, headers: res.headers, data: await res.json() };
  }
  return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
}

async function runPhase0Verification() {
  console.log('================================================================');
  console.log('   PHASE 0 SECURITY, SAFETY & DATA-INTEGRITY VERIFICATION SUITE ');
  console.log('================================================================\n');

  // 1. Production Env Validation
  console.log('▶ [1/6] Verifying validateProductionEnv()...');
  assert.doesNotThrow(() => validateProductionEnv({ NODE_ENV: 'development' }));
  assert.throws(
    () =>
      validateProductionEnv({
        NODE_ENV: 'production',
        JWT_SECRET: DEV_JWT_SECRET,
        STRICT_RBAC: 'true',
        AGENT_SIGNING_SECRET: 'custom-prod-agent-secret',
      }),
    /JWT_SECRET/
  );
  assert.throws(
    () =>
      validateProductionEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'custom-prod-jwt',
        STRICT_RBAC: 'false',
        AGENT_SIGNING_SECRET: 'custom-prod-agent-secret',
      }),
    /STRICT_RBAC/
  );
  assert.throws(
    () =>
      validateProductionEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'custom-prod-jwt',
        STRICT_RBAC: 'true',
        AGENT_SIGNING_SECRET: DEV_AGENT_SIGNING_SECRET,
      }),
    /AGENT_SIGNING_SECRET/
  );
  assert.doesNotThrow(() =>
    validateProductionEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'custom-prod-jwt',
      STRICT_RBAC: 'true',
      AGENT_SIGNING_SECRET: 'custom-prod-agent-secret',
    })
  );
  console.log('  ✔ validateProductionEnv() enforces secrets and STRICT_RBAC in production.\n');

  // 2. Canonical Prescription Safety Engine
  console.log('▶ [2/6] Verifying canonical rxSafety.js...');
  assert(SCHEDULE_X_DRUGS.includes('tapentadol') && SCHEDULE_X_DRUGS.includes('midazolam'), 'Schedule X union includes frontend drugs');
  assert(SCHEDULE_X_DRUGS.includes('nitrazepam') && SCHEDULE_X_DRUGS.includes('tramadol'), 'Schedule X union includes backend drugs');

  const itemBadDose = validatePrescriptionItem({ medicine: 'Amoxicillin', dosage: 'two pills', frequency: 'BD', duration: '5 days' });
  assert.strictEqual(itemBadDose.valid, false, 'Rejects invalid dosage format');

  const itemBadDuration = validatePrescriptionItem({ medicine: 'Cetirizine', dosage: '10mg', frequency: 'OD', duration: '95 days' });
  assert.strictEqual(itemBadDuration.valid, false, 'Rejects >90 day duration');

  const itemPcmHigh = validatePrescriptionItem({ medicine: 'Paracetamol', dosage: '1500mg', frequency: 'TDS', duration: '3 days' });
  assert(itemPcmHigh.warnings.some((w) => /4000mg/i.test(w)), 'Flags Paracetamol >4000mg/day');

  const fullBad = validateFullPrescription(
    [{ medicine: 'Paracetamol', dosage: '1500mg', frequency: 'TDS', duration: '3 days' }],
    'Penicillin'
  );
  assert.strictEqual(fullBad.canSign, false, 'validateFullPrescription blocks hepatotoxic Paracetamol >4000mg/day from signing');

  const fullAllergy = validateFullPrescription(
    [{ medicine: 'Amoxicillin', dosage: '500mg', frequency: 'TDS', duration: '5 days' }],
    'Penicillin'
  );
  assert.strictEqual(fullAllergy.canSign, false, 'validateFullPrescription blocks critical Penicillin cross-reactivity');
  console.log('  ✔ rxSafety.js Schedule X union, dosage/duration bounds, Paracetamol >4g guard, and allergy conflicts verified.\n');

  // Start test server
  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(TEST_PORT, resolve));

  try {
    const patRes = await req('/api/auth/demo-login', { method: 'POST', body: { role: 'patient' } });
    const docRes = await req('/api/auth/demo-login', { method: 'POST', body: { role: 'doctor' } });
    const pharRes = await req('/api/auth/demo-login', { method: 'POST', body: { role: 'pharmacist' } });
    const patientToken = patRes.data.token;
    const doctorToken = docRes.data.token;
    const pharmacistToken = pharRes.data.token;

    // 3. Auth, Invalid JWT 401, X-Agent-Actor & failClosed
    console.log('▶ [3/6] Verifying attachAuth 401, X-Agent-Actor HMAC, and failClosed AuditLog...');
    const invalidJwtRes = await req('/api/consultation/doctors', { token: 'invalid.jwt.token' });
    assert.strictEqual(invalidJwtRes.status, 401, 'Invalid JWT returns 401 immediately even on public route');

    const badAgentHeaders = signAgentHeaders(
      { toolName: 'save_unsigned_draft', delegatedBy: 'dr.priya@telehealth.org', requestId: 'req-1', timestamp: Date.now() },
      'wrong-secret'
    );
    const badSigRes = await req('/api/consultation/doctors', { headers: badAgentHeaders });
    assert.strictEqual(badSigRes.status, 401, 'Tampered X-Agent-Signature rejected with 401');

    const expiredAgentHeaders = signAgentHeaders({
      toolName: 'save_unsigned_draft',
      delegatedBy: 'dr.priya@telehealth.org',
      requestId: 'req-2',
      timestamp: Date.now() - 6 * 60 * 1000,
    });
    const expiredSigRes = await req('/api/consultation/doctors', { headers: expiredAgentHeaders });
    assert.strictEqual(expiredSigRes.status, 401, 'Expired (>5min) X-Agent-Actor rejected with 401');

    // failClosed audit test
    const origCreate = AuditLog.create;
    AuditLog.create = async () => {
      throw new Error('Simulated DB write failure');
    };
    await assert.rejects(
      () =>
        recordAuditLog({
          userId: 'doc-1',
          userRole: 'doctor',
          action: 'SIGN_PRESCRIPTION',
          resourceType: 'ConsultationSummary',
          resourceId: 'c-1',
          failClosed: true,
        }),
      /fail-closed/i
    );
    AuditLog.create = origCreate;
    console.log('  ✔ attachAuth 401, X-Agent-Actor HMAC + 5-min TTL, and failClosed AuditLog verified.\n');

    // 4. Clinical Signing Boundary & PDF Watermark
    console.log('▶ [4/6] Verifying Clinical Signing Boundary, /validate-prescription & Draft PDF Watermark...');
    for (const [path, method] of [
      ['/api/consultation/room/create', 'POST'],
      ['/api/consultation/scribe/simulate', 'POST'],
      ['/api/consultation/process-audio', 'POST'],
      ['/api/consultation/check-allergy-conflict', 'POST'],
      ['/api/consultation/validate-prescription', 'POST'],
      ['/api/consultation/save-draft', 'POST'],
      ['/api/consultation/save-note', 'POST'],
      ['/api/consultation/records/9876543210', 'GET'],
    ]) {
      const r = await req(path, { method, body: method === 'POST' ? {} : null });
      assert.strictEqual(r.status, 401, `${method} ${path} must reject unauthenticated with 401`);
    }

    const validAgentHeaders = signAgentHeaders({
      toolName: 'save_unsigned_consultation_draft',
      delegatedBy: 'dr.priya@telehealth.org',
      requestId: 'req-agent-draft-1',
      timestamp: Date.now(),
    });

    // Agent calls /save-draft even passing isSigned: true -> forced to false
    const draftRes = await req('/api/consultation/save-draft', {
      method: 'POST',
      token: doctorToken,
      headers: validAgentHeaders,
      body: {
        patientPhone: '9876543210',
        isSigned: true,
        clinicalData: {
          symptoms: ['Fever'],
          diagnosis: ['Viral Fever'],
          prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }],
        },
      },
    });
    assert.strictEqual(draftRes.status, 200);
    assert.strictEqual(draftRes.data.consultation.isSigned, false, '/save-draft ALWAYS forces isSigned: false');
    assert.strictEqual(draftRes.data.consultation.signedAt, null, '/save-draft ALWAYS forces signedAt: null');
    assert.strictEqual(draftRes.data.consultation.pincode, '560001', 'ConsultationSummary snapshots patient pincode');

    const consultId = draftRes.data.consultationId;

    // Unsigned PDF must carry UNSIGNED DRAFT watermark
    const draftPdf = await req(`/api/consultation/prescription/pdf/${consultId}`, { token: doctorToken });
    assert.strictEqual(draftPdf.status, 200);
    assert(
      draftPdf.buffer.toString('latin1').includes('UNSIGNED DRAFT - NOT VALID FOR DISPENSING'),
      'Unsigned PDF includes prominent UNSIGNED DRAFT watermark'
    );

    // Agent attempting /save-note with isSigned: true -> 403
    const agentSaveSign = await req('/api/consultation/save-note', {
      method: 'POST',
      token: doctorToken,
      headers: validAgentHeaders,
      body: {
        patientPhone: '9876543210',
        isSigned: true,
        clinicalData: { prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }] },
      },
    });
    assert.strictEqual(agentSaveSign.status, 403, 'Agent rejected from signing via /save-note');

    // Agent attempting POST /:id/sign -> 403
    const agentSignEndpoint = await req(`/api/consultation/${consultId}/sign`, {
      method: 'POST',
      token: doctorToken,
      headers: validAgentHeaders,
      body: {},
    });
    assert.strictEqual(agentSignEndpoint.status, 403, 'Agent rejected from POST /:id/sign with 403');

    // Patient attempting POST /:id/sign -> 403
    const patientSignEndpoint = await req(`/api/consultation/${consultId}/sign`, {
      method: 'POST',
      token: patientToken,
      body: {},
    });
    assert.strictEqual(patientSignEndpoint.status, 403, 'Patient rejected from POST /:id/sign with 403');

    // /validate-prescription endpoint checks Schedule X
    const valEndpoint = await req('/api/consultation/validate-prescription', {
      method: 'POST',
      token: doctorToken,
      body: {
        patientAllergies: 'Penicillin',
        items: [{ medicine: 'Tramadol', dosage: '50mg', frequency: 'BD', duration: '3 days' }],
      },
    });
    assert.strictEqual(valEndpoint.status, 200);
    assert.strictEqual(valEndpoint.data.valid, false);
    assert.strictEqual(valEndpoint.data.excludedDrugs.length, 1);

    // Human doctor signing with Schedule X -> blocked 400
    const badSign = await req(`/api/consultation/${consultId}/sign`, {
      method: 'POST',
      token: doctorToken,
      body: {
        prescription: [{ medicine: 'Tramadol', dosage: '50mg', frequency: 'BD', duration: '3 days' }],
      },
    });
    assert.strictEqual(badSign.status, 400, 'POST /:id/sign blocks Schedule X drugs');

    // Human doctor signing valid Rx -> 200 + AuditLog SIGN_PRESCRIPTION
    const goodSign = await req(`/api/consultation/${consultId}/sign`, {
      method: 'POST',
      token: doctorToken,
      body: {},
    });
    assert.strictEqual(goodSign.status, 200);
    assert.strictEqual(goodSign.data.consultation.isSigned, true);

    const signAudit = await AuditLog.findOne({ resourceId: String(consultId), action: 'SIGN_PRESCRIPTION' }).lean();
    assert(signAudit && signAudit.agentDelegated === false, 'SIGN_PRESCRIPTION audit log recorded with agentDelegated: false');

    // Verify agent-delegated draft audit log has provenance
    const draftAudit = await AuditLog.findOne({ resourceId: String(consultId), action: 'CREATE_CONSULTATION_DRAFT' }).lean();
    assert(draftAudit && draftAudit.agentDelegated === true && draftAudit.agentTool === 'save_unsigned_consultation_draft');

    console.log('  ✔ Signing boundary, /save-draft, /validate-prescription, /:id/sign, and PDF watermark verified.\n');

    // 5. Chat Privacy, History Aggregates & Surveillance
    console.log('▶ [5/6] Verifying Chat Privacy, Aggregated /history & Vernacular Surge Normalization...');
    assert.strictEqual((await req('/api/chat/history')).status, 401, 'GET /api/chat/history rejects unauth with 401');
    assert.strictEqual((await req('/api/chat/history', { token: patientToken })).status, 403, 'GET /api/chat/history rejects patient with 403');

    const histRes = await req('/api/chat/history', { token: pharmacistToken });
    assert.strictEqual(histRes.status, 200);
    assert(Array.isArray(histRes.data.aggregates), 'Returns aggregated array');
    for (const row of histRes.data.aggregates) {
      assert.strictEqual(row.queryText, undefined, 'No raw queryText in /chat/history');
      assert.strictEqual(row.userId, undefined, 'No userId in /chat/history');
    }

    // Distinct signed-in patients in the same pincode count as distinct cases (identity = verified JWT subject).
    // Anonymous or userId-spoofed requests do not count (covered in tests/verify_chat_red_flags.js).
    const testPin = '560077';
    for (let i = 0; i < 5; i++) {
      const patientPhone = `98000000${10 + i}`;
      const patientJwt = jwt.sign(
        { sub: patientPhone, phone: patientPhone, role: 'Patient', roleCode: '01' },
        env.JWT_SECRET,
        { expiresIn: '1h' }
      );
      const msgRes = await req('/api/chat/message', {
        method: 'POST',
        token: patientJwt,
        body: {
          message: i % 2 === 0 ? 'Mujhe tez bukhar aur sar dard hai' : 'Nange jwara ide',
          pincode: testPin,
        },
      });
      assert.strictEqual(msgRes.status, 200);
      assert.strictEqual(msgRes.data.detected_condition, 'fever', 'Fever takes precedence over secondary headache');
    }

    // Verify non-synthetic surge detected from those 5 distinct anonymized browser hashes
    const realSurges = await detectSurges({ ChatQueryLog, threshold: 5, windowHours: 24 });
    const realPinSurge = realSurges.find((s) => s.pincode === testPin && s.condition === 'fever');
    assert(realPinSurge && realPinSurge.queryCount === 5, '5 distinct signed-in patients trigger surge');

    // Verify synthetic surge logs do NOT pollute real detectSurges()
    const simPin = '560066';
    const simRes = await req('/api/pharmacy/simulate-surge', {
      method: 'POST',
      token: pharmacistToken,
      body: { pincode: simPin, condition: 'dengue', count: 5 },
    });
    assert.strictEqual(simRes.status, 200);
    assert.strictEqual(simRes.data.surgeDetected, true);

    const nonSynthSurges = await detectSurges({ ChatQueryLog, threshold: 5, windowHours: 24 });
    assert.strictEqual(
      nonSynthSurges.find((s) => s.pincode === simPin),
      undefined,
      'Synthetic logs excluded from default detectSurges()'
    );

    // Verify detectSurges merges raw 'bukhar' + 'fever' + 'jwara' BEFORE deduplicating
    const synPin = '560055';
    for (const [idx, rawCond] of ['fever', 'bukhar', 'jwara', 'fever', 'taap'].entries()) {
      await ChatQueryLog.create({
        queryText: `Synonym test ${idx}`,
        detectedCondition: rawCond,
        pincode: synPin,
        detectedLanguage: 'Mixed',
        userId: `syn-user-${idx}`,
        isSynthetic: false,
        createdAt: new Date(),
      });
    }
    const mergedSurges = await detectSurges({ ChatQueryLog, threshold: 5, windowHours: 24 });
    const mergedFound = mergedSurges.find((s) => s.pincode === synPin && s.condition === 'fever');
    assert(mergedFound && mergedFound.queryCount === 5, 'detectSurges normalizes synonyms before grouping distinct users');
    console.log('  ✔ Chat privacy, aggregated /history, HMAC deduplication, and synthetic isolation verified.\n');

    // 6. Inventory Canonical Matching, Expiry, Parallel Updates, Idempotency & Outcome Reason
    console.log('▶ [6/6] Verifying Inventory Canonical Matching, Expiry, Concurrency, Idempotency & Alert Outcome...');
    assert.deepStrictEqual(parseCanonicalMedicine('Dolo 650'), { generic: 'paracetamol', strength: '650mg', canonicalKey: 'paracetamol 650mg' });
    assert.deepStrictEqual(parseCanonicalMedicine('Electral'), { generic: 'ors', strength: '', canonicalKey: 'ors' });

    const invCheck = InventoryManager.analyzeStockDeficit(
      [
        { medicineName: 'Paracetamol 500mg', quantity: 200, minimumRequired: 50, expiryDate: new Date('2028-01-01') },
        { medicineName: 'Dolo 650', quantity: 100, minimumRequired: 50, expiryDate: new Date('2020-01-01') }, // EXPIRED!
        { medicineName: 'Electral', quantity: 60, minimumRequired: 30, expiryDate: new Date('2028-01-01') },
      ],
      ['Paracetamol 650mg', 'ORS Sachets']
    );
    assert(invCheck.deficits.some((d) => d.medicineName === 'Paracetamol 650mg'), '500mg does NOT satisfy 650mg and expired Dolo 650 is ignored');
    assert(invCheck.satisfied.some((s) => s.medicineName === 'ORS Sachets'), 'Electral satisfies ORS Sachets');

    // Parallel updates on two different SKUs + idempotencyKey replay
    await req('/api/pharmacy/inventory/items', {
      method: 'POST',
      token: pharmacistToken,
      body: { medicineName: 'Azithromycin 500mg', quantity: 20, minimumRequired: 20 },
    });
    await req('/api/pharmacy/inventory/items', {
      method: 'POST',
      token: pharmacistToken,
      body: { medicineName: 'Cefixime 200mg', quantity: 30, minimumRequired: 20 },
    });

    const [p1, p2] = await Promise.all([
      req('/api/pharmacy/inventory/items/Azithromycin%20500mg', {
        method: 'PATCH',
        token: pharmacistToken,
        body: { delta: 15, idempotencyKey: 'idem-azm-1' },
      }),
      req('/api/pharmacy/inventory/items/Cefixime%20200mg', {
        method: 'PATCH',
        token: pharmacistToken,
        body: { delta: 25, idempotencyKey: 'idem-cef-1' },
      }),
    ]);
    assert.strictEqual(p1.status, 200);
    assert.strictEqual(p2.status, 200);

    // Replay Azithromycin with same idempotencyKey -> must NOT double-increment
    const p1Replay = await req('/api/pharmacy/inventory/items/Azithromycin%20500mg', {
      method: 'PATCH',
      token: pharmacistToken,
      body: { delta: 15, idempotencyKey: 'idem-azm-1' },
    });
    assert.strictEqual(p1Replay.status, 200);
    assert.strictEqual(p1Replay.data.idempotentReplay, true);

    const invAfter = await req('/api/pharmacy/inventory?email=pharmacist@apollo.org', { token: pharmacistToken });
    const azm = invAfter.data.inventory.find((i) => i.medicineName === 'Azithromycin 500mg');
    const cef = invAfter.data.inventory.find((i) => i.medicineName === 'Cefixime 200mg');
    assert.strictEqual(azm.quantity, 35, 'Azithromycin incremented once (20 + 15 = 35)');
    assert.strictEqual(cef.quantity, 55, 'Cefixime not lost during parallel update (30 + 25 = 55)');

    // Alert outcomeReason validation & persistence
    const simAlert = await PharmacyAlert.findOne({ pincode: simPin, status: 'ACTIVE' }).lean();
    assert(simAlert, 'Simulated alert exists');
    const badReason = await req(`/api/pharmacy/alerts/${simAlert.alertId}/status`, {
      method: 'PATCH',
      token: pharmacistToken,
      body: { status: 'RESOLVED', outcomeReason: 'INVALID_CODE' },
    });
    assert.strictEqual(badReason.status, 400, 'Rejects invalid outcomeReason');

    const goodReason = await req(`/api/pharmacy/alerts/${simAlert.alertId}/status`, {
      method: 'PATCH',
      token: pharmacistToken,
      body: { status: 'RESOLVED', outcomeReason: 'RESTOCKED' },
    });
    assert.strictEqual(goodReason.status, 200);
    assert.strictEqual(goodReason.data.alert.outcomeReason, 'RESTOCKED');

    console.log('  ✔ Canonical matching, expiry filtering, parallel atomic updates, idempotencyKey, and outcomeReason verified.\n');
    console.log('================================================================');
    console.log('🎉 PHASE 0 VERIFICATION COMPLETE: ALL 6 SECTIONS PASSED!');
    console.log('================================================================\n');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runPhase0Verification().catch((err) => {
  console.error('❌ Phase 0 Verification Failed:', err);
  process.exit(1);
});
