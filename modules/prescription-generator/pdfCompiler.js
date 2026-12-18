/**
 * Module 3: Automated Prescription & Clinical Records
 * File: pdfCompiler.js
 * 
 * Generates clean, high-contrast, professional medical prescriptions and consultation summaries using jsPDF.
 */

const { sanitizePrescriptionItems } = require('./dosageParser');

/**
 * Builds a standardized PDF document for prescriptions.
 * Compatible with both client-side (import 'jspdf') and server-side environments.
 * 
 * @param {object} jsPDF - jsPDF constructor
 * @param {object} consultation - Structured consultation data
 * @param {object} [options] - Optional compiler options ({ isDraft?: boolean })
 * @returns {object} Compiled jsPDF document instance
 */
function compilePrescriptionPDF(jsPDF, consultation, options = {}) {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const isDraft = Boolean(options?.isDraft ?? (consultation?.isSigned === false));

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 18;
  const contentWidth = pageWidth - margin * 2;
  let cursorY = margin;

  // A prescription must never be printed with stand-in people. Missing details are an error.
  if (!consultation.doctor || !consultation.patient) {
    throw new Error('Doctor and patient details are required to compile a prescription');
  }
  const doctor = consultation.doctor;
  const patient = consultation.patient;

  const clinical = consultation.clinicalData || {};
  const medications = sanitizePrescriptionItems(clinical.prescription);
  const consultationRef = consultation.consultationId || consultation._id || consultation.id || '';
  const meetingUuid = consultation.meetingUuid || '';
  const triage = consultation.triage || {};

  // Helper for text wrapping
  const printWrapped = (text, x, y, maxW, size = 10, style = 'normal', color = [15, 23, 42]) => {
    doc.setFontSize(size);
    doc.setFont('helvetica', style);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(String(text || ''), maxW);
    doc.text(lines, x, y);
    return y + lines.length * (size * 0.42);
  };

  const stampDraftWatermark = () => {
    if (!isDraft) return;
    doc.setFillColor(254, 226, 226); // Red 100
    doc.setDrawColor(220, 38, 38); // Red 600
    doc.rect(margin, 5, contentWidth, 9, 'FD');
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(185, 28, 28);
    doc.text('UNSIGNED DRAFT - NOT VALID FOR DISPENSING', pageWidth / 2, 11, { align: 'center' });
  };

  const checkPageBreak = (neededHeight) => {
    if (cursorY + neededHeight > pageHeight - margin) {
      doc.addPage();
      stampDraftWatermark();
      cursorY = margin;
      return true;
    }
    return false;
  };

  const printBulletSection = (heading, items, headingSize = 9, itemSize = 8.5, itemColor = [71, 85, 105]) => {
    if (!Array.isArray(items) || items.length === 0) return;
    checkPageBreak(18);
    cursorY = printWrapped(heading, margin, cursorY, contentWidth, headingSize, 'bold', [15, 23, 42]);
    cursorY += 1;
    for (const entry of items) {
      checkPageBreak(10);
      cursorY = printWrapped(`• ${entry}`, margin + 4, cursorY, contentWidth - 4, itemSize, 'normal', itemColor);
      cursorY += 1;
    }
    cursorY += 4;
  };

  // 1. Clinic Header
  stampDraftWatermark();
  doc.setFillColor(15, 23, 42); // Slate 900
  doc.rect(margin, cursorY, contentWidth, 22, 'F');

  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(String(doctor.clinicName || 'Smart Telehealth Virtual Clinic').toUpperCase(), margin + 6, cursorY + 9);

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(148, 163, 184); // Slate 400
  doc.text('Smart Remote Clinical Care & Digital Prescription System', margin + 6, cursorY + 16);

  cursorY += 28;

  // 2. Doctor Info, Visit Date & Consultation Reference (Side-by-Side)
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(doctor.name, margin, cursorY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`${doctor.specialty} | Reg: ${doctor.regNumber}`, margin, cursorY + 5);

  const parsedDate = consultation?.datetime ? new Date(consultation.datetime) : new Date();
  const effectiveDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const dateStr = `Date: ${effectiveDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(dateStr, pageWidth - margin - doc.getTextWidth(dateStr), cursorY);

  const refParts = [];
  if (consultationRef) refParts.push(`ID: ${consultationRef}`);
  if (meetingUuid) refParts.push(`Session: ${meetingUuid}`);
  if (triage.severity) refParts.push(`Triage: ${triage.severity}`);
  if (refParts.length > 0) {
    const metaStr = refParts.join(' | ');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    const metaLines = doc.splitTextToSize(metaStr, 80);
    doc.text(metaLines, pageWidth - margin, cursorY + 5, { align: 'right' });
    cursorY += Math.max(12, 5 + metaLines.length * 3.5);
  } else {
    cursorY += 12;
  }

  // Divider Line
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, cursorY, pageWidth - margin, cursorY);
  cursorY += 6;

  // 3. Patient Demographic Card
  doc.setFillColor(248, 250, 252); // Slate 50
  doc.roundedRect(margin, cursorY, contentWidth, 24, 2, 2, 'F');
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, cursorY, contentWidth, 24, 2, 2, 'D');

  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`Patient: ${patient.name}`, margin + 5, cursorY + 7);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`Age: ${patient.age || 'N/A'} | Gender: ${patient.gender || 'N/A'} | Blood: ${patient.bloodType || 'N/A'} | Phone: ${patient.phone}`, margin + 5, cursorY + 14);

  const allergiesText = Array.isArray(patient.allergies) && patient.allergies.length > 0 ? patient.allergies.join(', ') : 'No known allergies reported';
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(220, 38, 38); // Crimson Red for Allergies
  doc.text(`Allergies: ${allergiesText}`, margin + 5, cursorY + 20);

  cursorY += 30;

  // Allergy override notice: printed when a doctor signed despite a recorded allergy conflict.
  const override = consultation.allergyOverride;
  if (override) {
    const noticeText = `ALLERGY OVERRIDE: signed despite a recorded allergy conflict. Reason: ${override.reason || 'not recorded'}${override.by ? ` (by ${override.by})` : ''}`;
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    const noticeLines = doc.splitTextToSize(noticeText, contentWidth - 8);
    const noticeH = noticeLines.length * 4 + 4;
    checkPageBreak(noticeH + 4);
    doc.setFillColor(254, 242, 242);
    doc.setDrawColor(220, 38, 38);
    doc.rect(margin, cursorY, contentWidth, noticeH, 'FD');
    doc.setTextColor(153, 27, 27);
    doc.text(noticeLines, margin + 4, cursorY + 5);
    cursorY += noticeH + 5;
  }

  // 4. Vitals Summary Bar (if available)
  const vitals = clinical.vitals || {};
  const bp = vitals.bloodPressure || vitals.bp || '';
  const temp = vitals.temperature || vitals.temp || '';
  const pulseRaw = String(vitals.pulse || '').trim();
  const spo2Raw = String(vitals.spo2 || '').trim();
  const pulseFormatted = pulseRaw ? (/bpm/i.test(pulseRaw) ? pulseRaw : `${pulseRaw} bpm`) : '--';
  const spo2Formatted = spo2Raw ? (/%/.test(spo2Raw) ? spo2Raw : `${spo2Raw}%`) : '--';

  if (bp || pulseRaw || temp || spo2Raw) {
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, cursorY, contentWidth, 10, 'F');
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(51, 65, 85);

    const vitalsStr = `VITALS: BP: ${bp || '--'} | Pulse: ${pulseFormatted} | Temp: ${temp || '--'} | SpO2: ${spo2Formatted}`;
    doc.text(vitalsStr, margin + 5, cursorY + 6.5);
    cursorY += 15;
  }

  // 5. Presenting Symptoms & Provisional Diagnosis
  printBulletSection('PRESENTING SYMPTOMS:', clinical.symptoms, 10, 9, [51, 65, 85]);
  printBulletSection('PROVISIONAL DIAGNOSIS:', clinical.diagnosis, 10, 9, [51, 65, 85]);

  // 6. Formal Prescription (Rx) Table
  checkPageBreak(24);
  cursorY = printWrapped('Rx - PRESCRIBED MEDICATIONS', margin, cursorY, contentWidth, 11, 'bold', [29, 78, 216]); // Royal Blue
  cursorY += 3;

  // Column geometry inside contentWidth (174mm on A4)
  const cols = {
    num: { x: margin + 2, w: 8 },
    med: { x: margin + 10, w: 54 },
    freq: { x: margin + 66, w: 40 },
    dur: { x: margin + 108, w: 22 },
    inst: { x: margin + 132, w: 40 },
  };

  // Table Header
  doc.setFillColor(224, 231, 255); // Indigo 100
  doc.rect(margin, cursorY, contentWidth, 7, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(30, 58, 138);

  doc.text('#', cols.num.x, cursorY + 5);
  doc.text('Medicine & Dosage', cols.med.x, cursorY + 5);
  doc.text('Frequency', cols.freq.x, cursorY + 5);
  doc.text('Duration', cols.dur.x, cursorY + 5);
  doc.text('Instructions', cols.inst.x, cursorY + 5);

  cursorY += 8;

  // Table Rows with wrapped text per column
  if (medications.length === 0) {
    cursorY = printWrapped('No prescription medications recorded for this session.', margin + 3, cursorY + 4, contentWidth, 9, 'italic', [100, 116, 139]);
    cursorY += 6;
  } else {
    for (const med of medications) {
      doc.setFontSize(8);
      const medLines = doc.splitTextToSize(`${med.medicine} (${med.dosage})`, cols.med.w - 2);
      const freqLines = doc.splitTextToSize(med.frequency || 'Not specified', cols.freq.w - 2);
      const durLines = doc.splitTextToSize(med.duration || 'Not specified', cols.dur.w - 2);
      const instLines = doc.splitTextToSize(med.instructions || 'With food', cols.inst.w - 2);

      const maxLines = Math.max(medLines.length, freqLines.length, durLines.length, instLines.length, 1);
      const lineHeight = 3.8;
      const rowHeight = Math.max(9, maxLines * lineHeight + 4);

      checkPageBreak(rowHeight + 2);
      doc.setFillColor(med.id % 2 === 0 ? 248 : 255, med.id % 2 === 0 ? 250 : 255, med.id % 2 === 0 ? 252 : 255);
      doc.rect(margin, cursorY - 1, contentWidth, rowHeight, 'F');

      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);

      doc.setFont('helvetica', 'normal');
      doc.text(String(med.id), cols.num.x, cursorY + 4);
      doc.setFont('helvetica', 'bold');
      doc.text(medLines, cols.med.x, cursorY + 4);

      doc.setFont('helvetica', 'normal');
      doc.text(freqLines, cols.freq.x, cursorY + 4);
      doc.text(durLines, cols.dur.x, cursorY + 4);
      doc.text(instLines, cols.inst.x, cursorY + 4);

      cursorY += rowHeight + 1;
    }
  }

  cursorY += 6;

  // 7. Recommended Tests, Lifestyle Advice & Follow-Up Plan
  printBulletSection('RECOMMENDED INVESTIGATIONS / TESTS:', clinical.tests_recommended);
  printBulletSection('ADVICE & DIETARY GUIDELINES:', clinical.lifestyle_advice);
  printBulletSection('FOLLOW-UP INSTRUCTIONS:', clinical.follow_up_plan);

  // 8. Doctor Signoff & Footer (computed relative to cursorY so it never overlaps content)
  if (cursorY + 35 > pageHeight - margin) {
    doc.addPage();
    cursorY = margin;
  }
  const signoffY = Math.max(cursorY + 10, pageHeight - margin - 26);
  doc.setDrawColor(203, 213, 225);
  doc.line(pageWidth - margin - 50, signoffY, pageWidth - margin, signoffY);

  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(doctor.name, pageWidth - margin - 50, signoffY + 4);
  doc.setFont('helvetica', 'normal');
  if (isDraft) {
    doc.setTextColor(185, 28, 28);
    doc.text('UNSIGNED DRAFT — NOT VALID FOR DISPENSING', pageWidth - margin - 50, signoffY + 8);
  } else {
    doc.setTextColor(100, 116, 139);
    doc.text('Digitally Verified Prescriber', pageWidth - margin - 50, signoffY + 8);
    const signedDate = consultation.signedAt ? new Date(consultation.signedAt) : null;
    if (signedDate && !Number.isNaN(signedDate.getTime())) {
      doc.text(`Signed: ${signedDate.toISOString().replace('T', ' ').slice(0, 16)} UTC`, pageWidth - margin - 50, signoffY + 12);
    }
  }

  // Legal Disclaimer Footer
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text('This digital prescription was generated electronically via the Smart Telehealth Platform in compliance with telemedicine regulations.', margin, pageHeight - margin);

  return doc;
}

module.exports = {
  compilePrescriptionPDF,
};
