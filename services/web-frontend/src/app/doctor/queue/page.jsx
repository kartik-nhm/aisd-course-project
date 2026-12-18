'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import Script from 'next/script';
import { Client } from '@stomp/stompjs';
import Header from '../../../components/Header';
import {
  Stethoscope,
  Video,
  User,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  FileText,
  ShieldCheck,
  ShieldAlert,
  Plus,
  Trash2,
  Download,
  FileCheck2,
  ExternalLink,
  Loader2,
  PhoneIncoming,
  PhoneOff,
  XCircle,
} from 'lucide-react';
import {
  JITSI_DOMAIN,
  JITSI_EXTERNAL_API_URL,
  BACKEND_BASE_URL,
  WEBSOCKET_URL,
} from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { startOwnMicRecording, uploadOwnTrack, finalizeTracks } from '@/lib/own-mic-recorder';
import { useCopilot, toAgentSlug } from '@/lib/copilot-context';
import {
  useVacpEntity,
  useVacpState,
  useVacpAction,
  useVacpDataHandle,
} from '@/lib/vacp/VacpProvider';
import { inspectBackendOrLocalData } from '@/lib/vacp/schema';
import {
  checkScheduleXDrug,
  validatePrescriptionItem,
  STANDARD_FREQUENCIES,
} from '@/lib/rx-safety';

const NO_PATIENT = {
  id: null,
  patientName: '',
  phone: '',
  age: '',
  bloodType: '',
  allergies: '',
  complaint: '',
  triage: '',
  waitTime: '',
};

function buildInitialDraftForPatient(patient) {
  // Nothing is pre-filled. The only patient-specific text is the complaint the patient gave
  // when they joined the queue. Notes, vitals and prescriptions start empty.
  return {
    transcript: '',
    clinicalData: {
      symptoms: patient?.complaint ? [patient.complaint] : [],
      diagnosis: [],
      vitals: { bloodPressure: '', pulse: '', temperature: '', spo2: '' },
      prescription: [],
      lifestyle_advice: [],
      tests_recommended: [],
      follow_up_plan: [],
    },
    triage: {
      severity: patient?.triage && patient.triage !== 'Unassessed' ? patient.triage : 'Low',
      rationale: 'Awaiting clinical assessment.',
      recommendedUrgencyHours: 24,
    },
    consultationId: null,
    prescriptionIssued: false,
    meetingId: patient?.meetingUuid || '',
  };
}

function matchStandardFrequency(freq, options) {
  const raw = String(freq || '').trim();
  if (!raw) return options[0]?.value || 'OD (Once daily)';
  const exact = options.find((o) => o.value === raw);
  if (exact) return exact.value;
  const upper = raw.toUpperCase();
  const codeMatch = options.find((o) => {
    const code = o.value.split(/\s+/)[0].toUpperCase();
    return upper === code || upper.includes(`(${code})`) || upper.startsWith(`${code} `);
  });
  return codeMatch ? codeMatch.value : raw;
}

function normalizeRxValidation(item) {
  const result = typeof validatePrescriptionItem === 'function' ? validatePrescriptionItem(item) || {} : {};
  const sxResult = typeof checkScheduleXDrug === 'function' ? checkScheduleXDrug(item?.medicine || item?.drug || '') : false;
  const isScheduleX = Boolean(
    result.isScheduleX ||
    (typeof sxResult === 'object' ? sxResult?.isScheduleX || sxResult?.restricted : sxResult)
  );
  const errors = Array.isArray(result.errors) ? [...result.errors] : [];
  const warnings = Array.isArray(result.warnings) ? [...result.warnings] : [];
  if (!String(item?.medicine || '').trim() && !errors.some((e) => /name|medicine|blank/i.test(e))) {
    errors.push('Medicine name is required');
  }
  const isValid = result.valid !== undefined
    ? result.valid && errors.length === 0
    : result.isValid !== undefined
    ? result.isValid && errors.length === 0
    : errors.length === 0;
  return { isValid, isScheduleX, errors, warnings };
}

export default function DoctorQueuePage() {
  const { user, token, authFetch } = useAuth() || {};
  const { registerTool } = useCopilot();

  const [isOnline, setIsOnline] = useState(true);
  const [doctorEmail, setDoctorEmail] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const doctorSpecialty = user?.specialty || '';
  const doctorReg = user?.regNumber || 'not on file';
  const clinicName = user?.clinicName || '';

  useEffect(() => {
    if (user?.email && user?.role === 'doctor') {
      setDoctorEmail(user.email);
      if (user.name) setDoctorName(user.name);
    }
  }, [user]);

  // Waiting Patients Queue
  const [queue, setQueue] = useState([]);

  const [selectedPatient, setActivePatient] = useState(null);
  // A blank stand-in keeps the page working while no patient is selected; it shows nothing.
  const activePatient = selectedPatient || NO_PATIENT;
  const [meetingId, setMeetingId] = useState('');
  const [isConnectingCall, setIsConnectingCall] = useState(false);
  const [inCall, setInCall] = useState(false);
  // Rejoin support: a dropped connection, hang-up or reload no longer ends the call for good.
  const [docCallLeft, setDocCallLeft] = useState(false);
  const [docJitsiSession, setDocJitsiSession] = useState(0);
  const [resumableDocCall, setResumableDocCall] = useState(null);
  const [callDuration, setCallDuration] = useState(0);
  const [activeTab, setActiveTab] = useState('scribe'); // 'scribe' | 'rx'
  const [, setRecording] = useState(false);

  // STOMP Signaling States
  const [stompConnected, setStompConnected] = useState(false);
  const [incomingCall, setIncomingCall] = useState(null);
  const stompClientRef = useRef(null);

  // Jitsi & Web Audio Recording Refs
  const jitsiDocContainerRef = useRef(null);
  const jitsiDocApiRef = useRef(null);
  const micRef = useRef(null);
  const recordingRef = useRef(false);
  const callMeetingRef = useRef('');
  const hasEndedRef = useRef(false);
  const patientDraftsRef = useRef({});

  // AI Scribe & Rx State (initialized from active patient draft)
  const initialDraft = buildInitialDraftForPatient(null);
  const [transcript, setTranscript] = useState(initialDraft.transcript);
  const [clinicalData, setClinicalData] = useState(initialDraft.clinicalData);
  const [triage, setTriage] = useState(initialDraft.triage);
  const [consultationId, setConsultationId] = useState(null);

  const [isScribing, setIsScribing] = useState(false);
  const [scribeError, setScribeError] = useState(null);
  const [scribeWaiting, setScribeWaiting] = useState(false);
  const [partialNote, setPartialNote] = useState(null);
  const [isIssuingRx, setIsIssuingRx] = useState(false);
  const [rxError, setRxError] = useState(null);
  // prescriptionIssued is true only when the server confirmed the signature (POST /:id/sign).
  const [prescriptionIssued, setPrescriptionIssued] = useState(false);
  const [signedAt, setSignedAt] = useState(null);
  const [signedConsultationId, setSignedConsultationId] = useState(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [rxNotice, setRxNotice] = useState(null);

  // Dynamic Allergy & Rx Safety State
  const [allergyAnalysis, setAllergyAnalysis] = useState({ hasConflict: false, criticalCount: 0, conflicts: [] });
  const [isCheckingAllergies, setIsCheckingAllergies] = useState(false);
  const [allergyOverrideChecked, setAllergyOverrideChecked] = useState(false);

  const freqOptions = useMemo(
    () =>
      (STANDARD_FREQUENCIES || ['OD', 'BD', 'TDS', 'QID', 'SOS', 'HS', 'STAT']).map((f) =>
        typeof f === 'string' ? { value: f, label: f } : { value: f.value || f.code || f.label, label: f.label || f.value }
      ),
    []
  );

  // Switch active patient cleanly without leaking previous patient's transcript/Rx
  const handleSelectPatient = (nextPatient) => {
    if (!nextPatient || nextPatient.id === activePatient?.id) return;

    if (activePatient?.id) {
      patientDraftsRef.current[activePatient.id] = {
        transcript,
        clinicalData,
        triage,
        consultationId,
        prescriptionIssued,
        signedAt,
        signedConsultationId,
        meetingId,
      };
    }

    const nextDraft = patientDraftsRef.current[nextPatient.id] || buildInitialDraftForPatient(nextPatient);
    setActivePatient(nextPatient);
    setTranscript(nextDraft.transcript);
    setClinicalData(nextDraft.clinicalData);
    setTriage(nextDraft.triage);
    setConsultationId(nextDraft.consultationId || null);
    setPrescriptionIssued(Boolean(nextDraft.prescriptionIssued));
    setSignedAt(nextDraft.signedAt || null);
    setSignedConsultationId(nextDraft.signedConsultationId || null);
    setOverrideReason('');
    setRxNotice(null);
    setMeetingId(nextDraft.meetingId || '');
    setAllergyOverrideChecked(false);
    setScribeError(null);
    setRxError(null);
  };

  // Dynamic Drug-Allergy Cross-Check whenever prescription or active patient changes
  useEffect(() => {
    setAllergyOverrideChecked(false);
    const meds = (clinicalData.prescription || []).filter((p) => String(p?.medicine || '').trim());
    if (!activePatient?.allergies || meds.length === 0) {
      setAllergyAnalysis({ hasConflict: false, criticalCount: 0, conflicts: [] });
      return;
    }

    let cancelled = false;
    setIsCheckingAllergies(true);
    const doFetch = authFetch || fetch;
    doFetch(`${BACKEND_BASE_URL}/api/consultation/check-allergy-conflict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patientAllergies: activePatient.allergies,
        prescribedMedicines: meds,
      }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!cancelled) {
          setAllergyAnalysis({
            hasConflict: Boolean(data.hasConflict),
            criticalCount: data.criticalCount || 0,
            conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
          });
        }
      })
      .catch(() => {
        // Keep last state on transient error
      })
      .finally(() => {
        if (!cancelled) setIsCheckingAllergies(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clinicalData.prescription, activePatient?.id, activePatient?.allergies]);

  // Live STOMP Signaling for Incoming Patient Calls & Queue Updates
  useEffect(() => {
    const authToken = token || (typeof window !== 'undefined' ? localStorage.getItem('token') : null) || '';
    const handleIncomingCallPayload = (rawBody) => {
      try {
        const payload = JSON.parse(rawBody || '{}');
        const resolvedRoomId = payload.roomId || payload.meeting_uuid || payload.meetingUuid || payload.meetingId;
        if (!resolvedRoomId) return;

        const phone = payload.patientPhone || payload.patient_phonenumber;
        if (!phone) return;
        const callerName = payload.patientName || `Patient (${phone})`;
        const callerAllergies = payload.allergies || payload.patientAllergies || 'Not provided';
        const callerComplaint = payload.complaint || payload.scenario || 'Live incoming video consultation request';

        const callerEntry = {
          id: `live-${phone}-${resolvedRoomId}`,
          patientName: callerName,
          phone,
          age: payload.age || 'Not provided',
          bloodType: payload.bloodType || 'Not provided',
          allergies: callerAllergies,
          complaint: callerComplaint,
          triage: payload.triage || 'Unassessed',
          waitTime: 'Live Call',
          meetingUuid: resolvedRoomId,
        };

        setQueue((prev) => {
          const exists = prev.some((q) => q.phone === phone || q.meetingUuid === resolvedRoomId);
          if (exists) {
            return prev.map((q) => (q.phone === phone || q.meetingUuid === resolvedRoomId ? { ...q, ...callerEntry, id: q.id } : q));
          }
          return [callerEntry, ...prev];
        });

        setIncomingCall({
          ...callerEntry,
          roomId: resolvedRoomId,
          roomUrl: payload.roomUrl || '',
        });
      } catch (_err) {}
    };

    const client = new Client({
      brokerURL: WEBSOCKET_URL,
      connectHeaders: {
        token: authToken,
        doctorEmail,
      },
      reconnectDelay: 5000,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,
      onConnect: () => {
        setStompConnected(true);
        client.subscribe('/user/queue/consultation/call-details', (msg) => handleIncomingCallPayload(msg.body));
        client.subscribe('/topic/doctor/queue', (msg) => handleIncomingCallPayload(msg.body));
        client.subscribe('/user/queue/videocall-details', (msg) => handleIncomingCallPayload(msg.body));
      },
      onDisconnect: () => setStompConnected(false),
      onWebSocketClose: () => setStompConnected(false),
    });

    client.activate();
    stompClientRef.current = client;

    return () => {
      client.deactivate();
      stompClientRef.current = null;
    };
  }, [doctorEmail, token]);

  const DOC_CALL_KEY = 'telehealth_doctor_active_call';
  const rememberDocCall = (roomId, patient) => {
    try {
      localStorage.setItem(DOC_CALL_KEY, JSON.stringify({
        meetingId: roomId,
        patientPhone: patient?.phone || '',
        patientName: patient?.name || '',
        savedAt: Date.now(),
      }));
    } catch (_e) {}
  };
  const forgetDocCall = () => {
    try { localStorage.removeItem(DOC_CALL_KEY); } catch (_e) {}
    setResumableDocCall(null);
  };
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(DOC_CALL_KEY) || 'null');
      if (saved?.meetingId && Date.now() - Number(saved.savedAt || 0) < 3 * 3600 * 1000) setResumableDocCall(saved);
      else if (saved) localStorage.removeItem(DOC_CALL_KEY);
    } catch (_e) {}
  }, []);
  const rejoinDocCall = (saved = resumableDocCall) => {
    if (!saved?.meetingId) return;
    const match = queue.find((q) => q.phone === saved.patientPhone);
    if (match) handleSelectPatient(match);
    hasEndedRef.current = false;
    setMeetingId(saved.meetingId);
    setDocCallLeft(false);
    setInCall(true);
    setDocJitsiSession((n) => n + 1);
    setResumableDocCall(null);
  };

  const acceptIncomingCall = () => {
    if (!incomingCall) return;
    const matchedPatient = queue.find((q) => q.phone === incomingCall.phone || q.meetingUuid === incomingCall.roomId) || incomingCall;
    handleSelectPatient(matchedPatient);
    hasEndedRef.current = false;
    setMeetingId(incomingCall.roomId);
    rememberDocCall(incomingCall.roomId, matchedPatient);
    setDocCallLeft(false);
    setInCall(true);

    if (stompClientRef.current?.connected) {
      stompClientRef.current.publish({
        destination: '/app/consultation/accept',
        body: JSON.stringify({
          roomId: incomingCall.roomId,
          meetingUuid: incomingCall.roomId,
          doctorEmail,
          doctorName,
          patientPhone: incomingCall.phone,
          status: 'accepted',
        }),
      });
    }
    setIncomingCall(null);
  };

  const rejectIncomingCall = () => {
    if (!incomingCall) return;
    if (stompClientRef.current?.connected) {
      stompClientRef.current.publish({
        destination: '/app/consultation/reject',
        body: JSON.stringify({
          roomId: incomingCall.roomId,
          meetingUuid: incomingCall.roomId,
          doctorEmail,
          doctorName,
          patientPhone: incomingCall.phone,
          status: 'rejected',
          reason: 'Doctor declined or is currently with another patient',
        }),
      });
    }
    setIncomingCall(null);
  };

  // Heartbeat sender
  useEffect(() => {
    if (!isOnline) return;
    const doFetch = authFetch || fetch;
    const interval = setInterval(() => {
      doFetch(`${BACKEND_BASE_URL}/api/consultation/doctor-availability/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: doctorEmail }),
      }).catch(() => {});
    }, 30000); // 30s heartbeat
    return () => clearInterval(interval);
  }, [isOnline, doctorEmail, authFetch]);

  // Call timer
  useEffect(() => {
    let t;
    if (inCall) {
      t = setInterval(() => setCallDuration((p) => p + 1), 1000);
    } else {
      setCallDuration(0);
    }
    return () => clearInterval(t);
  }, [inCall]);

  const toggleAvailability = async () => {
    const next = !isOnline;
    setIsOnline(next);
    const doFetch = authFetch || fetch;
    try {
      await doFetch(
        `${BACKEND_BASE_URL}/api/consultation/doctor-availability/${next ? 'set' : 'unset'}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: doctorEmail }),
        }
      );
    } catch (_e) {}
  };

  const connectCall = async () => {
    hasEndedRef.current = false;
    setIsConnectingCall(true);
    try {
      const doFetch = authFetch || fetch;
      const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/room/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientPhone: activePatient.phone,
          doctorEmail,
        }),
      });
      const data = await res.json();
      const roomId = data.room?.roomId || `TeleHealth${activePatient.phone}${Date.now().toString(36)}`;
      setMeetingId(roomId);
      rememberDocCall(roomId, activePatient);
      setInCall(true);
    } catch (_e) {
      const fallbackId = `TeleHealth${activePatient.phone}${Date.now().toString(36)}`;
      setMeetingId(fallbackId);
      rememberDocCall(fallbackId, activePatient);
      setInCall(true);
    } finally {
      setIsConnectingCall(false);
    }
  };

  const disconnectCall = async () => {
    if (hasEndedRef.current) return;
    hasEndedRef.current = true;
    forgetDocCall();
    setDocCallLeft(false);
    setInCall(false);
    finishOwnRecording();
    if (jitsiDocApiRef.current) {
      try {
        jitsiDocApiRef.current.dispose();
      } catch (_e) {}
    }
  };

  // Mount Jitsi Meet for Doctor
  useEffect(() => {
    if (!inCall || !meetingId) return;

    let retryTimer = null;
    let isDisposed = false;

    const initDocJitsi = () => {
      if (isDisposed) return;

      if (window.JitsiMeetExternalAPI && jitsiDocContainerRef.current) {
        jitsiDocContainerRef.current.innerHTML = '';
        const cleanRoom = meetingId.replace(/[^a-zA-Z0-9]/g, '');

        try {
          const api = new window.JitsiMeetExternalAPI(JITSI_DOMAIN, {
            roomName: cleanRoom,
            width: '100%',
            height: '100%',
            parentNode: jitsiDocContainerRef.current,
            userInfo: { displayName: doctorName },
            configOverwrite: {
              prejoinPageEnabled: false,
              disableDeepLinking: true,
              notifications: [],
              startAudioOnly: false,
              startWithAudioMuted: false,
              startWithVideoMuted: false,
            },
            interfaceConfigOverwrite: {
              TOOLBAR_BUTTONS: [
                'microphone',
                'camera',
                'chat',
                'desktop',
                'hangup',
                'tileview',
              ],
              SHOW_CONFERENCE_NAME: false,
              SHOW_JITSI_WATERMARK: false,
              SHOW_WATERMARK_FOR_GUESTS: false,
              SHOW_POWERED_BY: false,
              SHOW_PROMOTIONAL_CLOSE_PAGE: false,
              APP_NAME: 'Smart Telehealth Doctor Hub',
              HIDE_INVITE_MORE_HEADER: true,
              DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
              SHOW_CHROME_EXTENSION_BANNER: false,
              RECENT_LIST_ENABLED: false,
            },
          });

          jitsiDocApiRef.current = api;

          api.addEventListeners({
            // Leaving the room (connection drop, hang-up) pauses the call; "End call" finishes it.
            videoConferenceLeft: () => {
              if (!hasEndedRef.current) setDocCallLeft(true);
            },
            readyToClose: () => {
              if (!hasEndedRef.current) setDocCallLeft(true);
            },
            videoConferenceJoined: () => setDocCallLeft(false),
          });

          jitsiDocContainerRef.current.api = api;

          // Start doctor recording
          startDocRecording();
        } catch (err) {
          console.error('[DoctorQueue] Jitsi init error:', err);
        }
      } else {
        retryTimer = setTimeout(initDocJitsi, 200);
      }
    };

    initDocJitsi();

    return () => {
      isDisposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      // Recording continues across a rejoin; it is finished by disconnectCall or when the page closes.
      if (jitsiDocContainerRef.current?.api) {
        try {
          jitsiDocContainerRef.current.api.dispose();
        } catch (_e) {}
      }
    };
  }, [inCall, meetingId, docJitsiSession]);

  useEffect(() => () => {
    if (recordingRef.current) finishOwnRecording();
  }, []);

  // Records only the doctor's own microphone. The patient's page records theirs and the server merges both.
  const startDocRecording = async () => {
    if (recordingRef.current) return;
    try {
      callMeetingRef.current = meetingId;
      micRef.current = await startOwnMicRecording();
      recordingRef.current = true;
      setRecording(true);
    } catch (err) {
      setRecording(false);
      recordingRef.current = false;
      setScribeError(`Could not start your microphone. ${err.message || ''}`.trim());
    }
  };

  // Stops the recording once, then uploads it and builds the merged note.
  const finishOwnRecording = async () => {
    if (!micRef.current || !recordingRef.current) return;
    recordingRef.current = false;
    setRecording(false);
    const mic = micRef.current;
    micRef.current = null;
    const recording = await mic.stop();
    if (!recording) {
      setScribeError('No audio was captured from your microphone, so no note was made.');
      return;
    }
    await uploadAndScribeAudio(recording);
  };

  const uploadAndScribeAudio = async (recording) => {
    setIsScribing(true);
    setScribeError(null);
    setPartialNote(null);
    try {
      const doFetch = authFetch || fetch;
      const room = callMeetingRef.current || meetingId;
      if (!room) throw new Error('This call has no room id, so the recordings cannot be matched.');

      await uploadOwnTrack({
        doFetch,
        meetingUuid: room,
        role: 'doctor',
        recording,
        patientPhone: activePatient.phone,
        doctorEmail,
      });

      setScribeWaiting(true);
      const data = await finalizeTracks({
        doFetch,
        meetingUuid: room,
        patientPhone: activePatient.phone,
        doctorEmail,
        patientAllergies: activePatient.allergies || '',
        onWaiting: () => setScribeWaiting(true),
      });
      if (!data.success) throw new Error(data.error || 'The note could not be made.');
      if (data.clinicalData) setClinicalData(data.clinicalData);
      if (data.triage) setTriage(data.triage);
      if (data.transcript) setTranscript(data.transcript);
      if (data.consultationId) setConsultationId(data.consultationId);
      if (data.allergyAnalysis) setAllergyAnalysis(data.allergyAnalysis);
      if (data.partial) {
        setPartialNote(
          data.warning || `This note was made from one side only. The ${data.missingTracks?.[0] || 'other'}'s audio is missing.`
        );
      }
    } catch (err) {
      setScribeError(err.message || 'Failed to transcribe and extract clinical note from call audio.');
    } finally {
      setScribeWaiting(false);
      setIsScribing(false);
    }
  };

  const runScribeExtraction = async () => {
    setIsScribing(true);
    setScribeError(null);
    try {
      const doFetch = authFetch || fetch;
      const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/scribe/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript,
          patientPhone: activePatient.phone,
          patientAllergies: activePatient.allergies || '',
          doctorEmail,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Clinical extraction failed (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (data.clinicalData) setClinicalData(data.clinicalData);
      if (data.triage) setTriage(data.triage);
      if (data.allergyAnalysis) setAllergyAnalysis(data.allergyAnalysis);
    } catch (err) {
      setScribeError(err.message || 'Unable to run clinical extraction. Check backend connectivity.');
    } finally {
      setIsScribing(false);
    }
  };

  const rxRowValidations = useMemo(
    () => (clinicalData.prescription || []).map((item) => normalizeRxValidation(item)),
    [clinicalData.prescription]
  );

  const hasBlankOrInvalidRx = useMemo(
    () =>
      (clinicalData.prescription || []).length === 0 ||
      rxRowValidations.some((v) => !v.isValid),
    [clinicalData.prescription, rxRowValidations]
  );

  const hasScheduleXDrug = useMemo(
    () => rxRowValidations.some((v) => v.isScheduleX),
    [rxRowValidations]
  );

  const scheduleXBlockedCount = useMemo(
    () => rxRowValidations.filter((v) => v.isScheduleX).length,
    [rxRowValidations]
  );

  const isPrescriptionBlocked =
    hasBlankOrInvalidRx ||
    hasScheduleXDrug ||
    (allergyAnalysis.hasConflict && !allergyOverrideChecked);

  const handleApplySafeAlternative = (drugToReplace, substituteDrug) => {
    setClinicalData((prev) => ({
      ...prev,
      prescription: prev.prescription.map((rx) => {
        if (String(rx.medicine || '').toLowerCase().includes(String(drugToReplace || '').toLowerCase())) {
          return {
            ...rx,
            medicine: substituteDrug,
            dosage: rx.dosage || '500mg',
            frequency: rx.frequency || 'OD',
            instructions: 'Allergy-safe alternative',
          };
        }
        return rx;
      }),
    }));
    setAllergyOverrideChecked(false);
    setPrescriptionIssued(false);
  };

  const handleAddMedicine = () => {
    const hasBlankLast = (clinicalData.prescription || []).some((rx) => !String(rx.medicine || '').trim());
    if (hasBlankLast) {
      setRxError('Please enter a medicine name for the existing blank row before adding another.');
      return;
    }
    setRxError(null);
    setPrescriptionIssued(false);
    setClinicalData((prev) => ({
      ...prev,
      prescription: [
        ...prev.prescription,
        { medicine: '', dosage: '500mg', frequency: freqOptions[0]?.value || 'OD (Once daily)', duration: '5 days', instructions: 'After meals' },
      ],
    }));
  };

  const handleUpdateMedicine = (index, field, value) => {
    setRxError(null);
    setPrescriptionIssued(false);
    setClinicalData((prev) => {
      const updated = prev.prescription.map((item, i) => (i === index ? { ...item, [field]: value } : item));
      return { ...prev, prescription: updated };
    });
  };

  const handleRemoveMedicine = (index) => {
    setRxError(null);
    setPrescriptionIssued(false);
    setClinicalData((prev) => ({
      ...prev,
      prescription: prev.prescription.filter((_, i) => i !== index),
    }));
  };

  // The PDF needs the login token, so fetch it with authFetch and open a blob URL.
  const openPrescriptionPdf = async (id) => {
    const doFetch = authFetch || fetch;
    const pdfRes = await doFetch(`${BACKEND_BASE_URL}/api/consultation/prescription/pdf/${id}`);
    if (!pdfRes.ok) throw new Error(`HTTP ${pdfRes.status}`);
    const blobUrl = URL.createObjectURL(await pdfRes.blob());
    const win = window.open(blobUrl, '_blank');
    if (!win) {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `Prescription-${id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  };

  const issuePrescription = async () => {
    setRxError(null);
    setRxNotice(null);
    if (hasBlankOrInvalidRx) {
      setRxError('Please fix blank or invalid prescription items before signing.');
      return;
    }
    if (hasScheduleXDrug) {
      setRxError('Schedule X controlled substances cannot be prescribed via teleconsultation per Telemedicine Practice Guidelines.');
      return;
    }
    if (allergyAnalysis.hasConflict && !allergyOverrideChecked) {
      setRxError('Unresolved drug-allergy conflict detected. Substitute the drug or check the clinical override confirmation.');
      return;
    }
    const useOverride = allergyAnalysis.hasConflict && allergyOverrideChecked;
    if (useOverride && !overrideReason.trim()) {
      setRxError('Type the clinical reason for overriding the allergy conflict. It is printed on the prescription.');
      return;
    }
    if (!window.confirm('Sign and issue this prescription? It cannot be changed afterwards.')) return;

    setIsIssuingRx(true);
    try {
      const doFetch = authFetch || fetch;
      const headers = { 'Content-Type': 'application/json' };
      if (!authFetch && token) {
        headers.Authorization = `Bearer ${token}`;
      }

      // Editing a note that was already signed starts a new draft that amends it.
      const amending = Boolean(consultationId) && consultationId === signedConsultationId;
      const baseMeeting = meetingId || activePatient.meetingUuid || `meet-${Date.now()}`;

      // 1. Save the current content as an unsigned draft.
      const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/save-note`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          consultationId: amending ? undefined : consultationId || undefined,
          patientPhone: activePatient.phone,
          doctorEmail,
          meetingUuid: amending ? `${baseMeeting}-amend-${Date.now()}` : baseMeeting,
          clinicalData,
          triage,
          transcript,
          patientAllergies: activePatient.allergies || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.error || data.message || `Failed to save the draft (HTTP ${res.status})`);
      }
      const savedId = data.consultationId;
      if (!savedId) throw new Error('The server did not return a consultation id.');
      setConsultationId(savedId);

      // 2. Sign. Only this call signs; the signature time is the server's.
      const signRes = await doFetch(`${BACKEND_BASE_URL}/api/consultation/${savedId}/sign`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          patientAllergies: activePatient.allergies || '',
          allergyOverride: useOverride,
          overrideReason: useOverride ? overrideReason.trim() : undefined,
        }),
      });
      const signData = await signRes.json().catch(() => ({}));
      if (signRes.status === 409) {
        throw new Error('This note is already signed. Edit it to start an amended draft.');
      }
      if (!signRes.ok || signData.success === false) {
        const reasons = Array.isArray(signData.validation?.errors) ? ` ${signData.validation.errors.join(' ')}` : '';
        throw new Error(`${signData.error || signData.message || `Signing failed (HTTP ${signRes.status})`}${reasons}`.trim());
      }
      if (signData.isSigned !== true || !signData.signedAt) {
        throw new Error('The server did not confirm the signature. The note is still an unsigned draft.');
      }

      setSignedAt(signData.signedAt);
      setSignedConsultationId(savedId);
      setPrescriptionIssued(true);
      setOverrideReason('');

      try {
        await openPrescriptionPdf(savedId);
      } catch (pdfErr) {
        setRxNotice(`Signed, but the PDF could not be opened (${pdfErr.message}). Download it again from Patient Records.`);
      }
    } catch (err) {
      setPrescriptionIssued(false);
      setRxError(err.message || 'Could not sign the prescription. It remains an unsigned draft.');
    } finally {
      setIsIssuingRx(false);
    }
  };

  useEffect(() => {
    const unregisterSelect = registerTool({
      name: 'ui_select_queue_patient',
      description: 'Switch the active patient in the Doctor Hub waiting queue by queue ID or zero-based index.',
      risk: 'read',
      targetAgentId: 'doctor.queue.select',
      parametersSchema: {
        type: 'object',
        properties: {
          patientId: { type: 'string' },
          index: { type: 'number' },
        },
      },
      handler: async ({ patientId, index } = {}) => {
        let target = null;
        if (patientId) {
          target = queue.find((q) => q.id === patientId || toAgentSlug(q.id) === toAgentSlug(patientId));
        }
        if (!target && typeof index === 'number' && queue[index]) {
          target = queue[index];
        }
        if (!target) {
          target = queue.find((q) => q.id !== activePatient?.id) || queue[0];
        }
        if (target) {
          handleSelectPatient(target);
          return { selectedPatientId: target.id, complaint: target.complaint };
        }
        return { selectedPatientId: null };
      },
    });

    const unregisterDraftRx = registerTool({
      name: 'ui_draft_prescription_rows',
      description: 'Draft or append medication rows in the Prescription Composer (requires physician review before signing).',
      risk: 'write',
      targetAgentId: 'doctor.tab.rx',
      parametersSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['append', 'replace'] },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                medicine: { type: 'string' },
                dosage: { type: 'string' },
                frequency: { type: 'string' },
                duration: { type: 'string' },
                instructions: { type: 'string' },
              },
            },
          },
        },
        required: ['rows'],
      },
      handler: async ({ rows = [], mode = 'append' } = {}) => {
        const sanitizedRows = (Array.isArray(rows) ? rows : [])
          .filter((r) => r && String(r.medicine || '').trim())
          .map((r) => ({
            medicine: String(r.medicine).trim(),
            dosage: String(r.dosage || '500mg').trim(),
            frequency: matchStandardFrequency(r.frequency || 'OD (Once daily)', freqOptions),
            duration: String(r.duration || '5 days').trim(),
            instructions: String(r.instructions || 'After meals').trim(),
          }));

        setActiveTab('rx');
        setRxError(null);
        setPrescriptionIssued(false);
        setClinicalData((prev) => ({
          ...prev,
          prescription:
            mode === 'replace'
              ? sanitizedRows
              : [...(prev.prescription || []), ...sanitizedRows],
        }));
        return { draftedCount: sanitizedRows.length, mode };
      },
    });

    const unregisterSignGuide = registerTool({
      name: 'ui_sign_prescription_guidance',
      description: 'Highlight the Sign & Issue Prescription (PDF) button for direct physician review and click.',
      risk: 'clinical-sign',
      targetAgentId: 'doctor.btn.sign-rx',
      parametersSchema: { type: 'object', properties: {} },
      handler: async () => {
        setActiveTab('rx');
        return { requiresPhysicianClick: true };
      },
    });

    return () => {
      unregisterSelect();
      unregisterDraftRx();
      unregisterSignGuide();
    };
  }, [registerTool, queue, activePatient?.id, freqOptions]);

  // VACP Entities, State, Data Handles & Semantic Actions
  useVacpEntity({
    id: 'doctor.portal',
    kind: 'portal',
    title: 'Doctor Consultation Hub & AI Scribe',
    description: 'Manage live patient queue, ambient clinical scribing, safety validation, and prescription signing.',
    edges: [
      { to: 'doctor.toggle.availability', relation: 'contains' },
      { to: 'doctor.table.queue', relation: 'contains' },
      { to: 'doctor.panel.ehr-summary', relation: 'contains' },
      { to: 'doctor.table.rx-draft', relation: 'contains' },
      { to: 'doctor.banner.rx-safety', relation: 'contains' },
      { to: 'doctor.btn.sign-rx', relation: 'contains' },
    ],
  });

  useVacpEntity({
    id: 'doctor.toggle.availability',
    kind: 'control',
    title: 'Doctor Availability Toggle',
    description: 'Toggle STOMP online availability for incoming teleconsultations.',
    domAgentId: 'doctor.btn.toggle-availability',
  });

  useVacpEntity({
    id: 'doctor.table.queue',
    kind: 'table',
    title: 'Live Patient Queue',
    description: 'Waiting patients ordered by urgency and live STOMP calls.',
    dataHandleId: 'doctor_queue_ds',
    domAgentId: 'doctor.queue.select',
    edges: [{ to: 'doctor.panel.ehr-summary', relation: 'filters' }],
  });

  useVacpEntity({
    id: 'doctor.panel.ehr-summary',
    kind: 'view',
    title: 'Patient EHR & Allergy Record',
    description: 'Active patient allergy alerts and vital baseline summary.',
    dataHandleId: 'patient_ehr_ds',
  });

  useVacpEntity({
    id: 'doctor.table.rx-draft',
    kind: 'table',
    title: 'Prescription Draft Composer',
    description: 'Editable medication rows with Schedule X and allergy cross-validation.',
    domAgentId: 'doctor.rx.add',
    edges: [{ to: 'doctor.banner.rx-safety', relation: 'validates' }],
  });

  useVacpEntity({
    id: 'doctor.banner.rx-safety',
    kind: 'view',
    title: 'Prescription Safety & Allergy Banner',
    description: 'Real-time drug-allergy conflict and Schedule X teleconsultation compliance status.',
  });

  useVacpEntity({
    id: 'doctor.btn.sign-rx',
    kind: 'control',
    title: 'Sign & Issue Prescription (PDF)',
    description: 'Clinical signing control; strictly requires direct physician review and click.',
    domAgentId: 'doctor.btn.sign-rx',
  });

  useVacpState('isAvailable', isOnline, { bucket: 'params' });
  useVacpState(
    'selectedQueueId',
    String(activePatient?.id || '').startsWith('live-') ? 'live-active' : activePatient?.id || '',
    {
      bucket: 'selections',
      onRollback: (prevQueueId) => {
        const match = queue.find((q) => q.id === prevQueueId);
        if (match) handleSelectPatient(match);
      },
    }
  );
  useVacpState('rxDraftRowCount', (clinicalData.prescription || []).length, { bucket: 'summaryMetrics' });
  useVacpState('hasAllergyConflict', Boolean(allergyAnalysis.hasConflict), { bucket: 'summaryMetrics' });
  useVacpState('scheduleXBlockedCount', scheduleXBlockedCount, { bucket: 'summaryMetrics' });
  useVacpState('isSigned', Boolean(prescriptionIssued), { bucket: 'summaryMetrics' });

  const doctorQueueSchema = {
    dataHandleId: 'doctor_queue_ds',
    description: 'Pseudonymized waiting consultation queue (triage, waitTime, complaint, allergies).',
    piiPolicy: 'pseudonymized_queue_ref',
    fields: [
      { name: 'queueId', type: 'string' },
      { name: 'triage', type: 'string' },
      { name: 'waitTime', type: 'string' },
      { name: 'complaint', type: 'string' },
      { name: 'allergies', type: 'string' },
    ],
  };

  useVacpDataHandle('doctor_queue_ds', {
    schema: doctorQueueSchema,
    queryFn: (query) =>
      inspectBackendOrLocalData({
        backendBaseUrl: BACKEND_BASE_URL,
        authFetch,
        query,
        localRows: queue.map((q, idx) => ({
          queueId: String(q.id || '').startsWith('live-') ? `live-${idx}` : q.id,
          triage: q.triage || 'Medium',
          waitTime: q.waitTime || '—',
          complaint: q.complaint || '',
          allergies: q.allergies || 'None',
          bloodType: q.bloodType || 'N/A',
        })),
        schema: doctorQueueSchema,
      }),
  });

  const patientEhrSchema = {
    dataHandleId: 'patient_ehr_ds',
    description: 'Scoped clinical summary for the active patient (allergies, vitals, diagnosis, symptoms).',
    piiPolicy: 'rbac_scoped_clinical_summary',
    fields: [
      { name: 'queueId', type: 'string' },
      { name: 'allergies', type: 'string' },
      { name: 'triageSeverity', type: 'string' },
      { name: 'diagnosis', type: 'string' },
      { name: 'prescriptionCount', type: 'number' },
    ],
  };

  useVacpDataHandle('patient_ehr_ds', {
    schema: patientEhrSchema,
    queryFn: (query) =>
      inspectBackendOrLocalData({
        backendBaseUrl: BACKEND_BASE_URL,
        authFetch,
        query,
        localRows: activePatient
          ? [
              {
                queueId: String(activePatient.id || '').startsWith('live-') ? 'live-active' : activePatient.id,
                allergies: activePatient.allergies || 'None',
                triageSeverity: triage?.severity || activePatient.triage || 'Medium',
                diagnosis: (clinicalData.diagnosis || []).join(', '),
                symptoms: (clinicalData.symptoms || []).join(', '),
                bloodPressure: clinicalData.vitals?.bloodPressure || '',
                temperature: clinicalData.vitals?.temperature || '',
                prescriptionCount: (clinicalData.prescription || []).length,
              },
            ]
          : [],
        schema: patientEhrSchema,
      }),
  });

  useVacpAction({
    id: 'doctor.select_patient',
    targetRef: 'doctor.table.queue',
    title: 'Select Queue Patient',
    description: 'Select a patient from the waiting consultation queue by queueId or index.',
    risk: 'read',
    domAgentId: 'doctor.queue.select',
    enabled: queue.length > 0,
    disabledReason: queue.length === 0 ? 'Waiting queue is empty' : null,
    parametersSchema: {
      type: 'object',
      properties: {
        queueId: { type: 'string' },
        index: { type: 'number' },
      },
    },
    handler: async ({ queueId, index } = {}) => {
      let target = null;
      if (queueId) {
        target = queue.find((q) => q.id === queueId || toAgentSlug(q.id) === toAgentSlug(queueId));
      }
      if (!target && typeof index === 'number' && queue[index]) {
        target = queue[index];
      }
      if (!target) {
        target = queue.find((q) => q.id !== activePatient?.id) || queue[0];
      }
      if (target) {
        handleSelectPatient(target);
        return {
          selectedQueueId: String(target.id || '').startsWith('live-') ? 'live-active' : target.id,
          triage: target.triage,
          allergies: target.allergies,
        };
      }
      return { selectedQueueId: null };
    },
  });

  useVacpAction({
    id: 'doctor.draft_rx_rows',
    targetRef: 'doctor.table.rx-draft',
    title: 'Draft Prescription Rows',
    description: 'Populate draft prescription rows in Module 3 Rx Composer and trigger allergy/Schedule X checks.',
    risk: 'write',
    idempotent: false,
    domAgentId: 'doctor.tab.rx',
    parametersSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['append', 'replace'] },
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              medicine: { type: 'string' },
              dosage: { type: 'string' },
              frequency: { type: 'string' },
              duration: { type: 'string' },
              instructions: { type: 'string' },
            },
          },
        },
      },
      required: ['rows'],
    },
    handler: async ({ rows = [], mode = 'append' } = {}) => {
      const sanitizedRows = (Array.isArray(rows) ? rows : [])
        .filter((r) => r && String(r.medicine || '').trim())
        .map((r) => ({
          medicine: String(r.medicine).trim(),
          dosage: String(r.dosage || '500mg').trim(),
          frequency: matchStandardFrequency(r.frequency || 'OD (Once daily)', freqOptions),
          duration: String(r.duration || '5 days').trim(),
          instructions: String(r.instructions || 'After meals').trim(),
        }));

      setActiveTab('rx');
      setRxError(null);
      setPrescriptionIssued(false);
      setClinicalData((prev) => ({
        ...prev,
        prescription:
          mode === 'replace'
            ? sanitizedRows
            : [...(prev.prescription || []), ...sanitizedRows],
      }));
      return { draftedCount: sanitizedRows.length, mode };
    },
  });

  useVacpAction({
    id: 'doctor.sign_prescription',
    targetRef: 'doctor.btn.sign-rx',
    title: 'Sign & Issue Prescription (PDF)',
    description: 'Clinical signing gate: never executable by agents; spotlights button for direct physician click.',
    risk: 'clinical-sign',
    domAgentId: 'doctor.btn.sign-rx',
    enabled: !isPrescriptionBlocked && !isIssuingRx,
    disabledReason: isPrescriptionBlocked
      ? 'Resolve allergy conflict, Schedule X block, or invalid Rx items before signing'
      : null,
    parametersSchema: { type: 'object', properties: {} },
    handler: async () => {
      setActiveTab('rx');
      return { blocked: true, requiresDirectPhysicianClick: true };
    },
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Script src={JITSI_EXTERNAL_API_URL} strategy="afterInteractive" />
      <Header />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-8">
        {/* Top Doctor Status Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between pb-6 border-b border-slate-800 gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400">
              <Stethoscope className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold text-white">{doctorName}</h1>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
                  {doctorReg}
                </span>
              </div>
              <div className="text-xs text-slate-400">{doctorSpecialty} · {clinicName}</div>
            </div>
          </div>

          <div className="flex items-center gap-4">
            {/* Availability Toggle */}
            <button
              type="button"
              onClick={toggleAvailability}
              data-agent-id="doctor.btn.toggle-availability"
              data-agent-action="toggle-availability"
              data-agent-risk="write"
              data-agent-label="Toggle Doctor Availability"
              className={`flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-semibold transition ${
                isOnline
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20'
                  : 'bg-slate-800 text-slate-400 border-slate-700 hover:bg-slate-700'
              }`}
            >
              <span className={`w-2.5 h-2.5 rounded-full ${isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
              <span>{isOnline ? 'Available for Consultations (STOMP 30s Heartbeat)' : 'Offline'}</span>
            </button>
          </div>
        </div>

        {/* Incoming Live STOMP Call Banner */}
        {incomingCall && (
          <div className="mt-6 p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-lg">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0 animate-pulse">
                <PhoneIncoming className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xs font-bold text-emerald-300 uppercase tracking-wider">
                  Incoming Live Telehealth Call
                </div>
                <div className="text-sm font-semibold text-white mt-0.5">
                  {incomingCall.patientName} · Ph: {incomingCall.phone}
                </div>
                <div className="text-xs text-slate-300 mt-0.5">
                  Allergies: <span className="text-amber-300 font-medium">{incomingCall.allergies}</span> · Room: <span className="font-mono">{incomingCall.roomId}</span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={acceptIncomingCall}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs flex items-center gap-1.5 shadow-sm transition"
              >
                <Video className="w-3.5 h-3.5" />
                Incoming Call — Answer &amp; Join
              </button>
              <button
                type="button"
                onClick={rejectIncomingCall}
                className="px-3 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 font-semibold text-xs flex items-center gap-1.5 transition"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                Decline
              </button>
            </div>
          </div>
        )}

        {/* Main Workspace Layout */}
        <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Left Column (5 Cols): Patient Queue & Video Window */}
          <div className="lg:col-span-5 space-y-6">
            {/* Waiting Queue Card */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <User className="w-4 h-4 text-blue-400" />
                  Live Patient Queue ({queue.length} waiting)
                </h3>
                <span className={`text-[11px] font-mono ${stompConnected ? 'text-emerald-400' : 'text-amber-400'}`}>
                  {stompConnected ? 'STOMP Queue Live' : 'STOMP Connecting...'}
                </span>
              </div>

              <div className="space-y-3">
                {queue.length === 0 && (
                  <p className="text-sm text-slate-400 leading-relaxed py-4">
                    No patients are waiting. A patient appears here when they request a call.
                  </p>
                )}
                {queue.map((item, qIdx) => {
                  const entitySlug = String(item.id || '').startsWith('live-')
                    ? `live-${qIdx}`
                    : toAgentSlug(item.id || `q-${qIdx}`);
                  return (
                  <div
                    key={item.id}
                    onClick={() => handleSelectPatient(item)}
                    data-agent-id="doctor.queue.select"
                    data-agent-entity-id={entitySlug}
                    data-agent-action="select-patient"
                    data-agent-risk="read"
                    data-agent-label={`Select queue patient ${qIdx + 1}`}
                    className={`p-3.5 rounded-xl border cursor-pointer transition ${
                      activePatient.id === item.id
                        ? 'border-blue-500 bg-blue-500/10'
                        : 'border-slate-800 bg-slate-950/40 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-xs text-white">{item.patientName}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {item.triage} Urgency
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 line-clamp-1">{item.complaint}</div>
                    <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-800/60 text-[10px] text-slate-400">
                      <span>Age: {item.age} · Blood: {item.bloodType}</span>
                      <span>Waiting: {item.waitTime}</span>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>

            {/* Patient Clinical Profile & Allergy Banner */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                Patient EHR & Allergy Record
              </h4>
              {activePatient.allergies && !/^(not provided|none|n\/a)$/i.test(String(activePatient.allergies).trim()) ? (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                  <div>
                    <strong className="block text-rose-200">Recorded allergies:</strong>
                    <span>{activePatient.allergies}</span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400 leading-relaxed">
                  No allergy information has been recorded for this patient. Ask before prescribing.
                </p>
              )}

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                  <span className="text-slate-400 block text-[10px]">Blood Pressure</span>
                  <span className="font-mono font-semibold text-emerald-400">{clinicalData.vitals.bloodPressure}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                  <span className="text-slate-400 block text-[10px]">Temperature</span>
                  <span className="font-mono font-semibold text-emerald-400">{clinicalData.vitals.temperature}</span>
                </div>
              </div>
            </div>

            {/* Video Call Pane */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 overflow-hidden">
              {!inCall && resumableDocCall && (
                <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5">
                  <span className="text-xs text-slate-100">Your call{resumableDocCall.patientName ? ` with ${resumableDocCall.patientName}` : ''} is still open.</span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => rejoinDocCall()} data-agent-id="doctor.btn.rejoin-saved" className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Rejoin call</button>
                    <button type="button" onClick={forgetDocCall} className="px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs">Dismiss</button>
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Video className="w-3.5 h-3.5 text-blue-400" />
                  Live Jitsi Telehealth Consultation
                </span>
                {inCall && (
                  <span className="text-xs font-mono text-emerald-400 animate-pulse">
                    LIVE: {Math.floor(callDuration / 60)}:{(callDuration % 60).toString().padStart(2, '0')}
                  </span>
                )}
              </div>

              {inCall ? (
                <div className="space-y-3">
                  <div className="w-full h-80 bg-black rounded-xl overflow-hidden border border-slate-800 relative shadow-inner">
                    <div
                      ref={jitsiDocContainerRef}
                      className="w-full h-full bg-black"
                      style={{ minHeight: '320px' }}
                    />
                    {docCallLeft && (
                      <div role="dialog" aria-label="You left the call" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/90 p-4 text-center">
                        <p className="text-sm text-slate-100">You are out of the call. The patient can still wait in the room.</p>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => { setDocCallLeft(false); setDocJitsiSession((n) => n + 1); }} data-agent-id="doctor.btn.rejoin" className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Rejoin call</button>
                          <button type="button" onClick={disconnectCall} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold">End call</button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2 text-[11px] text-emerald-400">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                      <span>Dual-Track Web Audio Active</span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        window.open(
                          `/consultation/live-call?meetingId=${meetingId}&role=doctor&phone=${activePatient.phone}&doctorEmail=${doctorEmail}&name=${encodeURIComponent(doctorName)}`,
                          '_blank'
                        );
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 border border-slate-700 flex items-center gap-1 transition"
                      title="Open full screen live call window"
                    >
                      <ExternalLink className="w-3 h-3 text-blue-400" />
                      <span>Fullscreen Studio</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={disconnectCall}
                    className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow-lg shadow-rose-600/20 flex items-center justify-center gap-2 transition"
                  >
                    Disconnect Call & Extract Scribe Note
                  </button>
                </div>
              ) : (
                <div>
                  <div className="h-44 bg-slate-950 rounded-xl border border-slate-800 flex flex-col items-center justify-center text-center p-4 relative overflow-hidden">
                    <div className="w-12 h-12 rounded-full bg-blue-500/20 border border-blue-500/30 flex items-center justify-center text-blue-400 mb-2">
                      <User className="w-6 h-6" />
                    </div>
                    <div className="text-xs font-bold text-white">{activePatient.patientName}</div>
                    <div className="text-[11px] text-slate-400">Ph: {activePatient.phone} · Triage: {activePatient.triage}</div>
                    <div className="mt-2 text-[10px] text-slate-400">
                      Ready for encrypted WebRTC consultation
                    </div>
                  </div>

                  <div className="mt-4 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={connectCall}
                      disabled={isConnectingCall}
                      className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shadow-lg shadow-blue-600/20 flex items-center justify-center gap-2 transition disabled:opacity-60"
                    >
                      {isConnectingCall ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Generating Jitsi Room...</span>
                        </>
                      ) : (
                        <>
                          <Video className="w-4 h-4" />
                          <span>Connect Consultation Call</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Column (7 Cols): Dual-Tab AI Scribe & Prescription Composer */}
          <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl flex flex-col overflow-hidden">
            {/* Tabs Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 border-b border-slate-800 bg-slate-900/60">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('scribe')}
                  data-agent-id="doctor.tab.scribe"
                  data-agent-action="switch-tab-scribe"
                  data-agent-risk="read"
                  data-agent-label="Live AI Clinical Scribing Tab"
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition ${
                    activeTab === 'scribe'
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Module 2: Live AI Clinical Scribing
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('rx')}
                  data-agent-id="doctor.tab.rx"
                  data-agent-action="switch-tab-rx"
                  data-agent-risk="read"
                  data-agent-label="Prescription Generator Tab"
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition ${
                    activeTab === 'rx'
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  Module 3: Prescription Generator
                </button>
              </div>

              {/* Triage Badge */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">Triage:</span>
                <span className="text-xs font-bold px-2.5 py-1 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                  {triage.severity} Priority
                </span>
              </div>
            </div>

            {/* Tab 1: Live AI Clinical Scribing */}
            {activeTab === 'scribe' && (
              <div className="p-6 space-y-6 flex-1">
                {scribeError && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                      <span>{scribeError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setScribeError(null)}
                      className="text-rose-300 hover:text-white"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  </div>
                )}
                {scribeWaiting && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>Waiting for the patient's audio. This can take up to 30 seconds.</span>
                  </div>
                )}
                {partialNote && !scribeError && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>{partialNote}</span>
                  </div>
                )}
                {/* Dialogue Transcript Stream */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                      Consultation Dialogue Transcript
                    </label>
                    <button
                      type="button"
                      onClick={runScribeExtraction}
                      disabled={isScribing}
                      data-agent-id="doctor.btn.run-scribe"
                      data-agent-action="run-scribe-extraction"
                      data-agent-risk="write"
                      data-agent-label="Re-Run Clinical Extraction"
                      className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1 disabled:opacity-50"
                    >
                      <Sparkles className="w-3 h-3" />
                      {isScribing ? 'Extracting via Gemini...' : 'Re-Run Clinical Extraction'}
                    </button>
                  </div>
                  <textarea
                    rows={6}
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs font-mono text-slate-200 focus:outline-none focus:border-blue-500"
                  />
                </div>

                {/* Extracted Clinical Entities Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                    <h5 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                      Extracted Symptoms
                    </h5>
                    <div className="flex flex-wrap gap-1.5">
                      {clinicalData.symptoms.map((s, i) => (
                        <span key={i} className="text-xs px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-200">
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                    <h5 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                      Primary Clinical Diagnosis
                    </h5>
                    <div className="text-xs font-semibold text-blue-400">
                      {clinicalData.diagnosis.join(', ')}
                    </div>
                  </div>
                </div>

                {/* Lifestyle & Follow-Up Advice */}
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                  <h5 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                    Lifestyle Advice & Follow-Up Plan
                  </h5>
                  <ul className="text-xs text-slate-300 space-y-1 list-disc list-inside">
                    {clinicalData.lifestyle_advice.map((adv, i) => (
                      <li key={i}>{adv}</li>
                    ))}
                    {clinicalData.follow_up_plan.map((f, i) => (
                      <li key={i}><strong>Follow-up:</strong> {f}</li>
                    ))}
                  </ul>
                </div>

                {/* Move to Rx Tab Button */}
                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setActiveTab('rx')}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shadow-lg shadow-blue-600/20 flex items-center gap-2 transition"
                  >
                    Proceed to Prescription Composer
                    <FileText className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Tab 2: Prescription Composer & Signer */}
            {activeTab === 'rx' && (
              <div className="p-6 space-y-6 flex-1">
                {/* Dynamic Drug-Allergy Safety Engine Banner */}
                {isCheckingAllergies ? (
                  <div className="p-3 rounded-xl bg-slate-800/60 border border-slate-700 text-slate-300 text-xs flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />
                      <span>Cross-matching prescribed medications against {activePatient.patientName}&apos;s allergy profile...</span>
                    </div>
                    <span className="font-mono text-blue-400 font-bold">CHECKING</span>
                  </div>
                ) : allergyAnalysis.hasConflict ? (
                  <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2">
                        <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-bold text-rose-300 uppercase tracking-wide">
                            DRUG-ALLERGY CONFLICT DETECTED ({allergyAnalysis.conflicts.length})
                          </div>
                          <div className="text-[11px] text-rose-200/90 mt-0.5">
                            Patient EHR Allergy: <strong>{activePatient.allergies}</strong>
                          </div>
                        </div>
                      </div>
                      <span className="font-mono px-2 py-0.5 rounded bg-rose-600/30 text-rose-200 border border-rose-500/40 font-bold shrink-0">
                        SIGNING BLOCKED
                      </span>
                    </div>

                    <div className="space-y-2">
                      {allergyAnalysis.conflicts.map((conflict, cIdx) => (
                        <div key={cIdx} className="p-2.5 rounded-lg bg-slate-950/80 border border-rose-500/30 space-y-2">
                          <div>
                            <strong className="text-rose-300">{conflict.drug}</strong> conflicts with{' '}
                            <strong>{conflict.allergyMatch}</strong> ({conflict.risk} Risk) — {conflict.reason}
                          </div>
                          {conflict.recommendedAlternatives?.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] text-slate-400">1-Click Safe Alternative:</span>
                              {conflict.recommendedAlternatives.map((alt, aIdx) => (
                                <button
                                  key={aIdx}
                                  type="button"
                                  onClick={() => handleApplySafeAlternative(conflict.drug, alt)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center gap-1 transition"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  Switch to {alt}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    <label className="flex items-start gap-2 pt-2 border-t border-rose-500/30 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={allergyOverrideChecked}
                        onChange={(e) => setAllergyOverrideChecked(e.target.checked)}
                        className="mt-0.5 rounded border-rose-400 bg-slate-950 text-rose-500 focus:ring-rose-500"
                      />
                      <span className="text-[11px] text-rose-100">
                        <strong>Clinical Override:</strong> I have evaluated the allergy risk, discussed alternatives with the patient, and accept clinical responsibility for issuing this prescription.
                      </span>
                    </label>
                    {allergyOverrideChecked && (
                      <div>
                        <label htmlFor="allergy-override-reason" className="block text-[11px] text-rose-100 mb-1">
                          Reason for override (required, printed on the prescription)
                        </label>
                        <textarea
                          id="allergy-override-reason"
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          rows={2}
                          maxLength={500}
                          placeholder="For example: tolerated this drug before under supervision; no safe alternative"
                          className="w-full rounded-lg bg-slate-950 border border-rose-500/40 text-rose-100 text-xs p-2 focus:outline-none focus:ring-1 focus:ring-rose-500"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 text-xs flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      <span>
                        No drug-allergy conflicts found against <strong>{activePatient.allergies || 'None'}</strong>.
                      </span>
                    </div>
                    <span className="font-mono text-emerald-400 font-bold">ALLERGY VERIFIED</span>
                  </div>
                )}

                {/* Schedule X Telemedicine Restriction Banner */}
                {hasScheduleXDrug && (
                  <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <strong className="text-rose-300 block">
                        Telemedicine Practice Guidelines Restriction: Schedule X Controlled Drug
                      </strong>
                      <span>
                        Narcotic / psychotropic Schedule X drugs cannot be prescribed via teleconsultation. Remove or replace the flagged drug to sign this prescription.
                      </span>
                    </div>
                  </div>
                )}

                {/* Medicine Items Editor */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                      Prescribed Medicines (Standardized Frequencies)
                    </h4>
                    <button
                      type="button"
                      onClick={handleAddMedicine}
                      data-agent-id="doctor.rx.add"
                      data-agent-action="add-medicine-row"
                      data-agent-risk="write"
                      data-agent-label="Add Medicine Row"
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1 border border-slate-700 transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Medicine
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {clinicalData.prescription.map((rx, idx) => {
                      const rowCheck = rxRowValidations[idx] || { isValid: true, isScheduleX: false, errors: [], warnings: [] };
                      const matchedFreq = matchStandardFrequency(rx.frequency, freqOptions);
                      const hasFreqMatch = freqOptions.some((f) => f.value === matchedFreq);
                      return (
                        <div
                          key={idx}
                          className={`p-3 rounded-xl bg-slate-950 border space-y-2 text-xs ${
                            rowCheck.isScheduleX || !rowCheck.isValid
                              ? 'border-rose-500/50'
                              : 'border-slate-800'
                          }`}
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                            <div className="sm:col-span-3">
                              <label className="text-[10px] text-slate-500 block mb-0.5">Drug Name</label>
                              <input
                                type="text"
                                value={rx.medicine}
                                onChange={(e) => handleUpdateMedicine(idx, 'medicine', e.target.value)}
                                placeholder="Medicine name"
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="text-[10px] text-slate-500 block mb-0.5">Dosage</label>
                              <input
                                type="text"
                                value={rx.dosage}
                                onChange={(e) => handleUpdateMedicine(idx, 'dosage', e.target.value)}
                                placeholder="650mg"
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="text-[10px] text-slate-500 block mb-0.5">Frequency</label>
                              <select
                                value={matchedFreq}
                                onChange={(e) => handleUpdateMedicine(idx, 'frequency', e.target.value)}
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs"
                              >
                                {!hasFreqMatch && matchedFreq && (
                                  <option value={matchedFreq}>{matchedFreq}</option>
                                )}
                                {freqOptions.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-2">
                              <label className="text-[10px] text-slate-500 block mb-0.5">Duration</label>
                              <input
                                type="text"
                                value={rx.duration}
                                onChange={(e) => handleUpdateMedicine(idx, 'duration', e.target.value)}
                                placeholder="3 days"
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="text-[10px] text-slate-500 block mb-0.5">Instructions</label>
                              <input
                                type="text"
                                value={rx.instructions || ''}
                                onChange={(e) => handleUpdateMedicine(idx, 'instructions', e.target.value)}
                                placeholder="After meals"
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs"
                              />
                            </div>
                            <div className="sm:col-span-1 flex justify-end pt-3">
                              <button
                                type="button"
                                onClick={() => handleRemoveMedicine(idx)}
                                data-agent-id="doctor.rx.remove"
                                data-agent-entity-id={`row-${idx}`}
                                data-agent-action="remove-medicine-row"
                                data-agent-risk="write"
                                data-agent-label={`Remove Medicine Row ${idx + 1}`}
                                className="p-1.5 text-slate-500 hover:text-rose-400 transition"
                                title="Remove medicine"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {(rowCheck.isScheduleX || rowCheck.errors.length > 0 || rowCheck.warnings.length > 0) && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              {rowCheck.isScheduleX && (
                                <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-semibold">
                                  Schedule X Narcotic/Controlled — Prohibited via Telemedicine
                                </span>
                              )}
                              {rowCheck.errors.map((errMsg, eIdx) => (
                                <span key={`err-${eIdx}`} className="text-rose-400">
                                  • {errMsg}
                                </span>
                              ))}
                              {rowCheck.warnings.map((warnMsg, wIdx) => (
                                <span key={`warn-${wIdx}`} className="text-amber-300">
                                  • {warnMsg}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {clinicalData.prescription.length === 0 && (
                      <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-400 text-center">
                        No medications added yet. Click &ldquo;Add Medicine&rdquo; or run AI Clinical Extraction.
                      </div>
                    )}
                  </div>
                </div>

                {/* Signature status: shows only what the server confirmed */}
                {prescriptionIssued && signedAt ? (
                  <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/30 flex items-center justify-between" data-testid="signature-status-signed">
                    <div>
                      <div className="text-xs font-bold text-white flex items-center gap-1.5">
                        <FileCheck2 className="w-4 h-4 text-emerald-400" />
                        Signed by {doctorName}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                        {new Date(signedAt).toLocaleString()} · Reg: {doctorReg} · {activePatient.patientName}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">This note is locked. Editing it starts a new amended draft.</div>
                    </div>
                    <div className="w-8 h-8 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                      <CheckCircle2 className="w-4 h-4" />
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-slate-950 border border-amber-500/30 flex items-center justify-between" data-testid="signature-status-draft">
                    <div>
                      <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4" />
                        Unsigned draft
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Not valid for dispensing until you sign. {activePatient.patientName}
                      </div>
                    </div>
                  </div>
                )}

                {rxNotice && (
                  <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs">{rxNotice}</div>
                )}

                {rxError && (
                  <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{rxError}</span>
                  </div>
                )}

                {/* Issue Prescription Button */}
                <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                  {prescriptionIssued ? (
                    <div className="text-xs text-emerald-400 font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      Prescription signed and saved to the EHR.
                    </div>
                  ) : isPrescriptionBlocked ? (
                    <div className="text-xs text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {hasScheduleXDrug
                          ? 'Remove Schedule X drug to enable signing.'
                          : allergyAnalysis.hasConflict && !allergyOverrideChecked
                          ? 'Resolve allergy conflict or check override to sign.'
                          : 'Add at least one valid medicine to sign.'}
                      </span>
                    </div>
                  ) : <div />}

                  <button
                    type="button"
                    disabled={isPrescriptionBlocked || isIssuingRx || prescriptionIssued}
                    onClick={issuePrescription}
                    data-agent-id="doctor.btn.sign-rx"
                    data-agent-action="sign-prescription"
                    data-agent-risk="clinical-sign"
                    data-agent-label="Sign and Issue Prescription PDF"
                    className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold text-xs shadow-lg shadow-emerald-600/20 flex items-center gap-2 transition"
                  >
                    {isIssuingRx ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    {isIssuingRx ? 'Saving and signing...' : prescriptionIssued ? 'Signed' : 'Sign & Issue Prescription (PDF)'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
