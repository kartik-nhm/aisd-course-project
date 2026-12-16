/**
 * Module 3: Automated Prescription & Clinical Records
 * File: dosageParser.js
 *
 * Standardized regex sanitization and dosage parsers to structure medicine tables.
 * Delegates canonical safety rules to rxSafety.js to ensure single-source-of-truth parity.
 */

const {
  sanitizePrescriptionItems,
  validateAndSanitizePrescription,
  validateDosageBounds,
  validatePrescriptionItem,
  validateFullPrescription,
  checkScheduleXExclusions,
  checkScheduleXDrug,
  standardizeFrequency,
  normalizePrescriptionItem,
  FREQUENCY_MAP,
  SCHEDULE_X_DRUGS,
} = require('./rxSafety');

module.exports = {
  sanitizePrescriptionItems,
  validateAndSanitizePrescription,
  validateDosageBounds,
  validatePrescriptionItem,
  validateFullPrescription,
  checkScheduleXExclusions,
  checkScheduleXDrug,
  standardizeFrequency,
  normalizePrescriptionItem,
  FREQUENCY_MAP,
  SCHEDULE_X_DRUGS,
};
