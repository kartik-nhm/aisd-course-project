/**
 * Follow-up agent API.
 *  Patient: see own check-ins, answer them.
 *  Doctor:  inbox of patients who need attention, acknowledge with a note.
 *  Admin:   run the scheduler now.
 */
const express = require('express');
const FollowUp = require('../models/FollowUp');
const { requireAuth, recordAuditLog } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { recordReply, runFollowUpTick } = require('../services/followUpAgent');

const router = express.Router();

const replyLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 12,
  keyFn: (req) => String(req.auth?.subject || req.ip),
  message: 'Too many replies. Please wait a minute.',
});

const MAX_REPLY_CHARS = 1000;

function patientView(fu) {
  return {
    id: String(fu._id),
    consultationId: fu.consultationId,
    status: fu.status,
    diagnosis: fu.diagnosis,
    medicines: fu.medicines,
    checkIns: (fu.checkIns || []).map((c, index) => ({
      index,
      status: c.status,
      dueAt: c.dueAt,
      question: c.status === 'PENDING' ? '' : c.question,
      answer: c.answer || '',
      answeredAt: c.answeredAt || null,
    })),
  };
}

function doctorView(fu) {
  return {
    id: String(fu._id),
    consultationId: fu.consultationId,
    patientPhone: fu.patient_phonenumber,
    status: fu.status,
    diagnosis: fu.diagnosis,
    medicines: fu.medicines,
    escalation: fu.escalation,
    checkIns: (fu.checkIns || []).map((c, index) => ({
      index,
      status: c.status,
      dueAt: c.dueAt,
      question: c.question,
      answer: c.answer || '',
      answeredAt: c.answeredAt || null,
      assessment: c.assessment || null,
    })),
    updatedAt: fu.updatedAt,
  };
}

const ownPhone = (req) => String(req.auth.phone || req.auth.subject || '').trim();

router.get('/mine', requireAuth(['patient']), async (req, res) => {
  try {
    const list = await FollowUp.find({ patient_phonenumber: ownPhone(req) }).sort({ createdAt: -1 }).lean();
    return res.json({ followUps: list.map(patientView) });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/checkins/:index/reply', requireAuth(['patient']), replyLimiter, async (req, res) => {
  try {
    const index = Number(req.params.index);
    const text = String(req.body?.text || '').trim();
    if (!Number.isInteger(index) || index < 0) return res.status(400).json({ error: 'Invalid check-in.' });
    if (!text) return res.status(400).json({ error: 'Please write a short reply.' });
    if (text.length > MAX_REPLY_CHARS) {
      return res.status(400).json({ error: `Please keep your reply under ${MAX_REPLY_CHARS} characters.` });
    }

    const owned = await FollowUp.findById(req.params.id).lean();
    if (!owned || owned.patient_phonenumber !== ownPhone(req)) {
      return res.status(404).json({ error: 'Follow-up not found.' });
    }

    const result = await recordReply(req.params.id, index, text);
    if (result.error === 'NOT_FOUND') return res.status(404).json({ error: 'Check-in not found.' });
    if (result.error === 'ALREADY_ANSWERED') return res.status(409).json({ error: 'You have already answered this check-in.' });
    if (result.error === 'NOT_DUE') return res.status(409).json({ error: 'This check-in is not open yet.' });

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: 'patient',
      action: 'FOLLOWUP_REPLY',
      resourceType: 'FollowUp',
      resourceId: String(req.params.id),
      details: { index, trend: result.assessment.trend, escalated: result.escalated, source: result.assessment.source },
    });

    const info = result.assessment.redFlagInfo || null;
    return res.json({
      success: true,
      followUp: patientView(result.followUp),
      // Shown to the patient right away when they report a danger sign.
      safetyNotice: info
        ? { title: info.title, message: info.narrative, emergencyNumbers: info.emergencyNumbers, helplines: info.helplines, isEmergency: info.isEmergency }
        : null,
      doctorNotified: result.escalated,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.get('/doctor/inbox', requireAuth(['doctor', 'admin']), async (req, res) => {
  try {
    const filter = req.auth.role === 'admin' ? {} : { doctor_email_id: req.auth.email };
    const all = await FollowUp.find(filter).sort({ updatedAt: -1 }).lean();
    const needsAttention = all
      .filter((f) => f.status === 'ESCALATED')
      .sort((a, b) => (a.escalation.level === 'urgent' ? -1 : 0) - (b.escalation.level === 'urgent' ? -1 : 0));
    const rest = all.filter((f) => f.status !== 'ESCALATED');
    return res.json({ needsAttention: needsAttention.map(doctorView), others: rest.map(doctorView) });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/acknowledge', requireAuth(['doctor', 'admin']), async (req, res) => {
  try {
    const fu = await FollowUp.findById(req.params.id).lean();
    if (!fu || (req.auth.role !== 'admin' && fu.doctor_email_id !== req.auth.email)) {
      return res.status(404).json({ error: 'Follow-up not found.' });
    }
    if (fu.escalation.level === 'none' || fu.escalation.acknowledgedAt) {
      return res.status(409).json({ error: 'Nothing to acknowledge.' });
    }
    const note = String(req.body?.note || '').trim().slice(0, 500);
    const escalation = {
      ...fu.escalation,
      acknowledgedBy: req.auth.email || req.auth.subject,
      acknowledgedAt: new Date(),
      doctorNote: note,
    };
    const open = (fu.checkIns || []).some((c) => c.status === 'PENDING' || c.status === 'SENT');
    const updated = await FollowUp.findOneAndUpdate(
      { _id: fu._id },
      { $set: { escalation, status: open ? 'ACTIVE' : 'COMPLETED' } },
      { new: true }
    );
    await recordAuditLog({
      userId: req.auth.subject || req.auth.email,
      userRole: req.auth.role,
      action: 'FOLLOWUP_ACKNOWLEDGE',
      resourceType: 'FollowUp',
      resourceId: String(fu._id),
      details: { level: fu.escalation.level, patientPhone: fu.patient_phonenumber },
    });
    return res.json({ success: true, followUp: doctorView(updated) });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/run', requireAuth(['admin']), async (req, res) => {
  try {
    const asOf = req.body?.asOf ? new Date(req.body.asOf) : new Date();
    if (Number.isNaN(asOf.getTime())) return res.status(400).json({ error: 'Invalid asOf date.' });
    const result = await runFollowUpTick({ now: asOf, stompBroker: req.app.get('stompBroker') });
    return res.json({ success: true, ...result });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

module.exports = router;
