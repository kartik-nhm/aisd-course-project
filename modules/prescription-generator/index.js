/**
 * Module 3: Automated Prescription & Clinical Records
 * Entry Point: index.js
 */

const { compilePrescriptionPDF } = require('./pdfCompiler');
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
  STANDARD_FREQUENCIES,
  SCHEDULE_X_DRUGS,
} = require('./rxSafety');
const { checkDrugAllergyConflict, DRUG_ALLERGY_MATRIX } = require('./allergyChecker');

module.exports = {
  compilePrescriptionPDF,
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
  STANDARD_FREQUENCIES,
  SCHEDULE_X_DRUGS,
  checkDrugAllergyConflict,
  DRUG_ALLERGY_MATRIX,
};
