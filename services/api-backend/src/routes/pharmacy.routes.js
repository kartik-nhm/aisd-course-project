/**
 * Pharmacy & Regional Surge Alert Routes
 * Connects Module 5 (Regional Pharmacy Early Alert System) with the REST API.
 */

const express = require('express');
const Pharmacy = require('../models/Pharmacy');
const ChatQueryLog = require('../models/ChatQueryLog');
const PharmacyAlert = require('../models/PharmacyAlert');
const {
  attachAuth,
  requireAuth,
  requireRoleIfAuthenticated,
  recordAuditLog,
} = require('../middleware/auth');
const { env } = require('../config/env');

// Import domain Module 5: Regional Pharmacy Alert System
const {
  detectSurges,
  processAndDispatchAlerts,
  normalizeCondition,
  InventoryManager,
} = require('../../../../modules/pharmacy-alerts');

const router = express.Router();
router.use(attachAuth);

const ALERT_DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000;

function getStompBroker(req) {
  return req.app.get('stompBroker');
}

/**
 * Shared 6-hour PharmacyAlert deduplication + STOMP/Resend dispatch helper.
 * Used consistently across /log-query, /evaluate-surges, /simulate-surge, and chat.routes.js.
 */
async function dispatchDeduplicatedSurgeAlerts({
  alerts = [],
  stompBroker = null,
  resendApiKey = env.RESEND_API_KEY,
  senderEmail = env.RESEND_SENDER_EMAIL,
}) {
  const createdAlerts = [];
  const deduplicatedAlerts = [];
  const dispatchResults = [];
  const cutoff = new Date(Date.now() - ALERT_DEDUP_WINDOW_MS);

  for (const alert of alerts) {
    const existingAlert = await PharmacyAlert.findOne({
      pincode: alert.pincode,
      condition: alert.condition,
      status: 'ACTIVE',
      createdAt: { $gte: cutoff },
    }).lean();

    if (existingAlert) {
      await PharmacyAlert.updateOne(
        { _id: existingAlert._id },
        {
          $set: {
            queryCount: alert.queryCount,
            severity: alert.severity,
            recommendedMedicines: alert.recommendedMedicines,
          },
        }
      );
      deduplicatedAlerts.push(existingAlert);
      continue;
    }

    const generatedAlertId = alert.alertId || `alert-${alert.pincode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const enrichedAlert = { ...alert, alertId: generatedAlertId };

    const perAlertDispatch = await processAndDispatchAlerts({
      alerts: [enrichedAlert],
      stompBroker,
      PharmacyModel: Pharmacy,
      resendApiKey,
      senderEmail,
    });

    const created = await PharmacyAlert.create({
      alertId: generatedAlertId,
      pincode: alert.pincode,
      condition: alert.condition,
      queryCount: alert.queryCount,
      threshold: alert.threshold,
      severity: alert.severity,
      recommendedMedicines: alert.recommendedMedicines,
      status: 'ACTIVE',
      dispatchedToCount: perAlertDispatch[0]?.recipientsCount || 0,
      createdAt: new Date(),
    });

    createdAlerts.push(created);
    dispatchResults.push(...perAlertDispatch);
  }

  return { createdAlerts, deduplicatedAlerts, dispatchResults };
}

function resolveTargetPharmacyEmail(req, res) {
  const requestedEmail = String(req.body?.email || req.query?.email || req.auth?.email || '').toLowerCase().trim();
  if (!requestedEmail) {
    res.status(400).json({ error: 'Pharmacy email is required' });
    return null;
  }
  if (req.auth && req.auth.role === 'pharmacist' && req.auth.email) {
    const authEmail = String(req.auth.email).toLowerCase().trim();
    if (requestedEmail !== authEmail) {
      res.status(403).json({ message: 'Forbidden: Pharmacists can only manage their own pharmacy' });
      return null;
    }
  }
  return requestedEmail;
}

/**
 * List registered pharmacies (optionally filtered by ?pincode=).
 */
router.get('/list', async (req, res) => {
  try {
    const { pincode } = req.query;
    const filter = {};
    if (pincode) filter.pincode = String(pincode).trim();
    const pharmacies = await Pharmacy.find(filter).lean();
    return res.json({ success: true, count: pharmacies.length, pharmacies });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Get inventory for a pharmacy by ?email= or authenticated pharmacist email.
 */
router.get('/inventory', async (req, res) => {
  try {
    const email = String(req.query?.email || req.auth?.email || '').toLowerCase().trim();
    if (!email) {
      return res.status(400).json({ error: 'Pharmacy email is required' });
    }

    const pharmacy = await Pharmacy.findOne({ email }).lean();
    if (!pharmacy) {
      return res.status(404).json({ error: 'Pharmacy record not found' });
    }

    return res.json({
      success: true,
      pharmacyName: pharmacy.name,
      email: pharmacy.email,
      pincode: pharmacy.pincode,
      inventory: pharmacy.inventory || [],
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Add or upsert an inventory item for the pharmacist's store.
 */
router.post('/inventory/items', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = resolveTargetPharmacyEmail(req, res);
    if (!email) return;

    const { medicineName, quantity, minimumRequired = 20, batchNumber = '', expiryDate = null } = req.body || {};
    if (!medicineName || !String(medicineName).trim()) {
      return res.status(400).json({ error: 'medicineName is required' });
    }
    if (quantity !== undefined && (Number.isNaN(Number(quantity)) || Number(quantity) < 0)) {
      return res.status(400).json({ error: 'quantity must be a non-negative number' });
    }

    const pharmacy = await Pharmacy.findOne({ email }).lean();
    if (!pharmacy) {
      return res.status(404).json({ error: 'Pharmacy record not found' });
    }

    const normalizedName = String(medicineName).trim();
    const inventory = Array.isArray(pharmacy.inventory) ? [...pharmacy.inventory] : [];
    const existingIdx = inventory.findIndex(
      (item) => String(item.medicineName || '').toLowerCase().trim() === normalizedName.toLowerCase()
    );

    const newItem = {
      medicineName: normalizedName,
      quantity: Number(quantity ?? 0),
      minimumRequired: Number(minimumRequired ?? 20),
      batchNumber: String(batchNumber || ''),
      expiryDate: expiryDate ? new Date(expiryDate) : null,
    };

    if (existingIdx !== -1) {
      inventory[existingIdx] = { ...inventory[existingIdx], ...newItem };
    } else {
      inventory.push(newItem);
    }

    const updated = await Pharmacy.findOneAndUpdate(
      { _id: pharmacy._id },
      { $set: { inventory } },
      { new: true }
    );

    await recordAuditLog({
      userId: req.auth.subject || email,
      userRole: req.auth.role,
      action: existingIdx !== -1 ? 'UPDATE_PHARMACY_INVENTORY' : 'ADD_PHARMACY_INVENTORY',
      resourceType: 'Pharmacy',
      resourceId: String(pharmacy._id),
      details: { email, medicineName: normalizedName, quantity: newItem.quantity },
    });

    return res.status(existingIdx !== -1 ? 200 : 201).json({
      success: true,
      item: newItem,
      inventory: updated.inventory || [],
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Update quantity, minimum threshold, batch, or expiry of an existing inventory item.
 */
router.patch('/inventory/items/:medicineName', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = resolveTargetPharmacyEmail(req, res);
    if (!email) return;

    const targetMed = decodeURIComponent(req.params.medicineName || '').trim();
    const pharmacy = await Pharmacy.findOne({ email }).lean();
    if (!pharmacy) {
      return res.status(404).json({ error: 'Pharmacy record not found' });
    }

    const inventory = Array.isArray(pharmacy.inventory) ? [...pharmacy.inventory] : [];
    const idx = inventory.findIndex(
      (item) => String(item.medicineName || '').toLowerCase().trim() === targetMed.toLowerCase()
    );
    if (idx === -1) {
      return res.status(404).json({ error: `Inventory item "${targetMed}" not found` });
    }

    const body = req.body || {};
    const currentItem = { ...inventory[idx] };
    if (body.delta !== undefined) {
      currentItem.quantity = Math.max(0, Number(currentItem.quantity || 0) + Number(body.delta));
    } else if (body.quantity !== undefined) {
      if (Number.isNaN(Number(body.quantity)) || Number(body.quantity) < 0) {
        return res.status(400).json({ error: 'quantity must be a non-negative number' });
      }
      currentItem.quantity = Number(body.quantity);
    }
    if (body.minimumRequired !== undefined) currentItem.minimumRequired = Number(body.minimumRequired);
    if (body.batchNumber !== undefined) currentItem.batchNumber = String(body.batchNumber);
    if (body.expiryDate !== undefined) currentItem.expiryDate = body.expiryDate ? new Date(body.expiryDate) : null;

    inventory[idx] = currentItem;

    const updated = await Pharmacy.findOneAndUpdate(
      { _id: pharmacy._id },
      { $set: { inventory } },
      { new: true }
    );

    await recordAuditLog({
      userId: req.auth.subject || email,
      userRole: req.auth.role,
      action: 'PATCH_PHARMACY_INVENTORY',
      resourceType: 'Pharmacy',
      resourceId: String(pharmacy._id),
      details: { email, medicineName: currentItem.medicineName, quantity: currentItem.quantity },
    });

    return res.json({ success: true, item: currentItem, inventory: updated.inventory || [] });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Remove an inventory item by medicineName.
 */
router.delete('/inventory/items/:medicineName', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = resolveTargetPharmacyEmail(req, res);
    if (!email) return;

    const targetMed = decodeURIComponent(req.params.medicineName || '').trim();
    const pharmacy = await Pharmacy.findOne({ email }).lean();
    if (!pharmacy) {
      return res.status(404).json({ error: 'Pharmacy record not found' });
    }

    const inventory = Array.isArray(pharmacy.inventory) ? pharmacy.inventory : [];
    const remaining = inventory.filter(
      (item) => String(item.medicineName || '').toLowerCase().trim() !== targetMed.toLowerCase()
    );

    if (remaining.length === inventory.length) {
      return res.status(404).json({ error: `Inventory item "${targetMed}" not found` });
    }

    const updated = await Pharmacy.findOneAndUpdate(
      { _id: pharmacy._id },
      { $set: { inventory: remaining } },
      { new: true }
    );

    await recordAuditLog({
      userId: req.auth.subject || email,
      userRole: req.auth.role,
      action: 'DELETE_PHARMACY_INVENTORY',
      resourceType: 'Pharmacy',
      resourceId: String(pharmacy._id),
      details: { email, medicineName: targetMed },
    });

    return res.json({ success: true, deleted: targetMed, inventory: updated.inventory || [] });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Transition alert status: ACTIVE -> ACKNOWLEDGED | RESOLVED (or ACKNOWLEDGED -> RESOLVED).
 */
router.patch('/alerts/:alertId/status', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const { alertId } = req.params;
    const nextStatus = String(req.body?.status || '').toUpperCase().trim();
    if (!['ACKNOWLEDGED', 'RESOLVED'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Status must be ACKNOWLEDGED or RESOLVED' });
    }

    const existing = await PharmacyAlert.findOne({
      $or: [{ alertId }, { _id: alertId }],
    }).lean();

    if (!existing) {
      return res.status(404).json({ error: 'Pharmacy alert not found' });
    }

    if (existing.status === 'RESOLVED' && nextStatus !== 'RESOLVED') {
      return res.status(400).json({ error: 'Resolved alerts cannot revert to ACKNOWLEDGED' });
    }

    const updated = await PharmacyAlert.findOneAndUpdate(
      { _id: existing._id },
      { $set: { status: nextStatus } },
      { new: true }
    );

    await recordAuditLog({
      userId: req.auth.subject || req.auth.email,
      userRole: req.auth.role,
      action: 'UPDATE_ALERT_STATUS',
      resourceType: 'PharmacyAlert',
      resourceId: String(existing.alertId || existing._id),
      details: { previousStatus: existing.status, nextStatus, pincode: existing.pincode },
    });

    const broker = getStompBroker(req);
    if (broker && typeof broker.broadcastToTopic === 'function') {
      const statusPayload = {
        type: 'ALERT_STATUS_UPDATED',
        alertId: updated.alertId,
        pincode: updated.pincode,
        status: updated.status,
        timestamp: new Date().toISOString(),
      };
      broker.broadcastToTopic(`/topic/pharmacy/alerts/${updated.pincode}`, statusPayload);
      broker.broadcastToTopic('/topic/pharmacy/alerts', statusPayload);
    }

    return res.json({ success: true, alert: updated });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Log incoming patient chatbot query with detected condition & pincode.
 * Automatically runs surge check if query threshold is reached.
 */
router.post('/log-query', async (req, res) => {
  try {
    const { queryText, condition, pincode, language, userId } = req.body;
    if (!queryText || !pincode) {
      return res.status(400).json({ error: 'queryText and pincode are required' });
    }

    const detectedCondition = normalizeCondition(condition || queryText);

    const logEntry = await ChatQueryLog.create({
      queryText,
      detectedCondition,
      pincode: String(pincode).trim(),
      detectedLanguage: language || 'English',
      userId: userId || 'anonymous',
    });

    const alerts = await detectSurges({
      ChatQueryLog,
      threshold: env.PHARMACY_SURGE_THRESHOLD,
      windowHours: env.PHARMACY_SURGE_WINDOW_HOURS,
    });

    const matchingAlert = alerts.find((a) => a.pincode === String(pincode).trim());
    let dispatchSummary = null;

    if (matchingAlert) {
      const { dispatchResults } = await dispatchDeduplicatedSurgeAlerts({
        alerts: [matchingAlert],
        stompBroker: getStompBroker(req),
      });
      dispatchSummary = dispatchResults.length > 0 ? dispatchResults : null;
    }

    return res.json({
      success: true,
      logId: logEntry._id,
      condition: detectedCondition,
      surgeDetected: Boolean(matchingAlert),
      dispatchSummary,
    });
  } catch (error) {
    console.error('[PharmacyRoute] log-query failed:', error);
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Manually or periodically evaluate regional surges across all pincodes.
 */
router.post('/evaluate-surges', async (req, res) => {
  try {
    const alerts = await detectSurges({
      ChatQueryLog,
      threshold: env.PHARMACY_SURGE_THRESHOLD,
      windowHours: env.PHARMACY_SURGE_WINDOW_HOURS,
    });

    const { dispatchResults } = await dispatchDeduplicatedSurgeAlerts({
      alerts,
      stompBroker: getStompBroker(req),
    });

    return res.json({
      totalSurgesDetected: alerts.length,
      alerts,
      dispatchResults,
    });
  } catch (error) {
    console.error('[PharmacyRoute] evaluate-surges error:', error);
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Get alerts for a pharmacist dashboard (optional ?pincode= and ?status=; defaults to ACTIVE, ALL returns all).
 */
router.get('/alerts', async (req, res) => {
  try {
    const { pincode, status } = req.query;
    const filter = {};
    if (!status) {
      filter.status = 'ACTIVE';
    } else if (String(status).toUpperCase() !== 'ALL') {
      filter.status = String(status).toUpperCase().trim();
    }
    if (pincode) filter.pincode = String(pincode).trim();

    const alerts = await PharmacyAlert.find(filter).sort({ createdAt: -1 }).limit(50).lean();
    return res.json({ alerts });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Register or update pharmacy store details and inventory.
 */
router.post('/register', requireRoleIfAuthenticated(['pharmacist', 'admin']), async (req, res) => {
  try {
    const { name, email, phone, pincode, licenseNumber, address, inventory } = req.body;
    if (!name || !email || !pincode || !licenseNumber) {
      return res.status(400).json({ error: 'Missing required pharmacy fields' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (req.auth && req.auth.role === 'pharmacist' && req.auth.email && normalizedEmail !== req.auth.email.toLowerCase()) {
      return res.status(403).json({ message: 'Forbidden: Pharmacists can only update their own pharmacy registration' });
    }

    const updated = await Pharmacy.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $set: {
          name,
          phone,
          pincode: String(pincode).trim(),
          licenseNumber,
          address: address || '',
          ...(inventory ? { inventory } : {}),
        },
      },
      { upsert: true, new: true }
    );

    return res.json({ success: true, pharmacy: updated });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Check stock deficit for a pharmacy against the latest regional surge advisory.
 */
router.get('/inventory/deficit-check', requireRoleIfAuthenticated(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = String(req.query?.email || req.auth?.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Pharmacy email is required' });

    if (req.auth && req.auth.role === 'pharmacist' && req.auth.email && email !== req.auth.email.toLowerCase()) {
      return res.status(403).json({ message: 'Forbidden: Pharmacists can only inspect their own pharmacy stock' });
    }

    const pharmacy = await Pharmacy.findOne({ email }).lean();
    if (!pharmacy) return res.status(404).json({ error: 'Pharmacy record not found' });

    const activeAlerts = await PharmacyAlert.find({ pincode: pharmacy.pincode, status: 'ACTIVE' }).lean();

    const allRecommended = new Set();
    for (const alert of activeAlerts) {
      for (const med of alert.recommendedMedicines || []) {
        allRecommended.add(med);
      }
    }

    const recommendedList = allRecommended.size > 0
      ? Array.from(allRecommended)
      : ['Paracetamol 650mg', 'ORS Electral Sachets', 'Cetirizine 10mg'];

    const analysis = InventoryManager.analyzeStockDeficit(pharmacy.inventory, recommendedList);

    return res.json({
      pincode: pharmacy.pincode,
      activeSurgesCount: activeAlerts.length,
      analysis,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Simulate surge queries for testing and demonstration.
 */
router.post('/simulate-surge', async (req, res) => {
  try {
    const { pincode = '560001', condition = 'fever', count = 5 } = req.body;
    const normCond = normalizeCondition(condition);

    for (let i = 0; i < count; i++) {
      await ChatQueryLog.create({
        queryText: `Simulated query #${i + 1} for ${normCond} symptoms in pincode ${pincode}`,
        detectedCondition: normCond,
        pincode: String(pincode).trim(),
        detectedLanguage: 'English',
        isVernacular: false,
        userId: `sim-user-${i + 1}`,
        createdAt: new Date(),
      });
    }

    const alerts = await detectSurges({
      ChatQueryLog,
      threshold: env.PHARMACY_SURGE_THRESHOLD || 5,
      windowHours: env.PHARMACY_SURGE_WINDOW_HOURS || 24,
    });

    const matchingAlert = alerts.find((a) => a.pincode === String(pincode).trim() && a.condition === normCond);
    let dispatchSummary = null;

    if (matchingAlert) {
      const { dispatchResults } = await dispatchDeduplicatedSurgeAlerts({
        alerts: [matchingAlert],
        stompBroker: getStompBroker(req),
      });
      dispatchSummary = dispatchResults;
    }

    return res.json({
      success: true,
      simulatedCount: count,
      pincode,
      condition: normCond,
      surgeDetected: Boolean(matchingAlert),
      alert: matchingAlert,
      dispatchSummary,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.dispatchDeduplicatedSurgeAlerts = dispatchDeduplicatedSurgeAlerts;

module.exports = router;
