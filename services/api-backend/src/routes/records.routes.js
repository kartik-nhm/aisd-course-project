/**
 * Full visit history export (PDF) for patients, their doctors, and admins.
 */
const express = require('express');
const { jsPDF } = require('jspdf');
const { requireAuth, recordAuditLog } = require('../middleware/auth');
const { doctorHasTreated, loadHistory } = require('../services/rosterService');
const { compileHistoryPDF } = require('../../../../modules/prescription-generator/historyPdf');

const router = express.Router();

router.get('/:phone/history.pdf', requireAuth(['patient', 'doctor', 'admin']), async (req, res) => {
  try {
    const phone = String(req.params.phone || '').trim();
    const role = req.auth.role;
    if (role === 'patient') {
      const own = String(req.auth.phone || req.auth.subject || '').trim();
      if (!own || own !== phone) {
        return res.status(403).json({ message: 'Forbidden: Patients can only access their own records' });
      }
    } else if (role === 'doctor' && !(await doctorHasTreated(req.auth.email, phone))) {
      return res.status(403).json({ message: 'Forbidden: You have no consultation with this patient' });
    }

    const { patient, visits } = await loadHistory(phone);
    if (!visits.length) return res.status(404).json({ error: 'No consultations found for this patient' });

    const doc = compileHistoryPDF(jsPDF, { patient, visits, generatedAt: new Date() });

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: role,
      action: 'EXPORT_HISTORY_PDF',
      resourceType: 'Patient',
      resourceId: phone,
      agentActor: req.agentActor,
      details: { patientPhone: phone, visitCount: visits.length },
    });

    const buf = Buffer.from(doc.output('arraybuffer'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Visit-history-${phone.replace(/[^0-9A-Za-z+]/g, '')}.pdf"`);
    return res.send(buf);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

module.exports = router;
