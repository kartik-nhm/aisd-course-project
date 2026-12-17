/**
 * Shared helpers for the doctor patient roster and the full-history PDF export.
 * Only data that exists in ConsultationSummary / Patient is returned; nothing is invented.
 */
const ConsultationSummary = require('../models/ConsultationSummary');
const Patient = require('../models/Patient');
const ConsultationTrack = require('../models/ConsultationTrack');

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

// Consultation rooms are not stored in the database, so remember who was paired with whom.
// Only patient- or admin-initiated rooms are recorded: a doctor cannot grant themselves access.
const ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const roomPairs = new Map();

function pairKey(email, phone) {
  return `${String(email || '').toLowerCase().trim()}|${normalizePhone(phone)}`;
}

function recordRoomPair(doctorEmail, patientPhone) {
  if (!String(doctorEmail || '').trim() || !normalizePhone(patientPhone)) return;
  const now = Date.now();
  for (const [k, t] of roomPairs) if (now - t > ROOM_TTL_MS) roomPairs.delete(k);
  roomPairs.set(pairKey(doctorEmail, patientPhone), now);
}

/**
 * Treating relationship: does this doctor (by email) have a consultation with the patient?
 * True when a ConsultationSummary, a ConsultationTrack or a recorded consultation room links them.
 * Fails closed when either value is empty.
 */
async function doctorHasTreated(doctorEmail, phone) {
  const email = String(doctorEmail || '').toLowerCase().trim();
  const normalized = normalizePhone(phone);
  if (!email || !normalized) return false;
  const t = roomPairs.get(pairKey(email, normalized));
  if (t && Date.now() - t <= ROOM_TTL_MS) return true;
  const rows = await ConsultationSummary.find({ patient_phonenumber: normalized }).lean();
  if (rows.some((r) => String(r.doctor_email_id || '').toLowerCase().trim() === email)) return true;
  const tracks = await ConsultationTrack.find({ patientPhone: normalized }).lean();
  return tracks.some((r) => String(r.doctorEmail || '').toLowerCase().trim() === email);
}

/** Allergies from several sources as one de-duplicated string. A source can add, never remove. */
function mergeAllergies(...sources) {
  const seen = new Set();
  const out = [];
  for (const src of sources) {
    const parts = Array.isArray(src) ? src : String(src || '').split(/[,;\n]+/);
    for (const part of parts) {
      const v = cleanAllergies(part);
      if (!v) continue;
      const k = v.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(v);
    }
  }
  return out.join(', ');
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

module.exports = { mergeAllergies, recordRoomPair, cleanAllergies, normalizePhone, visitTime, toVisit, doctorHasTreated, loadHistory };
