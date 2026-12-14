/**
 * Module 3: Automated Prescription & Clinical Records
 * File: dosageParser.js
 * 
 * Standardized regex sanitization and dosage parsers to structure medicine tables.
 */

const FREQUENCY_MAP = {
  od: 'Once daily (OD)',
  qd: 'Once daily (OD)',
  bd: 'Twice daily (BD)',
  bid: 'Twice daily (BD)',
  tds: 'Three times daily (TDS)',
  tid: 'Three times daily (TDS)',
  qid: 'Four times daily (QID)',
  sos: 'As needed (SOS)',
  prn: 'As needed (PRN)',
  stat: 'Immediately (STAT)',
  hs: 'At bedtime (HS)',
};

// SRS §5.5: Habit-forming / Schedule X narcotics excluded from telehealth e-prescriptions
const SCHEDULE_X_DRUGS = [
  'alprazolam',
  'diazepam',
  'lorazepam',
  'clonazepam',
  'zolpidem',
  'morphine',
  'codeine',
  'tramadol',
  'oxycodone',
  'fentanyl',
  'ketamine',
  'methylphenidate',
  'pethidine',
  'buprenorphine',
  'pentazocine',
];

const DOSAGE_REGEX = /^\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|puffs?|drops?|tablets?|caps?|sachets?)$/i;
const DURATION_REGEX = /^(\d+)\s*(day|days|week|weeks)$/i;
const PARACETAMOL_DAILY_LIMIT_MG = 4000;

function findScheduleXMatch(medicineName) {
  const name = String(medicineName || '').toLowerCase();
  if (!name) return null;
  return SCHEDULE_X_DRUGS.find((drug) => new RegExp(`\\b${drug}\\b`, 'i').test(name)) || null;
}

/**
 * Checks prescription items against Schedule X / habit-forming narcotic exclusions (SRS §5.5).
 */
function checkScheduleXExclusions(prescriptionItems = []) {
  if (!Array.isArray(prescriptionItems)) {
    return { hasScheduleX: false, excludedDrugs: [] };
  }

  const excludedDrugs = [];
  prescriptionItems.forEach((item, idx) => {
    const rawName = typeof item === 'string'
      ? item
      : String(item?.medicine || item?.drug || '');
    const matchedSubstance = findScheduleXMatch(rawName);
    if (matchedSubstance) {
      excludedDrugs.push({
        index: idx,
        medicine: rawName.trim(),
        matchedSubstance,
        reason: `Schedule X / habit-forming substance "${matchedSubstance}" is prohibited in remote telehealth prescriptions (SRS §5.5).`,
      });
    }
  });

  return {
    hasScheduleX: excludedDrugs.length > 0,
    excludedDrugs,
  };
}

/**
 * Standardizes common clinical Latin abbreviations into patient-readable instructions.
 */
function standardizeFrequency(frequencyStr) {
  if (!frequencyStr) return 'As directed by physician';
  const clean = frequencyStr.toLowerCase().replace(/[^a-z]/g, '');
  if (FREQUENCY_MAP[clean]) return FREQUENCY_MAP[clean];

  // Support compound strings like "TDS (Three times daily)"
  const prefixMatch = String(frequencyStr).trim().match(/^(od|qd|bd|bid|tds|tid|qid|sos|prn|stat|hs)\b/i);
  if (prefixMatch) {
    const mapped = FREQUENCY_MAP[prefixMatch[1].toLowerCase()];
    if (mapped) return mapped;
  }
  return frequencyStr;
}

function estimateDailyDoses(frequencyStr) {
  const freq = String(frequencyStr || '').toLowerCase();
  if (/\b(qid|four times)\b/.test(freq)) return 4;
  if (/\b(tds|tid|three times|thrice)\b/.test(freq)) return 3;
  if (/\b(bd|bid|twice)\b/.test(freq)) return 2;
  if (/\b(od|qd|once|hs|bedtime|stat)\b/.test(freq)) return 1;
  const hourly = freq.match(/every\s+(\d+)\s*h/);
  if (hourly) {
    const hrs = parseInt(hourly[1], 10);
    if (hrs > 0) return Math.max(1, Math.floor(24 / hrs));
  }
  return 1;
}

/**
 * Validates dosage format, duration bounds (1-90 days / 1-12 weeks), and daily Paracetamol limit (SRS §5.2).
 */
function validateDosageBounds(item = {}) {
  const warnings = [];
  const medicine = String(item.medicine || item.drug || 'Medication').trim();
  const dosage = String(item.dosage || item.dose || '').trim();
  const frequency = String(item.frequency || item.freq || '').trim();
  const duration = String(item.duration || '').trim();

  if (!DOSAGE_REGEX.test(dosage)) {
    warnings.push(`Invalid dosage format "${dosage || 'empty'}" for ${medicine}; expected numeric value with clinical unit (e.g. 500mg, 10ml).`);
  }

  const durMatch = duration.match(DURATION_REGEX);
  if (!durMatch) {
    warnings.push(`Invalid duration format "${duration || 'empty'}" for ${medicine}; expected days (1-90) or weeks (1-12).`);
  } else {
    const value = parseInt(durMatch[1], 10);
    const unit = durMatch[2].toLowerCase();
    const outOfBounds = unit.startsWith('day') ? (value < 1 || value > 90) : (value < 1 || value > 12);
    if (outOfBounds) {
      warnings.push(`Duration "${duration}" for ${medicine} is outside safe outpatient bounds (1-90 days or 1-12 weeks).`);
    }
  }

  if (/\b(paracetamol|acetaminophen|dolo|calpol|crocin)\b/i.test(medicine)) {
    const doseMatch = dosage.match(/^(\d+(?:\.\d+)?)\s*(mg|g)\b/i);
    if (doseMatch) {
      const singleDoseMg = doseMatch[2].toLowerCase() === 'g'
        ? parseFloat(doseMatch[1]) * 1000
        : parseFloat(doseMatch[1]);
      const dailyMg = singleDoseMg * estimateDailyDoses(frequency);
      if (dailyMg > PARACETAMOL_DAILY_LIMIT_MG) {
        warnings.push(`Daily Paracetamol dose (${dailyMg}mg/day) for ${medicine} exceeds safe ${PARACETAMOL_DAILY_LIMIT_MG}mg/day limit.`);
      }
    }
  }

  return { valid: warnings.length === 0, warnings };
}

function normalizePrescriptionItem(item, idx = 0) {
  if (typeof item === 'string') {
    const match = item.match(/^(.*?)\s+(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|puffs?|drops?|tablets?|caps?|sachets?))?\s*(od|qd|bd|bid|tds|tid|qid|sos|prn|stat|hs|once|twice|thrice)?\s*(.*)$/i);
    if (match) {
      const remainder = (match[4] || '').trim();
      const durExtract = remainder.match(/(?:^|\s)(?:x|for)?\s*(\d+\s*(?:days?|weeks?))\b/i);
      const duration = durExtract ? durExtract[1].trim() : (remainder || 'Complete course');
      const cleanedInstructions = durExtract
        ? remainder.replace(durExtract[0], '').trim()
        : '';

      return {
        id: idx + 1,
        medicine: match[1]?.trim() || item,
        dosage: match[2]?.trim() || 'Standard Dose',
        frequency: standardizeFrequency(match[3]),
        duration,
        instructions: cleanedInstructions || 'Take with warm water after food',
      };
    }
    return {
      id: idx + 1,
      medicine: item.trim(),
      dosage: 'As prescribed',
      frequency: 'As directed',
      duration: 'As directed',
      instructions: '',
    };
  }

  const rawFreq = item?.frequency || item?.freq;
  const rawDose = item?.dosage || item?.dose;
  return {
    id: idx + 1,
    medicine: String(item?.medicine || item?.drug || 'Medication').trim(),
    dosage: String(rawDose || 'Standard Dose').trim(),
    frequency: standardizeFrequency(rawFreq),
    duration: String(item?.duration || 'As directed').trim(),
    instructions: String(item?.instructions || '').trim(),
  };
}

/**
 * Validates bounds, excludes Schedule X narcotics, and normalizes prescription items.
 */
function validateAndSanitizePrescription(items = []) {
  if (!Array.isArray(items)) {
    return { items: [], excludedDrugs: [], validationWarnings: [] };
  }

  const excludedDrugs = [];
  const validationWarnings = [];
  const safeItems = [];

  items.forEach((rawItem, idx) => {
    const normalized = normalizePrescriptionItem(rawItem, idx);
    const matchedSubstance = findScheduleXMatch(normalized.medicine);

    if (matchedSubstance) {
      excludedDrugs.push({
        index: idx,
        medicine: normalized.medicine,
        matchedSubstance,
        reason: `Schedule X / habit-forming substance "${matchedSubstance}" excluded from telehealth prescription (SRS §5.5).`,
      });
      return;
    }

    const { warnings } = validateDosageBounds(normalized);
    if (warnings.length > 0) {
      normalized.warnings = warnings;
      validationWarnings.push(...warnings);
    }

    normalized.id = safeItems.length + 1;
    safeItems.push(normalized);
  });

  return {
    items: safeItems,
    excludedDrugs,
    validationWarnings,
  };
}

/**
 * Sanitizes and normalizes an array of prescription items, filtering out Schedule X drugs.
 */
function sanitizePrescriptionItems(items = []) {
  return validateAndSanitizePrescription(items).items;
}

module.exports = {
  sanitizePrescriptionItems,
  validateAndSanitizePrescription,
  validateDosageBounds,
  checkScheduleXExclusions,
  standardizeFrequency,
  FREQUENCY_MAP,
  SCHEDULE_X_DRUGS,
};
