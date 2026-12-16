/**
 * File: historyPdf.js
 * Builds a full visit-history record summary PDF with jsPDF. Not a prescription.
 * Missing fields are omitted or shown as "Not recorded"; nothing is invented.
 */

const VITAL_LABELS = {
  bloodPressure: 'BP',
  pulse: 'Pulse',
  temperature: 'Temp',
  spo2: 'SpO2',
};

function fmtDate(value) {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) return 'Date not recorded';
  return d.toISOString().slice(0, 10);
}

function compileHistoryPDF(jsPDF, { patient = {}, visits = [], generatedAt = new Date() } = {}) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 18;
  const width = pageW - margin * 2;
  let y = margin;

  const ensure = (h) => {
    if (y + h > pageH - 20) {
      doc.addPage();
      y = margin;
    }
  };
  const write = (text, { size = 10, style = 'normal', color = [15, 23, 42], indent = 0, gap = 1.5 } = {}) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(String(text), width - indent);
    const lh = size * 0.42;
    for (const line of lines) {
      ensure(lh + 1);
      doc.text(line, margin + indent, y);
      y += lh + 1;
    }
    y += gap;
  };

  write('Visit history record', { size: 18, style: 'bold', gap: 3 });
  write(`Patient: ${patient.name || 'Not recorded'}`, { size: 11, style: 'bold' });
  write(`Phone: ${patient.phone || 'Not recorded'}`);
  write(`Recorded allergies: ${patient.allergies || 'Not recorded'}`);
  write(`Generated: ${fmtDate(generatedAt)}`, { gap: 3 });
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y, pageW - margin, y);
  y += 5;

  if (!visits.length) write('No visits recorded.');

  visits.forEach((v, i) => {
    ensure(30);
    write(`Visit ${i + 1}: ${fmtDate(v.date)}`, { size: 12, style: 'bold', color: [15, 118, 82], gap: 1 });
    write(`Doctor: ${v.doctorName || 'Not recorded'}`);
    write(`Status: ${v.isSigned ? 'Signed' : 'Draft (not signed)'}`);
    write(`Diagnosis: ${v.diagnosis && v.diagnosis.length ? v.diagnosis.join('; ') : 'Not recorded'}`);
    write(`Symptoms: ${v.symptoms && v.symptoms.length ? v.symptoms.join('; ') : 'Not recorded'}`);
    const vitals = Object.entries(v.vitals || {})
      .filter(([, val]) => String(val || '').trim())
      .map(([k, val]) => `${VITAL_LABELS[k] || k} ${val}`);
    if (vitals.length) write(`Vitals: ${vitals.join(', ')}`);
    if (v.prescription && v.prescription.length) {
      write('Medicines:', { style: 'bold', gap: 0.5 });
      v.prescription.forEach((m) => {
        const parts = [m.dosage, m.frequency, m.duration].map((p) => String(p || '').trim()).filter(Boolean);
        write(`- ${m.medicine}${parts.length ? ` (${parts.join(', ')})` : ''}`, { indent: 4, gap: 0.5 });
      });
      y += 1.5;
    } else {
      write('Medicines: Not recorded');
    }
    y += 2;
    doc.setDrawColor(226, 232, 240);
    ensure(4);
    doc.line(margin, y, pageW - margin, y);
    y += 5;
  });

  const total = doc.internal.getNumberOfPages();
  for (let p = 1; p <= total; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('This is a record summary, not a prescription.', margin, pageH - 10);
    doc.text(`Page ${p} of ${total}`, pageW - margin, pageH - 10, { align: 'right' });
  }
  return doc;
}

module.exports = { compileHistoryPDF };
