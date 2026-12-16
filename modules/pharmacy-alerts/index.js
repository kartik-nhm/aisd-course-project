/**
 * Module 5: Regional Pharmacy Early Alert System
 * Entry Point: index.js
 */

const {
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
} = require('./surgeDetector');
const {
  CONDITION_REGIMEN_MULTIPLIERS,
  normalizeClinicalDiagnosis,
  estimateProjectedSkuDemand,
  estimatePharmacyDaysOfSupply,
  computeUpdatedBaselineStats,
  computeSpatialBaseline,
  scoreEarsC2PoissonGamma,
} = require('./statisticalDetector');
const { broadcastStompAlert, sendEmailAdvisory, processAndDispatchAlerts } = require('./alertDispatcher');
const {
  InventoryManager,
  parseCanonicalMedicine,
  isBatchExpired,
  MEDICINE_ALIAS_TABLE,
} = require('./inventoryManager');
const pharmacyLocator = require('./pharmacyLocator');

module.exports = {
  ...pharmacyLocator,
  detectSurges,
  detectStatisticalSurges,
  evaluateStatisticalSurveillance,
  normalizeCondition,
  resolveSurveillanceCondition,
  normalizeClinicalDiagnosis,
  getRecommendedMedicines,
  isCommunicable,
  COMMUNICABLE_CONDITIONS,
  NON_COMMUNICABLE_CONDITIONS,
  ESSENTIAL_MEDICINES_MAP,
  CONDITION_REGIMEN_MULTIPLIERS,
  estimateProjectedSkuDemand,
  estimatePharmacyDaysOfSupply,
  computeUpdatedBaselineStats,
  computeSpatialBaseline,
  scoreEarsC2PoissonGamma,
  broadcastStompAlert,
  sendEmailAdvisory,
  processAndDispatchAlerts,
  InventoryManager,
  parseCanonicalMedicine,
  isBatchExpired,
  MEDICINE_ALIAS_TABLE,
};
