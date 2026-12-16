/**
 * Module 3: Canonical Prescription Safety Engine
 * Unifies Schedule X narcotic/psychotropic exclusions, dosage & duration bounds,
 * Paracetamol hepatotoxicity guards, frequency standardization, and allergy conflict checks.
 */

const { checkDrugAllergyConflict } = require('./allergyChecker');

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

const STANDARD_FREQUENCIES = [
  'OD (Once daily)',
  'BD (Twice daily)',
  'TDS (Three times daily)',
  'QID (Four times daily)',
  'SOS (As needed)',
  'HS (At bedtime)',
];

// Canonical union of Schedule X / narcotic / psychotropic drugs excluded from teleconsultation e-Rx
const SCHEDULE_X_DRUGS = [
  'morphine',
  'oxycodone',
  'fentanyl',
  'hydromorphone',
  'methadone',
  'pethidine',
  'meperidine',
  'tramadol',
  'codeine',
  'buprenorphine',
  'tapentadol',
  'pentazocine',
  'alprazolam',
  'diazepam',
  'lorazepam',
  'clonazepam',
  'midazolam',
  'nitrazepam',
  'zolpidem',
  'zopiclone',
  'phenobarbital',
  'secobarbital',
  'ketamine',
  'amphetamine',
  'methylphenidate',
];

const DOSAGE_REGEX = /^\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|puffs?|drops?|tablets?|caps?|sachets?)$/i;
const DURATION_REGEX = /^(\d+)\s*(day|days|week|weeks)$/i;
const PARACETAMOL_DAILY_LIMIT_MG = 4000;
const PARACETAMOL_SINGLE_DOSE_LIMIT_MG = 1000;

function findScheduleXMatch(medicineName) {
  const normalized = String(medicineName || '').toLowerCase().trim();
  if (!normalized) return null;
  return (
    SCHEDULE_X_DRUGS.find((substance) => {
      const pattern = new RegExp(`\\b${substance}\\b`, 'i');
      return pattern.test(normalized) || normalized.includes(substance);
    }) || null
  );
}

/**
 * Checks whether a single medicine name matches a restricted Schedule X substance.
 * @param {string} medicineName
 * @returns {{ restricted: boolean, matchedSubstance: string | null, reason: string | null }}
 */
function checkScheduleXDrug(medicineName) {
  const matchedSubstance = findScheduleXMatch(medicineName);
  if (!matchedSubstance) {
    return { restricted: false, matchedSubstance: null, reason: null };
  }
  return {
    restricted: true,
    matchedSubstance,
    reason: `Schedule X / restricted controlled substance ("${matchedSubstance}") cannot be prescribed via teleconsultation.`,
  };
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

function computeParacetamolDailyMg(medicine, dosage, frequency) {
  if (!medicine || !/\b(paracetamol|acetaminophen|dolo|calpol|crocin)\b/i.test(medicine)) {
    return null;
  }
  const doseMatch = String(dosage || '').match(/^(\d+(?:\.\d+)?)\s*(mg|g|mcg)\b/i);
  if (!doseMatch) return null;

  const val = parseFloat(doseMatch[1]);
  const unit = doseMatch[2].toLowerCase();
  let singleDoseMg = val;
  if (unit === 'g') singleDoseMg = val * 1000;
  else if (unit === 'mcg') singleDoseMg = val / 1000;

  return {
    singleDoseMg,
    dailyMg: singleDoseMg * estimateDailyDoses(frequency),
  };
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

  const pcm = computeParacetamolDailyMg(medicine, dosage, frequency);
  if (pcm && pcm.dailyMg > PARACETAMOL_DAILY_LIMIT_MG) {
    warnings.push(`Daily Paracetamol dose (${pcm.dailyMg}mg/day) for ${medicine} exceeds safe ${PARACETAMOL_DAILY_LIMIT_MG}mg/day limit.`);
  }

  return { valid: warnings.length === 0, warnings };
}

/**
 * Canonical per-item clinical & regulatory validator matching frontend rx-safety.js semantics.
 * @param {object|string} rawItem
 * @returns {{ valid: boolean, errors: string[], warnings: string[], dailyParacetamolMg: number|null }}
 */
function validatePrescriptionItem(rawItem = {}) {
  const item = typeof rawItem === 'string' ? normalizePrescriptionItem(rawItem) : rawItem;
  const errors = [];
  const warnings = [];

  const medicine = String(item?.medicine || item?.drug || '').trim();
  const dosage = String(item?.dosage || item?.dose || '').trim();
  const duration = String(item?.duration || '').trim();
  const frequency = String(item?.frequency || item?.freq || '').trim();

  if (!medicine) {
    errors.push('Medicine name is required.');
  } else {
    const scheduleX = checkScheduleXDrug(medicine);
    if (scheduleX.restricted) {
      errors.push(scheduleX.reason);
    }
  }

  const dosageMatch = dosage.match(DOSAGE_REGEX);
  if (!dosage || !dosageMatch) {
    errors.push(`Invalid dosage format "${dosage || 'empty'}" for ${medicine || 'medication'}; must be numeric with a valid unit (e.g., 650mg, 5ml, 2 puffs).`);
  }

  const durationMatch = duration.match(DURATION_REGEX);
  if (!duration || !durationMatch) {
    errors.push(`Invalid duration "${duration || 'empty'}" for ${medicine || 'medication'}; must specify 1-90 days or 1-12 weeks.`);
  } else {
    const amount = Number(durationMatch[1]);
    const unit = durationMatch[2].toLowerCase();
    const outOfBounds = unit.startsWith('week') ? (amount < 1 || amount > 12) : (amount < 1 || amount > 90);
    if (outOfBounds) {
      errors.push(`Duration "${duration}" for ${medicine || 'medication'} is outside safe outpatient bounds (1-90 days or 1-12 weeks).`);
    }
  }

  let dailyParacetamolMg = null;
  if (medicine && dosageMatch) {
    const pcm = computeParacetamolDailyMg(medicine, dosage, frequency);
    if (pcm) {
      dailyParacetamolMg = pcm.dailyMg;
      if (pcm.singleDoseMg > PARACETAMOL_SINGLE_DOSE_LIMIT_MG) {
        warnings.push(`Single Paracetamol dose (${pcm.singleDoseMg}mg) exceeds recommended ${PARACETAMOL_SINGLE_DOSE_LIMIT_MG}mg maximum.`);
      }
      if (pcm.dailyMg > PARACETAMOL_DAILY_LIMIT_MG) {
        warnings.push(`Estimated daily Paracetamol total (${pcm.dailyMg}mg/day) exceeds ${PARACETAMOL_DAILY_LIMIT_MG}mg hepatotoxicity limit.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    dailyParacetamolMg,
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

/**
 * Canonical full prescription safety validation combining Schedule X exclusions,
 * item dosage/duration/Paracetamol checks, and patient drug allergy cross-reactivity.
 *
 * @param {Array<object|string>} items
 * @param {string|Array<string>} patientAllergies
 * @param {{ allergyOverride?: boolean }} options
 */
function validateFullPrescription(items = [], patientAllergies = '', options = {}) {
  const inputItems = Array.isArray(items) ? items : [];
  const { items: sanitizedItems, excludedDrugs, validationWarnings } = validateAndSanitizePrescription(inputItems);

  const itemResults = inputItems.map((rawItem, index) => {
    const res = validatePrescriptionItem(rawItem);
    const medicine = typeof rawItem === 'string'
      ? normalizePrescriptionItem(rawItem, index).medicine
      : String(rawItem?.medicine || rawItem?.drug || '').trim();
    return {
      index,
      medicine,
      ...res,
    };
  });

  const itemErrors = itemResults.flatMap((r) => r.errors);
  const itemWarnings = itemResults.flatMap((r) => r.warnings);
  const hasHepatotoxicityRisk = itemResults.some(
    (r) => r.dailyParacetamolMg !== null && r.dailyParacetamolMg > PARACETAMOL_DAILY_LIMIT_MG
  );

  const allergyAnalysis = checkDrugAllergyConflict(patientAllergies, sanitizedItems);
  const allowAllergyOverride = Boolean(options?.allergyOverride);

  const criticalErrors = [...itemErrors];
  if (hasHepatotoxicityRisk) {
    const hepatotoxicityMsgs = itemWarnings.filter((w) => /hepatotoxicity|4000mg/i.test(w));
    criticalErrors.push(...hepatotoxicityMsgs);
  }
  if (!allowAllergyOverride && allergyAnalysis.criticalCount > 0) {
    for (const conflict of allergyAnalysis.conflicts) {
      if (conflict.risk === 'CRITICAL' || conflict.risk === 'HIGH') {
        criticalErrors.push(`Allergy conflict (${conflict.risk}): ${conflict.drug} vs recorded allergy "${conflict.allergyMatch}".`);
      }
    }
  }

  const allWarnings = Array.from(new Set([...validationWarnings, ...itemWarnings]));
  const uniqueErrors = Array.from(new Set(criticalErrors));
  const isValid = excludedDrugs.length === 0 && uniqueErrors.length === 0;

  return {
    valid: isValid,
    canSign: isValid,
    items: sanitizedItems,
    excludedDrugs,
    errors: uniqueErrors,
    warnings: allWarnings,
    validationWarnings,
    itemResults,
    allergyAnalysis,
  };
}

module.exports = {
  SCHEDULE_X_DRUGS,
  STANDARD_FREQUENCIES,
  FREQUENCY_MAP,
  DOSAGE_REGEX,
  DURATION_REGEX,
  PARACETAMOL_DAILY_LIMIT_MG,
  checkScheduleXDrug,
  checkScheduleXExclusions,
  standardizeFrequency,
  estimateDailyDoses,
  normalizePrescriptionItem,
  validateDosageBounds,
  validatePrescriptionItem,
  validateAndSanitizePrescription,
  sanitizePrescriptionItems,
  validateFullPrescription,
};
