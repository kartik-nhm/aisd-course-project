/**
 * Module 3: Automated Prescription & Clinical Records
 * Entry Point: index.js
 */

const { compilePrescriptionPDF } = require('./pdfCompiler');
const {
  sanitizePrescriptionItems,
  validateAndSanitizePrescription,
  validateDosageBounds,
  checkScheduleXExclusions,
  standardizeFrequency,
  FREQUENCY_MAP,
  SCHEDULE_X_DRUGS,
} = require('./dosageParser');
const { checkDrugAllergyConflict, DRUG_ALLERGY_MATRIX } = require('./allergyChecker');

module.exports = {
  compilePrescriptionPDF,
  sanitizePrescriptionItems,
  validateAndSanitizePrescription,
  validateDosageBounds,
  checkScheduleXExclusions,
  standardizeFrequency,
  FREQUENCY_MAP,
  SCHEDULE_X_DRUGS,
  checkDrugAllergyConflict,
  DRUG_ALLERGY_MATRIX,
};
