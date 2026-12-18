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
    if (user?.email && String(user?.role || '').toLowerCase() === 'doctor') {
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
            // A different drug needs its own dose: the old one is not carried over.
            dosage: '',
            frequency: '',
            duration: '',
            instructions: '',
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
        { medicine: '', dosage: '', frequency: '', duration: '', instructions: '' },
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
            dosage: String(r.dosage || '').trim(),
            frequency: r.frequency ? matchStandardFrequency(r.frequency, freqOptions) : '',
            duration: String(r.duration || '').trim(),
            instructions: String(r.instructions || '').trim(),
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
          dosage: String(r.dosage || '').trim(),
          frequency: r.frequency ? matchStandardFrequency(r.frequency, freqOptions) : '',
          duration: String(r.duration || '').trim(),
          instructions: String(r.instructions || '').trim(),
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

  const inputCls = 'w-full min-h-12 bg-white border border-slate-300 rounded-xl px-3 text-lg text-slate-900 placeholder:text-slate-600 focus:outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-700/30';
  const labelCls = 'block text-lg font-semibold text-slate-900 mb-1';
  const hasAllergy = Boolean(activePatient.allergies) && !/^(not provided|none|n\/a)$/i.test(String(activePatient.allergies).trim());

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Script src={JITSI_EXTERNAL_API_URL} strategy="afterInteractive" />
      <Header />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {/* Doctor name and availability */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between pb-6 border-b border-slate-200 gap-5">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700 shrink-0">
              <Stethoscope className="w-7 h-7" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-3xl font-bold text-slate-900">{doctorName}</h1>
                <span className="text-base font-semibold px-2.5 py-0.5 rounded-lg bg-blue-50 text-blue-900 border border-blue-200">
                  Reg. no. {doctorReg}
                </span>
              </div>
              {(doctorSpecialty || clinicName) && (
                <div className="text-lg text-slate-700">{[doctorSpecialty, clinicName].filter(Boolean).join(' · ')}</div>
              )}
            </div>
          </div>

          {/* Availability Toggle */}
          <button
            type="button"
            onClick={toggleAvailability}
            aria-pressed={isOnline}
            data-agent-id="doctor.btn.toggle-availability"
            data-agent-action="toggle-availability"
            data-agent-risk="write"
            data-agent-label="Toggle Doctor Availability"
            className={`flex items-center gap-4 min-h-16 px-6 py-3 rounded-2xl border-2 text-left transition ${
              isOnline
                ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
                : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
            }`}
          >
            <span className={`relative inline-flex h-9 w-16 shrink-0 items-center rounded-full ${isOnline ? 'bg-emerald-700' : 'bg-slate-600'}`}>
              <span className={`inline-block h-7 w-7 rounded-full bg-white transition-transform ${isOnline ? 'translate-x-8' : 'translate-x-1'}`} />
            </span>
            <span className="flex flex-col">
              <span className="text-xl font-bold">
                {isOnline ? 'You are available for calls' : 'You are offline – patients cannot call you'}
              </span>
              <span className="text-base font-medium">
                {isOnline ? 'Press here to go offline' : 'Press here to become available'}
              </span>
            </span>
          </button>
        </div>

        {/* Incoming call banner */}
        {incomingCall && (
          <div role="alert" className="mt-6 p-5 rounded-2xl bg-emerald-50 border-2 border-emerald-300 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-xl bg-emerald-100 border border-emerald-300 flex items-center justify-center text-emerald-900 shrink-0 animate-pulse">
                <PhoneIncoming className="w-6 h-6" />
              </div>
              <div>
                <div className="text-xl font-bold text-emerald-900">A patient is calling you</div>
                <div className="text-xl font-semibold text-slate-900 mt-0.5">
                  {incomingCall.patientName} · Phone: {incomingCall.phone}
                </div>
                <div className="text-lg text-slate-800 mt-0.5">
                  Allergies: <span className="text-red-800 font-semibold">{incomingCall.allergies}</span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={acceptIncomingCall}
                className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-lg flex items-center gap-2 transition"
              >
                <Video className="w-6 h-6" />
                Answer the call
              </button>
              <button
                type="button"
                onClick={rejectIncomingCall}
                className="min-h-12 px-5 rounded-xl bg-white hover:bg-red-50 border-2 border-red-700 text-red-800 font-semibold text-lg flex items-center gap-2 transition"
              >
                <PhoneOff className="w-6 h-6" />
                Decline
              </button>
            </div>
          </div>
        )}

        {/* Main workspace */}
        <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Left column: steps 1 to 3 */}
          <div className="lg:col-span-5 space-y-6">
            {/* Step 1: Waiting patients */}
            <section className="bg-white border border-slate-200 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                  <User className="w-6 h-6 text-blue-700" />
                  1. Waiting patients ({queue.length})
                </h2>
                <span className={`text-base font-semibold ${stompConnected ? 'text-emerald-900' : 'text-amber-900'}`}>
                  {stompConnected ? 'List is up to date' : 'Connecting to the patient list...'}
                </span>
              </div>

              <div className="space-y-3">
                {queue.length === 0 && (
                  <p className="text-lg text-slate-700 leading-relaxed py-4">
                    No patients are waiting. A patient appears here when they request a call.
                  </p>
                )}
                {queue.map((item, qIdx) => {
                  const entitySlug = String(item.id || '').startsWith('live-')
                    ? `live-${qIdx}`
                    : toAgentSlug(item.id || `q-${qIdx}`);
                  const isSelected = activePatient.id === item.id;
                  return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectPatient(item)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelectPatient(item); } }}
                    data-agent-id="doctor.queue.select"
                    data-agent-entity-id={entitySlug}
                    data-agent-action="select-patient"
                    data-agent-risk="read"
                    data-agent-label={`Select queue patient ${qIdx + 1}`}
                    className={`p-4 min-h-12 rounded-xl border-2 cursor-pointer transition ${
                      isSelected
                        ? 'border-blue-700 bg-blue-50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-xl text-slate-900">{item.patientName}</span>
                      <span className="text-base font-semibold px-2.5 py-0.5 rounded-lg bg-amber-50 text-amber-900 border border-amber-300">
                        {item.triage} urgency
                      </span>
                    </div>
                    <div className="text-lg text-slate-800 mt-1">{item.complaint}</div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-200 text-base text-slate-700">
                      <span>Age: {item.age} · Blood group: {item.bloodType}</span>
                      <span>Waiting: {item.waitTime}</span>
                    </div>
                    <div className={`mt-2 text-lg font-semibold flex items-center gap-2 ${isSelected ? 'text-blue-800' : 'text-slate-800'}`}>
                      {isSelected ? (<><CheckCircle2 className="w-5 h-5" /> This patient is chosen</>) : 'Press here to choose this patient'}
                    </div>
                  </div>
                  );
                })}
              </div>
            </section>

            {/* Step 2: Patient details and allergies */}
            <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
              <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                <ShieldAlert className="w-6 h-6 text-blue-700" />
                2. Patient details and allergies
              </h2>
              {hasAllergy ? (
                <div className="p-4 rounded-xl bg-red-50 border-2 border-red-300 text-red-900 text-lg flex items-start gap-3">
                  <AlertTriangle className="w-6 h-6 shrink-0 text-red-700 mt-0.5" />
                  <div>
                    <strong className="block text-xl">Recorded allergies:</strong>
                    <span>{activePatient.allergies}</span>
                  </div>
                </div>
              ) : (
                <p className="text-lg text-slate-700 leading-relaxed">
                  No allergy information has been recorded for this patient. Ask before prescribing.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-lg">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-slate-700 block text-base">Blood pressure</span>
                  <span className="font-semibold text-slate-900">{clinicalData.vitals.bloodPressure || 'Not recorded'}</span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-slate-700 block text-base">Temperature</span>
                  <span className="font-semibold text-slate-900">{clinicalData.vitals.temperature || 'Not recorded'}</span>
                </div>
              </div>
            </section>

            {/* Step 3: Video call */}
            <section className="bg-white border border-slate-200 rounded-2xl p-5 overflow-hidden">
              {!inCall && resumableDocCall && (
                <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-emerald-300 bg-emerald-50 px-4 py-3">
                  <span className="text-lg text-emerald-900 font-medium">Your call{resumableDocCall.patientName ? ` with ${resumableDocCall.patientName}` : ''} is still open.</span>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => rejoinDocCall()} data-agent-id="doctor.btn.rejoin-saved" className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-lg font-semibold">Rejoin call</button>
                    <button type="button" onClick={forgetDocCall} className="min-h-12 px-5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 text-lg font-semibold">Dismiss</button>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                  <Video className="w-6 h-6 text-blue-700" />
                  3. Video call
                </h2>
                {inCall && (
                  <span className="text-lg font-semibold text-emerald-900 animate-pulse">
                    Call time: {Math.floor(callDuration / 60)}:{(callDuration % 60).toString().padStart(2, '0')}
                  </span>
                )}
              </div>

              {inCall ? (
                <div className="space-y-4">
                  <div className="w-full h-80 bg-black rounded-xl overflow-hidden border border-slate-300 relative">
                    <div
                      ref={jitsiDocContainerRef}
                      className="w-full h-full bg-black"
                      style={{ minHeight: '320px' }}
                    />
                    {docCallLeft && (
                      <div role="dialog" aria-label="You left the call" className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-white/95 p-4 text-center">
                        <p className="text-xl text-slate-900 font-medium">You are out of the call. The patient can still wait in the room.</p>
                        <div className="flex flex-wrap justify-center gap-3">
                          <button type="button" onClick={() => { setDocCallLeft(false); setDocJitsiSession((n) => n + 1); }} data-agent-id="doctor.btn.rejoin" className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-lg font-semibold">Rejoin call</button>
                          <button type="button" onClick={disconnectCall} className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-900 text-lg font-semibold">End call</button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-lg text-emerald-900 font-medium">
                      <span className="w-3 h-3 rounded-full bg-emerald-700 animate-pulse" />
                      <span>Your microphone is being recorded for the note</span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        window.open(
                          `/consultation/live-call?meetingId=${meetingId}&role=doctor&phone=${activePatient.phone}&doctorEmail=${doctorEmail}&name=${encodeURIComponent(doctorName)}`,
                          '_blank'
                        );
                      }}
                      className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 text-lg font-semibold text-slate-900 border border-slate-300 flex items-center gap-2 transition"
                      title="Open the call in a bigger window"
                    >
                      <ExternalLink className="w-5 h-5 text-blue-700" />
                      <span>Open in a bigger window</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={disconnectCall}
                    className="w-full min-h-12 px-5 rounded-xl bg-red-700 hover:bg-red-800 text-white font-semibold text-lg flex items-center justify-center gap-2 transition"
                  >
                    <PhoneOff className="w-6 h-6" />
                    End the call and write the visit note
                  </button>
                </div>
              ) : (
                <div>
                  <div className="min-h-44 bg-slate-50 rounded-xl border border-slate-200 flex flex-col items-center justify-center text-center p-4">
                    <div className="w-14 h-14 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700 mb-2">
                      <User className="w-7 h-7" />
                    </div>
                    <div className="text-xl font-bold text-slate-900">{activePatient.patientName}</div>
                    <div className="text-lg text-slate-700">Phone: {activePatient.phone} · Urgency: {activePatient.triage}</div>
                    <div className="mt-2 text-lg text-slate-700">
                      The call is private and secure.
                    </div>
                  </div>

                  <div className="mt-4 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={connectCall}
                      disabled={isConnectingCall}
                      className="w-full min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-lg flex items-center justify-center gap-2 transition disabled:opacity-60"
                    >
                      {isConnectingCall ? (
                        <>
                          <Loader2 className="w-6 h-6 animate-spin" />
                          <span>Opening the call room...</span>
                        </>
                      ) : (
                        <>
                          <Video className="w-6 h-6" />
                          <span>Start video call</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Right column: steps 4 and 5 */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl flex flex-col overflow-hidden self-start">
            {/* Step buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-slate-200 bg-slate-50">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('scribe')}
                  aria-pressed={activeTab === 'scribe'}
                  data-agent-id="doctor.tab.scribe"
                  data-agent-action="switch-tab-scribe"
                  data-agent-risk="read"
                  data-agent-label="Live AI Clinical Scribing Tab"
                  className={`flex items-center gap-2 min-h-12 px-5 rounded-xl text-lg font-semibold border-2 transition ${
                    activeTab === 'scribe'
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-white border-slate-300 text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <Sparkles className="w-5 h-5" />
                  4. Visit notes
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('rx')}
                  aria-pressed={activeTab === 'rx'}
                  data-agent-id="doctor.tab.rx"
                  data-agent-action="switch-tab-rx"
                  data-agent-risk="read"
                  data-agent-label="Prescription Generator Tab"
                  className={`flex items-center gap-2 min-h-12 px-5 rounded-xl text-lg font-semibold border-2 transition ${
                    activeTab === 'rx'
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-white border-slate-300 text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <FileText className="w-5 h-5" />
                  5. Prescription and sign
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-lg text-slate-800">Urgency:</span>
                <span className="text-lg font-bold px-3 py-1 rounded-lg bg-amber-50 text-amber-900 border border-amber-300">
                  {triage.severity}
                </span>
              </div>
            </div>

            {/* Step 4: Visit notes */}
            {activeTab === 'scribe' && (
              <div className="p-6 space-y-6 flex-1">
                <h2 className="text-2xl font-bold text-slate-900">4. Visit notes</h2>
                {scribeError && (
                  <div role="alert" className="p-4 rounded-xl bg-red-50 border border-red-300 text-red-900 text-lg flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-6 h-6 text-red-700 shrink-0" />
                      <span>{scribeError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setScribeError(null)}
                      className="min-h-12 px-4 rounded-xl border border-red-300 bg-white text-red-900 text-lg font-semibold flex items-center gap-2 hover:bg-red-100 shrink-0"
                    >
                      <XCircle className="w-5 h-5" />
                      Close
                    </button>
                  </div>
                )}
                {scribeWaiting && (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-lg flex items-center gap-2">
                    <Loader2 className="w-6 h-6 animate-spin shrink-0" />
                    <span>Waiting for the patient's audio. This can take up to 30 seconds.</span>
                  </div>
                )}
                {partialNote && !scribeError && (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-lg flex items-center gap-2">
                    <AlertTriangle className="w-6 h-6 text-amber-700 shrink-0" />
                    <span>{partialNote}</span>
                  </div>
                )}
                {/* Conversation text */}
                <div>
                  <label htmlFor="consult-transcript" className={labelCls}>
                    What was said in the consultation
                  </label>
                  <textarea
                    id="consult-transcript"
                    rows={6}
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    className="w-full min-h-12 bg-white border border-slate-300 rounded-xl p-3 text-lg text-slate-900 focus:outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-700/30"
                  />
                  <button
                    type="button"
                    onClick={runScribeExtraction}
                    disabled={isScribing}
                    data-agent-id="doctor.btn.run-scribe"
                    data-agent-action="run-scribe-extraction"
                    data-agent-risk="write"
                    data-agent-label="Re-Run Clinical Extraction"
                    className="mt-3 min-h-12 px-5 rounded-xl bg-white border-2 border-blue-700 text-blue-800 hover:bg-blue-50 text-lg font-semibold flex items-center gap-2 disabled:opacity-50"
                  >
                    {isScribing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
                    {isScribing ? 'Writing the note...' : 'Write the note again from this text'}
                  </button>
                </div>

                {/* Extracted details */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                    <h3 className="text-lg font-bold text-slate-900 mb-2">
                      Symptoms
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {clinicalData.symptoms.map((s, i) => (
                        <span key={i} className="text-lg px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-900">
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                    <h3 className="text-lg font-bold text-slate-900 mb-2">
                      Main diagnosis
                    </h3>
                    <div className="text-lg font-semibold text-blue-900">
                      {clinicalData.diagnosis.join(', ')}
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <h3 className="text-lg font-bold text-slate-900 mb-2">
                    Lifestyle advice and follow-up plan
                  </h3>
                  <ul className="text-lg text-slate-800 space-y-1 list-disc list-inside">
                    {clinicalData.lifestyle_advice.map((adv, i) => (
                      <li key={i}>{adv}</li>
                    ))}
                    {clinicalData.follow_up_plan.map((f, i) => (
                      <li key={i}><strong>Follow-up:</strong> {f}</li>
                    ))}
                  </ul>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setActiveTab('rx')}
                    className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-lg flex items-center gap-2 transition"
                  >
                    Next: write the prescription
                    <FileText className="w-5 h-5" />
                  </button>
                </div>
              </div>
            )}

            {/* Step 5: Prescription and sign */}
            {activeTab === 'rx' && (
              <div className="p-6 space-y-6 flex-1">
                <h2 className="text-2xl font-bold text-slate-900">5. Prescription and sign</h2>
                {/* Allergy safety check */}
                {isCheckingAllergies ? (
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-300 text-slate-900 text-lg flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Loader2 className="w-6 h-6 text-blue-700 animate-spin" />
                      <span>Checking the medicines against {activePatient.patientName}&apos;s allergies...</span>
                    </div>
                    <span className="font-bold text-blue-900">CHECKING</span>
                  </div>
                ) : allergyAnalysis.hasConflict ? (
                  <div className="p-5 rounded-xl bg-red-50 border-2 border-red-300 text-red-900 text-lg space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-start gap-3">
                        <ShieldAlert className="w-7 h-7 text-red-700 shrink-0 mt-0.5" />
                        <div>
                          <div className="text-xl font-bold text-red-900">
                            DRUG-ALLERGY CONFLICT DETECTED ({allergyAnalysis.conflicts.length})
                          </div>
                          <div className="text-lg text-red-900 mt-0.5">
                            Patient&apos;s recorded allergy: <strong>{activePatient.allergies}</strong>
                          </div>
                        </div>
                      </div>
                      <span className="px-3 py-1 rounded-lg bg-red-700 text-white font-bold shrink-0">
                        SIGNING BLOCKED
                      </span>
                    </div>

                    <div className="space-y-3">
                      {allergyAnalysis.conflicts.map((conflict, cIdx) => (
                        <div key={cIdx} className="p-3 rounded-xl bg-white border border-red-300 space-y-3">
                          <div>
                            <strong className="text-red-900">{conflict.drug}</strong> conflicts with{' '}
                            <strong>{conflict.allergyMatch}</strong> ({conflict.risk} risk) — {conflict.reason}
                          </div>
                          {conflict.recommendedAlternatives?.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-lg text-slate-900 font-semibold">Safer choice, one press:</span>
                              {conflict.recommendedAlternatives.map((alt, aIdx) => (
                                <button
                                  key={aIdx}
                                  type="button"
                                  onClick={() => handleApplySafeAlternative(conflict.drug, alt)}
                                  className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-lg font-semibold flex items-center gap-2 transition"
                                >
                                  <CheckCircle2 className="w-5 h-5" />
                                  Switch to {alt}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    <label className="flex items-start gap-3 pt-3 border-t border-red-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={allergyOverrideChecked}
                        onChange={(e) => setAllergyOverrideChecked(e.target.checked)}
                        className="mt-1 w-6 h-6 shrink-0 rounded border-red-700 text-red-700 focus:ring-red-700"
                      />
                      <span className="text-lg text-red-900">
                        <strong>Clinical override:</strong> I have weighed the allergy risk, discussed alternatives with the patient, and accept clinical responsibility for issuing this prescription.
                      </span>
                    </label>
                    {allergyOverrideChecked && (
                      <div>
                        <label htmlFor="allergy-override-reason" className="block text-lg font-semibold text-red-900 mb-1">
                          Reason for override (required, printed on the prescription)
                        </label>
                        <textarea
                          id="allergy-override-reason"
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          rows={2}
                          maxLength={500}
                          placeholder="For example: tolerated this drug before under supervision; no safe alternative"
                          className="w-full min-h-12 rounded-xl bg-white border border-red-300 text-slate-900 text-lg p-3 placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-red-700"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-lg flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-6 h-6 text-emerald-800" />
                      <span>
                        No drug-allergy conflicts found against <strong>{activePatient.allergies || 'None'}</strong>.
                      </span>
                    </div>
                    <span className="font-bold text-emerald-900">ALLERGY VERIFIED</span>
                  </div>
                )}

                {/* Schedule X restriction */}
                {hasScheduleXDrug && (
                  <div className="p-4 rounded-xl bg-red-50 border-2 border-red-300 text-red-900 text-lg flex items-start gap-3">
                    <AlertTriangle className="w-6 h-6 text-red-700 shrink-0 mt-0.5" />
                    <div>
                      <strong className="text-red-900 block">
                        Telemedicine Practice Guidelines restriction: Schedule X controlled drug
                      </strong>
                      <span>
                        Narcotic / psychotropic Schedule X drugs (strictly controlled medicines) cannot be prescribed via teleconsultation. Remove or replace the flagged drug to sign this prescription.
                      </span>
                    </div>
                  </div>
                )}

                {/* Medicines */}
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <h3 className="text-xl font-bold text-slate-900">
                      Medicines to prescribe
                    </h3>
                    <button
                      type="button"
                      onClick={handleAddMedicine}
                      data-agent-id="doctor.rx.add"
                      data-agent-action="add-medicine-row"
                      data-agent-risk="write"
                      data-agent-label="Add Medicine Row"
                      className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 text-lg font-semibold text-slate-900 flex items-center gap-2 border-2 border-blue-700 transition"
                    >
                      <Plus className="w-5 h-5" />
                      Add a medicine
                    </button>
                  </div>

                  <div className="space-y-4">
                    {clinicalData.prescription.map((rx, idx) => {
                      const rowCheck = rxRowValidations[idx] || { isValid: true, isScheduleX: false, errors: [], warnings: [] };
                      const matchedFreq = matchStandardFrequency(rx.frequency, freqOptions);
                      const hasFreqMatch = freqOptions.some((f) => f.value === matchedFreq);
                      return (
                        <div
                          key={idx}
                          className={`p-4 rounded-xl bg-slate-50 border-2 space-y-3 text-lg ${
                            rowCheck.isScheduleX || !rowCheck.isValid
                              ? 'border-red-300'
                              : 'border-slate-200'
                          }`}
                        >
                          <div className="text-lg font-bold text-slate-900">Medicine {idx + 1}</div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label htmlFor={`rx-med-${idx}`} className={labelCls}>Medicine name</label>
                              <input
                                id={`rx-med-${idx}`}
                                type="text"
                                value={rx.medicine}
                                onChange={(e) => handleUpdateMedicine(idx, 'medicine', e.target.value)}
                                placeholder="Medicine name"
                                className={inputCls}
                              />
                            </div>
                            <div>
                              <label htmlFor={`rx-dose-${idx}`} className={labelCls}>Dose</label>
                              <input
                                id={`rx-dose-${idx}`}
                                type="text"
                                value={rx.dosage}
                                onChange={(e) => handleUpdateMedicine(idx, 'dosage', e.target.value)}
                                placeholder="650mg"
                                className={inputCls}
                              />
                            </div>
                            <div>
                              <label htmlFor={`rx-freq-${idx}`} className={labelCls}>How often</label>
                              <select
                                id={`rx-freq-${idx}`}
                                value={matchedFreq}
                                onChange={(e) => handleUpdateMedicine(idx, 'frequency', e.target.value)}
                                className={inputCls}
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
                            <div>
                              <label htmlFor={`rx-dur-${idx}`} className={labelCls}>For how long</label>
                              <input
                                id={`rx-dur-${idx}`}
                                type="text"
                                value={rx.duration}
                                onChange={(e) => handleUpdateMedicine(idx, 'duration', e.target.value)}
                                placeholder="3 days"
                                className={inputCls}
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label htmlFor={`rx-ins-${idx}`} className={labelCls}>Instructions for the patient</label>
                              <input
                                id={`rx-ins-${idx}`}
                                type="text"
                                value={rx.instructions || ''}
                                onChange={(e) => handleUpdateMedicine(idx, 'instructions', e.target.value)}
                                placeholder="After meals"
                                className={inputCls}
                              />
                            </div>
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleRemoveMedicine(idx)}
                              data-agent-id="doctor.rx.remove"
                              data-agent-entity-id={`row-${idx}`}
                              data-agent-action="remove-medicine-row"
                              data-agent-risk="write"
                              data-agent-label={`Remove Medicine Row ${idx + 1}`}
                              className="min-h-12 px-5 rounded-xl bg-white border-2 border-red-700 text-red-800 hover:bg-red-50 text-lg font-semibold flex items-center gap-2 transition"
                              title="Remove this medicine"
                            >
                              <Trash2 className="w-5 h-5" />
                              Remove this medicine
                            </button>
                          </div>

                          {(rowCheck.isScheduleX || rowCheck.errors.length > 0 || rowCheck.warnings.length > 0) && (
                            <div className="flex flex-wrap items-center gap-2 text-base">
                              {rowCheck.isScheduleX && (
                                <span className="px-2.5 py-1 rounded-lg bg-red-50 text-red-900 border border-red-300 font-semibold">
                                  Schedule X narcotic/controlled drug — not allowed by video or phone consultation
                                </span>
                              )}
                              {rowCheck.errors.map((errMsg, eIdx) => (
                                <span key={`err-${eIdx}`} className="text-red-800 font-medium">
                                  • {errMsg}
                                </span>
                              ))}
                              {rowCheck.warnings.map((warnMsg, wIdx) => (
                                <span key={`warn-${wIdx}`} className="text-amber-900 font-medium">
                                  • {warnMsg}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {clinicalData.prescription.length === 0 && (
                      <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 text-lg text-slate-700 text-center">
                        No medicines added yet. Press &ldquo;Add a medicine&rdquo; or write the visit note from the call.
                      </div>
                    )}
                  </div>
                </div>

                {/* Signature status: shows only what the server confirmed */}
                {prescriptionIssued && signedAt ? (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center justify-between gap-3" data-testid="signature-status-signed">
                    <div>
                      <div className="text-xl font-bold text-emerald-900 flex items-center gap-2">
                        <FileCheck2 className="w-6 h-6 text-emerald-800" />
                        Signed by {doctorName}
                      </div>
                      <div className="text-lg text-slate-800 mt-1">
                        {new Date(signedAt).toLocaleString()} · Reg. no. {doctorReg} · {activePatient.patientName}
                      </div>
                      <div className="text-lg text-slate-800 mt-1">This note is locked. Editing it starts a new amended draft.</div>
                    </div>
                    <div className="w-10 h-10 rounded-full bg-emerald-100 border border-emerald-300 flex items-center justify-center text-emerald-900 shrink-0">
                      <CheckCircle2 className="w-6 h-6" />
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 flex items-center justify-between" data-testid="signature-status-draft">
                    <div>
                      <div className="text-xl font-bold text-amber-900 flex items-center gap-2">
                        <AlertTriangle className="w-6 h-6" />
                        Unsigned draft
                      </div>
                      <div className="text-lg text-slate-800 mt-1">
                        Not valid for dispensing until you sign. {activePatient.patientName}
                      </div>
                    </div>
                  </div>
                )}

                {rxNotice && (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-lg">{rxNotice}</div>
                )}

                {rxError && (
                  <div role="alert" className="p-4 rounded-xl bg-red-50 border border-red-300 text-red-900 text-lg flex items-center gap-2">
                    <AlertTriangle className="w-6 h-6 text-red-700 shrink-0" />
                    <span>{rxError}</span>
                  </div>
                )}

                {/* Sign */}
                <div className="pt-2 flex flex-col gap-3">
                  {prescriptionIssued ? (
                    <div className="text-lg text-emerald-900 font-semibold flex items-center gap-2">
                      <CheckCircle2 className="w-6 h-6" />
                      Prescription signed and saved to the patient&apos;s health record.
                    </div>
                  ) : isPrescriptionBlocked ? (
                    <div className="text-lg text-amber-900 font-medium flex items-center gap-2">
                      <AlertTriangle className="w-6 h-6 shrink-0" />
                      <span>
                        {hasScheduleXDrug
                          ? 'Remove Schedule X drug to enable signing.'
                          : allergyAnalysis.hasConflict && !allergyOverrideChecked
                          ? 'Resolve allergy conflict or check override to sign.'
                          : 'Add at least one valid medicine to sign.'}
                      </span>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    disabled={isPrescriptionBlocked || isIssuingRx || prescriptionIssued}
                    onClick={issuePrescription}
                    data-agent-id="doctor.btn.sign-rx"
                    data-agent-action="sign-prescription"
                    data-agent-risk="clinical-sign"
                    data-agent-label="Sign and Issue Prescription PDF"
                    className="w-full sm:w-auto sm:self-end min-h-14 px-6 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-700 disabled:cursor-not-allowed text-white font-semibold text-xl flex items-center justify-center gap-2 transition"
                  >
                    {isIssuingRx ? <Loader2 className="w-6 h-6 animate-spin" /> : <Download className="w-6 h-6" />}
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
