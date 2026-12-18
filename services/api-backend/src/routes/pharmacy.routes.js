/**
 * Pharmacy & Regional Surge Alert Routes
 * Connects Module 5 (Regional Pharmacy Early Alert System) with the REST API.
 */

const crypto = require('crypto');
const express = require('express');
const Pharmacy = require('../models/Pharmacy');
const ChatQueryLog = require('../models/ChatQueryLog');
const PharmacyAlert = require('../models/PharmacyAlert');
const ConsultationSummary = require('../models/ConsultationSummary');
const SurveillanceBaseline = require('../models/SurveillanceBaseline');
const InventoryMovement = require('../models/InventoryMovement');
const {
  attachAuth,
  requireAuth,
  recordAuditLog,
} = require('../middleware/auth');
const { env } = require('../config/env');
const { createRateLimiter } = require('../middleware/rateLimit');
const { detectRedFlags } = require('../../../../modules/multilingual-chatbot/redFlags');

// Import domain Module 5: Regional Pharmacy Alert System
const {
  detectSurges,
  processAndDispatchAlerts,
  normalizeCondition,
  resolveSurveillanceCondition,
  InventoryManager,
  parseCanonicalMedicine,
  evaluateStatisticalSurveillance,
  estimatePharmacyDaysOfSupply,
  isValidPincode,
  rankPharmaciesByPincode,
  rankPharmaciesByCoordinates,
  getMedicineAvailability,
} = require('../../../../modules/pharmacy-alerts');

const router = express.Router();
router.use(attachAuth);

const ALERT_DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000;
const ALLOWED_OUTCOME_REASONS = new Set([
  'CONFIRMED_SHORTAGE',
  'RESTOCKED',
  'ALREADY_SUFFICIENT',
  'FALSE_ALARM',
]);
const ALLOWED_MOVEMENT_SOURCES = new Set(['MANUAL', 'RESTOCK', 'ALERT_ACTION', 'AGENT']);
const OUTCOME_STAT_FIELD = {
  CONFIRMED_SHORTAGE: 'confirmed',
  RESTOCKED: 'restocked',
  ALREADY_SUFFICIENT: 'sufficient',
  FALSE_ALARM: 'falseAlarm',
};

function resolveMovementSource(req) {
  if (req.agentActor) return 'AGENT';
  const explicit = String(req.body?.source || '').toUpperCase().trim();
  if (ALLOWED_MOVEMENT_SOURCES.has(explicit)) return explicit;
  if (req.body?.alertId) return 'ALERT_ACTION';
  return 'MANUAL';
}

async function recordInventoryMovement({
  pharmacyEmail,
  pincode = '',
  medicineName,
  delta,
  previousQty,
  newQty,
  source = 'MANUAL',
  batchNumber = '',
  expiryDate = null,
}) {
  const parsed = parseCanonicalMedicine(medicineName);
  return InventoryMovement.create({
    pharmacyEmail: String(pharmacyEmail || '').toLowerCase().trim(),
    pincode: String(pincode || '').trim(),
    medicineName: String(medicineName || '').trim(),
    canonicalKey: parsed.canonicalKey || String(medicineName || '').toLowerCase().trim(),
    delta: Number(delta || 0),
    previousQty: Number(previousQty || 0),
    newQty: Number(newQty || 0),
    source,
    batchNumber: String(batchNumber || ''),
    expiryDate: expiryDate ? new Date(expiryDate) : null,
    createdAt: new Date(),
  });
}

async function recordAlertFeedbackBaseline({ pincode, condition, outcomeReason }) {
  const statKey = OUTCOME_STAT_FIELD[outcomeReason];
  if (!statKey || !pincode || !condition) return null;

  const normCond = normalizeCondition(condition);
  const existing = await SurveillanceBaseline.findOne({ pincode, condition: normCond }).lean();

  const currentStats = {
    confirmed: Number(existing?.feedbackStats?.confirmed || 0),
    restocked: Number(existing?.feedbackStats?.restocked || 0),
    sufficient: Number(existing?.feedbackStats?.sufficient || 0),
    falseAlarm: Number(existing?.feedbackStats?.falseAlarm || 0),
  };
  currentStats[statKey] += 1;

  let nextMultiplier = Number(existing?.sensitivityMultiplier || 1.0);
  if (outcomeReason === 'FALSE_ALARM' && currentStats.falseAlarm >= 2) {
    // Conservatively raise anomaly cutoff when repeated false alarms occur
    nextMultiplier = Math.min(2.0, Number((nextMultiplier + 0.15).toFixed(2)));
  } else if (
    (outcomeReason === 'CONFIRMED_SHORTAGE' || outcomeReason === 'RESTOCKED') &&
    nextMultiplier > 1.0
  ) {
    nextMultiplier = Math.max(1.0, Number((nextMultiplier - 0.1).toFixed(2)));
  }

  return SurveillanceBaseline.findOneAndUpdate(
    { pincode, condition: normCond },
    {
      $set: {
        pincode,
        pincodePrefix: String(pincode).slice(0, 3),
        condition: normCond,
        feedbackStats: currentStats,
        sensitivityMultiplier: nextMultiplier,
        lastUpdatedAt: new Date(),
      },
      $setOnInsert: {
        ewmaMean: 0,
        ewmaVariance: 1.0,
        dailyCounts: [],
        sampleDays: 0,
      },
    },
    { upsert: true, new: true }
  );
}

// Bounded in-memory idempotency store (with in-flight deduplication)
const MAX_IDEMPOTENCY_ENTRIES = 1000;
const idempotencyCache = new Map();
const inFlightIdempotency = new Map();

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function exactMedicineRegex(name) {
  return new RegExp(`^${escapeRegex(String(name || '').trim())}$`, 'i');
}

function getIdempotencyKey(req) {
  return String(req.headers['idempotency-key'] || req.body?.idempotencyKey || '').trim();
}

async function withIdempotency(req, scope, handler) {
  const key = getIdempotencyKey(req);
  if (!key) {
    return handler();
  }

  const cacheKey = `${req.method}:${scope}:${req.auth?.subject || 'anon'}:${key}`;
  if (idempotencyCache.has(cacheKey)) {
    const cached = idempotencyCache.get(cacheKey);
    return { status: cached.status, body: { ...cached.body, idempotentReplay: true } };
  }

  if (inFlightIdempotency.has(cacheKey)) {
    const shared = await inFlightIdempotency.get(cacheKey);
    return { status: shared.status, body: { ...shared.body, idempotentReplay: true } };
  }

  const execPromise = (async () => {
    const result = await handler();
    if (result.status >= 200 && result.status < 300) {
      if (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
        const oldest = idempotencyCache.keys().next().value;
        idempotencyCache.delete(oldest);
      }
      idempotencyCache.set(cacheKey, result);
    }
    return result;
  })();

  inFlightIdempotency.set(cacheKey, execPromise);
  try {
    return await execPromise;
  } finally {
    inFlightIdempotency.delete(cacheKey);
  }
}

const logQueryLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: 'Too many requests. Please wait a minute and try again.',
});

/**
 * Surveillance identity is the verified JWT subject only. A client-supplied userId, IP address
 * or User-Agent is never used, so requests cannot be spoofed into extra "distinct patients".
 */
function computeSurveillanceUserHash(req) {
  if (!req.auth?.subject) return null;
  const dayBucket = new Date().toISOString().slice(0, 10);
  return crypto
    .createHmac('sha256', `${env.SURVEILLANCE_SALT_SECRET}:${dayBucket}`)
    .update(`auth:${req.auth.subject}`)
    .digest('hex')
    .slice(0, 32);
}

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
  resendApiKey = env.PHARMACY_ALERT_EMAIL_ENABLED ? env.RESEND_API_KEY : '',
  senderEmail = env.RESEND_SENDER_EMAIL,
  isSynthetic = false,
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
      isSynthetic: isSynthetic ? true : { $ne: true },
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
      neighbourReach: env.PHARMACY_ALERT_NEIGHBOUR_REACH,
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
      isSynthetic: Boolean(isSynthetic),
      dispatchedToCount: perAlertDispatch[0]?.recipientsCount || 0,
      createdAt: new Date(),
    });

    createdAlerts.push(created);
    dispatchResults.push(...perAlertDispatch);
  }

  return { createdAlerts, deduplicatedAlerts, dispatchResults };
}

/** Names (no quantities) of medicines a pharmacy has in stock and not expired, for public 'what is available' answers. */
function inStockNames(inventory = [], now = new Date(), limit = 8) {
  return (Array.isArray(inventory) ? inventory : [])
    .filter((item) => Number(item?.quantity) > 0 && (!item?.expiryDate || new Date(item.expiryDate) > now))
    .map((item) => String(item.medicineName || '').trim())
    .filter(Boolean)
    .slice(0, limit);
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
 * What a caller may see of a pharmacy record.
 * Everyone: name, address, phone, pincode (what is on the shop sign).
 * A pharmacist additionally sees their own store's email, licence and alert setting.
 * An administrator sees the full record. Stock levels are never listed here:
 * a pharmacist reads their own stock through GET /inventory.
 */
function toVisiblePharmacy(pharmacy, auth) {
  const role = String(auth?.role || '').toLowerCase();
  if (role === 'admin') return pharmacy;
  const visible = {
    _id: pharmacy._id,
    name: pharmacy.name,
    address: pharmacy.address || '',
    phone: pharmacy.phone,
    pincode: pharmacy.pincode,
  };
  const authEmail = String(auth?.email || '').toLowerCase().trim();
  if (role === 'pharmacist' && authEmail && String(pharmacy.email || '').toLowerCase() === authEmail) {
    visible.email = pharmacy.email;
    visible.licenseNumber = pharmacy.licenseNumber;
    visible.alertNotificationsEnabled = pharmacy.alertNotificationsEnabled !== false;
    visible.isOwnStore = true;
  }
  return visible;
}

/**
 * List registered pharmacies (optionally filtered by ?pincode=). Fields depend on the caller.
 */
router.get('/list', async (req, res) => {
  try {
    const { pincode } = req.query;
    const filter = {};
    if (pincode) filter.pincode = String(pincode).trim();
    const pharmacies = await Pharmacy.find(filter).lean();
    const visible = pharmacies.map((p) => toVisiblePharmacy(p, req.auth));
    return res.json({ success: true, count: visible.length, pharmacies: visible });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

async function reverseGeocodeCoordinates(lat, lng) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    if (typeof timer.unref === 'function') timer.unref();

    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SmartTelehealthPlatform/1.0' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { pincode: '', area: '' };

    const data = await res.json().catch(() => null);
    const addr = data?.address || {};
    const rawPostcode = String(addr.postcode || '').replace(/\s+/g, '');
    const pincodeMatch = rawPostcode.match(/\b\d{6}\b/);
    const areaParts = [addr.suburb || addr.neighbourhood || addr.road, addr.city || addr.town || addr.state_district].filter(Boolean);
    return {
      pincode: pincodeMatch ? pincodeMatch[0] : '',
      area: areaParts.slice(0, 2).join(', '),
    };
  } catch (_err) {
    return { pincode: '', area: '' };
  }
}

/**
 * Public pharmacy finder ranked by browser coordinates (Haversine distance) or pincode proximity.
 * Same access level as GET /list (no auth required) so patients can use it.
 * Exposes only name, address, phone, pincode, tier, optional distanceKm, and coarse availability label.
 */
router.get('/nearby', async (req, res) => {
  try {
    const rawLat = req.query.lat;
    const rawLng = req.query.lng;
    const hasLat = rawLat !== undefined && String(rawLat).trim() !== '';
    const hasLng = rawLng !== undefined && String(rawLng).trim() !== '';
    const rawPincode = String(req.query.pincode || '').trim();

    const medicines = String(req.query.medicines || '')
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean)
      .slice(0, 10);

    const parsedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 50) : 20;
    const now = new Date();

    if (hasLat || hasLng) {
      const lat = Number(rawLat);
      const lng = Number(rawLng);
      if (!hasLat || !hasLng || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return res.status(400).json({ error: 'Valid lat and lng coordinates are required' });
      }

      let resolvedPincode = isValidPincode(rawPincode) ? rawPincode : '';
      let resolvedArea = '';
      if (!resolvedPincode && process.env.NODE_ENV !== 'test') {
        const geo = await reverseGeocodeCoordinates(lat, lng);
        resolvedPincode = geo.pincode;
        resolvedArea = geo.area;
      }

      const candidates = await Pharmacy.find({}).lean();
      const ranked = rankPharmaciesByCoordinates(lat, lng, candidates, {
        originPincode: resolvedPincode,
        limit,
      });

      const pharmacies = ranked.map(({ pharmacy, tier, tierLabel, distanceKm }) => {
        const entry = {
          tier,
          tierLabel,
          name: pharmacy.name,
          address: pharmacy.address || '',
          phone: pharmacy.phone || '',
          pincode: pharmacy.pincode,
          ...(distanceKm !== null ? { distanceKm } : {}),
        };
        if (medicines.length) {
          entry.availability = medicines.map((medicine) => ({
            medicine,
            status: getMedicineAvailability(pharmacy.inventory || [], medicine, now),
          }));
        } else {
          entry.inStock = inStockNames(pharmacy.inventory, now);
        }
        return entry;
      });

      return res.json({
        success: true,
        mode: 'geolocation',
        lat,
        lng,
        pincode: resolvedPincode || null,
        resolvedArea: resolvedArea || null,
        medicines,
        count: pharmacies.length,
        pharmacies,
      });
    }

    const pincode = rawPincode;
    if (!isValidPincode(pincode)) {
      return res.status(400).json({ error: 'A valid 6-digit pincode or lat/lng coordinates are required' });
    }

    const prefix = pincode.slice(0, 2);
    const candidates = await Pharmacy.find({ pincode: { $regex: `^${prefix}` } }).lean();
    const ranked = rankPharmaciesByPincode(pincode, candidates, { limit });

    const pharmacies = ranked.map(({ pharmacy, tier, tierLabel }) => {
      const entry = {
        tier,
        tierLabel,
        name: pharmacy.name,
        address: pharmacy.address || '',
        phone: pharmacy.phone || '',
        pincode: pharmacy.pincode,
      };
      if (medicines.length) {
        entry.availability = medicines.map((medicine) => ({
          medicine,
          status: getMedicineAvailability(pharmacy.inventory || [], medicine, now),
        }));
      } else {
        entry.inStock = inStockNames(pharmacy.inventory, now);
      }
      return entry;
    });

    return res.json({
      success: true,
      mode: 'pincode',
      pincode,
      medicines,
      count: pharmacies.length,
      pharmacies,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Get inventory for a pharmacy by ?email= or authenticated pharmacist email.
 */
router.get('/inventory', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = resolveTargetPharmacyEmail(req, res);
    if (!email) return;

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
 * Add or upsert an inventory item for the pharmacist's store (atomic positional update / $push).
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

    const result = await withIdempotency(req, `post-inv:${email}`, async () => {
      const normalizedName = String(medicineName).trim();
      const medRegex = exactMedicineRegex(normalizedName);
      const idempotencyKey = getIdempotencyKey(req);

      const newItem = {
        medicineName: normalizedName,
        quantity: Number(quantity ?? 0),
        minimumRequired: Number(minimumRequired ?? 20),
        batchNumber: String(batchNumber || ''),
        expiryDate: expiryDate ? new Date(expiryDate) : null,
      };

      const snapshotBefore = await Pharmacy.findOne({ email }).lean();
      if (!snapshotBefore) {
        return { status: 404, body: { error: 'Pharmacy record not found' } };
      }

      const existingItem = (snapshotBefore.inventory || []).find((i) =>
        medRegex.test(String(i.medicineName || '').trim())
      );
      const previousQty = existingItem ? Number(existingItem.quantity || 0) : 0;

      let isUpdate = false;
      let updated = await Pharmacy.findOneAndUpdate(
        { email, 'inventory.medicineName': medRegex },
        {
          $set: {
            'inventory.$[elem].medicineName': newItem.medicineName,
            'inventory.$[elem].quantity': newItem.quantity,
            'inventory.$[elem].minimumRequired': newItem.minimumRequired,
            'inventory.$[elem].batchNumber': newItem.batchNumber,
            'inventory.$[elem].expiryDate': newItem.expiryDate,
          },
        },
        { arrayFilters: [{ 'elem.medicineName': medRegex }], new: true }
      );

      if (updated) {
        isUpdate = true;
      } else {
        updated = await Pharmacy.findOneAndUpdate(
          { email, 'inventory.medicineName': { $not: medRegex } },
          { $push: { inventory: newItem } },
          { new: true }
        );
        if (!updated) {
          // Concurrent insert won the race; retry atomic positional update
          isUpdate = true;
          updated = await Pharmacy.findOneAndUpdate(
            { email, 'inventory.medicineName': medRegex },
            {
              $set: {
                'inventory.$[elem].medicineName': newItem.medicineName,
                'inventory.$[elem].quantity': newItem.quantity,
                'inventory.$[elem].minimumRequired': newItem.minimumRequired,
                'inventory.$[elem].batchNumber': newItem.batchNumber,
                'inventory.$[elem].expiryDate': newItem.expiryDate,
              },
            },
            { arrayFilters: [{ 'elem.medicineName': medRegex }], new: true }
          );
        }
      }

      try {
        await recordAuditLog({
          userId: req.auth.subject || email,
          userRole: req.auth.role,
          action: isUpdate ? 'UPDATE_PHARMACY_INVENTORY' : 'ADD_PHARMACY_INVENTORY',
          resourceType: 'Pharmacy',
          resourceId: String(snapshotBefore._id),
          agentActor: req.agentActor,
          failClosed: true,
          details: {
            email,
            medicineName: normalizedName,
            quantity: newItem.quantity,
            ...(idempotencyKey ? { idempotencyKey } : {}),
          },
        });
      } catch (auditErr) {
        await Pharmacy.updateOne({ _id: snapshotBefore._id }, { $set: { inventory: snapshotBefore.inventory || [] } });
        throw auditErr;
      }

      await recordInventoryMovement({
        pharmacyEmail: email,
        pincode: snapshotBefore.pincode,
        medicineName: newItem.medicineName,
        delta: newItem.quantity - previousQty,
        previousQty,
        newQty: newItem.quantity,
        source: resolveMovementSource(req),
        batchNumber: newItem.batchNumber,
        expiryDate: newItem.expiryDate,
      });

      return {
        status: isUpdate ? 200 : 201,
        body: {
          success: true,
          item: newItem,
          inventory: updated?.inventory || [],
        },
      };
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Update quantity, minimum threshold, batch, or expiry of an existing inventory item (atomic arrayFilters).
 */
router.patch('/inventory/items/:medicineName', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = resolveTargetPharmacyEmail(req, res);
    if (!email) return;

    const targetMed = decodeURIComponent(req.params.medicineName || '').trim();
    const body = req.body || {};

    if (body.delta !== undefined && Number.isNaN(Number(body.delta))) {
      return res.status(400).json({ error: 'delta must be a valid number' });
    }
    if (body.quantity !== undefined && (Number.isNaN(Number(body.quantity)) || Number(body.quantity) < 0)) {
      return res.status(400).json({ error: 'quantity must be a non-negative number' });
    }

    const result = await withIdempotency(req, `patch-inv:${email}:${targetMed.toLowerCase()}`, async () => {
      const medRegex = exactMedicineRegex(targetMed);
      const idempotencyKey = getIdempotencyKey(req);

      const snapshotBefore = await Pharmacy.findOne({ email }).lean();
      if (!snapshotBefore) {
        return { status: 404, body: { error: 'Pharmacy record not found' } };
      }

      const existingItem = (snapshotBefore.inventory || []).find((i) =>
        medRegex.test(String(i.medicineName || '').trim())
      );
      if (!existingItem) {
        return { status: 404, body: { error: `Inventory item "${targetMed}" not found` } };
      }

      const setFields = {};
      if (body.minimumRequired !== undefined) setFields['inventory.$[elem].minimumRequired'] = Number(body.minimumRequired);
      if (body.batchNumber !== undefined) setFields['inventory.$[elem].batchNumber'] = String(body.batchNumber);
      if (body.expiryDate !== undefined) setFields['inventory.$[elem].expiryDate'] = body.expiryDate ? new Date(body.expiryDate) : null;

      const updateOp = {};
      if (body.delta !== undefined) {
        updateOp.$inc = { 'inventory.$[elem].quantity': Number(body.delta) };
      } else if (body.quantity !== undefined) {
        setFields['inventory.$[elem].quantity'] = Number(body.quantity);
      }
      if (Object.keys(setFields).length > 0) {
        updateOp.$set = setFields;
      }

      let updated;
      if (Object.keys(updateOp).length > 0) {
        updated = await Pharmacy.findOneAndUpdate(
          { email, 'inventory.medicineName': medRegex },
          updateOp,
          { arrayFilters: [{ 'elem.medicineName': medRegex }], new: true }
        );

        // Clamp quantity to 0 if a negative delta crossed below zero
        const afterItem = (updated?.inventory || []).find((i) =>
          medRegex.test(String(i.medicineName || '').trim())
        );
        if (afterItem && Number(afterItem.quantity) < 0) {
          updated = await Pharmacy.findOneAndUpdate(
            { email, 'inventory.medicineName': medRegex },
            { $set: { 'inventory.$[elem].quantity': 0 } },
            { arrayFilters: [{ 'elem.medicineName': medRegex }], new: true }
          );
        }
      } else {
        updated = snapshotBefore;
      }

      const updatedItem = (updated?.inventory || []).find((i) =>
        medRegex.test(String(i.medicineName || '').trim())
      );

      try {
        await recordAuditLog({
          userId: req.auth.subject || email,
          userRole: req.auth.role,
          action: 'UPDATE_PHARMACY_INVENTORY',
          resourceType: 'Pharmacy',
          resourceId: String(snapshotBefore._id),
          agentActor: req.agentActor,
          failClosed: true,
          details: {
            email,
            medicineName: updatedItem?.medicineName || targetMed,
            quantity: updatedItem?.quantity,
            ...(body.delta !== undefined ? { delta: Number(body.delta) } : {}),
            ...(idempotencyKey ? { idempotencyKey } : {}),
          },
        });
      } catch (auditErr) {
        await Pharmacy.updateOne({ _id: snapshotBefore._id }, { $set: { inventory: snapshotBefore.inventory || [] } });
        throw auditErr;
      }

      const previousQty = Number(existingItem.quantity || 0);
      const newQty = Number(updatedItem?.quantity ?? previousQty);
      await recordInventoryMovement({
        pharmacyEmail: email,
        pincode: snapshotBefore.pincode,
        medicineName: updatedItem?.medicineName || targetMed,
        delta: newQty - previousQty,
        previousQty,
        newQty,
        source: resolveMovementSource(req),
        batchNumber: updatedItem?.batchNumber || '',
        expiryDate: updatedItem?.expiryDate || null,
      });

      return {
        status: 200,
        body: { success: true, item: updatedItem, inventory: updated?.inventory || [] },
      };
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Remove an inventory item by medicineName (atomic $pull).
 */
router.delete('/inventory/items/:medicineName', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const email = resolveTargetPharmacyEmail(req, res);
    if (!email) return;

    const targetMed = decodeURIComponent(req.params.medicineName || '').trim();
    const result = await withIdempotency(req, `delete-inv:${email}:${targetMed.toLowerCase()}`, async () => {
      const medRegex = exactMedicineRegex(targetMed);
      const idempotencyKey = getIdempotencyKey(req);

      const snapshotBefore = await Pharmacy.findOne({ email }).lean();
      if (!snapshotBefore) {
        return { status: 404, body: { error: 'Pharmacy record not found' } };
      }

      const removedItem = (snapshotBefore.inventory || []).find((i) =>
        medRegex.test(String(i.medicineName || '').trim())
      );
      if (!removedItem) {
        return { status: 404, body: { error: `Inventory item "${targetMed}" not found` } };
      }

      const updated = await Pharmacy.findOneAndUpdate(
        { _id: snapshotBefore._id },
        { $pull: { inventory: { medicineName: medRegex } } },
        { new: true }
      );

      try {
        await recordAuditLog({
          userId: req.auth.subject || email,
          userRole: req.auth.role,
          action: 'DELETE_PHARMACY_INVENTORY',
          resourceType: 'Pharmacy',
          resourceId: String(snapshotBefore._id),
          agentActor: req.agentActor,
          failClosed: true,
          details: {
            email,
            medicineName: targetMed,
            ...(idempotencyKey ? { idempotencyKey } : {}),
          },
        });
      } catch (auditErr) {
        await Pharmacy.updateOne({ _id: snapshotBefore._id }, { $set: { inventory: snapshotBefore.inventory || [] } });
        throw auditErr;
      }

      const previousQty = Number(removedItem.quantity || 0);
      await recordInventoryMovement({
        pharmacyEmail: email,
        pincode: snapshotBefore.pincode,
        medicineName: removedItem.medicineName || targetMed,
        delta: -previousQty,
        previousQty,
        newQty: 0,
        source: resolveMovementSource(req),
        batchNumber: removedItem.batchNumber || '',
        expiryDate: removedItem.expiryDate || null,
      });

      return {
        status: 200,
        body: { success: true, deleted: targetMed, inventory: updated?.inventory || [] },
      };
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Transition alert status: ACTIVE -> ACKNOWLEDGED | RESOLVED (or ACKNOWLEDGED -> RESOLVED).
 * Supports outcomeReason: CONFIRMED_SHORTAGE, RESTOCKED, ALREADY_SUFFICIENT, FALSE_ALARM.
 */
router.patch('/alerts/:alertId/status', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const { alertId } = req.params;
    const nextStatus = String(req.body?.status || '').toUpperCase().trim();
    if (!['ACKNOWLEDGED', 'RESOLVED'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Status must be ACKNOWLEDGED or RESOLVED' });
    }

    const rawOutcome = req.body?.outcomeReason;
    let normalizedReason = '';
    if (rawOutcome !== undefined && rawOutcome !== null && String(rawOutcome).trim() !== '') {
      normalizedReason = String(rawOutcome).toUpperCase().trim();
      if (!ALLOWED_OUTCOME_REASONS.has(normalizedReason)) {
        return res.status(400).json({
          error: 'Invalid outcomeReason. Allowed values: CONFIRMED_SHORTAGE, RESTOCKED, ALREADY_SUFFICIENT, FALSE_ALARM',
        });
      }
    }

    const result = await withIdempotency(req, `patch-alert:${alertId}:${nextStatus}:${normalizedReason}`, async () => {
      const idempotencyKey = getIdempotencyKey(req);
      let existing = await PharmacyAlert.findOne({ alertId }).lean();
      if (!existing && /^[a-f0-9]{24}$/i.test(String(alertId || '').trim())) {
        existing = await PharmacyAlert.findOne({ _id: alertId }).lean();
      }

      if (!existing) {
        return { status: 404, body: { error: 'Pharmacy alert not found' } };
      }

      if (existing.status === 'RESOLVED' && nextStatus !== 'RESOLVED') {
        return { status: 400, body: { error: 'Resolved alerts cannot revert to ACKNOWLEDGED' } };
      }

      const updateFields = { status: nextStatus };
      if (normalizedReason) updateFields.outcomeReason = normalizedReason;
      if (nextStatus === 'RESOLVED') updateFields.resolvedAt = new Date();

      const updated = await PharmacyAlert.findOneAndUpdate(
        { _id: existing._id },
        { $set: updateFields },
        { new: true }
      );

      try {
        await recordAuditLog({
          userId: req.auth.subject || req.auth.email,
          userRole: req.auth.role,
          action: 'UPDATE_ALERT_STATUS',
          resourceType: 'PharmacyAlert',
          resourceId: String(existing.alertId || existing._id),
          agentActor: req.agentActor,
          failClosed: true,
          details: {
            previousStatus: existing.status,
            nextStatus,
            outcomeReason: normalizedReason || existing.outcomeReason || '',
            pincode: existing.pincode,
            ...(idempotencyKey ? { idempotencyKey } : {}),
          },
        });
      } catch (auditErr) {
        await PharmacyAlert.updateOne(
          { _id: existing._id },
          {
            $set: {
              status: existing.status,
              outcomeReason: existing.outcomeReason || '',
              resolvedAt: existing.resolvedAt || null,
            },
          }
        );
        throw auditErr;
      }

      if (normalizedReason && existing.outcomeReason !== normalizedReason) {
        await recordAlertFeedbackBaseline({
          pincode: existing.pincode,
          condition: existing.condition,
          outcomeReason: normalizedReason,
        });
      }

      const broker = getStompBroker(req);
      if (broker && typeof broker.broadcastToTopic === 'function') {
        const statusPayload = {
          type: 'ALERT_STATUS_UPDATED',
          alertId: updated.alertId,
          pincode: updated.pincode,
          status: updated.status,
          outcomeReason: updated.outcomeReason || '',
          timestamp: new Date().toISOString(),
        };
        broker.broadcastToTopic(`/topic/pharmacy/alerts/${updated.pincode}`, statusPayload);
        broker.broadcastToTopic('/topic/pharmacy/alerts', statusPayload);
      }

      return { status: 200, body: { success: true, alert: updated } };
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Log incoming patient chatbot query with detected condition & pincode.
 * Automatically runs surge check if query threshold is reached.
 */
router.post('/log-query', logQueryLimiter, requireAuth(['patient', 'pharmacist', 'admin', 'doctor']), async (req, res) => {
  try {
    // Any body.userId is ignored: the identity comes from the verified token.
    const { queryText, condition, pincode, language } = req.body;
    if (!queryText || !pincode) {
      return res.status(400).json({ error: 'queryText and pincode are required' });
    }

    // Self-harm text is never stored for surveillance.
    if (detectRedFlags(queryText)?.isCrisis) {
      return res.json({ success: true, logged: false, surgeDetected: false });
    }

    const detectedCondition = resolveSurveillanceCondition(condition || queryText, queryText);
    const surveillanceUserHash = computeSurveillanceUserHash(req);

    const logEntry = await ChatQueryLog.create({
      queryText,
      detectedCondition,
      pincode: String(pincode).trim(),
      detectedLanguage: language || 'English',
      userId: surveillanceUserHash,
      isSynthetic: false,
    });

    const alerts = await detectSurges({
      ChatQueryLog,
      threshold: env.PHARMACY_SURGE_THRESHOLD,
      windowHours: env.PHARMACY_SURGE_WINDOW_HOURS,
    });

    const matchingAlert = alerts.find((a) => a.pincode === String(pincode).trim() && a.condition === detectedCondition);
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
router.post('/evaluate-surges', requireAuth(['pharmacist', 'admin']), async (req, res) => {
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
router.get('/alerts', requireAuth(['pharmacist', 'admin', 'doctor']), async (req, res) => {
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
router.post('/register', requireAuth(['pharmacist', 'admin']), async (req, res) => {
  try {
    const { name, email, phone, pincode, licenseNumber, address, inventory, location } = req.body;
    if (!name || !email || !pincode || !licenseNumber) {
      return res.status(400).json({ error: 'Missing required pharmacy fields' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    if (req.auth && req.auth.role === 'pharmacist' && req.auth.email && normalizedEmail !== req.auth.email.toLowerCase()) {
      return res.status(403).json({ message: 'Forbidden: Pharmacists can only update their own pharmacy registration' });
    }

    const parsedLat = Number(location?.lat ?? req.body?.lat);
    const parsedLng = Number(location?.lng ?? req.body?.lng);
    const validLocation =
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLng) &&
      parsedLat >= -90 &&
      parsedLat <= 90 &&
      parsedLng >= -180 &&
      parsedLng <= 180
        ? { lat: parsedLat, lng: parsedLng }
        : null;

    const updated = await Pharmacy.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $set: {
          name,
          phone,
          pincode: String(pincode).trim(),
          licenseNumber,
          address: address || '',
          ...(validLocation ? { location: validLocation } : {}),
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
router.get('/inventory/deficit-check', requireAuth(['pharmacist', 'admin']), async (req, res) => {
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
 * Tagged with isSynthetic: true so simulated logs/alerts never contaminate real surveillance baselines.
 */
router.post('/simulate-surge', requireAuth(['pharmacist', 'admin', 'doctor']), async (req, res) => {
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
        isSynthetic: true,
        createdAt: new Date(),
      });
    }

    const alerts = await detectSurges({
      ChatQueryLog,
      threshold: env.PHARMACY_SURGE_THRESHOLD || 5,
      windowHours: env.PHARMACY_SURGE_WINDOW_HOURS || 24,
      includeSynthetic: true,
    });

    const matchingAlert = alerts.find((a) => a.pincode === String(pincode).trim() && a.condition === normCond);
    let dispatchSummary = null;

    if (matchingAlert) {
      const { dispatchResults } = await dispatchDeduplicatedSurgeAlerts({
        alerts: [matchingAlert],
        stompBroker: getStompBroker(req),
        isSynthetic: true,
      });
      dispatchSummary = dispatchResults;
    }

    return res.json({
      success: true,
      simulatedCount: count,
      pincode,
      condition: normCond,
      isSynthetic: true,
      surgeDetected: Boolean(matchingAlert),
      alert: matchingAlert,
      dispatchSummary,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Statistical surveillance & deterministic regimen-multiplier demand forecast.
 * Strictly filters out synthetic simulation logs (isSynthetic: { $ne: true }).
 */
router.get('/surveillance/forecast', requireAuth(['pharmacist', 'admin', 'doctor']), async (req, res) => {
  try {
    const pincodeFilter = String(req.query?.pincode || '').trim();
    const windowHours = Math.max(1, Number(req.query?.windowHours || env.PHARMACY_SURGE_WINDOW_HOURS || 24));
    const threshold = Math.max(1, Number(req.query?.threshold || env.PHARMACY_SURGE_THRESHOLD || 5));
    const requestedEmail = String(req.query?.email || req.auth?.email || '').toLowerCase().trim();

    const { assessments } = await evaluateStatisticalSurveillance({
      ChatQueryLog,
      ConsultationSummary,
      SurveillanceBaseline,
      threshold,
      windowHours,
      includeSynthetic: false,
    });

    const filtered = pincodeFilter
      ? assessments.filter((a) => a.pincode === pincodeFilter)
      : assessments;

    // Optional pharmacy inventory context for deterministic days-of-supply estimation
    let targetPharmacy = null;
    if (requestedEmail) {
      targetPharmacy = await Pharmacy.findOne({ email: requestedEmail }).lean();
    }
    const pharmaciesByPincode = new Map();
    if (targetPharmacy) {
      pharmaciesByPincode.set(targetPharmacy.pincode, targetPharmacy);
    } else if (filtered.length > 0) {
      const pincodes = Array.from(new Set(filtered.map((f) => f.pincode)));
      const regionalPharmacies = await Pharmacy.find({ pincode: { $in: pincodes } }).lean();
      for (const ph of regionalPharmacies) {
        if (!pharmaciesByPincode.has(ph.pincode)) {
          pharmaciesByPincode.set(ph.pincode, ph);
        }
      }
    }

    const baselines = await SurveillanceBaseline.find(
      pincodeFilter ? { pincode: pincodeFilter } : {}
    ).lean();
    const baselineMap = new Map();
    for (const b of baselines) {
      baselineMap.set(`${b.pincode}:::${b.condition}`, b);
    }

    const forecasts = filtered.map((item) => {
      const bl = baselineMap.get(`${item.pincode}:::${item.condition}`);
      const pharmacy = targetPharmacy && (!pincodeFilter || targetPharmacy.pincode === item.pincode)
        ? targetPharmacy
        : pharmaciesByPincode.get(item.pincode);

      const pharmacySupplyEstimate = pharmacy
        ? estimatePharmacyDaysOfSupply(pharmacy.inventory || [], item.projectedSkuDemand || [])
        : [];

      return {
        pincode: item.pincode,
        condition: item.condition,
        chatCount: item.chatCount,
        consultationCount: item.consultationCount,
        weightedScore: item.weightedScore,
        anomalyScore: item.anomalyScore,
        isSurge: item.isSurge,
        severity: item.severity,
        recommendedMedicines: item.recommendedMedicines,
        prescribedMedicines: item.prescribedMedicines,
        baseline: {
          expected: item.baselineExpected,
          ewmaMean: Number(bl?.ewmaMean || 0),
          ewmaVariance: Number(bl?.ewmaVariance || 1.0),
          effectiveStd: item.effectiveStd,
          sampleDays: item.sampleDays,
          baselineSource: item.baselineSource,
          sensitivityMultiplier: item.sensitivityMultiplier,
          feedbackStats: bl?.feedbackStats || item.feedbackStats,
        },
        projectedSkuDemand: item.projectedSkuDemand,
        ...(pharmacy ? { pharmacyEmail: pharmacy.email, pharmacySupplyEstimate } : {}),
        timestamp: item.timestamp,
      };
    });

    return res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      windowHours,
      methodology: {
        anomalyModel: 'CDC_EARS_C2_POISSON_GAMMA',
        demandProxy: 'DETERMINISTIC_REGIMEN_MULTIPLIER',
        consultationWeight: 3.0,
        chatWeight: 1.0,
        syntheticExcluded: true,
        posTelemetryAvailable: false,
      },
      totalMonitored: forecasts.length,
      surgesDetected: forecasts.filter((f) => f.isSurge).length,
      forecasts,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.dispatchDeduplicatedSurgeAlerts = dispatchDeduplicatedSurgeAlerts;

module.exports = router;
