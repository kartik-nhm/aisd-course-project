/**
 * Consultation, AI Scribe, EHR Documents, Audit Trail & Prescription Routes
 * Connects Module 1, Module 2, and Module 3 with the REST API.
 */

const express = require('express');
const multer = require('multer');
const { jsPDF } = require('jspdf');
const { v4: uuidv4 } = require('uuid');

const Patient = require('../models/Patient');
const DoctorProfile = require('../models/DoctorProfile');
const ConsultationSummary = require('../models/ConsultationSummary');
const ConsultationTrack = require('../models/ConsultationTrack');
const PatientDocument = require('../models/PatientDocument');
const AuditLog = require('../models/AuditLog');
const {
  attachAuth,
  requireAuth,
  requireHumanDoctor,
  requireRoleIfAuthenticated,
  recordAuditLog,
} = require('../middleware/auth');
const { createFollowUpPlan } = require('../services/followUpAgent');
const { env } = require('../config/env');
const { doctorHasTreated, mergeAllergies, recordRoomPair } = require('../services/rosterService');

// Import Domain Modules
const {
  createConsultationRoom,
  DoctorAvailabilityRegistry,
  STOMP_DESTINATIONS,
} = require('../../../../modules/telehealth-signaling');
const {
  processConsultationAudio,
  extractClinicalEntities,
  classifyConsultationSeverity,
  transcribeConsultationAudio,
  mergeTracks,
} = require('../../../../modules/clinical-ai-scribe');
const prescriptionModule = require('../../../../modules/prescription-generator');
const {
  compilePrescriptionPDF,
  validateAndSanitizePrescription,
  validateFullPrescription,
  checkDrugAllergyConflict,
} = prescriptionModule;

const router = express.Router();
const uploadAudio = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });
const uploadDocument = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(attachAuth);

function runPrescriptionSafetySanitizer(prescription = []) {
  const result = validateAndSanitizePrescription(prescription);
  return {
    prescription: result?.items || [],
    excludedDrugs: result?.excludedDrugs || [],
    validationWarnings: result?.validationWarnings || [],
  };
}

/**
 * Access to one patient's data. Fails closed.
 * Patients: only their own phone. Doctors: only patients they have a consultation with.
 * Admins: allowed when their role is listed. Returns false after sending the error response.
 */
async function authorizePatientAccess(req, res, patientPhone, allowedRoles = ['patient', 'doctor', 'admin']) {
  if (!req.auth) {
    res.status(401).json({ message: 'Authentication required' });
    return false;
  }
  if (!allowedRoles.includes(req.auth.role)) {
    res.status(403).json({ message: 'Forbidden: Insufficient privileges' });
    return false;
  }
  const targetPhone = String(patientPhone || '').trim();
  if (req.auth.role === 'admin') return true;
  if (!targetPhone) {
    res.status(403).json({ message: 'Forbidden: A patient phone number is required' });
    return false;
  }
  if (req.auth.role === 'patient') {
    const authPhone = String(req.auth.phone || req.auth.subject || '').trim();
    if (!authPhone || authPhone !== targetPhone) {
      res.status(403).json({ message: 'Forbidden: Patients can only access their own records' });
      return false;
    }
    return true;
  }
  if (req.auth.role === 'doctor') {
    if (!(await doctorHasTreated(req.auth.email, targetPhone))) {
      res.status(403).json({ message: 'Forbidden: You have no consultation with this patient' });
      return false;
    }
    return true;
  }
  res.status(403).json({ message: 'Forbidden: Insufficient privileges' });
  return false;
}

const sameEmail = (a, b) => Boolean(String(a || '').trim()) && String(a).toLowerCase().trim() === String(b || '').toLowerCase().trim();

/** Only the note's own doctor or an admin may edit or sign a note. */
function canManageNote(req, note) {
  if (!req.auth) return false;
  if (req.auth.role === 'admin') return true;
  return req.auth.role === 'doctor' && sameEmail(req.auth.email, note.doctor_email_id);
}

function validateOverride(body) {
  if (body?.allergyOverride === true && !String(body.overrideReason || '').trim()) {
    throw httpError(400, 'An allergy override requires a written overrideReason');
  }
}

function broadcastDoctorAvailability(req, email, available) {
  const stompBroker = req.app.get('stompBroker');
  const topic = STOMP_DESTINATIONS?.TOPIC_DOCTOR_AVAILABILITY || '/topic/doctors/availability';
  if (stompBroker && typeof stompBroker.broadcastToTopic === 'function') {
    stompBroker.broadcastToTopic(topic, {
      email: String(email).toLowerCase().trim(),
      available,
      timestamp: new Date().toISOString(),
    });
  }
}

async function resolveDoctorMetadata(doctorEmail, fallbackName = '') {
  const normalized = String(doctorEmail || '').toLowerCase().trim();
  const profile = normalized ? await DoctorProfile.findOne({ email: normalized }).lean() : null;
  return {
    doctorName: profile?.name || fallbackName || 'Attending Physician',
    doctorSpecialty: profile?.specialty || 'General Medicine & Telehealth',
    doctorRegNumber: profile?.regNumber || '',
    clinicName: profile?.clinicName || 'Smart Telehealth Clinic',
  };
}

/**
 * List all registered doctors and their real-time online status (Module 1).
 */
router.get('/doctors', async (_req, res) => {
  try {
    const doctors = await DoctorProfile.find({}).lean();
    const enriched = doctors.map((doc) => ({
      ...doc,
      isAvailable: DoctorAvailabilityRegistry.isAvailable(doc.email),
    }));
    return res.json({ success: true, doctors: enriched });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Create a new video consultation session (Module 1) and push invite to doctor STOMP queue.
 */
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

router.post('/room/create', requireAuth(['patient', 'doctor', 'admin']), async (req, res) => {
  try {
    const { patientPhone, doctorEmail, patientName, allergies, scenario } = req.body || {};
    const resolvedPhone = String(patientPhone || req.auth?.phone || '').trim();
    if (req.auth?.role === 'patient' && resolvedPhone !== String(req.auth.phone || req.auth.subject || '').trim()) {
      return res.status(403).json({ message: 'Forbidden: Patients can only start consultations for themselves' });
    }
    const resolvedDoctor = String(doctorEmail || (req.auth?.role === 'doctor' ? req.auth.email : '') || '').toLowerCase().trim();
    if (!resolvedPhone) return res.status(400).json({ error: 'patientPhone is required' });
    if (!resolvedDoctor) return res.status(400).json({ error: 'doctorEmail is required: choose an available doctor' });
    if (req.auth?.role === 'patient' && !DoctorAvailabilityRegistry.isAvailable(resolvedDoctor)) {
      return res.status(409).json({
        code: 'DOCTOR_UNAVAILABLE',
        error: 'This doctor is offline right now. Choose a doctor marked Available, or try again later.',
      });
    }

    const room = createConsultationRoom({
      patientPhone: resolvedPhone,
      doctorEmail: resolvedDoctor,
      jitsiDomain: process.env.NEXT_PUBLIC_JITSI_DOMAIN || 'meet.codequantum.in',
    });

    // Patient- or admin-started rooms establish a treating relationship; doctor-started ones do not.
    if (['patient', 'admin'].includes(req.auth?.role)) recordRoomPair(resolvedDoctor, resolvedPhone);

    const stompBroker = req.app.get('stompBroker');
    if (doctorEmail && stompBroker && typeof stompBroker.pushDoctorCallInvite === 'function') {
      let resolvedName = patientName || req.auth?.name || '';
      let resolvedAllergies = allergies || '';
      if (!resolvedName || !resolvedAllergies) {
        const patient = await Patient.findOne({ phone: resolvedPhone }).lean();
        if (patient) {
          resolvedName = resolvedName || patient.name || '';
          resolvedAllergies = resolvedAllergies || patient.allergies || '';
        }
      }
      stompBroker.pushDoctorCallInvite({
        doctorEmail: resolvedDoctor,
        meetingUuid: room.meetingUuid,
        roomId: room.roomId,
        roomUrl: room.roomUrl,
        patientPhone: resolvedPhone,
        patientName: resolvedName,
        allergies: resolvedAllergies,
        scenario: scenario || '',
      });
    }

    return res.json({ success: true, room });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Doctor availability status endpoints (Module 1).
 */
router.post('/doctor-availability/set', requireRoleIfAuthenticated(['doctor']), (req, res) => {
  const email = req.auth?.email || req.query.email || req.body?.email;
  if (!email) return res.status(400).json({ error: 'Doctor email required' });
  DoctorAvailabilityRegistry.setAvailable(email);
  broadcastDoctorAvailability(req, email, true);
  return res.json({ email, available: true });
});

router.post('/doctor-availability/heartbeat', requireRoleIfAuthenticated(['doctor']), (req, res) => {
  const email = req.auth?.email || req.query.email || req.body?.email;
  if (email) {
    // A heartbeat only comes from a doctor page that is switched on, so it also re-registers a
    // doctor the server forgot (for example after an API restart) instead of leaving them 'Busy'.
    DoctorAvailabilityRegistry.setAvailable(email);
    broadcastDoctorAvailability(req, email, true);
  }
  return res.json({ status: 'extended', email });
});

router.post('/doctor-availability/unset', requireRoleIfAuthenticated(['doctor']), (req, res) => {
  const email = req.auth?.email || req.query.email || req.body?.email;
  if (email) {
    DoctorAvailabilityRegistry.unsetAvailable(email);
    broadcastDoctorAvailability(req, email, false);
  }
  return res.json({ email, available: false });
});

router.get('/doctor-availability/check', (req, res) => {
  const { email } = req.query;
  const isAvailable = DoctorAvailabilityRegistry.isAvailable(email);
  return res.json({ email, isAvailable });
});

/**
 * Run Simulated or Direct Text Scribing (Module 2).
 */
router.post('/scribe/simulate', requireAuth(['doctor', 'patient', 'admin']), async (req, res) => {
  try {
    const { transcript, patientPhone = '' } = req.body || {};
    const sampleDialogue = String(transcript || '').trim();
    if (!sampleDialogue) {
      return res.status(400).json({ error: 'transcript is required' });
    }

    const aiOptions = {
      transcript: sampleDialogue,
      apiKey: env.GOOGLE_API_KEY,
      model: env.GEMINI_MODEL,
      tokenlabApiKey: env.TOKENLAB_API_KEY,
      tokenlabApiBase: env.TOKENLAB_API_BASE,
      tokenlabModel: env.TOKENLAB_MODEL,
    };

    const [clinicalData, triage] = await Promise.all([
      extractClinicalEntities(aiOptions),
      classifyConsultationSeverity(aiOptions),
    ]);

    let excludedDrugs = [];
    if (Array.isArray(clinicalData.prescription)) {
      const sanitizedResult = runPrescriptionSafetySanitizer(clinicalData.prescription);
      clinicalData.prescription = sanitizedResult.prescription;
      excludedDrugs = sanitizedResult.excludedDrugs;
    }

    let allergyAnalysis = { hasConflict: false, conflicts: [] };
    const storedPatient = patientPhone ? await Patient.findOne({ phone: String(patientPhone).trim() }).lean() : null;
    const patientAllergies = mergeAllergies(storedPatient?.allergies, req.body?.patientAllergies);
    if (patientAllergies && clinicalData.prescription?.length > 0) {
      allergyAnalysis = checkDrugAllergyConflict(patientAllergies, clinicalData.prescription);
    }

    return res.json({
      success: true,
      transcript: sampleDialogue,
      clinicalData,
      triage,
      allergyAnalysis,
      excludedDrugs,
    });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/** Runs extraction and triage on a finished transcript. */
async function buildScribeFromTranscript(transcript, transcriptionProvider) {
  const aiOptions = {
    transcript,
    apiKey: env.GOOGLE_API_KEY,
    model: env.GEMINI_MODEL,
    tokenlabApiKey: env.TOKENLAB_API_KEY,
    tokenlabApiBase: env.TOKENLAB_API_BASE,
    tokenlabModel: env.TOKENLAB_MODEL,
  };
  const [clinicalData, triage] = await Promise.all([
    extractClinicalEntities(aiOptions),
    classifyConsultationSeverity(aiOptions),
  ]);
  return {
    transcript,
    confidence: null,
    transcriptionProvider,
    clinicalData,
    triage,
    processedAt: new Date().toISOString(),
  };
}

/**
 * Shared by /process-audio and /finalize-tracks: prescription safety check, allergy check,
 * and saving the note as an unsigned draft. Returns the JSON body for the response.
 */
async function saveScribeAsDraft(req, { meetingUuid, patientPh, docEmail, scribeResult }) {
  let excludedDrugs = [];
  if (Array.isArray(scribeResult.clinicalData?.prescription)) {
    const sanitizedResult = runPrescriptionSafetySanitizer(scribeResult.clinicalData.prescription);
    scribeResult.clinicalData.prescription = sanitizedResult.prescription;
    excludedDrugs = sanitizedResult.excludedDrugs;
  }

  let allergyAnalysis = { hasConflict: false, conflicts: [] };
  const patientRecord = await Patient.findOne({ phone: patientPh }).lean();
  const patientAllergies = mergeAllergies(patientRecord?.allergies, req.body?.patientAllergies, req.query?.patientAllergies);
  if (patientAllergies && scribeResult.clinicalData?.prescription?.length > 0) {
    allergyAnalysis = checkDrugAllergyConflict(patientAllergies, scribeResult.clinicalData.prescription);
  }

  const docMeta = await resolveDoctorMetadata(docEmail, req.auth?.name);
  const consultationDoc = await ConsultationSummary.create({
    meetingUuid: meetingUuid || `meet-${Date.now()}`,
    context: scribeResult.transcript,
    patient_phonenumber: patientPh,
    doctor_email_id: docEmail,
    pincode: String(req.body?.pincode || patientRecord?.pincode || '').trim(),
    doctorName: docMeta.doctorName,
    doctorRegNumber: docMeta.doctorRegNumber,
    clinicName: docMeta.clinicName,
    allergyCheckStatus: allergyAnalysis.hasConflict ? 'CONFLICT' : 'SAFE',
    summary_data: scribeResult.clinicalData,
    triage: scribeResult.triage,
    datetime: new Date(),
  });

  return {
    success: true,
    consultationId: consultationDoc._id,
    triage: scribeResult.triage,
    clinicalData: scribeResult.clinicalData,
    transcript: scribeResult.transcript,
    transcriptionProvider: scribeResult.transcriptionProvider || null,
    allergyAnalysis,
    excludedDrugs,
  };
}

/**
 * Process consultation audio stream or transcript via Module 2.
 */
router.post('/process-audio', requireAuth(['doctor', 'patient', 'admin']), uploadAudio.single('audio'), async (req, res) => {
  try {
    const meetingUuid = String(req.query.meetingUuid || req.body?.meetingUuid || req.query.meetingId || req.body?.meetingId || `meet-${Date.now()}`).trim();
    const patientPh = String(req.query.patientPhone || req.body?.patientPhone || req.query.phnumber || req.body?.phnumber || req.auth?.phone || '').trim();
    const docEmail = String(req.query.doctorEmail || req.body?.doctorEmail || req.query.doctor_email || req.body?.doctor_email || (req.auth?.role === 'doctor' ? req.auth.email : '') || '').toLowerCase().trim();
    const providedTranscript = String(req.body?.transcript || req.query?.transcript || '').trim();
    if (!patientPh) return res.status(400).json({ error: 'patientPhone is required' });
    if (!docEmail) return res.status(400).json({ error: 'doctorEmail is required' });

    let scribeResult;
    let transcriptionError = null;

    if (req.file?.buffer) {
      try {
        scribeResult = await processConsultationAudio({
          audioBuffer: req.file.buffer,
          assemblyAiApiKey: env.ASSEMBLYAI_API_KEY,
          assemblyAiBaseUrl: env.ASSEMBLYAI_BASE_URL,
          sarvamApiKey: env.SARVAM_API_KEY,
          audioMimeType: req.file.mimetype,
          googleApiKey: env.GOOGLE_API_KEY,
          geminiModel: env.GEMINI_MODEL,
          tokenlabApiKey: env.TOKENLAB_API_KEY,
          tokenlabApiBase: env.TOKENLAB_API_BASE,
          tokenlabModel: env.TOKENLAB_MODEL,
          transcript: providedTranscript,
        });
      } catch (aiError) {
        transcriptionError = aiError;
        console.warn('[ConsultationRoute] Audio transcription failed:', aiError.message);
      }
    }

    if (!scribeResult) {
      // Never invent a transcript. Without a result or a supplied transcript, say so.
      if (!providedTranscript) {
        if (!req.file?.buffer) {
          return res.status(400).json({ success: false, error: 'Send an audio recording or a transcript.' });
        }
        return res.status(503).json({
          success: false,
          code: 'TRANSCRIPTION_UNAVAILABLE',
          error: `Transcription unavailable. ${transcriptionError ? transcriptionError.message : 'No speech-to-text service is configured.'}`,
        });
      }
      scribeResult = await buildScribeFromTranscript(providedTranscript, 'provided-transcript');
    }

    return res.json(await saveScribeAsDraft(req, { meetingUuid, patientPh, docEmail, scribeResult }));
  } catch (error) {
    console.error('[ConsultationRoute] process-audio failed:', error);
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * One participant uploads only their own microphone recording. The doctor's
 * /finalize-tracks call later merges both sides into one conversation.
 */
router.post('/process-audio-track', requireAuth(['doctor', 'patient', 'admin']), uploadAudio.single('audio'), async (req, res) => {
  try {
    const body = req.body || {};
    const meetingUuid = String(body.meetingUuid || req.query.meetingUuid || '').trim();
    const speakerRole = String(body.speakerRole || req.query.speakerRole || '').toLowerCase().trim();
    const startedAt = Number(body.recordingStartedAt || req.query.recordingStartedAt);
    if (!meetingUuid) return res.status(400).json({ error: 'meetingUuid is required' });
    if (!['doctor', 'patient'].includes(speakerRole)) {
      return res.status(400).json({ error: "speakerRole must be 'doctor' or 'patient'" });
    }
    if (!Number.isFinite(startedAt) || startedAt <= 0) {
      return res.status(400).json({ error: 'recordingStartedAt (epoch milliseconds) is required' });
    }
    if (!req.file?.buffer?.length) return res.status(400).json({ error: 'Send an audio recording.' });

    const authRole = req.auth?.role;
    let patientPhone = String(body.patientPhone || req.query.patientPhone || '').trim();
    let doctorEmail = String(body.doctorEmail || req.query.doctorEmail || '').toLowerCase().trim();
    if (authRole === 'patient') {
      if (speakerRole !== 'patient') return res.status(403).json({ error: 'A patient can only upload the patient track.' });
      const ownPhone = String(req.auth?.phone || '').trim();
      if (patientPhone && ownPhone && patientPhone !== ownPhone) {
        return res.status(403).json({ error: 'You can only upload a track for your own phone number.' });
      }
      patientPhone = ownPhone || patientPhone;
    } else if (authRole === 'doctor') {
      if (speakerRole !== 'doctor') return res.status(403).json({ error: 'A doctor can only upload the doctor track.' });
      doctorEmail = String(req.auth?.email || doctorEmail).toLowerCase().trim();
    }

    let result;
    try {
      result = await transcribeConsultationAudio(req.file.buffer, env.ASSEMBLYAI_API_KEY, env.ASSEMBLYAI_BASE_URL, '', {
        sarvamApiKey: env.SARVAM_API_KEY,
        mimeType: req.file.mimetype,
        numSpeakers: 1,
        withTimestamps: true,
      });
    } catch (err) {
      if (err.name === 'TranscriptionUnavailableError') {
        return res.status(503).json({ success: false, code: 'TRANSCRIPTION_UNAVAILABLE', error: `Transcription unavailable. ${err.message}` });
      }
      throw err;
    }

    let segments = Array.isArray(result.segments) ? result.segments : [];
    if (segments.length === 0 && result.provider === 'assemblyai' && Array.isArray(result.utterances)) {
      // AssemblyAI reports milliseconds.
      segments = result.utterances
        .filter((u) => String(u.text || '').trim() && Number.isFinite(Number(u.start)))
        .map((u) => ({ text: String(u.text).trim(), start: Number(u.start) / 1000, end: Number(u.end) / 1000 }));
    }

    const fields = {
      recordingStartedAt: startedAt,
      text: result.text,
      segments,
      provider: result.provider || '',
      languageCode: result.languageCode || null,
      patientPhone,
      doctorEmail,
    };
    const existing = await ConsultationTrack.findOne({ meetingUuid, speakerRole });
    if (existing) await ConsultationTrack.updateOne({ meetingUuid, speakerRole }, { $set: fields });
    else await ConsultationTrack.create({ meetingUuid, speakerRole, ...fields });

    return res.json({
      success: true,
      meetingUuid,
      speakerRole,
      hasTimestamps: segments.length > 0,
      segmentCount: segments.length,
      transcriptionProvider: result.provider || null,
    });
  } catch (error) {
    console.error('[ConsultationRoute] process-audio-track failed:', error);
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Doctor (or admin) merges the available tracks into one conversation, then runs the
 * same extraction, triage, safety, allergy and draft-saving steps as /process-audio.
 */
router.post('/finalize-tracks', requireAuth(['doctor', 'admin']), async (req, res) => {
  try {
    const body = req.body || {};
    const meetingUuid = String(body.meetingUuid || '').trim();
    if (!meetingUuid) return res.status(400).json({ error: 'meetingUuid is required' });

    const tracks = (await ConsultationTrack.find({ meetingUuid }).lean()) || [];
    const merged = mergeTracks(tracks);
    if (!merged.transcript) {
      return res.status(404).json({ success: false, error: 'No recordings have arrived for this consultation yet.' });
    }

    // While the other side is still uploading, the client can ask us to wait without saving anything.
    if (body.requireBoth && merged.partial) {
      return res.status(202).json({
        success: false,
        pending: true,
        partial: true,
        tracksPresent: merged.present,
        missingTracks: merged.missing,
      });
    }

    const patientPh = String(
      body.patientPhone || tracks.find((t) => t.patientPhone)?.patientPhone || ''
    ).trim();
    const docEmail = String(
      body.doctorEmail || (req.auth?.role === 'doctor' ? req.auth.email : '') || tracks.find((t) => t.doctorEmail)?.doctorEmail || ''
    ).toLowerCase().trim();
    if (!patientPh) return res.status(400).json({ error: 'patientPhone is required' });
    if (!docEmail) return res.status(400).json({ error: 'doctorEmail is required' });

    const providers = [...new Set(tracks.map((t) => t.provider).filter(Boolean))];
    const scribeResult = await buildScribeFromTranscript(merged.transcript, providers.join('+') || null);
    // Finalizing again (for example after the missing side arrived) replaces the earlier unsigned draft.
    const priorDrafts = await ConsultationSummary.find({ meetingUuid, doctor_email_id: docEmail, isSigned: false }).lean();
    const payload = await saveScribeAsDraft(req, { meetingUuid, patientPh, docEmail, scribeResult });
    for (const d of priorDrafts || []) await ConsultationSummary.deleteOne({ _id: d._id });
    return res.json({
      ...payload,
      partial: merged.partial,
      tracksPresent: merged.present,
      missingTracks: merged.missing,
      ...(merged.partial ? { warning: `Only the ${merged.present[0]}'s audio was received. The ${merged.missing[0]}'s side is missing.` } : {}),
    });
  } catch (error) {
    console.error('[ConsultationRoute] finalize-tracks failed:', error);
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Saves a consultation note as an UNSIGNED draft. Signing happens only in POST /:id/sign:
 * any client isSigned / signedAt is ignored here. Callers must have rejected signed targets.
 */
async function persistConsultationNote(req, existingDoc = null, { forceDraft = false } = {}) {
  const body = req.body || {};
  validateOverride(body);
  const patientPhone = String(existingDoc?.patient_phonenumber || body.patientPhone || '').trim();
  if (existingDoc && body.patientPhone && String(body.patientPhone).trim() !== patientPhone) {
    throw httpError(400, 'patientPhone does not match the consultation being updated');
  }
  const doctorEmail = String(
    existingDoc?.doctor_email_id ||
      (req.auth?.role === 'doctor' ? req.auth.email : '') ||
      body.doctorEmail ||
      ''
  )
    .toLowerCase()
    .trim();
  if (!patientPhone) throw httpError(400, 'patientPhone is required');
  if (!doctorEmail) throw httpError(400, 'doctorEmail is required');
  const meetingUuid = String(body.meetingUuid || existingDoc?.meetingUuid || `meet-${Date.now()}`).trim();
  const clinicalData = body.clinicalData ? JSON.parse(JSON.stringify(body.clinicalData)) : existingDoc?.summary_data;
  const triage = body.triage || existingDoc?.triage || { severity: 'Low', rationale: 'Routine telehealth review', recommendedUrgencyHours: 48 };
  const transcript = body.transcript !== undefined ? body.transcript : (existingDoc?.context || '');

  let excludedDrugs = [];
  if (clinicalData && Array.isArray(clinicalData.prescription)) {
    const sanitizedResult = runPrescriptionSafetySanitizer(clinicalData.prescription);
    clinicalData.prescription = sanitizedResult.prescription;
    excludedDrugs = sanitizedResult.excludedDrugs;
  }

  let allergyAnalysis = { hasConflict: false, conflicts: [] };
  const patient = await Patient.findOne({ phone: patientPhone }).lean();
  const patientAllergies = mergeAllergies(patient?.allergies, body.patientAllergies);
  if (patientAllergies && clinicalData?.prescription?.length > 0) {
    allergyAnalysis = checkDrugAllergyConflict(patientAllergies, clinicalData.prescription);
  }

  const docMeta = await resolveDoctorMetadata(doctorEmail, req.auth?.name);
  // Computed by the server only; "OVERRIDDEN" is set at signing time, never from a draft request.
  const allergyCheckStatus = allergyAnalysis.hasConflict ? 'CONFLICT' : 'SAFE';
  const pincode = String(body.pincode || existingDoc?.pincode || patient?.pincode || '').trim();

  const payload = {
    meetingUuid,
    context: transcript,
    patient_phonenumber: patientPhone,
    doctor_email_id: doctorEmail,
    pincode,
    doctorName: body.doctorName || existingDoc?.doctorName || docMeta.doctorName,
    doctorRegNumber: body.doctorRegNumber || existingDoc?.doctorRegNumber || docMeta.doctorRegNumber,
    clinicName: body.clinicName || existingDoc?.clinicName || docMeta.clinicName,
    isSigned: false,
    signedAt: null,
    allergyCheckStatus,
    summary_data: clinicalData,
    triage,
  };

  let savedDoc;
  if (existingDoc) {
    savedDoc = await ConsultationSummary.findOneAndUpdate(
      { _id: existingDoc._id, isSigned: { $ne: true } },
      { $set: payload },
      { new: true }
    );
    if (!savedDoc) throw httpError(409, 'This note is already signed and cannot be changed. Create a new draft that amends it.');
  } else {
    savedDoc = await ConsultationSummary.create({
      ...payload,
      datetime: new Date(),
    });
  }

  await recordAuditLog({
    userId: req.auth?.subject || doctorEmail,
    userRole: req.auth?.role || 'doctor',
    action: forceDraft
      ? (existingDoc ? 'UPDATE_CONSULTATION_DRAFT' : 'CREATE_CONSULTATION_DRAFT')
      : (existingDoc ? 'UPDATE_CONSULTATION_NOTE' : 'CREATE_CONSULTATION_NOTE'),
    resourceType: 'ConsultationSummary',
    resourceId: String(savedDoc._id),
    agentActor: req.agentActor,
    details: {
      patientPhone,
      meetingUuid,
      isSigned: false,
      allergyCheckStatus,
      excludedDrugsCount: excludedDrugs.length,
    },
  });

  return { doc: savedDoc, excludedDrugs, allergyAnalysis };
}

/**
 * Looks up the note a save request targets and checks the caller may change it.
 * Returns the existing note or null (new note). Sends the response and returns undefined on denial.
 */
async function resolveEditTarget(req, res, targetId, meetingUuid) {
  let existing = null;
  if (targetId) {
    existing = await ConsultationSummary.findById(targetId).lean();
    if (!existing) {
      res.status(404).json({ error: 'Consultation note not found' });
      return undefined;
    }
  } else if (meetingUuid) {
    existing = await ConsultationSummary.findOne({ meetingUuid: String(meetingUuid).trim() }).lean();
  }
  if (!existing) return null;
  if (req.auth.role === 'patient') {
    if (!(await authorizePatientAccess(req, res, existing.patient_phonenumber, ['patient']))) return undefined;
  } else if (!canManageNote(req, existing)) {
    res.status(403).json({ message: 'Forbidden: Only the doctor who wrote this note can change it' });
    return undefined;
  }
  if (existing.isSigned) {
    res.status(409).json({
      error: 'This note is already signed and cannot be changed. Create a new draft that amends it.',
      isSigned: true,
      signedAt: existing.signedAt || null,
    });
    return undefined;
  }
  return existing;
}

function rejectAgentSigning(req, res, message) {
  if (req.body?.isSigned === true) {
    if (req.agentActor?.delegated === true) {
      res.status(403).json({ message });
      return true;
    }
  }
  return false;
}

/**
 * Save an unsigned consultation draft (Module 3).
 * ALWAYS forces isSigned: false and signedAt: null regardless of request payload.
 */
router.post('/save-draft', requireAuth(['doctor', 'patient', 'admin']), async (req, res) => {
  try {
    const { consultationId, id, meetingUuid, clinicalData, patientPhone } = req.body || {};
    if (!clinicalData) {
      return res.status(400).json({ error: 'clinicalData is required' });
    }

    if (req.auth.role === 'patient') {
      const targetPhone = String(patientPhone || req.auth.phone || '').trim();
      if (!(await authorizePatientAccess(req, res, targetPhone, ['patient']))) return;
    }

    const existing = await resolveEditTarget(req, res, consultationId || id, meetingUuid);
    if (existing === undefined) return;

    const { doc, excludedDrugs, allergyAnalysis } = await persistConsultationNote(req, existing, { forceDraft: true });
    return res.json({
      success: true,
      consultationId: doc._id,
      consultation: doc,
      excludedDrugs,
      allergyAnalysis,
    });
  } catch (error) {
    return res.status(error.status || error.statusCode || 500).json({ error: error.message, validation: error.validation });
  }
});

/**
 * Save or update a consultation note and prescription as an UNSIGNED draft from the Doctor Portal.
 * Never signs: a client isSigned/signedAt is ignored (use POST /:id/sign). A signed note returns 409.
 * Prevents duplicate ConsultationSummary records when re-saving by consultationId or meetingUuid.
 */
router.post('/save-note', requireAuth(['doctor', 'patient', 'admin']), async (req, res) => {
  try {
    const { consultationId, id, meetingUuid, clinicalData, patientPhone } = req.body || {};
    if (!clinicalData) {
      return res.status(400).json({ error: 'clinicalData is required' });
    }

    if (rejectAgentSigning(req, res, 'Forbidden: Autonomous agents cannot sign clinical prescriptions; use /save-draft or require human doctor approval.')) return;

    if (req.auth.role === 'patient') {
      const targetPhone = String(patientPhone || req.auth.phone || '').trim();
      if (!(await authorizePatientAccess(req, res, targetPhone, ['patient']))) return;
    }

    const existing = await resolveEditTarget(req, res, consultationId || id, meetingUuid);
    if (existing === undefined) return;

    const { doc, excludedDrugs, allergyAnalysis } = await persistConsultationNote(req, existing);
    return res.json({
      success: true,
      consultationId: doc._id,
      consultation: doc,
      excludedDrugs,
      allergyAnalysis,
    });
  } catch (error) {
    return res.status(error.status || error.statusCode || 500).json({ error: error.message, validation: error.validation });
  }
});

/**
 * Update an existing unsigned ConsultationSummary note by ID (Module 3). Never signs; signed notes return 409.
 */
router.put('/note/:id', requireAuth(['doctor', 'patient', 'admin']), async (req, res) => {
  try {
    if (rejectAgentSigning(req, res, 'Forbidden: Autonomous agents cannot sign clinical prescriptions; human doctor approval required.')) return;

    const existing = await resolveEditTarget(req, res, req.params.id, null);
    if (existing === undefined) return;

    const { doc, excludedDrugs, allergyAnalysis } = await persistConsultationNote(req, existing);
    return res.json({
      success: true,
      consultationId: doc._id,
      consultation: doc,
      excludedDrugs,
      allergyAnalysis,
    });
  } catch (error) {
    return res.status(error.status || error.statusCode || 500).json({ error: error.message, validation: error.validation });
  }
});

/**
 * Dedicated clinical signing boundary (Module 3).
 * Requires an authenticated human doctor (rejects agent-delegated requests with 403),
 * runs canonical prescription safety validation, and records fail-closed audit logs.
 */
router.post('/:id/sign', requireAuth(['doctor', 'admin']), requireHumanDoctor, async (req, res) => {
  try {
    const existing = await ConsultationSummary.findById(req.params.id).lean();
    if (!existing) {
      return res.status(404).json({ error: 'Consultation record not found' });
    }
    if (!canManageNote(req, existing)) {
      return res.status(403).json({ message: 'Forbidden: Only the doctor who wrote this note can sign it' });
    }
    if (existing.isSigned) {
      return res.status(409).json({
        error: 'This note is already signed',
        isSigned: true,
        signedAt: existing.signedAt || null,
      });
    }

    const body = req.body || {};
    validateOverride(body);
    const patient = await Patient.findOne({ phone: existing.patient_phonenumber }).lean();
    // Stored allergies always apply; the request can only add to them.
    const patientAllergies = mergeAllergies(patient?.allergies, body.patientAllergies);
    const mergedData = { ...(existing.summary_data || {}), ...(body.clinicalData || {}) };
    if (!body.clinicalData?.prescription && Array.isArray(body.prescription)) mergedData.prescription = body.prescription;
    const prescriptionToValidate = mergedData.prescription || [];

    const cleanList = (v) => (Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean);
    const diagnoses = cleanList(mergedData.diagnosis);
    const symptoms = cleanList(mergedData.symptoms);
    const medicines = (Array.isArray(prescriptionToValidate) ? prescriptionToValidate : []).filter(
      (m) => String(typeof m === 'string' ? m : m?.medicine || m?.drug || '').trim()
    );
    if (diagnoses.length === 0) {
      return res.status(400).json({ error: 'Cannot sign: add at least one diagnosis before signing.' });
    }
    if (symptoms.length === 0 && medicines.length === 0) {
      return res.status(400).json({ error: 'Cannot sign: add at least one symptom or one medicine before signing.' });
    }

    const validation = validateFullPrescription(medicines, patientAllergies, {
      allergyOverride: body.allergyOverride === true,
    });

    if (!validation.canSign) {
      return res.status(400).json({
        error: 'Prescription failed clinical safety validation and cannot be signed',
        validation,
      });
    }

    const docMeta = await resolveDoctorMetadata(existing.doctor_email_id || req.auth.email, req.auth.name);
    const overridden = body.allergyOverride === true && validation.allergyAnalysis?.hasConflict === true;
    const allergyCheckStatus = overridden ? 'OVERRIDDEN' : validation.allergyAnalysis?.hasConflict ? 'CONFLICT' : 'SAFE';
    const signedAt = new Date();
    const nextSummaryData = { ...mergedData, prescription: validation.items };

    // Atomic: only an unsigned note can be signed, so a repeated or racing call gets 409.
    const updated = await ConsultationSummary.findOneAndUpdate(
      { _id: existing._id, isSigned: { $ne: true } },
      {
        $set: {
          isSigned: true,
          signedAt,
          allergyCheckStatus,
          summary_data: nextSummaryData,
          doctorName: existing.doctorName || docMeta.doctorName,
          doctorRegNumber: existing.doctorRegNumber || docMeta.doctorRegNumber,
          clinicName: existing.clinicName || docMeta.clinicName,
        },
      },
      { new: true }
    );
    if (!updated) {
      return res.status(409).json({ error: 'This note is already signed', isSigned: true });
    }

    try {
      await recordAuditLog({
        userId: req.auth.subject || req.auth.email,
        userRole: req.auth.role,
        action: 'SIGN_PRESCRIPTION',
        resourceType: 'ConsultationSummary',
        resourceId: String(existing._id),
        agentActor: req.agentActor,
        failClosed: true,
        details: {
          patientPhone: existing.patient_phonenumber,
          meetingUuid: existing.meetingUuid,
          allergyCheckStatus,
          medicationsCount: validation.items.length,
          signedBy: req.auth.email || req.auth.subject,
          signedAt: signedAt.toISOString(),
          ...(overridden
            ? {
                allergyOverride: true,
                overrideReason: String(body.overrideReason).trim(),
                overrideBy: req.auth.email || req.auth.subject,
                overrideConflicts: (validation.allergyAnalysis?.conflicts || []).map((c) => `${c.drug} vs ${c.allergyMatch}`),
              }
            : {}),
        },
      });
    } catch (auditErr) {
      // Fail-closed rollback if audit persistence failed
      await ConsultationSummary.findOneAndUpdate(
        { _id: existing._id },
        {
          $set: {
            isSigned: false,
            signedAt: null,
            allergyCheckStatus: existing.allergyCheckStatus || 'UNCHECKED',
            summary_data: existing.summary_data,
          },
        }
      );
      return res.status(500).json({ error: auditErr.message });
    }

    // Plan the follow-up check-ins. A failure here must never undo a valid signature.
    try {
      await createFollowUpPlan(updated);
    } catch (planErr) {
      console.warn('[FollowUp] could not plan follow-up:', planErr.message);
    }

    return res.json({
      success: true,
      consultationId: updated._id,
      consultation: updated,
      isSigned: updated.isSigned,
      signedAt: updated.signedAt,
      validation,
    });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Retrieve patient's medical consultation history, doctor enrichment, allergy profile & documents.
 */
router.get('/records/:patientPhone', requireAuth(['patient', 'doctor', 'admin']), async (req, res) => {
  try {
    const { patientPhone } = req.params;
    if (!(await authorizePatientAccess(req, res, patientPhone, ['patient', 'doctor', 'admin']))) return;

    const normalizedPhone = String(patientPhone).trim();
    const [rawHistory, patient, documents, doctors] = await Promise.all([
      ConsultationSummary.find({ patient_phonenumber: normalizedPhone }).sort({ datetime: -1 }).lean(),
      Patient.findOne({ phone: normalizedPhone }).lean(),
      PatientDocument.find({ patientPhoneNumber: normalizedPhone }).sort({ uploadedAt: -1 }).lean(),
      DoctorProfile.find({}).lean(),
    ]);

    const doctorByEmail = new Map(doctors.map((d) => [String(d.email || '').toLowerCase(), d]));
    const history = rawHistory.map((item) => {
      const prof = doctorByEmail.get(String(item.doctor_email_id || '').toLowerCase());
      return {
        ...item,
        doctorName: item.doctorName || prof?.name || 'Attending Physician',
        doctorSpecialty: prof?.specialty || 'General Medicine & Telehealth',
      };
    });

    if (req.auth) {
      await recordAuditLog({
        userId: req.auth.subject,
        userRole: req.auth.role,
        action: 'VIEW_PATIENT_RECORDS',
        resourceType: 'Patient',
        resourceId: normalizedPhone,
        agentActor: req.agentActor,
        details: { visitsCount: history.length, documentsCount: documents.length },
      });
    }

    return res.json({
      success: true,
      patient: patient || {
        name: 'Patient',
        phone: normalizedPhone,
        age: 'Adult',
        bloodType: 'N/A',
        allergies: 'None recorded',
        pincode: '560001',
      },
      visitsCount: history.length,
      history,
      documents,
    });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Upload a patient EHR document (stored as base64 dataUrl in memoryStorage or provided metadata).
 */
router.post(
  '/records/:patientPhone/documents',
  requireAuth(['patient', 'doctor']),
  uploadDocument.single('file'),
  async (req, res) => {
    try {
      const { patientPhone } = req.params;
      if (!(await authorizePatientAccess(req, res, patientPhone, ['patient', 'doctor']))) return;

      const normalizedPhone = String(patientPhone).trim();
      let fileName = req.body?.fileName;
      let fileType = req.body?.fileType;
      let fileUrl = req.body?.fileUrl;
      let fileSize = Number(req.body?.fileSize || 0);

      if (req.file) {
        fileName = fileName || req.file.originalname;
        fileType = fileType || req.file.mimetype || 'application/octet-stream';
        fileUrl = `data:${fileType};base64,${req.file.buffer.toString('base64')}`;
        fileSize = req.file.size;
      }

      if (!fileName || !fileUrl) {
        return res.status(400).json({ error: 'File upload or fileName + fileUrl is required' });
      }

      const document = await PatientDocument.create({
        patientPhoneNumber: normalizedPhone,
        fileName: String(fileName).trim(),
        fileType: String(fileType || 'application/pdf').trim(),
        fileUrl: String(fileUrl),
        fileSize,
        uploadedBy: req.auth.subject || req.auth.email || normalizedPhone,
        uuid: uuidv4(),
        uploadedAt: new Date(),
      });

      await recordAuditLog({
        userId: req.auth.subject,
        userRole: req.auth.role,
        action: 'UPLOAD_PATIENT_DOCUMENT',
        resourceType: 'PatientDocument',
        resourceId: document.uuid,
        agentActor: req.agentActor,
        details: { patientPhone: normalizedPhone, fileName: document.fileName, fileType: document.fileType },
      });

      return res.status(201).json({ success: true, document });
    } catch (error) {
      return res.status(error.status || 500).json({ error: error.message });
    }
  }
);

/**
 * List patient EHR documents.
 */
router.get('/records/:patientPhone/documents', requireAuth(['patient', 'doctor', 'admin']), async (req, res) => {
  try {
    const { patientPhone } = req.params;
    if (!(await authorizePatientAccess(req, res, patientPhone, ['patient', 'doctor', 'admin']))) return;

    const documents = await PatientDocument.find({ patientPhoneNumber: String(patientPhone).trim() })
      .sort({ uploadedAt: -1 })
      .lean();
    return res.json({ success: true, documents });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Delete a patient EHR document by UUID.
 */
router.delete('/records/:patientPhone/documents/:uuid', requireAuth(['patient', 'doctor']), async (req, res) => {
  try {
    const { patientPhone, uuid } = req.params;
    if (!(await authorizePatientAccess(req, res, patientPhone, ['patient', 'doctor']))) return;

    const normalizedPhone = String(patientPhone).trim();
    const result = await PatientDocument.deleteOne({
      patientPhoneNumber: normalizedPhone,
      uuid: String(uuid).trim(),
    });

    if (!result || result.deletedCount === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: req.auth.role,
      action: 'DELETE_PATIENT_DOCUMENT',
      resourceType: 'PatientDocument',
      resourceId: String(uuid).trim(),
      agentActor: req.agentActor,
      details: { patientPhone: normalizedPhone },
    });

    return res.json({ success: true, deleted: true, uuid });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Update patient demographics & allergy profile.
 */
router.patch('/patient/:phone', requireAuth(['patient', 'doctor']), async (req, res) => {
  try {
    const { phone } = req.params;
    if (!(await authorizePatientAccess(req, res, phone, ['patient', 'doctor']))) return;

    const normalizedPhone = String(phone).trim();
    const allowedFields = ['name', 'age', 'gender', 'bloodType', 'allergies', 'pincode'];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body && req.body[field] !== undefined) {
        updates[field] = String(req.body[field]).trim();
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid patient profile fields provided for update' });
    }

    const setOnInsert = { phone: normalizedPhone };
    if (!updates.name) setOnInsert.name = req.auth?.name || 'Patient';

    const updated = await Patient.findOneAndUpdate(
      { phone: normalizedPhone },
      { $set: updates, $setOnInsert: setOnInsert },
      { new: true, upsert: true }
    );

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: req.auth.role,
      action: 'UPDATE_PATIENT_PROFILE',
      resourceType: 'Patient',
      resourceId: normalizedPhone,
      agentActor: req.agentActor,
      details: { updatedFields: Object.keys(updates) },
    });

    return res.json({ success: true, patient: updated });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Query clinical & compliance audit logs (Doctor, Pharmacist, Admin).
 */
router.get('/audit-logs', requireAuth(['doctor', 'pharmacist', 'admin']), async (req, res) => {
  try {
    const { userId, resourceType, action } = req.query;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const filter = {};
    if (userId) filter.userId = String(userId).trim();
    if (resourceType) filter.resourceType = String(resourceType).trim();
    if (action) filter.action = String(action).trim();

    const logs = await AuditLog.find(filter).sort({ timestamp: -1 }).limit(limit).lean();
    return res.json({ success: true, count: logs.length, logs });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Export and download printable PDF prescription using Module 3 (jsPDF compiler).
 */
router.get('/prescription/pdf/:consultationId', requireAuth(['patient', 'doctor', 'admin']), async (req, res) => {
  try {
    const { consultationId } = req.params;
    const consultation = await ConsultationSummary.findById(consultationId).lean();
    if (!consultation) {
      return res.status(404).json({ error: 'Consultation record not found' });
    }

    if (!(await authorizePatientAccess(req, res, consultation.patient_phonenumber, ['patient', 'doctor', 'admin']))) return;

    const [patient, doctorProfile] = await Promise.all([
      Patient.findOne({ phone: consultation.patient_phonenumber }).lean(),
      DoctorProfile.findOne({ email: consultation.doctor_email_id }).lean(),
    ]);

    // The override reason lives in the signing audit entry (the note schema has no field for it).
    let allergyOverride = null;
    if (consultation.isSigned && consultation.allergyCheckStatus === 'OVERRIDDEN') {
      const logs = await AuditLog.find({
        action: 'SIGN_PRESCRIPTION',
        resourceType: 'ConsultationSummary',
        resourceId: String(consultation._id),
      }).lean();
      const entry = logs
        .filter((l) => l.details?.allergyOverride === true)
        .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0))[0];
      allergyOverride = {
        reason: entry?.details?.overrideReason || 'Reason not found in audit log',
        by: entry?.details?.overrideBy || consultation.doctorName || '',
      };
    }

    const docInstance = compilePrescriptionPDF(
      jsPDF,
      {
        consultationId: consultation._id,
        meetingUuid: consultation.meetingUuid,
        datetime: consultation.datetime,
        triage: consultation.triage,
        isSigned: Boolean(consultation.isSigned),
        signedAt: consultation.signedAt || null,
        allergyOverride,
        doctor: {
          name: consultation.doctorName || doctorProfile?.name || 'Doctor name not on file',
          specialty: doctorProfile?.specialty || 'General Medicine & Telehealth',
          regNumber: consultation.doctorRegNumber || doctorProfile?.regNumber || 'Not on file',
          clinicName: consultation.clinicName || doctorProfile?.clinicName || 'Smart Telehealth Virtual Clinic',
        },
        patient: {
          name: patient?.name || 'Patient',
          age: patient?.age || 'N/A',
          gender: patient?.gender || 'N/A',
          phone: consultation.patient_phonenumber,
          bloodType: patient?.bloodType || 'N/A',
          allergies: mergeAllergies(patient?.allergies) ? mergeAllergies(patient?.allergies).split(', ') : [],
        },
        clinicalData: consultation.summary_data,
      },
      { isDraft: !consultation.isSigned }
    );

    await recordAuditLog({
      userId: req.auth?.subject || consultation.patient_phonenumber,
      userRole: req.auth?.role || 'anonymous',
      action: 'EXPORT_PRESCRIPTION_PDF',
      resourceType: 'ConsultationSummary',
      resourceId: String(consultationId),
      agentActor: req.agentActor,
      details: {
        patientPhone: consultation.patient_phonenumber,
        doctorEmail: consultation.doctor_email_id,
        isDraft: !consultation.isSigned,
      },
    });

    const pdfBuffer = Buffer.from(docInstance.output('arraybuffer'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Prescription-${consultationId}.pdf"`);
    return res.send(pdfBuffer);
  } catch (error) {
    console.error('[ConsultationRoute] PDF Generation error:', error);
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Cross-match patient allergies with prescribed medications (Module 3 Safety Engine).
 */
router.post('/check-allergy-conflict', requireAuth(['doctor', 'patient', 'admin']), (req, res) => {
  try {
    const { patientAllergies = '', prescribedMedicines = [] } = req.body;
    const analysis = checkDrugAllergyConflict(patientAllergies, prescribedMedicines);
    return res.json({ success: true, ...analysis });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * Canonical prescription safety validation endpoint (Module 3 Safety Engine).
 * Combines Schedule X exclusions, dosage/duration bounds, Paracetamol >4g/day guard,
 * and patient drug allergy cross-reactivity.
 */
router.post('/validate-prescription', requireAuth(['doctor', 'patient', 'admin']), async (req, res) => {
  try {
    const body = req.body || {};
    const items = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.prescription)
        ? body.prescription
        : [];
    validateOverride(body);
    let storedAllergies = '';
    if (body.patientPhone) {
      if (!(await authorizePatientAccess(req, res, body.patientPhone, ['patient', 'doctor', 'admin']))) return;
      const patient = await Patient.findOne({ phone: String(body.patientPhone).trim() }).lean();
      storedAllergies = patient?.allergies || '';
    }
    const patientAllergies = mergeAllergies(storedAllergies, body.patientAllergies);

    const validation = validateFullPrescription(items, patientAllergies, {
      allergyOverride: body.allergyOverride === true,
    });
    return res.json({ success: true, ...validation });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
});

module.exports = router;
