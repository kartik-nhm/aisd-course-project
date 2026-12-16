/**
 * Shared helpers for the doctor patient roster and the full-history PDF export.
 * Only data that exists in ConsultationSummary / Patient is returned; nothing is invented.
 */
const ConsultationSummary = require('../models/ConsultationSummary');
const Patient = require('../models/Patient');

const NO_ALLERGY = /^(none|none recorded|no known allergies|nka|nkda|n\/a|nil|-)$/i;

function cleanAllergies(value) {
  const v = String(value || '').trim();
  if (!v || NO_ALLERGY.test(v)) return '';
  return v;
}

function normalizePhone(value) {
  return String(value || '').trim();
}

function visitTime(c) {
  const t = new Date(c.datetime || c.createdAt || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

function toVisit(c) {
  const d = c.summary_data || {};
  const vitals = {};
  for (const [k, v] of Object.entries(d.vitals || {})) {
    if (String(v || '').trim()) vitals[k] = String(v).trim();
  }
  return {
    id: String(c._id),
    date: c.datetime || c.createdAt || null,
    doctorName: c.doctorName || '',
    doctorEmail: c.doctor_email_id || '',
    diagnosis: d.diagnosis || [],
    symptoms: d.symptoms || [],
    vitals,
    prescription: (d.prescription || []).filter((m) => String(m.medicine || '').trim()),
    isSigned: Boolean(c.isSigned),
  };
}

/** Does this doctor (by email) have at least one consultation with the patient? */
async function doctorHasTreated(doctorEmail, phone) {
  const email = String(doctorEmail || '').toLowerCase().trim();
  if (!email) return false;
  const rows = await ConsultationSummary.find({ patient_phonenumber: normalizePhone(phone) }).lean();
  return rows.some((r) => String(r.doctor_email_id || '').toLowerCase().trim() === email);
}

/** All visits for a patient, newest first, with the patient profile (name null if unknown). */
async function loadHistory(phone) {
  const normalized = normalizePhone(phone);
  const [rows, patient] = await Promise.all([
    ConsultationSummary.find({ patient_phonenumber: normalized }).lean(),
    Patient.findOne({ phone: normalized }).lean(),
  ]);
  rows.sort((a, b) => visitTime(b) - visitTime(a));
  return {
    patient: {
      name: patient?.name || null,
      phone: normalized,
      allergies: cleanAllergies(patient?.allergies),
    },
    visits: rows.map(toVisit),
  };
}

module.exports = { cleanAllergies, normalizePhone, visitTime, toVisit, doctorHasTreated, loadHistory };
