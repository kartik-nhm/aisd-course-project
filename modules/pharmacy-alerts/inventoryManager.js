/**
 * Module 5: Regional Pharmacy Early Alert System
 * File: inventoryManager.js
 *
 * Manages pharmacy stock levels, low-stock thresholds, and regional availability lookup.
 */

class InventoryManager {
  /**
   * Evaluates if a pharmacy's current inventory meets the surge recommendation.
   * Supports both canonical ({ quantity, minimumRequired }) and legacy ({ currentQuantity, minimumSafetyStock }) shapes.
   * @param {Array} currentInventory - Array of inventory items
   * @param {Array<string>} recommendedMedicines - List of medicines recommended for current surge
   * @returns {object} Deficit analysis with restock suggestions
   */
  static analyzeStockDeficit(currentInventory = [], recommendedMedicines = []) {
    const stockMap = new Map();
    for (const item of currentInventory) {
      const key = String(item.medicineName || '').toLowerCase().trim();
      if (!key) continue;
      stockMap.set(key, {
        qty: Number(item.quantity ?? item.currentQuantity ?? 0),
        minRequired: Number(item.minimumRequired ?? item.minimumSafetyStock ?? 20),
      });
    }

    const deficits = [];
    const satisfied = [];

    for (const med of recommendedMedicines) {
      const normalizedMed = String(med || '').toLowerCase().trim();
      let foundQty = 0;
      let minRequired = 20;
      let matchedKey = null;

      for (const [invName, stockInfo] of stockMap.entries()) {
        if (invName.includes(normalizedMed) || normalizedMed.includes(invName)) {
          foundQty = stockInfo.qty;
          minRequired = stockInfo.minRequired;
          matchedKey = invName;
          break;
        }
      }

      if (matchedKey === null || foundQty < minRequired) {
        deficits.push({
          medicineName: med,
          currentStock: foundQty,
          minimumRequired: minRequired,
          suggestedRestockQuantity: Math.max(50, minRequired - foundQty),
          urgency: foundQty === 0 ? 'CRITICAL' : 'MODERATE',
        });
      } else {
        satisfied.push({
          medicineName: med,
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
};
