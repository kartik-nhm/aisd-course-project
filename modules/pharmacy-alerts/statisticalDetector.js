/**
 * Module 5: Regional Pharmacy Early Alert System
 * File: statisticalDetector.js
 *
 * Implements:
 * 1. Multi-signal surveillance fusion: deduplicated ChatQueryLog (weight 1.0)
 *    + verified ConsultationSummary diagnoses & prescriptions (weight 3.0 per patient).
 * 2. CDC EARS C2 / Poisson-Gamma anomaly scoring with variance floor (>= 1.0),
 *    smoothed expectation floor, and 3-digit pincode spatial pooling.
 * 3. Deterministic outpatient regimen-multiplier SKU demand & days-of-supply proxy
 *    (explicitly non-ML, no fabricated POS depletion data).
 */

const { parseCanonicalMedicine, isBatchExpired } = require('./inventoryManager');

const CHAT_QUERY_WEIGHT = 1.0;
const CONSULTATION_DIAGNOSIS_WEIGHT = 3.0;
const MIN_VARIANCE_FLOOR = 1.0;
const MIN_EXPECTED_FLOOR = 0.5;
const DEFAULT_ANOMALY_THRESHOLD = 2.0;
const DEFAULT_MIN_ABSOLUTE_FLOOR = 3;
const SPATIAL_POOL_MIN_DAYS = 7;
const EWMA_ALPHA = 0.25;
const MAX_DAILY_HISTORY_DAYS = 30;

/**
 * Standard outpatient regimen units per active weighted case (deterministic proxy).
 * Used instead of fabricated ML POS burn-rate forecasting until live POS feeds exist.
 */
const CONDITION_REGIMEN_MULTIPLIERS = {
  dengue: [
    { medicineName: 'Paracetamol 650mg', unitsPerCase: 9, unitLabel: 'tablets' },
    { medicineName: 'ORS Electral Sachets', unitsPerCase: 6, unitLabel: 'sachets' },
    { medicineName: 'Papaya Leaf Extract', unitsPerCase: 1, unitLabel: 'bottles' },
    { medicineName: 'IV Fluids (Normal Saline)', unitsPerCase: 1, unitLabel: 'units' },
  ],
  malaria: [
    { medicineName: 'Artemether + Lumefantrine', unitsPerCase: 1, unitLabel: 'packs' },
    { medicineName: 'Chloroquine', unitsPerCase: 10, unitLabel: 'tablets' },
    { medicineName: 'Paracetamol 500mg', unitsPerCase: 9, unitLabel: 'tablets' },
  ],
  flu: [
    { medicineName: 'Oseltamivir 75mg', unitsPerCase: 10, unitLabel: 'capsules' },
    { medicineName: 'Paracetamol 500mg', unitsPerCase: 9, unitLabel: 'tablets' },
    { medicineName: 'Cetirizine 10mg', unitsPerCase: 5, unitLabel: 'tablets' },
    { medicineName: 'Saline Nasal Spray', unitsPerCase: 1, unitLabel: 'bottles' },
  ],
  influenza: [
    { medicineName: 'Oseltamivir 75mg', unitsPerCase: 10, unitLabel: 'capsules' },
    { medicineName: 'Paracetamol 500mg', unitsPerCase: 9, unitLabel: 'tablets' },
    { medicineName: 'Cetirizine 10mg', unitsPerCase: 5, unitLabel: 'tablets' },
    { medicineName: 'Steam Inhaler Packs', unitsPerCase: 1, unitLabel: 'packs' },
  ],
  fever: [
    { medicineName: 'Paracetamol 650mg', unitsPerCase: 9, unitLabel: 'tablets' },
    { medicineName: 'Mefenamic Acid', unitsPerCase: 6, unitLabel: 'tablets' },
    { medicineName: 'ORS Sachets', unitsPerCase: 3, unitLabel: 'sachets' },
    { medicineName: 'Digital Thermometers', unitsPerCase: 0.25, unitLabel: 'units' },
  ],
  covid: [
    { medicineName: 'Azithromycin', unitsPerCase: 5, unitLabel: 'tablets' },
    { medicineName: 'Paracetamol 650mg', unitsPerCase: 9, unitLabel: 'tablets' },
    { medicineName: 'Vitamin C + Zinc Tablets', unitsPerCase: 10, unitLabel: 'tablets' },
    { medicineName: 'Pulse Oximeters', unitsPerCase: 0.2, unitLabel: 'units' },
    { medicineName: 'N95 Masks', unitsPerCase: 5, unitLabel: 'masks' },
  ],
  cholera: [
    { medicineName: 'ORS Sachets', unitsPerCase: 6, unitLabel: 'sachets' },
    { medicineName: 'Zinc Sulfate', unitsPerCase: 10, unitLabel: 'tablets' },
    { medicineName: 'Doxycycline 100mg', unitsPerCase: 3, unitLabel: 'capsules' },
    { medicineName: 'IV Ringer Lactate', unitsPerCase: 1, unitLabel: 'units' },
  ],
  typhoid: [
    { medicineName: 'Cefixime 200mg', unitsPerCase: 10, unitLabel: 'tablets' },
    { medicineName: 'Azithromycin 500mg', unitsPerCase: 5, unitLabel: 'tablets' },
    { medicineName: 'Paracetamol 650mg', unitsPerCase: 9, unitLabel: 'tablets' },
    { medicineName: 'Probiotics', unitsPerCase: 10, unitLabel: 'capsules' },
  ],
  gastroenteritis: [
    { medicineName: 'ORS Electrolytes', unitsPerCase: 4, unitLabel: 'sachets' },
    { medicineName: 'Loperamide 2mg', unitsPerCase: 4, unitLabel: 'tablets' },
    { medicineName: 'Ondansetron 4mg', unitsPerCase: 6, unitLabel: 'tablets' },
    { medicineName: 'Probiotics', unitsPerCase: 6, unitLabel: 'capsules' },
  ],
  stomach: [
    { medicineName: 'ORS Electrolytes', unitsPerCase: 4, unitLabel: 'sachets' },
    { medicineName: 'Loperamide 2mg', unitsPerCase: 4, unitLabel: 'tablets' },
    { medicineName: 'Ondansetron 4mg', unitsPerCase: 6, unitLabel: 'tablets' },
    { medicineName: 'Probiotics', unitsPerCase: 6, unitLabel: 'capsules' },
  ],
  cough: [
    { medicineName: 'Cetirizine 10mg', unitsPerCase: 5, unitLabel: 'tablets' },
    { medicineName: 'Paracetamol 500mg', unitsPerCase: 6, unitLabel: 'tablets' },
    { medicineName: 'Saline Nasal Spray', unitsPerCase: 1, unitLabel: 'bottles' },
  ],
};

const CLINICAL_DIAGNOSIS_ALIASES = [
  { condition: 'typhoid', patterns: ['typhoid', 'enteric fever'] },
  { condition: 'dengue', patterns: ['dengue', 'breakbone'] },
  { condition: 'malaria', patterns: ['malaria', 'plasmodium'] },
  { condition: 'cholera', patterns: ['cholera', 'acute watery diarrhea', 'haiza'] },
  { condition: 'covid', patterns: ['covid', 'sars-cov-2', 'coronavirus'] },
  { condition: 'influenza', patterns: ['influenza'] },
  {
    condition: 'gastroenteritis',
    patterns: ['gastroenteritis', 'acute gastro', 'dysentery', 'acute diarrhea', 'acute diarrhoea', 'food poisoning'],
  },
  {
    condition: 'flu',
    patterns: [
      'upper respiratory',
      'viral uri',
      'urti',
      'pharyngitis',
      'rhinitis',
      'tonsillitis',
      'bronchitis',
      'sinusitis',
      'respiratory tract infection',
      'respiratory infection',
      'viral cough',
    ],
  },
  { condition: 'fever', patterns: ['pyrexia', 'febrile', 'viral syndrome', 'viral fever', 'fever'] },
];

function getTaxonomy() {
  // Lazy-require avoids circular dependency when surgeDetector.js loads statisticalDetector.js
  return require('./surgeDetector');
}

/**
 * Normalizes clinical free-text diagnoses from ConsultationSummary.summary_data.diagnosis
 * to canonical communicable surveillance conditions (returns '' if non-communicable).
 */
function normalizeClinicalDiagnosis(rawDiagnosis) {
  const { normalizeCondition, isCommunicable } = getTaxonomy();
  const lower = String(rawDiagnosis || '').toLowerCase().trim();
  if (!lower) return '';

  for (const entry of CLINICAL_DIAGNOSIS_ALIASES) {
    if (entry.patterns.some((pat) => lower.includes(pat))) {
      return isCommunicable(entry.condition) ? entry.condition : '';
    }
  }

  const normalized = normalizeCondition(lower);
  return isCommunicable(normalized) ? normalized : '';
}

/**
 * Estimates total prescribed units from a ConsultationSummary prescription item.
 */
function estimatePrescribedUnits(rxItem) {
  if (!rxItem) return 0;
  if (typeof rxItem === 'string') return 5;

  const freq = String(rxItem.frequency || '').toUpperCase();
  let dosesPerDay = 2;
  if (/\b(QID|4\s*TIMES)\b/.test(freq)) dosesPerDay = 4;
  else if (/\b(TDS|TID|THREE\s*TIMES)\b/.test(freq)) dosesPerDay = 3;
  else if (/\b(BD|BID|TWICE)\b/.test(freq)) dosesPerDay = 2;
  else if (/\b(OD|HS|ONCE|BEDTIME)\b/.test(freq)) dosesPerDay = 1;
  else if (/\b(SOS|PRN)\b/.test(freq)) dosesPerDay = 1;

  const dur = String(rxItem.duration || '').toLowerCase();
  let days = 3;
  const weekMatch = dur.match(/(\d+)\s*week/);
  const dayMatch = dur.match(/(\d+)\s*day/);
  if (weekMatch) days = Math.min(30, Math.max(1, Number(weekMatch[1]) * 7));
  else if (dayMatch) days = Math.min(30, Math.max(1, Number(dayMatch[1])));

  return dosesPerDay * days;
}

/**
 * Fetches deduplicated chat query counts per (pincode, condition).
 */
async function collectChatSignals({ ChatQueryLog, cutoff, includeSynthetic = false }) {
  if (!ChatQueryLog) return new Map();

  const { normalizeCondition, isCommunicable } = getTaxonomy();
  const matchFilter = {
    createdAt: { $gte: cutoff },
    pincode: { $exists: true, $ne: '' },
    detectedCondition: { $exists: true, $ne: '' },
  };
  if (!includeSynthetic) {
    matchFilter.isSynthetic = { $ne: true };
  }

  const pipeline = [
    { $match: matchFilter },
    {
      $group: {
        _id: {
          pincode: '$pincode',
          condition: '$detectedCondition',
          userId: { $ifNull: ['$userId', '$_id'] },
        },
        lastDetectedAt: { $max: '$createdAt' },
      },
    },
  ];

  const distinctTuples = await ChatQueryLog.aggregate(pipeline);
  const buckets = new Map();

  for (const row of distinctTuples) {
    const pincode = String(row._id?.pincode ?? row.pincode ?? '').trim();
    const rawCondition = row._id?.condition ?? row.condition;
    const userId = String(row._id?.userId ?? row.userId ?? '');
    if (!pincode || !rawCondition || !userId) continue;

    const condition = normalizeCondition(rawCondition);
    if (!isCommunicable(condition)) continue;

    const key = `${pincode}:::${condition}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        pincode,
        condition,
        users: new Set(),
        lastDetectedAt: new Date(0),
      };
      buckets.set(key, bucket);
    }

    bucket.users.add(userId);
    if (row.lastDetectedAt) {
      const dt = new Date(row.lastDetectedAt);
      if (dt > bucket.lastDetectedAt) bucket.lastDetectedAt = dt;
    }
  }

  return buckets;
}

/**
 * Fetches deduplicated verified ConsultationSummary diagnosis & prescription signals per (pincode, condition).
 */
async function collectConsultationSignals({ ConsultationSummary, cutoff }) {
  const buckets = new Map();
  if (!ConsultationSummary || typeof ConsultationSummary.find !== 'function') {
    return buckets;
  }

  const docs = await ConsultationSummary.find({
    pincode: { $exists: true, $ne: '' },
  }).lean();

  for (const doc of docs) {
    const pincode = String(doc.pincode || '').trim();
    if (!pincode) continue;

    const recordDate = new Date(doc.datetime || doc.createdAt || 0);
    if (Number.isNaN(recordDate.getTime()) || recordDate < cutoff) continue;

    const diagnoses = Array.isArray(doc.summary_data?.diagnosis)
      ? doc.summary_data.diagnosis
      : doc.summary_data?.diagnosis
        ? [doc.summary_data.diagnosis]
        : [];

    const matchedConditions = new Set();
    for (const diag of diagnoses) {
      const norm = normalizeClinicalDiagnosis(diag);
      if (norm) matchedConditions.add(norm);
    }

    if (matchedConditions.size === 0) continue;

    const patientKey = String(doc.patient_phonenumber || doc._id || '');
    const prescriptions = Array.isArray(doc.summary_data?.prescription) ? doc.summary_data.prescription : [];

    for (const condition of matchedConditions) {
      const key = `${pincode}:::${condition}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          pincode,
          condition,
          patients: new Set(),
          prescribedBySku: new Map(),
          lastDetectedAt: new Date(0),
        };
        buckets.set(key, bucket);
      }

      if (patientKey) bucket.patients.add(patientKey);
      if (recordDate > bucket.lastDetectedAt) bucket.lastDetectedAt = recordDate;

      for (const rx of prescriptions) {
        const rawMed = typeof rx === 'string'
          ? rx
          : `${rx?.medicine || ''} ${rx?.dosage || ''}`.trim();
        if (!rawMed) continue;

        const parsed = parseCanonicalMedicine(rawMed);
        if (!parsed.canonicalKey) continue;

        const existingSku = bucket.prescribedBySku.get(parsed.canonicalKey) || {
          canonicalKey: parsed.canonicalKey,
          medicineName: rawMed,
          count: 0,
          units: 0,
        };
        existingSku.count += 1;
        existingSku.units += estimatePrescribedUnits(rx);
        bucket.prescribedBySku.set(parsed.canonicalKey, existingSku);
      }
    }
  }

  return buckets;
}

/**
 * Spatial Empirical Bayes pooling across 3-digit pincode prefix (e.g. 560xxx)
 * when local sampleDays < SPATIAL_POOL_MIN_DAYS (7).
 */
function computeSpatialBaseline({ pincode, condition, localBaseline, allBaselines = [] }) {
  const prefix = String(pincode || '').slice(0, 3);
  const localSampleDays = Number(localBaseline?.sampleDays || 0);
  const sensitivityMultiplier = Number(localBaseline?.sensitivityMultiplier || 1.0);

  if (localSampleDays >= SPATIAL_POOL_MIN_DAYS) {
    return {
      baselineMean: Number(localBaseline.ewmaMean || 0),
      baselineVar: Math.max(Number(localBaseline.ewmaVariance || 0), MIN_VARIANCE_FLOOR),
      sampleDays: localSampleDays,
      pooledSampleDays: 0,
      baselineSource: 'local',
      sensitivityMultiplier,
    };
  }

  const peers = (allBaselines || []).filter((b) => {
    const bPrefix = b.pincodePrefix || String(b.pincode || '').slice(0, 3);
    return (
      bPrefix === prefix &&
      b.condition === condition &&
      String(b.pincode) !== String(pincode) &&
      Number(b.sampleDays || 0) > 0
    );
  });

  if (peers.length > 0) {
    let totalWeight = 0;
    let weightedMean = 0;
    let weightedVar = 0;

    for (const peer of peers) {
      const w = Number(peer.sampleDays || 0);
      totalWeight += w;
      weightedMean += Number(peer.ewmaMean || 0) * w;
      weightedVar += Number(peer.ewmaVariance || MIN_VARIANCE_FLOOR) * w;
    }

    const pooledMean = weightedMean / totalWeight;
    const pooledVar = Math.max(weightedVar / totalWeight, MIN_VARIANCE_FLOOR);

    if (localSampleDays === 0) {
      return {
        baselineMean: Number(pooledMean.toFixed(4)),
        baselineVar: Number(pooledVar.toFixed(4)),
        sampleDays: 0,
        pooledSampleDays: totalWeight,
        baselineSource: 'spatial_pooled',
        sensitivityMultiplier,
      };
    }

    const localWeight = localSampleDays / SPATIAL_POOL_MIN_DAYS;
    const blendedMean = localWeight * Number(localBaseline.ewmaMean || 0) + (1 - localWeight) * pooledMean;
    const blendedVar = localWeight * Number(localBaseline.ewmaVariance || MIN_VARIANCE_FLOOR) + (1 - localWeight) * pooledVar;

    return {
      baselineMean: Number(blendedMean.toFixed(4)),
      baselineVar: Number(Math.max(blendedVar, MIN_VARIANCE_FLOOR).toFixed(4)),
      sampleDays: localSampleDays,
      pooledSampleDays: totalWeight,
      baselineSource: 'blended_spatial',
      sensitivityMultiplier,
    };
  }

  if (localSampleDays > 0) {
    return {
      baselineMean: Number(localBaseline.ewmaMean || 0),
      baselineVar: Math.max(Number(localBaseline.ewmaVariance || 0), MIN_VARIANCE_FLOOR),
      sampleDays: localSampleDays,
      pooledSampleDays: 0,
      baselineSource: 'local_sparse',
      sensitivityMultiplier,
    };
  }

  return {
    baselineMean: 0,
    baselineVar: MIN_VARIANCE_FLOOR,
    sampleDays: 0,
    pooledSampleDays: 0,
    baselineSource: 'cold_start',
    sensitivityMultiplier,
  };
}

/**
 * CDC EARS C2 / Poisson-Gamma anomaly score with minimum variance floor and count floor.
 */
function scoreEarsC2PoissonGamma({
  weightedScore,
  baseline,
  threshold = 5,
  anomalyThreshold = DEFAULT_ANOMALY_THRESHOLD,
  minAbsoluteFloor = DEFAULT_MIN_ABSOLUTE_FLOOR,
}) {
  const baselineMean = Math.max(0, Number(baseline?.baselineMean || 0));
  const baselineVar = Math.max(Number(baseline?.baselineVar || 0), MIN_VARIANCE_FLOOR);
  const baselineExpected = Math.max(MIN_EXPECTED_FLOOR, baselineMean);

  // Poisson-Gamma conjugate posterior predictive variance with minimum variance floor
  const priorBeta = 2.0;
  const priorAlpha = Math.max(1.0, baselineExpected * priorBeta);
  const pgStd = Math.sqrt(baselineExpected + (baselineExpected * baselineExpected) / priorAlpha);
  const effectiveStd = Math.max(MIN_VARIANCE_FLOOR, Math.sqrt(baselineVar), pgStd);

  const rawZ = (weightedScore - baselineExpected) / effectiveStd;
  const anomalyScore = Math.max(0, Number(rawZ.toFixed(3)));

  const sensitivityMultiplier = Math.max(0.5, Number(baseline?.sensitivityMultiplier || 1.0));
  const effectiveAnomalyCutoff = Number((anomalyThreshold * sensitivityMultiplier).toFixed(3));
  const hasBaseline = baseline?.baselineSource !== 'cold_start';
  const effectiveCountFloor = hasBaseline ? minAbsoluteFloor : Math.max(minAbsoluteFloor, threshold);

  const isSurge = weightedScore >= effectiveCountFloor && (hasBaseline ? anomalyScore >= effectiveAnomalyCutoff : true);

  let severity = 'NONE';
  if (isSurge) {
    severity =
      weightedScore >= effectiveCountFloor * 2 || anomalyScore >= effectiveAnomalyCutoff * 1.75
        ? 'CRITICAL_SURGE'
        : 'ELEVATED_SURGE';
  }

  return {
    anomalyScore,
    baselineExpected: Number(baselineExpected.toFixed(3)),
    baselineVariance: Number(baselineVar.toFixed(3)),
    effectiveStd: Number(effectiveStd.toFixed(3)),
    effectiveAnomalyCutoff,
    effectiveCountFloor,
    isSurge,
    severity,
  };
}

/**
 * Deterministic outpatient regimen-multiplier SKU demand estimation (7-day horizon).
 * Explicitly avoids fabricated ML POS depletion claims.
 */
function estimateProjectedSkuDemand({ condition, weightedScore, windowHours = 24, prescribedSkus = [] }) {
  const { getRecommendedMedicines } = getTaxonomy();
  const windowDays = Math.max(1, Number(windowHours || 24) / 24);
  const dailyWeightedRate = weightedScore / windowDays;

  const rxByCanonical = new Map();
  for (const rx of prescribedSkus) {
    if (rx?.canonicalKey) {
      rxByCanonical.set(rx.canonicalKey, rx);
    }
  }

  const regimenList =
    CONDITION_REGIMEN_MULTIPLIERS[condition] ||
    getRecommendedMedicines(condition).map((med) => ({
      medicineName: med,
      unitsPerCase: 5,
      unitLabel: 'units',
    }));

  const seenCanonical = new Set();
  const projections = regimenList.map((entry) => {
    const parsed = parseCanonicalMedicine(entry.medicineName);
    const rxMatch = parsed.canonicalKey ? rxByCanonical.get(parsed.canonicalKey) : null;
    if (parsed.canonicalKey) seenCanonical.add(parsed.canonicalKey);

    return {
      medicineName: entry.medicineName,
      canonicalKey: parsed.canonicalKey,
      unitsPerCase: entry.unitsPerCase,
      unitLabel: entry.unitLabel,
      activeCohortDemand: Math.ceil(weightedScore * entry.unitsPerCase),
      projected7DayDemand: Math.ceil(dailyWeightedRate * 7 * entry.unitsPerCase),
      observedRxMentions: rxMatch?.count || 0,
      observedRxUnits: rxMatch?.units || 0,
      methodology: 'DETERMINISTIC_REGIMEN_PROXY',
    };
  });

  // Include any additional doctor-prescribed SKUs observed in consultations for this condition
  for (const rx of prescribedSkus) {
    if (!rx?.canonicalKey || seenCanonical.has(rx.canonicalKey)) continue;
    seenCanonical.add(rx.canonicalKey);
    const rxUnitsPerWindow = Math.max(1, rx.units || rx.count * 5);
    projections.push({
      medicineName: rx.medicineName,
      canonicalKey: rx.canonicalKey,
      unitsPerCase: Number((rxUnitsPerWindow / Math.max(1, rx.count)).toFixed(1)),
      unitLabel: 'units',
      activeCohortDemand: rxUnitsPerWindow,
      projected7DayDemand: Math.ceil((rxUnitsPerWindow / windowDays) * 7),
      observedRxMentions: rx.count,
      observedRxUnits: rx.units,
      methodology: 'OBSERVED_CONSULTATION_RX_PROXY',
    });
  }

  return projections;
}

/**
 * Estimates days-of-supply and 7-day projected shortfall against non-expired pharmacy stock.
 */
function estimatePharmacyDaysOfSupply(inventory = [], projectedSkuDemand = [], referenceDate = new Date()) {
  const activeBatches = [];
  for (const item of inventory || []) {
    const rawName = String(item?.medicineName || '').trim();
    if (!rawName || isBatchExpired(item.expiryDate, referenceDate)) continue;
    const parsed = parseCanonicalMedicine(rawName);
    if (!parsed.generic) continue;
    activeBatches.push({
      generic: parsed.generic,
      strength: parsed.strength,
      qty: Math.max(0, Number(item.quantity ?? item.currentQuantity ?? 0)),
    });
  }

  return projectedSkuDemand.map((sku) => {
    const target = parseCanonicalMedicine(sku.medicineName);
    const matching = activeBatches.filter((b) => {
      if (b.generic !== target.generic) return false;
      if (target.strength) return b.strength === target.strength;
      return true;
    });

    const currentUsableStock = matching.reduce((sum, b) => sum + b.qty, 0);
    const dailyEstimatedDemand = sku.projected7DayDemand / 7;
    const estimatedDaysOfSupply =
      dailyEstimatedDemand > 0 ? Number((currentUsableStock / dailyEstimatedDemand).toFixed(1)) : null;
    const projected7DayShortfall = Math.max(0, sku.projected7DayDemand - currentUsableStock);

    let shortageRisk = 'SUFFICIENT';
    if (currentUsableStock === 0 || (estimatedDaysOfSupply !== null && estimatedDaysOfSupply < 2)) {
      shortageRisk = 'CRITICAL';
    } else if (projected7DayShortfall > 0 || (estimatedDaysOfSupply !== null && estimatedDaysOfSupply < 7)) {
      shortageRisk = 'MODERATE';
    }

    return {
      medicineName: sku.medicineName,
      canonicalKey: sku.canonicalKey,
      currentUsableStock,
      projected7DayDemand: sku.projected7DayDemand,
      projected7DayShortfall,
      estimatedDaysOfSupply,
      shortageRisk,
      estimationNote: 'Deterministic regimen-multiplier proxy (no POS depletion feed)',
    };
  });
}

/**
 * Idempotently updates a baseline's dailyCounts and EWMA statistics for a UTC day.
 * Uses a 1-day guard band when >= 4 historical days exist (CDC EARS C2 style) so an active
 * outbreak does not immediately mask itself on subsequent intra-day runs.
 */
function computeUpdatedBaselineStats(existingBaseline, { dateStr, weightedScore, chatCount, consultationCount }) {
  const today = dateStr || new Date().toISOString().slice(0, 10);
  const existingDaily = Array.isArray(existingBaseline?.dailyCounts) ? existingBaseline.dailyCounts : [];

  const byDate = new Map();
  for (const entry of existingDaily) {
    if (entry && entry.date) {
      byDate.set(entry.date, {
        date: entry.date,
        count: Number(entry.count || 0),
        chatCount: Number(entry.chatCount || 0),
        consultationCount: Number(entry.consultationCount || 0),
      });
    }
  }

  byDate.set(today, {
    date: today,
    count: Number(weightedScore || 0),
    chatCount: Number(chatCount || 0),
    consultationCount: Number(consultationCount || 0),
  });

  const sortedDaily = Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_DAILY_HISTORY_DAYS);

  const historical = sortedDaily.filter((d) => d.date < today);
  if (historical.length === 0) {
    return {
      dailyCounts: sortedDaily,
      ewmaMean: Number(existingBaseline?.ewmaMean || 0),
      ewmaVariance: Math.max(Number(existingBaseline?.ewmaVariance || MIN_VARIANCE_FLOOR), MIN_VARIANCE_FLOOR),
      sampleDays: Number(existingBaseline?.sampleDays || 0),
    };
  }

  // CDC EARS C2 guard band: exclude most recent historical day when >= 4 prior days exist
  const guardSeries = historical.length >= 4 ? historical.slice(0, -1) : historical;
  let mean = guardSeries[0].count;
  let variance = MIN_VARIANCE_FLOOR;

  for (let i = 1; i < guardSeries.length; i += 1) {
    const val = guardSeries[i].count;
    const diff = val - mean;
    mean = EWMA_ALPHA * val + (1 - EWMA_ALPHA) * mean;
    variance = EWMA_ALPHA * (diff * diff) + (1 - EWMA_ALPHA) * variance;
  }

  return {
    dailyCounts: sortedDaily,
    ewmaMean: Number(mean.toFixed(4)),
    ewmaVariance: Number(Math.max(variance, MIN_VARIANCE_FLOOR).toFixed(4)),
    sampleDays: historical.length,
  };
}

/**
 * Full multi-signal surveillance evaluation returning both triggered alerts and all active assessments.
 */
async function evaluateStatisticalSurveillance({
  ChatQueryLog,
  ConsultationSummary = null,
  SurveillanceBaseline = null,
  threshold = 5,
  windowHours = 24,
  anomalyThreshold = DEFAULT_ANOMALY_THRESHOLD,
  minAbsoluteFloor = DEFAULT_MIN_ABSOLUTE_FLOOR,
  includeSynthetic = false,
}) {
  if (!ChatQueryLog) {
    throw new Error('ChatQueryLog model is required for statistical surveillance');
  }

  const { getRecommendedMedicines } = getTaxonomy();
  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const [chatBuckets, consultBuckets, allBaselines] = await Promise.all([
    collectChatSignals({ ChatQueryLog, cutoff, includeSynthetic }),
    collectConsultationSignals({ ConsultationSummary, cutoff }),
    SurveillanceBaseline && typeof SurveillanceBaseline.find === 'function'
      ? SurveillanceBaseline.find({}).lean()
      : Promise.resolve([]),
  ]);

  const baselineByKey = new Map();
  for (const b of allBaselines || []) {
    baselineByKey.set(`${b.pincode}:::${b.condition}`, b);
  }

  const allKeys = new Set([...chatBuckets.keys(), ...consultBuckets.keys()]);
  const assessments = [];

  for (const key of allKeys) {
    const chatBucket = chatBuckets.get(key);
    const consultBucket = consultBuckets.get(key);
    const pincode = chatBucket?.pincode || consultBucket?.pincode;
    const condition = chatBucket?.condition || consultBucket?.condition;
    if (!pincode || !condition) continue;

    const chatCount = chatBucket ? chatBucket.users.size : 0;
    const consultationCount = consultBucket ? consultBucket.patients.size : 0;
    const weightedScore = Number(
      (chatCount * CHAT_QUERY_WEIGHT + consultationCount * CONSULTATION_DIAGNOSIS_WEIGHT).toFixed(2)
    );
    if (weightedScore <= 0) continue;

    const prescribedSkus = consultBucket ? Array.from(consultBucket.prescribedBySku.values()) : [];
    const localBaseline = baselineByKey.get(key) || null;
    const spatialBaseline = computeSpatialBaseline({
      pincode,
      condition,
      localBaseline,
      allBaselines,
    });

    const score = scoreEarsC2PoissonGamma({
      weightedScore,
      baseline: spatialBaseline,
      threshold,
      anomalyThreshold,
      minAbsoluteFloor,
    });

    const projectedSkuDemand = estimateProjectedSkuDemand({
      condition,
      weightedScore,
      windowHours,
      prescribedSkus,
    });

    const lastChat = chatBucket?.lastDetectedAt || new Date(0);
    const lastConsult = consultBucket?.lastDetectedAt || new Date(0);
    const timestamp = lastChat > lastConsult ? lastChat : lastConsult;

    assessments.push({
      pincode,
      condition,
      chatCount,
      consultationCount,
      weightedScore,
      queryCount: Math.round(weightedScore),
      threshold,
      windowHours,
      anomalyScore: score.anomalyScore,
      baselineExpected: score.baselineExpected,
      baselineVariance: score.baselineVariance,
      effectiveStd: score.effectiveStd,
      baselineSource: spatialBaseline.baselineSource,
      sampleDays: spatialBaseline.sampleDays,
      sensitivityMultiplier: spatialBaseline.sensitivityMultiplier,
      effectiveAnomalyCutoff: score.effectiveAnomalyCutoff,
      effectiveCountFloor: score.effectiveCountFloor,
      feedbackStats: localBaseline?.feedbackStats || { confirmed: 0, restocked: 0, sufficient: 0, falseAlarm: 0 },
      isSurge: score.isSurge,
      severity: score.severity,
      recommendedMedicines: getRecommendedMedicines(condition),
      prescribedMedicines: prescribedSkus,
      projectedSkuDemand,
      detectionMethod: 'EARS_C2_POISSON_GAMMA',
      timestamp,
    });
  }

  assessments.sort((a, b) => b.anomalyScore - a.anomalyScore || b.weightedScore - a.weightedScore);
  const alerts = assessments.filter((item) => item.isSurge);

  return { alerts, assessments };
}

/**
 * Returns only triggered statistical surge alerts (compatible array shape with detectSurges()).
 */
async function detectStatisticalSurges(options) {
  const { alerts } = await evaluateStatisticalSurveillance(options);
  return alerts;
}

module.exports = {
  CHAT_QUERY_WEIGHT,
  CONSULTATION_DIAGNOSIS_WEIGHT,
  MIN_VARIANCE_FLOOR,
  MIN_EXPECTED_FLOOR,
  DEFAULT_ANOMALY_THRESHOLD,
  DEFAULT_MIN_ABSOLUTE_FLOOR,
  SPATIAL_POOL_MIN_DAYS,
  CONDITION_REGIMEN_MULTIPLIERS,
  normalizeClinicalDiagnosis,
  estimatePrescribedUnits,
  collectChatSignals,
  collectConsultationSignals,
  computeSpatialBaseline,
  scoreEarsC2PoissonGamma,
  estimateProjectedSkuDemand,
  estimatePharmacyDaysOfSupply,
  computeUpdatedBaselineStats,
  evaluateStatisticalSurveillance,
  detectStatisticalSurges,
};
