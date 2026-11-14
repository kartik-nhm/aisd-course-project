/**
 * Module 5: Regional Pharmacy Early Alert System
 * File: surgeDetector.js
 * 
 * Aggregates anonymized patient chatbot queries and clinical consultation logs
 * by medical condition and pincode over a sliding 24-hour window.
 * Fires alert events when frequency reaches or exceeds threshold X.
 */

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
 * Suggests required pharmacy stock based on the surge disease.
 */
function getRecommendedMedicines(condition) {
  const key = normalizeCondition(condition);
  return ESSENTIAL_MEDICINES_MAP[key] || ['Paracetamol 500mg', 'ORS Sachets', 'Multivitamin Tablets'];
}

/**
 * Scans MongoDB query logs for the past 24 hours to find regions exceeding threshold X.
 * @param {object} ChatQueryLog - Mongoose Model for query logs
 * @param {number} threshold - Number of queries triggering surge alert (default: 5)
 * @param {number} windowHours - Sliding window in hours (default: 24)
 * @returns {Promise<Array>} Array of surge alert event objects
 */
async function detectSurges({ ChatQueryLog, threshold = 5, windowHours = 24 }) {
  if (!ChatQueryLog) {
    throw new Error('ChatQueryLog model is required for surge detection');
  }

  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const pipeline = [
    {
      $match: {
        createdAt: { $gte: cutoff },
        pincode: { $exists: true, $ne: '' },
        detectedCondition: { $exists: true, $ne: '' },
      },
    },
    // Deduplication step: unique patient per condition & pincode in the window
    {
      $group: {
        _id: {
          pincode: '$pincode',
          condition: '$detectedCondition',
          userId: { $ifNull: ['$userId', '$_id'] },
        },
        lastDetectedAt: { $max: '$createdAt' },
        sampleQuery: { $first: '$queryText' },
      },
    },
    // Aggregate distinct patient count per pincode & condition
    {
      $group: {
        _id: {
          pincode: '$_id.pincode',
          condition: '$_id.condition',
        },
        queryCount: { $sum: 1 },
        sampleQueries: { $push: '$sampleQuery' },
        lastDetectedAt: { $max: '$lastDetectedAt' },
      },
    },
    {
      $match: {
        queryCount: { $gte: threshold },
      },
    },
    {
      $project: {
        _id: 0,
        pincode: '$_id.pincode',
        condition: '$_id.condition',
        queryCount: 1,
        lastDetectedAt: 1,
      },
    },
  ];

  const results = await ChatQueryLog.aggregate(pipeline);

  return results
    .filter((record) => isCommunicable(record.condition))
    .map((record) => {
      const condition = normalizeCondition(record.condition);
      return {
        pincode: record.pincode,
        condition,
        queryCount: record.queryCount,
        threshold,
        windowHours,
        severity: record.queryCount >= threshold * 2 ? 'CRITICAL_SURGE' : 'ELEVATED_SURGE',
        recommendedMedicines: getRecommendedMedicines(condition),
        timestamp: record.lastDetectedAt || new Date(),
      };
    });
}

module.exports = {
  detectSurges,
  normalizeCondition,
  getRecommendedMedicines,
  isCommunicable,
  COMMUNICABLE_CONDITIONS,
  NON_COMMUNICABLE_CONDITIONS,
  ESSENTIAL_MEDICINES_MAP,
};
