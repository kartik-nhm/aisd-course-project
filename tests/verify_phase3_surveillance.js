/**
 * Phase 3 Verification Suite:
 * Statistical Surveillance (CDC EARS C2 / Poisson-Gamma + Variance Floor + Spatial Pooling),
 * ConsultationSummary Diagnosis + Prescription Fusion (3x weight),
 * Deterministic Regimen-Multiplier Demand Proxy & Days-of-Supply,
 * InventoryMovement Ledger, Alert Feedback Calibration, Background Worker & Forecast API.
 */

const assert = require('assert');
const http = require('http');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const ChatQueryLog = require('../services/api-backend/src/models/ChatQueryLog');
const ConsultationSummary = require('../services/api-backend/src/models/ConsultationSummary');
const PharmacyAlert = require('../services/api-backend/src/models/PharmacyAlert');
const SurveillanceBaseline = require('../services/api-backend/src/models/SurveillanceBaseline');
const InventoryMovement = require('../services/api-backend/src/models/InventoryMovement');
const {
  runSurveillanceTick,
  startSurveillanceWorker,
  stopSurveillanceWorker,
} = require('../services/api-backend/src/services/surveillanceWorker');
const {
  detectSurges,
  detectStatisticalSurges,
  computeSpatialBaseline,
  scoreEarsC2PoissonGamma,
  estimateProjectedSkuDemand,
  estimatePharmacyDaysOfSupply,
  computeUpdatedBaselineStats,
} = require('../modules/pharmacy-alerts');

const TEST_PORT = 8996;
const BASE_URL = `http://localhost:${TEST_PORT}`;

async function req(path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== null && body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers: reqHeaders, body: payload });
  return { status: res.status, data: await res.json() };
}

async function runPhase3Verification() {
  console.log('================================================================');
  console.log('   PHASE 3 STATISTICAL SURVEILLANCE & DEMAND PROXY VERIFICATION ');
  console.log('================================================================\n');

  enableInMemoryFallback();

  // -----------------------------------------------------------------
  // 1. CDC EARS C2 / Poisson-Gamma Variance Floor & Sparse Protection
  // -----------------------------------------------------------------
  console.log('▶ [1/6] Verifying EARS C2 / Poisson-Gamma Variance Floor & Spatial Pooling...');

  // Sparse rural baseline [0, 0, 1, 0, 0]: ewmaMean=0.2, ewmaVar=0.16 -> floor 1.0 prevents explosion
  const sparseScore = scoreEarsC2PoissonGamma({
    weightedScore: 1,
    baseline: { baselineMean: 0.2, baselineVar: 0.16, sampleDays: 5, baselineSource: 'local_sparse', sensitivityMultiplier: 1.0 },
    threshold: 5,
  });
  assert(sparseScore.anomalyScore < 1.0, `Sparse count 1 should not explode z-score (got ${sparseScore.anomalyScore})`);
  assert.strictEqual(sparseScore.isSurge, false, 'Single sparse chat does not trigger false surge');

  // Urban high-volume baseline: mean=12, var=4 -> 12 cases is normal, 24 is surge
  const urbanNormal = scoreEarsC2PoissonGamma({
    weightedScore: 12,
    baseline: { baselineMean: 12, baselineVar: 4, sampleDays: 14, baselineSource: 'local', sensitivityMultiplier: 1.0 },
    threshold: 5,
  });
  assert.strictEqual(urbanNormal.isSurge, false, 'Normal high-volume urban baseline does not false-trigger');

  const urbanSpike = scoreEarsC2PoissonGamma({
    weightedScore: 24,
    baseline: { baselineMean: 12, baselineVar: 4, sampleDays: 14, baselineSource: 'local', sensitivityMultiplier: 1.0 },
    threshold: 5,
  });
  assert.strictEqual(urbanSpike.isSurge, true, 'True urban outbreak above Poisson-Gamma expectation triggers surge');

  // Spatial pooling across 3-digit prefix (560xxx) when local sampleDays < 7
  const peers = [
    { pincode: '560001', pincodePrefix: '560', condition: 'dengue', ewmaMean: 8, ewmaVariance: 3, sampleDays: 14 },
    { pincode: '560038', pincodePrefix: '560', condition: 'dengue', ewmaMean: 6, ewmaVariance: 2, sampleDays: 7 },
  ];
  const coldPooled = computeSpatialBaseline({ pincode: '560099', condition: 'dengue', localBaseline: null, allBaselines: peers });
  assert.strictEqual(coldPooled.baselineSource, 'spatial_pooled');
  assert(coldPooled.baselineMean > 7 && coldPooled.baselineMean < 8, 'Pooled baseline weighted average across 560xxx');

  const blended = computeSpatialBaseline({
    pincode: '560099',
    condition: 'dengue',
    localBaseline: { pincode: '560099', condition: 'dengue', ewmaMean: 1, ewmaVariance: 1, sampleDays: 3 },
    allBaselines: peers,
  });
  assert.strictEqual(blended.baselineSource, 'blended_spatial');
  console.log('  ✔ Variance floor, Poisson-Gamma smoothing, and 3-digit spatial pooling verified.\n');

  // -----------------------------------------------------------------
  // 2. Deterministic Regimen-Multiplier Demand Proxy & Expiry-Safe Supply
  // -----------------------------------------------------------------
  console.log('▶ [2/6] Verifying Deterministic Regimen-Multiplier SKU Demand & Days-of-Supply...');
  const demand = estimateProjectedSkuDemand({
    condition: 'dengue',
    weightedScore: 10,
    windowHours: 24,
    prescribedSkus: [{ canonicalKey: 'paracetamol 650mg', medicineName: 'Paracetamol 650mg', count: 2, units: 18 }],
  });
  const pcmDemand = demand.find((d) => d.canonicalKey === 'paracetamol 650mg');
  assert(pcmDemand, 'Paracetamol 650mg in dengue demand projection');
  assert.strictEqual(pcmDemand.unitsPerCase, 9);
  assert.strictEqual(pcmDemand.activeCohortDemand, 90);
  assert.strictEqual(pcmDemand.projected7DayDemand, 630);
  assert.strictEqual(pcmDemand.methodology, 'DETERMINISTIC_REGIMEN_PROXY');

  const supply = estimatePharmacyDaysOfSupply(
    [
      { medicineName: 'Paracetamol 650mg', quantity: 90, expiryDate: new Date('2028-01-01') },
      { medicineName: 'Dolo 650', quantity: 500, expiryDate: new Date('2020-01-01') }, // expired -> ignored!
    ],
    demand
  );
  const pcmSupply = supply.find((s) => s.canonicalKey === 'paracetamol 650mg');
  assert.strictEqual(pcmSupply.currentUsableStock, 90, 'Expired Dolo 650 ignored in days-of-supply');
  assert.strictEqual(pcmSupply.estimatedDaysOfSupply, 1.0, '90 stock / (630/7 = 90/day) = 1.0 day');
  assert.strictEqual(pcmSupply.shortageRisk, 'CRITICAL');
  console.log('  ✔ Deterministic regimen multipliers and expiry-aware days-of-supply verified.\n');

  // -----------------------------------------------------------------
  // 3. Multi-Signal Fusion (3x Consultation + 1x Chat) & Synthetic Isolation
  // -----------------------------------------------------------------
  console.log('▶ [3/6] Verifying ConsultationSummary (3x) + Chat (1x) Fusion & Synthetic Isolation...');
  const fusionPin = '560044';
  await ChatQueryLog.create({
    queryText: 'Dengue fever and joint pain',
    detectedCondition: 'dengue',
    pincode: fusionPin,
    userId: 'fusion-chat-1',
    isSynthetic: false,
    createdAt: new Date(),
  });

  // 2 unique patients with doctor-diagnosed dengue -> 2 * 3.0 = 6.0 + 1.0 chat = 7.0 weightedScore
  for (let i = 1; i <= 2; i++) {
    await ConsultationSummary.create({
      patient_phonenumber: `999000111${i}`,
      doctor_email_id: 'dr.priya@telehealth.org',
      pincode: fusionPin,
      isSigned: true,
      datetime: new Date(),
      summary_data: {
        diagnosis: ['Acute Dengue Fever'],
        prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }],
      },
    });
  }

  // Synthetic logs in 560045 must be excluded by default
  for (let i = 1; i <= 6; i++) {
    await ChatQueryLog.create({
      queryText: 'Simulated cholera',
      detectedCondition: 'cholera',
      pincode: '560045',
      userId: `synth-u-${i}`,
      isSynthetic: true,
      createdAt: new Date(),
    });
  }

  const statSurges = await detectStatisticalSurges({
    ChatQueryLog,
    ConsultationSummary,
    SurveillanceBaseline,
    threshold: 5,
    windowHours: 24,
  });
  const fusionSurge = statSurges.find((s) => s.pincode === fusionPin && s.condition === 'dengue');
  assert(fusionSurge, 'Fused 1 chat + 2 doctor diagnoses (weighted=7) triggers statistical surge');
  assert.strictEqual(fusionSurge.chatCount, 1);
  assert.strictEqual(fusionSurge.consultationCount, 2);
  assert.strictEqual(fusionSurge.weightedScore, 7);
  assert(Array.isArray(fusionSurge.projectedSkuDemand) && fusionSurge.projectedSkuDemand.length > 0);
  assert.strictEqual(statSurges.find((s) => s.pincode === '560045'), undefined, 'Synthetic logs excluded');

  // Backward-compatible detectSurges() with enrichment
  const compatPin = '560046';
  for (let i = 1; i <= 5; i++) {
    await ChatQueryLog.create({
      queryText: 'Fever case',
      detectedCondition: 'fever',
      pincode: compatPin,
      userId: `compat-u-${i}`,
      isSynthetic: false,
      createdAt: new Date(),
    });
  }
  const compatSurges = await detectSurges({
    ChatQueryLog,
    ConsultationSummary,
    SurveillanceBaseline,
    threshold: 5,
    windowHours: 24,
  });
  const compatMatch = compatSurges.find((s) => s.pincode === compatPin && s.condition === 'fever');
  assert(compatMatch && compatMatch.queryCount === 5);
  assert.strictEqual(compatMatch.weightedScore, 5);
  assert.strictEqual(compatMatch.chatCount, 5);
  assert(typeof compatMatch.anomalyScore === 'number');
  assert(typeof compatMatch.baselineExpected === 'number');
  assert(Array.isArray(compatMatch.projectedSkuDemand));
  console.log('  ✔ 3x consultation fusion, synthetic isolation, and backward-compatible detectSurges() verified.\n');

  // -----------------------------------------------------------------
  // 4. Background Surveillance Worker & Intra-Day Idempotency
  // -----------------------------------------------------------------
  console.log('▶ [4/6] Verifying Surveillance Worker & Idempotent Daily Baseline Updates...');
  const tick1 = await runSurveillanceTick({ stompBroker: null, dateStr: '2026-12-16' });
  assert(tick1.baselinesUpdated >= 2, 'Baselines updated for active signals');
  assert(tick1.alertsCreated >= 1, 'Tick created deduplicated alert for new surges');

  const tick2 = await runSurveillanceTick({ stompBroker: null, dateStr: '2026-12-16' });
  assert.strictEqual(tick2.alertsCreated, 0, 'Second tick within 6h deduplicates existing alerts');

  const blDoc = await SurveillanceBaseline.findOne({ pincode: fusionPin, condition: 'dengue' }).lean();
  assert(blDoc, 'SurveillanceBaseline persisted');
  assert.strictEqual(
    blDoc.dailyCounts.filter((d) => d.date === '2026-12-16').length,
    1,
    'Multiple intra-day ticks do not duplicate dailyCounts entry for same date'
  );

  // Guard-band historical EWMA calculation check
  const multiDay = computeUpdatedBaselineStats(
    {
      dailyCounts: [
        { date: '2026-12-11', count: 2, chatCount: 2, consultationCount: 0 },
        { date: '2026-12-12', count: 2, chatCount: 2, consultationCount: 0 },
        { date: '2026-12-13', count: 3, chatCount: 3, consultationCount: 0 },
        { date: '2026-12-14', count: 2, chatCount: 2, consultationCount: 0 },
        { date: '2026-12-15', count: 15, chatCount: 15, consultationCount: 0 },
      ],
    },
    { dateStr: '2026-12-16', weightedScore: 18, chatCount: 18, consultationCount: 0 }
  );
  assert.strictEqual(multiDay.sampleDays, 5);
  assert(multiDay.ewmaMean < 5, 'EARS C2 guard band prevents t-1 spike from immediately inflating baseline');

  // Timer handle unref & stop check
  const workerHandle = startSurveillanceWorker({ intervalMs: 60000 });
  assert(workerHandle && typeof workerHandle.stop === 'function');
  stopSurveillanceWorker();
  console.log('  ✔ runSurveillanceTick(), baseline persistence, guard band, and .unref() worker verified.\n');

  // -----------------------------------------------------------------
  // 5 & 6. HTTP Endpoints: InventoryMovement, Feedback Calibration, Forecast
  // -----------------------------------------------------------------
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(TEST_PORT, resolve));

  try {
    console.log('▶ [5/6] Verifying InventoryMovement Ledger & Alert Feedback Calibration...');
    const patRes = await req('/api/auth/demo-login', { method: 'POST', body: { role: 'patient' } });
    const pharRes = await req('/api/auth/demo-login', { method: 'POST', body: { role: 'pharmacist' } });
    const docRes = await req('/api/auth/demo-login', { method: 'POST', body: { role: 'doctor' } });
    const patientToken = patRes.data.token;
    const pharmacistToken = pharRes.data.token;
    const doctorToken = docRes.data.token;

    // POST inventory -> movement created
    const postInv = await req('/api/pharmacy/inventory/items', {
      method: 'POST',
      token: pharmacistToken,
      body: { medicineName: 'Oseltamivir 75mg', quantity: 25, minimumRequired: 20, source: 'RESTOCK' },
    });
    assert.strictEqual(postInv.status, 201);

    // PATCH inventory with idempotencyKey + replay -> only 1 PATCH movement created
    const patchInv1 = await req('/api/pharmacy/inventory/items/Oseltamivir%2075mg', {
      method: 'PATCH',
      token: pharmacistToken,
      body: { delta: 15, idempotencyKey: 'phase3-osel-patch' },
    });
    assert.strictEqual(patchInv1.status, 200);
    const patchInvReplay = await req('/api/pharmacy/inventory/items/Oseltamivir%2075mg', {
      method: 'PATCH',
      token: pharmacistToken,
      body: { delta: 15, idempotencyKey: 'phase3-osel-patch' },
    });
    assert.strictEqual(patchInvReplay.data.idempotentReplay, true);

    // DELETE inventory -> negative movement created
    const delInv = await req('/api/pharmacy/inventory/items/Oseltamivir%2075mg', {
      method: 'DELETE',
      token: pharmacistToken,
    });
    assert.strictEqual(delInv.status, 200);

    const movements = await InventoryMovement.find({
      pharmacyEmail: 'pharmacist@apollo.org',
      canonicalKey: 'oseltamivir 75mg',
    }).lean();
    assert.strictEqual(movements.length, 3, 'POST, single PATCH (not replay), and DELETE recorded 3 InventoryMovements');
    assert(movements.some((m) => m.delta === 25 && m.previousQty === 0 && m.newQty === 25 && m.source === 'RESTOCK'));
    assert(movements.some((m) => m.delta === 15 && m.previousQty === 25 && m.newQty === 40));
    assert(movements.some((m) => m.delta === -40 && m.previousQty === 40 && m.newQty === 0));

    // Repeated FALSE_ALARM feedback updates SurveillanceBaseline.feedbackStats & raises sensitivityMultiplier
    for (let idx = 1; idx <= 2; idx++) {
      const a = await PharmacyAlert.create({
        alertId: `fa-alert-${idx}-${Date.now()}`,
        pincode: '560044',
        condition: 'dengue',
        queryCount: 5,
        status: 'ACTIVE',
        isSynthetic: false,
      });
      const patchAlert = await req(`/api/pharmacy/alerts/${a.alertId}/status`, {
        method: 'PATCH',
        token: pharmacistToken,
        body: { status: 'RESOLVED', outcomeReason: 'FALSE_ALARM' },
      });
      assert.strictEqual(patchAlert.status, 200);
    }

    const calBaseline = await SurveillanceBaseline.findOne({ pincode: '560044', condition: 'dengue' }).lean();
    assert.strictEqual(calBaseline.feedbackStats.falseAlarm, 2);
    assert(calBaseline.sensitivityMultiplier > 1.0, `Repeated FALSE_ALARM raises sensitivityMultiplier (got ${calBaseline.sensitivityMultiplier})`);
    console.log('  ✔ InventoryMovement auditability and FALSE_ALARM baseline calibration verified.\n');

    console.log('▶ [6/6] Verifying GET /api/pharmacy/surveillance/forecast RBAC & Payload...');
    assert.strictEqual((await req('/api/pharmacy/surveillance/forecast')).status, 401, 'Forecast requires auth');
    assert.strictEqual(
      (await req('/api/pharmacy/surveillance/forecast', { token: patientToken })).status,
      403,
      'Forecast rejects patient role with 403'
    );

    const docForecast = await req('/api/pharmacy/surveillance/forecast?pincode=560044', { token: doctorToken });
    assert.strictEqual(docForecast.status, 200, 'Doctor can access surveillance forecast');

    const pharForecast = await req('/api/pharmacy/surveillance/forecast?pincode=560044', { token: pharmacistToken });
    assert.strictEqual(pharForecast.status, 200);
    assert.strictEqual(pharForecast.data.methodology.anomalyModel, 'CDC_EARS_C2_POISSON_GAMMA');
    assert.strictEqual(pharForecast.data.methodology.demandProxy, 'DETERMINISTIC_REGIMEN_MULTIPLIER');
    assert.strictEqual(pharForecast.data.methodology.posTelemetryAvailable, false);
    assert.strictEqual(pharForecast.data.methodology.syntheticExcluded, true);

    const dengueForecast = pharForecast.data.forecasts.find((f) => f.pincode === '560044' && f.condition === 'dengue');
    assert(dengueForecast, 'Forecast includes 560044 dengue fused signal');
    assert.strictEqual(dengueForecast.chatCount, 1);
    assert.strictEqual(dengueForecast.consultationCount, 2);
    assert.strictEqual(dengueForecast.weightedScore, 7);
    assert.strictEqual(dengueForecast.baseline.feedbackStats.falseAlarm, 2);
    assert(Array.isArray(dengueForecast.projectedSkuDemand) && dengueForecast.projectedSkuDemand.length > 0);
    console.log('  ✔ GET /api/pharmacy/surveillance/forecast RBAC, statistical scores, and demand proxy verified.\n');

    console.log('================================================================');
    console.log('🎉 PHASE 3 VERIFICATION COMPLETE: ALL 6 SECTIONS PASSED!');
    console.log('================================================================\n');
  } finally {
    stopSurveillanceWorker();
    await new Promise((resolve) => server.close(resolve));
  }
}

runPhase3Verification().catch((err) => {
  console.error('❌ Phase 3 Verification Failed:', err);
  process.exit(1);
});
