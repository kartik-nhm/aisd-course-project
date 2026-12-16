/**
 * Module 5: Regional Pharmacy Early Alert System
 * File: surgeDetector.js
 * 
 * Aggregates anonymized patient chatbot queries and clinical consultation logs
 * by medical condition and pincode over a sliding 24-hour window.
 * Fires alert events when frequency reaches or exceeds threshold X.
 */

const {
  CHAT_QUERY_WEIGHT,
  CONSULTATION_DIAGNOSIS_WEIGHT,
  collectConsultationSignals,
  computeSpatialBaseline,
  scoreEarsC2PoissonGamma,
  estimateProjectedSkuDemand,
  evaluateStatisticalSurveillance,
  detectStatisticalSurges,
} = require('./statisticalDetector');

const ESSENTIAL_MEDICINES_MAP = {
  dengue: ['Paracetamol 650mg', 'ORS Electral Sachets', 'Papaya Leaf Extract', 'IV Fluids (Normal Saline)'],
  malaria: ['Artemether + Lumefantrine', 'Chloroquine', 'Paracetamol 500mg'],
  flu: ['Oseltamivir 75mg', 'Paracetamol 500mg', 'Cetirizine 10mg', 'Saline Nasal Spray'],
  influenza: ['Oseltamivir 75mg', 'Paracetamol 500mg', 'Cetirizine 10mg', 'Steam Inhaler Packs'],
  fever: ['Paracetamol 650mg', 'Mefenamic Acid', 'ORS Sachets', 'Digital Thermometers'],
  covid: ['Azithromycin', 'Paracetamol 650mg', 'Vitamin C + Zinc Tablets', 'Pulse Oximeters', 'N95 Masks'],
  cholera: ['ORS Sachets', 'Zinc Sulfate', 'Doxycycline 100mg', 'IV Ringer Lactate'],
  typhoid: ['Cefixime 200mg', 'Azithromycin 500mg', 'Paracetamol 650mg', 'Probiotics'],
  gastroenteritis: ['ORS Electrolytes', 'Loperamide 2mg', 'Ondansetron 4mg', 'Probiotics'],
};

const VERNACULAR_SYNONYMS = {
  fever: ['bukhar', 'jwara', 'jwar', 'taap', 'shivering', 'pyrexia'],
  dengue: ['dengu', 'breakbone', 'platelet'],
  malaria: ['thandi', 'chills'],
  flu: ['khansi', 'kemmu', 'zukham', 'sardi', 'cough', 'cold'],
  typhoid: ['motijhara', 'enteric fever'],
  cholera: ['haiza', 'dast', 'loose motion'],
};

/**
 * Communicable syndromes eligible for epidemiological outbreak surveillance.
 * Non-communicable issues (trauma, migraine, tension headache, dysmenorrhea) are excluded.
 */
const COMMUNICABLE_CONDITIONS = new Set([
  'dengue',
  'malaria',
  'flu',
  'influenza',
  'fever',
  'covid',
  'cholera',
  'typhoid',
  'gastroenteritis',
  'stomach',
  'cough',
]);

const NON_COMMUNICABLE_CONDITIONS = new Set([
  'trauma_abdominal',
  'trauma_musculoskeletal',
  'trauma_injury',
  'migraine',
  'migraine_gastric',
  'headache',
  'menstruation',
  'muscle_pain',
  'back_pain',
  'chest_pain',
  'general',
  'general_triage',
  'greeting',
  'clarification_needed',
]);

function isCommunicable(condition) {
  const norm = normalizeCondition(condition);
  if (NON_COMMUNICABLE_CONDITIONS.has(norm)) return false;
  return COMMUNICABLE_CONDITIONS.has(norm);
}

/**
 * Standardizes disease / condition names for aggregation, supporting vernacular terms.
 */
function normalizeCondition(condition) {
  const lower = String(condition || '').toLowerCase().trim();

  // Check direct condition keys
  for (const key of Object.keys(ESSENTIAL_MEDICINES_MAP)) {
    if (lower.includes(key)) return key;
  }

  // Check vernacular synonyms
  for (const [key, synonyms] of Object.entries(VERNACULAR_SYNONYMS)) {
    if (synonyms.some((syn) => lower.includes(syn))) {
      return key;
    }
  }

  return lower || 'general-fever';
}

/**
 * Specific diseases that should win over a generic symptom label (fever, flu, cough...).
 * Only unambiguous terms are used, so loose words like "chills" or "platelet" never override.
 */
const SPECIFIC_DISEASE_TERMS = [
  { condition: 'dengue', terms: ['dengue', 'dengu', 'breakbone'] },
  { condition: 'malaria', terms: ['malaria', 'plasmodium'] },
  { condition: 'typhoid', terms: ['typhoid', 'enteric fever', 'motijhara'] },
  { condition: 'cholera', terms: ['cholera', 'haiza'] },
  { condition: 'covid', terms: ['covid', 'coronavirus', 'sars-cov-2'] },
];

const GENERIC_SYMPTOM_CONDITIONS = new Set(['fever', 'flu', 'influenza', 'cough', 'stomach', 'gastroenteritis']);

/**
 * Picks the condition to count for outbreak surveillance.
 * If the chatbot gave a generic label (e.g. "fever") but the patient's own message names a
 * specific disease (e.g. "my dengue fever..."), the specific disease is counted so one outbreak
 * is not split across two labels.
 */
function resolveSurveillanceCondition(label, rawText = '') {
  const normalized = normalizeCondition(label);
  if (!GENERIC_SYMPTOM_CONDITIONS.has(normalized)) return normalized;

  const lower = String(rawText || '').toLowerCase();
  for (const { condition, terms } of SPECIFIC_DISEASE_TERMS) {
    if (terms.some((term) => new RegExp(`\\b${term}\\b`).test(lower))) {
      return condition;
    }
  }
  return normalized;
}

/**
 * Suggests required pharmacy stock based on the surge disease.
 */
function getRecommendedMedicines(condition) {
  const key = normalizeCondition(condition);
  return ESSENTIAL_MEDICINES_MAP[key] || ['Paracetamol 500mg', 'ORS Sachets', 'Multivitamin Tablets'];
}

/**
 * Scans MongoDB query logs for the past 24 hours to find regions exceeding threshold X.
 * Normalizes conditions before deduplicating distinct users so vernacular variants merge accurately.
 * @param {object} ChatQueryLog - Mongoose Model for query logs
 * @param {number} threshold - Number of queries triggering surge alert (default: 5)
 * @param {number} windowHours - Sliding window in hours (default: 24)
 * @param {boolean} includeSynthetic - Whether to include simulated/synthetic surge logs (default: false)
 * @returns {Promise<Array>} Array of surge alert event objects
 */
async function detectSurges({
  ChatQueryLog,
  ConsultationSummary = null,
  SurveillanceBaseline = null,
  threshold = 5,
  windowHours = 24,
  includeSynthetic = false,
}) {
  if (!ChatQueryLog) {
    throw new Error('ChatQueryLog model is required for surge detection');
  }

  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const matchFilter = {
    createdAt: { $gte: cutoff },
    pincode: { $exists: true, $ne: '' },
    detectedCondition: { $exists: true, $ne: '' },
  };
  if (!includeSynthetic) {
    matchFilter.isSynthetic = { $ne: true };
  }

  // Stage 1: Reduce logs to unique (pincode, rawCondition, userId) tuples using DB indexes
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

  // Stage 2: Normalize conditions BEFORE grouping distinct users per (pincode, normalizedCondition)
  const buckets = new Map();
  for (const row of distinctTuples) {
    const pincode = String(row._id?.pincode ?? row.pincode ?? '').trim();
    const rawCondition = row._id?.condition ?? row.condition;
    const userId = String(row._id?.userId ?? row.userId ?? '');
    if (!pincode || !rawCondition || !userId) continue;

    const normalizedCondition = normalizeCondition(rawCondition);
    if (!isCommunicable(normalizedCondition)) continue;

    const bucketKey = `${pincode}:::${normalizedCondition}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        pincode,
        condition: normalizedCondition,
        users: new Set(),
        lastDetectedAt: row.lastDetectedAt ? new Date(row.lastDetectedAt) : new Date(0),
      };
      buckets.set(bucketKey, bucket);
    }

    bucket.users.add(userId);
    if (row.lastDetectedAt) {
      const candidateDate = new Date(row.lastDetectedAt);
      if (candidateDate > bucket.lastDetectedAt) {
        bucket.lastDetectedAt = candidateDate;
      }
    }
  }

  const rawAlerts = [];
  for (const bucket of buckets.values()) {
    const queryCount = bucket.users.size;
    if (queryCount < threshold) continue;
    rawAlerts.push({
      pincode: bucket.pincode,
      condition: bucket.condition,
      queryCount,
      threshold,
      windowHours,
      severity: queryCount >= threshold * 2 ? 'CRITICAL_SURGE' : 'ELEVATED_SURGE',
      recommendedMedicines: getRecommendedMedicines(bucket.condition),
      timestamp: bucket.lastDetectedAt,
    });
  }

  if (rawAlerts.length === 0) {
    return [];
  }

  // Enrich triggered surge alerts with statistical & demand-proxy fields without changing trigger contract
  const [consultBuckets, allBaselines] = await Promise.all([
    ConsultationSummary
      ? collectConsultationSignals({ ConsultationSummary, cutoff })
      : Promise.resolve(new Map()),
    SurveillanceBaseline && typeof SurveillanceBaseline.find === 'function'
      ? SurveillanceBaseline.find({}).lean()
      : Promise.resolve([]),
  ]);

  const baselineByKey = new Map();
  for (const b of allBaselines || []) {
    baselineByKey.set(`${b.pincode}:::${b.condition}`, b);
  }

  const alerts = rawAlerts.map((alert) => {
    const key = `${alert.pincode}:::${alert.condition}`;
    const consultBucket = consultBuckets.get(key);
    const chatCount = alert.queryCount;
    const consultationCount = consultBucket ? consultBucket.patients.size : 0;
    const weightedScore = Number(
      (chatCount * CHAT_QUERY_WEIGHT + consultationCount * CONSULTATION_DIAGNOSIS_WEIGHT).toFixed(2)
    );
    const prescribedSkus = consultBucket ? Array.from(consultBucket.prescribedBySku.values()) : [];
    const spatialBaseline = computeSpatialBaseline({
      pincode: alert.pincode,
      condition: alert.condition,
      localBaseline: baselineByKey.get(key) || null,
      allBaselines,
    });
    const stats = scoreEarsC2PoissonGamma({
      weightedScore,
      baseline: spatialBaseline,
      threshold,
    });
    const projectedSkuDemand = estimateProjectedSkuDemand({
      condition: alert.condition,
      weightedScore,
      windowHours,
      prescribedSkus,
    });

    return {
      ...alert,
      chatCount,
      consultationCount,
      weightedScore,
      anomalyScore: stats.anomalyScore,
      baselineExpected: stats.baselineExpected,
      projectedSkuDemand,
    };
  });

  return alerts.sort((a, b) => b.queryCount - a.queryCount);
}

module.exports = {
  detectSurges,
  detectStatisticalSurges,
  evaluateStatisticalSurveillance,
  normalizeCondition,
  resolveSurveillanceCondition,
  getRecommendedMedicines,
  isCommunicable,
  COMMUNICABLE_CONDITIONS,
  NON_COMMUNICABLE_CONDITIONS,
  ESSENTIAL_MEDICINES_MAP,
};
