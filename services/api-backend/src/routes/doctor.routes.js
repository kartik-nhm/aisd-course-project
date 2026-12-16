/**
 * Doctor patient roster: searchable list of patients a doctor has treated and their visit history.
 */
const express = require('express');
const ConsultationSummary = require('../models/ConsultationSummary');
const Patient = require('../models/Patient');
const { requireAuth, recordAuditLog } = require('../middleware/auth');
const { cleanAllergies, visitTime, doctorHasTreated, loadHistory } = require('../services/rosterService');

const router = express.Router();

router.get('/patients', requireAuth(['doctor', 'admin']), async (req, res) => {
  try {
    const search = String(req.query.search || '').trim().toLowerCase();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);

    const filter = {};
    if (req.auth.role === 'doctor') {
      const email = String(req.auth.email || '').toLowerCase().trim();
      if (!email) return res.json({ success: true, patients: [] });
      filter.doctor_email_id = email;
    }
    const rows = await ConsultationSummary.find(filter).lean();
    const scoped =
      req.auth.role === 'doctor'
        ? rows.filter((r) => String(r.doctor_email_id || '').toLowerCase().trim() === filter.doctor_email_id)
        : rows;

    const byPhone = new Map();
    for (const r of scoped) {
      const phone = String(r.patient_phonenumber || '').trim();
      if (!phone) continue;
      if (!byPhone.has(phone)) byPhone.set(phone, []);
      byPhone.get(phone).push(r);
    }

    const phones = [...byPhone.keys()];
    const patients = phones.length ? await Patient.find({ phone: { $in: phones } }).lean() : [];
    const patientByPhone = new Map(patients.map((p) => [p.phone, p]));

    let out = phones.map((phone) => {
      const visits = byPhone.get(phone).sort((a, b) => visitTime(b) - visitTime(a));
      const last = visits[0];
      const p = patientByPhone.get(phone);
      return {
        name: p?.name || null,
        phone,
        visitCount: visits.length,
        lastVisit: last.datetime || last.createdAt || null,
        lastDiagnosis: (last.summary_data?.diagnosis || []).filter(Boolean),
        allergies: cleanAllergies(p?.allergies),
        lastNoteSigned: Boolean(last.isSigned),
        _search: [
          p?.name || '',
          phone,
          ...visits.flatMap((v) => v.summary_data?.diagnosis || []),
        ]
          .join(' ')
          .toLowerCase(),
      };
    });

    if (search) out = out.filter((r) => r._search.includes(search));
    out.sort((a, b) => new Date(b.lastVisit || 0) - new Date(a.lastVisit || 0));
    out = out.slice(0, limit).map(({ _search, ...rest }) => rest);
    return res.json({ success: true, patients: out });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.get('/patients/:phone/history', requireAuth(['doctor', 'admin']), async (req, res) => {
  try {
    const phone = String(req.params.phone || '').trim();
    if (req.auth.role === 'doctor' && !(await doctorHasTreated(req.auth.email, phone))) {
      return res.status(403).json({ message: 'Forbidden: You have no consultation with this patient' });
    }
    const { patient, visits } = await loadHistory(phone);
    if (!visits.length) return res.status(404).json({ error: 'No consultations found for this patient' });

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: req.auth.role,
      action: 'VIEW_PATIENT_HISTORY',
      resourceType: 'Patient',
      resourceId: phone,
      agentActor: req.agentActor,
      details: { patientPhone: phone, visitCount: visits.length },
    });
    return res.json({ success: true, patient, visits });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

module.exports = router;
