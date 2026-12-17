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

const PINCODE_CENTROIDS = {
  '560001': { lat: 12.9756, lng: 77.6066 },
  '560034': { lat: 12.9352, lng: 77.6245 },
  '560038': { lat: 12.9784, lng: 77.6408 },
};

function extractCoordinates(pharmacy) {
  const lat = Number(pharmacy?.location?.lat ?? pharmacy?.lat ?? pharmacy?.latitude);
  const lng = Number(pharmacy?.location?.lng ?? pharmacy?.lng ?? pharmacy?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
    return { lat, lng };
  }
  const centroid = PINCODE_CENTROIDS[String(pharmacy?.pincode || '').trim()];
  return centroid || null;
}

/**
 * Great-circle Haversine distance in kilometers between two WGS-84 points.
 */
function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Ranks pharmacies by real Haversine distance when coordinates exist, falling back to pincode proximity.
 * @returns {Array<{ pharmacy: object, tier: number, tierLabel: string, distanceKm: number|null }>}
 */
function rankPharmaciesByCoordinates(originLat, originLng, pharmacies = [], { originPincode = '', limit } = {}) {
  const lat = Number(originLat);
  const lng = Number(originLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return [];
  }

  const cleanOriginPin = isValidPincode(originPincode) ? String(originPincode).trim() : '';
  const ranked = [];

  for (const pharmacy of pharmacies || []) {
    const coords = extractCoordinates(pharmacy);
    const distanceKm = coords
      ? Math.round(haversineDistanceKm(lat, lng, coords.lat, coords.lng) * 10) / 10
      : null;
    const pinTier = cleanOriginPin ? getProximityTier(cleanOriginPin, pharmacy?.pincode) : null;

    let tier = 3;
    if (pinTier === 1 || (distanceKm !== null && distanceKm <= 3)) {
      tier = 1;
    } else if (pinTier === 2 || (distanceKm !== null && distanceKm <= 12)) {
      tier = 2;
    }

    ranked.push({
      pharmacy,
      tier,
      tierLabel: TIER_LABELS[tier],
      distanceKm,
      pincodeDifference: cleanOriginPin
        ? Math.abs(Number(cleanOriginPin) - Number(String(pharmacy?.pincode || '0').trim() || 0))
        : 0,
    });
  }

  ranked.sort((x, y) => {
    const dx = x.distanceKm === null ? Number.POSITIVE_INFINITY : x.distanceKm;
    const dy = y.distanceKm === null ? Number.POSITIVE_INFINITY : y.distanceKm;
    if (dx !== dy) return dx - dy;
    return (
      x.tier - y.tier ||
      x.pincodeDifference - y.pincodeDifference ||
      String(x.pharmacy.name || '').localeCompare(String(y.pharmacy.name || ''), 'en', { sensitivity: 'base' })
    );
  });

  const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : null;
  return max ? ranked.slice(0, max) : ranked;
}

module.exports = {
  TIER_LABELS,
  isValidPincode,
  getProximityTier,
  rankPharmaciesByPincode,
  rankPharmaciesByCoordinates,
  haversineDistanceKm,
  getMedicineAvailability,
  selectNearbyAreaPharmacies,
};
