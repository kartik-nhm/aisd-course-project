/**
 * Shared Clinical Prescription Safety Utility
 * Enforces Schedule X restrictions, dosage format validation, duration bounds,
 * and Paracetamol hepatotoxicity thresholds.
 */

export const SCHEDULE_X_DRUGS = [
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

export const STANDARD_FREQUENCIES = [
  'OD (Once daily)',
  'BD (Twice daily)',
  'TDS (Three times daily)',
  'QID (Four times daily)',
  'SOS (As needed)',
  'HS (At bedtime)',
];

const DOSAGE_REGEX = /^\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|puffs?|drops?|tablets?|caps?|sachets?)$/i;
const DURATION_REGEX = /^(\d+)\s*(day|days|week|weeks)$/i;

/**
 * Checks whether a medicine name matches a restricted Schedule X / narcotic / psychotropic substance.
 * @param {string} medicineName
 * @returns {{ restricted: boolean, matchedSubstance: string | null, reason: string | null }}
 */
export function checkScheduleXDrug(medicineName) {
  const normalized = String(medicineName || '').toLowerCase().trim();
  if (!normalized) {
    return { restricted: false, matchedSubstance: null, reason: null };
  }

  for (const substance of SCHEDULE_X_DRUGS) {
    const pattern = new RegExp(`\\b${substance}\\b`, 'i');
    if (pattern.test(normalized) || normalized.includes(substance)) {
      return {
        restricted: true,
        matchedSubstance: substance,
        reason: `Schedule X / restricted controlled substance ("${substance}") cannot be prescribed via teleconsultation.`,
      };
    }
  }

  return { restricted: false, matchedSubstance: null, reason: null };
}

function getFrequencyMultiplier(frequency = '') {
  const freq = String(frequency || '').toLowerCase();
  if (/\bqid\b|four\s+times/.test(freq)) return 4;
  if (/\btds\b|\btid\b|three\s+times|thrice/.test(freq)) return 3;
  if (/\bbd\b|\bbid\b|twice/.test(freq)) return 2;
  return 1;
}

/**
 * Validates a single prescription line item for clinical and regulatory safety.
 * @param {{ medicine?: string, drug?: string, dosage?: string, frequency?: string, duration?: string }} item
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validatePrescriptionItem(item = {}) {
  const errors = [];
  const warnings = [];

  const medicine = String(item?.medicine || item?.drug || '').trim();
  const dosage = String(item?.dosage || '').trim();
  const duration = String(item?.duration || '').trim();
  const frequency = String(item?.frequency || '').trim();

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
    errors.push('Dosage must be numeric with a valid unit (e.g., 650mg, 5ml, 2 puffs).');
  }

  const durationMatch = duration.match(DURATION_REGEX);
  if (!duration || !durationMatch) {
    errors.push('Duration must specify 1–90 days (e.g., "5 days" or "2 weeks").');
  } else {
    const amount = Number(durationMatch[1]);
    const unit = durationMatch[2].toLowerCase();
    const totalDays = unit.startsWith('week') ? amount * 7 : amount;
    if (totalDays < 1 || totalDays > 90) {
      errors.push('Duration must be between 1 and 90 days.');
    }
  }

  // Paracetamol safety guard (>1000mg single dose or >4000mg daily)
  if (medicine && /paracetamol|acetaminophen|dolo|crocin|calpol/i.test(medicine) && dosageMatch) {
    const numericVal = parseFloat(dosage);
    const unitMatch = dosage.match(/(mg|g|mcg)/i);
    const unit = unitMatch ? unitMatch[1].toLowerCase() : '';
    let mgDose = null;
    if (unit === 'mg') mgDose = numericVal;
    else if (unit === 'g') mgDose = numericVal * 1000;
    else if (unit === 'mcg') mgDose = numericVal / 1000;

    if (mgDose !== null) {
      if (mgDose > 1000) {
        warnings.push(`Single Paracetamol dose (${mgDose}mg) exceeds recommended 1000mg maximum.`);
      }
      const dailyMg = mgDose * getFrequencyMultiplier(frequency);
      if (dailyMg > 4000) {
        warnings.push(`Estimated daily Paracetamol total (${dailyMg}mg) exceeds 4000mg hepatotoxicity limit.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
