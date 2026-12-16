/**
 * Module 5: Regional Pharmacy Early Alert System
 * File: inventoryManager.js
 *
 * Manages pharmacy stock levels, canonical generic+strength matching,
 * expiry batch filtering, and regional stock deficit analysis.
 */

const MEDICINE_ALIAS_TABLE = {
  paracetamol: ['paracetamol', 'acetaminophen', 'dolo', 'crocin', 'calpol', 'pcm'],
  ors: ['ors', 'electral', 'oral rehydration salts', 'oral rehydration'],
  cetirizine: ['cetirizine', 'cetzine', 'zyrtec'],
  azithromycin: ['azithromycin', 'azithral', 'azee'],
  doxycycline: ['doxycycline', 'doxt'],
  cefixime: ['cefixime', 'zifi', 'taxim'],
  ondansetron: ['ondansetron', 'emeset', 'zofran'],
  loperamide: ['loperamide', 'imodium'],
  oseltamivir: ['oseltamivir', 'tamiflu'],
  ibuprofen: ['ibuprofen', 'brufen'],
  amoxicillin: ['amoxicillin', 'amoxil'],
  'mefenamic acid': ['mefenamic acid', 'meftal'],
};

const BRAND_DEFAULT_MG_REGEX = /\b(dolo|crocin|calpol|paracetamol|acetaminophen|pcm|azithromycin|cefixime|doxycycline|cetirizine|oseltamivir|ondansetron|loperamide|ibuprofen|amoxicillin)[-\s]+(\d{1,4}(?:\.\d+)?)\b/i;
const STRENGTH_WITH_UNIT_REGEX = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu)\b/i;
const PACKAGING_NOISE_REGEX = /\b(sachets?|tablets?|tabs?|capsules?|caps?|syrup|powder|electrolytes?|packs?|drops?|suspension)\b/gi;

/**
 * Parses a medicine string into canonical { generic, strength }.
 * Maps brand aliases (e.g. "Dolo 650" -> { generic: "paracetamol", strength: "650mg" },
 * "Electral" -> { generic: "ors", strength: "" }) and distinguishes strengths (500mg vs 650mg).
 *
 * @param {string} rawName
 * @returns {{ generic: string, strength: string, canonicalKey: string }}
 */
function parseCanonicalMedicine(rawName) {
  let cleaned = String(rawName || '')
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { generic: '', strength: '', canonicalKey: '' };
  }

  let strength = '';
  const unitMatch = cleaned.match(STRENGTH_WITH_UNIT_REGEX);
  if (unitMatch) {
    strength = `${unitMatch[1]}${unitMatch[2].toLowerCase()}`;
    cleaned = cleaned.replace(unitMatch[0], ' ');
  } else {
    const bareBrandMatch = cleaned.match(BRAND_DEFAULT_MG_REGEX);
    if (bareBrandMatch) {
      strength = `${bareBrandMatch[2]}mg`;
      cleaned = cleaned.replace(bareBrandMatch[2], ' ');
    }
  }

  const withoutPackaging = cleaned
    .replace(PACKAGING_NOISE_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let generic = withoutPackaging || cleaned;
  for (const [canonicalGeneric, aliases] of Object.entries(MEDICINE_ALIAS_TABLE)) {
    const matched = aliases.some((alias) => {
      const re = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      return re.test(withoutPackaging) || re.test(cleaned);
    });
    if (matched) {
      generic = canonicalGeneric;
      break;
    }
  }

  return {
    generic,
    strength,
    canonicalKey: strength ? `${generic} ${strength}` : generic,
  };
}

function isBatchExpired(expiryDate, now = new Date()) {
  if (!expiryDate) return false;
  const parsed = new Date(expiryDate);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed < now;
}

class InventoryManager {
  /**
   * Evaluates if a pharmacy's current non-expired inventory meets the surge recommendation.
   * Supports both canonical ({ quantity, minimumRequired }) and legacy ({ currentQuantity, minimumSafetyStock }) shapes.
   * @param {Array} currentInventory - Array of inventory items
   * @param {Array<string>} recommendedMedicines - List of medicines recommended for current surge
   * @param {Date} [referenceDate] - Optional reference date for expiry checks
   * @returns {object} Deficit analysis with restock suggestions
   */
  static analyzeStockDeficit(currentInventory = [], recommendedMedicines = [], referenceDate = new Date()) {
    const activeBatches = [];
    for (const item of currentInventory) {
      const rawName = String(item?.medicineName || '').trim();
      if (!rawName) continue;
      if (isBatchExpired(item.expiryDate, referenceDate)) {
        continue; // Ignore expired stock
      }
      const parsed = parseCanonicalMedicine(rawName);
      if (!parsed.generic) continue;
      activeBatches.push({
        rawName,
        generic: parsed.generic,
        strength: parsed.strength,
        qty: Math.max(0, Number(item.quantity ?? item.currentQuantity ?? 0)),
        minRequired: Number(item.minimumRequired ?? item.minimumSafetyStock ?? 20),
      });
    }

    const deficits = [];
    const satisfied = [];

    for (const med of recommendedMedicines) {
      const target = parseCanonicalMedicine(med);
      let foundQty = 0;
      let minRequired = 20;
      let matchedAny = false;

      const matchingBatches = activeBatches.filter((batch) => {
        if (batch.generic !== target.generic) return false;
        // If recommendation specifies a strength (e.g., 650mg vs 500mg), enforce exact strength match
        if (target.strength) {
          return batch.strength === target.strength;
        }
        return true;
      });

      if (matchingBatches.length > 0) {
        matchedAny = true;
        foundQty = matchingBatches.reduce((sum, b) => sum + b.qty, 0);
        minRequired = Math.max(...matchingBatches.map((b) => b.minRequired));
      }

      if (!matchedAny || foundQty < minRequired) {
        deficits.push({
          medicineName: med,
          canonicalGeneric: target.generic,
          canonicalStrength: target.strength,
          currentStock: foundQty,
          minimumRequired: minRequired,
          suggestedRestockQuantity: Math.max(50, minRequired - foundQty),
          urgency: foundQty === 0 ? 'CRITICAL' : 'MODERATE',
        });
      } else {
        satisfied.push({
          medicineName: med,
          canonicalGeneric: target.generic,
          canonicalStrength: target.strength,
          currentStock: foundQty,
          minimumRequired: minRequired,
          status: 'SUFFICIENT',
        });
      }
    }

    return {
      hasDeficits: deficits.length > 0,
      deficits,
      satisfied,
      totalRecommended: recommendedMedicines.length,
    };
  }
}

module.exports = {
  InventoryManager,
  parseCanonicalMedicine,
  isBatchExpired,
  MEDICINE_ALIAS_TABLE,
};
