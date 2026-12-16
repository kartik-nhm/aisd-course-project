/**
 * Scheduled Background Epidemiological Surveillance Worker
 * Updates per-(pincode, condition) rolling EARS C2 baselines from non-synthetic
 * ChatQueryLog and ConsultationSummary signals, detects statistical surges,
 * and dispatches deduplicated PharmacyAlerts.
 */

const ChatQueryLog = require('../models/ChatQueryLog');
const ConsultationSummary = require('../models/ConsultationSummary');
const SurveillanceBaseline = require('../models/SurveillanceBaseline');
const { env } = require('../config/env');
const { dispatchDeduplicatedSurgeAlerts } = require('../routes/pharmacy.routes');
const {
  evaluateStatisticalSurveillance,
  detectStatisticalSurges,
  computeUpdatedBaselineStats,
} = require('../../../../modules/pharmacy-alerts');

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
let activeHandle = null;

async function upsertSurveillanceBaseline(assessment, dateStr) {
  const existing = await SurveillanceBaseline.findOne({
    pincode: assessment.pincode,
    condition: assessment.condition,
  }).lean();

  const updatedStats = computeUpdatedBaselineStats(existing, {
    dateStr,
    weightedScore: assessment.weightedScore,
    chatCount: assessment.chatCount,
    consultationCount: assessment.consultationCount,
  });

  const prefix = String(assessment.pincode || '').slice(0, 3);
  await SurveillanceBaseline.findOneAndUpdate(
    { pincode: assessment.pincode, condition: assessment.condition },
    {
      $set: {
        pincode: assessment.pincode,
        pincodePrefix: prefix,
        condition: assessment.condition,
        ewmaMean: updatedStats.ewmaMean,
        ewmaVariance: updatedStats.ewmaVariance,
        dailyCounts: updatedStats.dailyCounts,
        sampleDays: updatedStats.sampleDays,
        lastUpdatedAt: new Date(),
      },
      $setOnInsert: {
        sensitivityMultiplier: 1.0,
        feedbackStats: { confirmed: 0, restocked: 0, sufficient: 0, falseAlarm: 0 },
      },
    },
    { upsert: true, new: true }
  );
}

/**
 * Executes a single surveillance evaluation tick (strictly excluding synthetic simulation data).
 */
async function runSurveillanceTick({
  stompBroker = null,
  windowHours = env.PHARMACY_SURGE_WINDOW_HOURS || 24,
  threshold = env.PHARMACY_SURGE_THRESHOLD || 5,
  dateStr = new Date().toISOString().slice(0, 10),
} = {}) {
  const { assessments } = await evaluateStatisticalSurveillance({
    ChatQueryLog,
    ConsultationSummary,
    SurveillanceBaseline,
    threshold,
    windowHours,
    includeSynthetic: false,
  });

  for (const assessment of assessments) {
    await upsertSurveillanceBaseline(assessment, dateStr);
  }

  const alerts = await detectStatisticalSurges({
    ChatQueryLog,
    ConsultationSummary,
    SurveillanceBaseline,
    threshold,
    windowHours,
    includeSynthetic: false,
  });

  let createdAlerts = [];
  let deduplicatedAlerts = [];
  let dispatchResults = [];

  if (alerts.length > 0) {
    const dispatched = await dispatchDeduplicatedSurgeAlerts({
      alerts,
      stompBroker,
      isSynthetic: false,
    });
    createdAlerts = dispatched.createdAlerts;
    deduplicatedAlerts = dispatched.deduplicatedAlerts;
    dispatchResults = dispatched.dispatchResults;
  }

  return {
    baselinesUpdated: assessments.length,
    surgesDetected: alerts.length,
    alertsCreated: createdAlerts.length,
    deduplicatedCount: deduplicatedAlerts.length,
    alerts,
    dispatchResults,
  };
}

function stopSurveillanceWorker() {
  if (activeHandle?.timer) {
    clearInterval(activeHandle.timer);
    activeHandle = null;
  }
}

/**
 * Starts the non-blocking background surveillance worker (default 15 minutes).
 * Uses .unref() so test runners and CLI scripts exit cleanly without hanging.
 */
function startSurveillanceWorker({
  stompBroker = null,
  intervalMs = DEFAULT_INTERVAL_MS,
  runOnStart = false,
} = {}) {
  stopSurveillanceWorker();

  const safeInterval = Math.max(1000, Number(intervalMs) || DEFAULT_INTERVAL_MS);
  const timer = setInterval(() => {
    runSurveillanceTick({ stompBroker }).catch((err) => {
      console.error('[SurveillanceWorker] Tick error:', err.message);
    });
  }, safeInterval);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  if (runOnStart) {
    runSurveillanceTick({ stompBroker }).catch((err) => {
      console.error('[SurveillanceWorker] Initial tick error:', err.message);
    });
  }

  activeHandle = {
    timer,
    intervalMs: safeInterval,
    stop: stopSurveillanceWorker,
  };

  return activeHandle;
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  runSurveillanceTick,
  startSurveillanceWorker,
  stopSurveillanceWorker,
};
