/**
 * Module 5: Regional Pharmacy Early Alert System
 * File: pharmacyLocator.js
 *
 * Pure pincode-proximity ranking. Pharmacies carry no coordinates, so no distances
 * are produced. Proximity comes from Indian pincode structure only:
 *   tier 1 "Same pincode"  - exact match
 *   tier 2 "Nearby area"   - same first 3 digits (same sorting district)
 *   tier 3 "Wider region"  - same first 2 digits
 */

const { parseCanonicalMedicine, isBatchExpired } = require('./inventoryManager');

const PINCODE_REGEX = /^\d{6}$/;

const TIER_LABELS = {
  1: 'Same pincode',
  2: 'Nearby area',
  3: 'Wider region',
};

function isValidPincode(value) {
  return PINCODE_REGEX.test(String(value ?? '').trim());
}

/**
 * @returns {1|2|3|null} proximity tier, or null when unrelated / invalid.
 */
function getProximityTier(originPincode, candidatePincode) {
  const a = String(originPincode ?? '').trim();
  const b = String(candidatePincode ?? '').trim();
  if (!isValidPincode(a) || !isValidPincode(b)) return null;
  if (a === b) return 1;
  if (a.slice(0, 3) === b.slice(0, 3)) return 2;
  if (a.slice(0, 2) === b.slice(0, 2)) return 3;
  return null;
}

/**
 * Ranks pharmacies by proximity tier, then absolute numeric pincode difference, then name.
 * Pharmacies outside all tiers are dropped. Input is not mutated.
 * @returns {Array<{ pharmacy: object, tier: number, tierLabel: string, pincodeDifference: number }>}
 */
function rankPharmaciesByPincode(originPincode, pharmacies = [], { limit } = {}) {
  const origin = String(originPincode ?? '').trim();
  if (!isValidPincode(origin)) return [];

  const ranked = [];
  for (const pharmacy of pharmacies || []) {
    const tier = getProximityTier(origin, pharmacy?.pincode);
    if (!tier) continue;
    ranked.push({
      pharmacy,
      tier,
      tierLabel: TIER_LABELS[tier],
      pincodeDifference: Math.abs(Number(origin) - Number(String(pharmacy.pincode).trim())),
    });
  }

  ranked.sort(
    (x, y) =>
      x.tier - y.tier ||
      x.pincodeDifference - y.pincodeDifference ||
      String(x.pharmacy.name || '').localeCompare(String(y.pharmacy.name || ''), 'en', { sensitivity: 'base' })
  );

  const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : null;
  return max ? ranked.slice(0, max) : ranked;
}

/**
 * Public-safe availability for one requested medicine. Never exposes quantities.
 * Expired batches are ignored. Strength is enforced when the request names one.
 * @returns {'In stock'|'Low stock'|'Out of stock'|'Not listed'}
 */
function getMedicineAvailability(inventory = [], medicineName, referenceDate = new Date()) {
  const target = parseCanonicalMedicine(medicineName);
  if (!target.generic) return 'Not listed';

  let listed = false;
  let totalQty = 0;
  let minRequired = 0;

  for (const item of inventory || []) {
    const parsed = parseCanonicalMedicine(item?.medicineName);
    if (!parsed.generic || parsed.generic !== target.generic) continue;
    if (target.strength && parsed.strength !== target.strength) continue;
    if (isBatchExpired(item.expiryDate, referenceDate)) continue;
    listed = true;
    totalQty += Math.max(0, Number(item.quantity ?? 0));
    minRequired = Math.max(minRequired, Number(item.minimumRequired ?? 20));
  }

  if (!listed) return 'Not listed';
  if (totalQty <= 0) return 'Out of stock';
  if (totalQty <= minRequired) return 'Low stock';
  return 'In stock';
}

/**
 * Pharmacies in tier 2 only (same first 3 digits, different pincode), for alert reach.
 */
function selectNearbyAreaPharmacies(originPincode, pharmacies = []) {
  return rankPharmaciesByPincode(originPincode, pharmacies)
    .filter((entry) => entry.tier === 2)
    .map((entry) => entry.pharmacy);
}

module.exports = {
  TIER_LABELS,
  isValidPincode,
  getProximityTier,
  rankPharmaciesByPincode,
  getMedicineAvailability,
  selectNearbyAreaPharmacies,
};
