'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import Script from 'next/script';
import { Client } from '@stomp/stompjs';
import Header from '../../../components/Header';
import {
  Video,
  PhoneOff,
  Stethoscope,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Clock,
  User,
  Activity,
  FileText,
  Plus,
  Trash2,
  Download,
  Edit3,
  ExternalLink,
  Loader2,
  Radio,
  MapPin,
} from 'lucide-react';
import Link from 'next/link';
import {
  JITSI_DOMAIN,
  JITSI_EXTERNAL_API_URL,
  BACKEND_BASE_URL,
  WEBSOCKET_URL,
} from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { startOwnMicRecording, uploadOwnTrack } from '@/lib/own-mic-recorder';
import { useCopilot, toAgentSlug } from '@/lib/copilot-context';
import { useVacpEntity, useVacpState, useVacpAction } from '@/lib/vacp/VacpProvider';
import {
  checkScheduleXDrug,
  validatePrescriptionItem,
  STANDARD_FREQUENCIES,
} from '@/lib/rx-safety';

function normalizeRxCheck(item) {
  const res = typeof validatePrescriptionItem === 'function' ? validatePrescriptionItem(item) || {} : {};
  const sx = typeof checkScheduleXDrug === 'function' ? checkScheduleXDrug(item?.medicine || item?.drug || '') : false;
  const isScheduleX = Boolean(
    res.isScheduleX || (typeof sx === 'object' ? sx?.isScheduleX || sx?.restricted : sx)
  );
  const errors = Array.isArray(res.errors) ? [...res.errors] : [];
  const warnings = Array.isArray(res.warnings) ? [...res.warnings] : [];
  if (!String(item?.medicine || '').trim() && !errors.some((e) => /name|medicine|blank/i.test(e))) {
    errors.push('Medicine name is required');
  }
  const isValid = res.valid !== undefined
    ? res.valid && errors.length === 0
    : res.isValid !== undefined
    ? res.isValid && errors.length === 0
    : errors.length === 0;
  return { isValid, isScheduleX, errors, warnings };
}

export default function PatientConsultationPage() {
  const { user, token, authFetch } = useAuth() || {};
  const { registerTool } = useCopilot();

  // Available Physicians
  const [doctors, setDoctors] = useState([]);

  const [selectedDoctor, setSelectedDoctor] = useState(null);

  // Patient Intake Info
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [patientAge, setPatientAge] = useState('');
  const [patientGender, setPatientGender] = useState('');

  // Allergy Profile
  const [allergies, setAllergies] = useState('');
  const [customAllergyInput, setCustomAllergyInput] = useState('');

  // Clinical Scenario Presets
  // No scripted dialogues. The transcript comes from the real recording, or from notes the user types.
  const clinicalScenarios = [
    {
      id: 'general',
      title: 'General consultation',
      summary: '',
      prescriptionCandidate: '',
      dialogue: () => '',
    },
  ];

  const [selectedScenario, setSelectedScenario] = useState(clinicalScenarios[0]);
  const [activeTranscript, setActiveTranscript] = useState('');
  const [isEditingTranscript, setIsEditingTranscript] = useState(false);

  // Room, Call & Jitsi Media States
  const [roomData, setRoomData] = useState(null);
  const [isCreatingRoom, setIsCreatingRoom] = useState(false);
  const [callActive, setCallActive] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [callSignalStatus, setCallSignalStatus] = useState(null); // 'ringing' | 'accepted' | 'rejected' | null
  const [callSignalMessage, setCallSignalMessage] = useState('');
  const [isEmergency, setIsEmergency] = useState(false);
  // Rejoin support (Health-Desk pattern): the room survives a hang-up, a dropped connection or a page reload.
  const [callLeft, setCallLeft] = useState(false);
  const [jitsiSession, setJitsiSession] = useState(0);
  const [resumableCall, setResumableCall] = useState(null);

  // Jitsi, STOMP & Web Audio Refs
  const jitsiContainerRef = useRef(null);
  const jitsiApiRef = useRef(null);
  const micRef = useRef(null);
  const recordingRef = useRef(false);
  const hasEndedRef = useRef(false);
  const stompClientRef = useRef(null);

  // Scribe & Output States
  const [scribeProcessing, setScribeProcessing] = useState(false);
  const [scribeError, setScribeError] = useState('');
  const [audioSentToDoctor, setAudioSentToDoctor] = useState(false);
  const [consultationResult, setConsultationResult] = useState(null);
  const [savedConsultationId, setSavedConsultationId] = useState(null);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [medFormError, setMedFormError] = useState(null);

  // Prescription edit states in results
  const [newMedName, setNewMedName] = useState('');
  const [newMedDose, setNewMedDose] = useState('');
  const [newMedFreq, setNewMedFreq] = useState('TDS (Three times daily)');
  const [newMedDuration, setNewMedDuration] = useState('3 days');
  const [newMedInstructions, setNewMedInstructions] = useState('After meals');
  const [showAddMedForm, setShowAddMedForm] = useState(false);

  const freqOptions = useMemo(
    () =>
      (STANDARD_FREQUENCIES || ['OD', 'BD', 'TDS', 'QID', 'SOS', 'HS', 'STAT']).map((f) =>
        typeof f === 'string' ? { value: f, label: f } : { value: f.value || f.code || f.label, label: f.label || f.value }
      ),
    []
  );

  // Sync logged-in patient profile if present
  // Sync logged-in patient profile & saved EHR allergies if present
  useEffect(() => {
    if (String(user?.role || '').toLowerCase() === 'patient') {
      if (user.name) setPatientName(user.name);
      if (user.phone) {
        setPatientPhone(user.phone);
        const doFetch = authFetch || fetch;
        doFetch(`${BACKEND_BASE_URL}/api/consultation/records/${encodeURIComponent(user.phone)}`)
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            const p = data?.patient;
            if (!p) return;
            if (p.name) setPatientName(p.name);
            if (p.age) setPatientAge(String(p.age));
            if (p.gender) setPatientGender(p.gender);
            if (p.allergies !== undefined) {
              setAllergies(/^(none|none recorded|no known allergies|nkda|n\/a|nil|-)$/i.test(String(p.allergies).trim()) ? '' : String(p.allergies));
            }
          })
          .catch(() => {});
      }
    }
  }, [user, authFetch]);

  // Sync emergency triage state across chat/session so consult.create_room disables dynamically
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncEmergency = () => {
      try {
        setIsEmergency(window.sessionStorage.getItem('telehealth_emergency_active') === '1');
      } catch {
        setIsEmergency(false);
      }
    };
    syncEmergency();
    window.addEventListener('telehealth:emergency-changed', syncEmergency);
    return () => window.removeEventListener('telehealth:emergency-changed', syncEmergency);
  }, []);

  const clearEmergencyFlag = () => {
    setIsEmergency(false);
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem('telehealth_emergency_active');
        window.dispatchEvent(new CustomEvent('telehealth:emergency-changed', { detail: { isEmergency: false } }));
      } catch {}
    }
  };

  useVacpEntity({
    id: 'consult.portal',
    kind: 'portal',
    title: 'Telehealth Consultation Studio',
    description: 'Select an attending physician, verify allergies, and launch WebRTC consultation.',
    edges: [
      { to: 'consult.select.doctor', relation: 'contains' },
      { to: 'consult.select.scenario', relation: 'contains' },
      { to: 'consult.btn.create-room', relation: 'contains' },
    ],
  });

  useVacpEntity({
    id: 'consult.select.doctor',
    kind: 'control',
    title: 'Attending Physician Selector',
    description: 'Select an available physician for teleconsultation.',
    domAgentId: 'consult.doctor.select',
  });

  useVacpEntity({
    id: 'consult.select.scenario',
    kind: 'control',
    title: 'Clinical Presentation Scenario',
    description: 'Select clinical presentation dialogue preset.',
    domAgentId: 'consult.scenario.select',
  });

  useVacpEntity({
    id: 'consult.btn.create-room',
    kind: 'control',
    title: 'Launch Live Jitsi Consultation',
    description: 'Create WebRTC room and ring the selected physician via STOMP.',
    domAgentId: 'consult.btn.start-call',
  });

  useVacpState(
    'selectedDoctorSlug',
    selectedDoctor ? toAgentSlug(selectedDoctor?.email || selectedDoctor?.name) : '',
    {
      bucket: 'selections',
      onRollback: (prevSlug) => {
        const match = doctors.find(
          (d) => toAgentSlug(d.email || d.name) === String(prevSlug || '')
        );
        if (match) setSelectedDoctor(match);
      },
    }
  );
  useVacpState('selectedScenarioId', selectedScenario?.id || '', {
    bucket: 'params',
    onRollback: (prevId) => {
      const match = clinicalScenarios.find((s) => s.id === prevId);
      if (match) handleScenarioChange(match);
    },
  });
  useVacpState('isEmergency', isEmergency, { bucket: 'summaryMetrics' });
  useVacpState('callActive', callActive, { bucket: 'summaryMetrics' });

  useVacpAction({
    id: 'consult.list_available_doctors',
    targetRef: 'consult.select.doctor',
    title: 'List Available Doctors',
    description: 'Return available attending physicians and their specialties without exposing raw emails.',
    risk: 'read',
    parametersSchema: { type: 'object', properties: {} },
    handler: async () => ({
      doctors: doctors.map((d) => ({
        slug: toAgentSlug(d.email || d.name),
        name: d.name,
        specialty: d.specialty,
        clinicName: d.clinicName,
        isAvailable: Boolean(d.isAvailable),
      })),
    }),
  });

  useVacpAction({
    id: 'consult.select_doctor',
    targetRef: 'consult.select.doctor',
    title: 'Select Attending Physician',
    description: 'Select an attending physician by sanitized slug.',
    risk: 'read',
    domAgentId: 'consult.doctor.select',
    parametersSchema: {
      type: 'object',
      properties: { doctorSlug: { type: 'string' } },
      required: ['doctorSlug'],
    },
    handler: async ({ doctorSlug }) => {
      const targetSlug = toAgentSlug(doctorSlug);
      const match = doctors.find(
        (d) => toAgentSlug(d.email || d.name) === targetSlug || toAgentSlug(d.name).includes(targetSlug)
      );
      if (!match) return { selected: false, error: 'Doctor not found' };
      setSelectedDoctor(match);
      return { selected: true, doctorSlug: toAgentSlug(match.email || match.name), name: match.name };
    },
  });

  useVacpAction({
    id: 'consult.create_room',
    targetRef: 'consult.btn.create-room',
    title: 'Create Teleconsultation Room',
    description: 'Launch live Jitsi consultation room (disabled automatically if emergency triage is active).',
    risk: 'write',
    domAgentId: 'consult.btn.start-call',
    enabled: !isEmergency && !callActive && !isCreatingRoom,
    disabledReason: isEmergency
      ? 'Emergency triage active (isEmergency === true). Call 108 / 112 immediately instead of standard teleconsultation booking.'
      : callActive
      ? 'Consultation room is already active'
      : isCreatingRoom
      ? 'Room initialization already in progress'
      : null,
    parametersSchema: { type: 'object', properties: {} },
    handler: async () => {
      await startCall();
      return { started: true, doctorSlug: toAgentSlug(selectedDoctor?.email || selectedDoctor?.name) };
    },
  });

  // Live STOMP Signaling Client for Patient Call Invites & Doctor Response
  useEffect(() => {
    const authToken = token || (typeof window !== 'undefined' ? localStorage.getItem('token') : null) || 'demo-patient-token';
    const client = new Client({
      brokerURL: WEBSOCKET_URL,
      connectHeaders: {
        token: authToken,
        patientPhone,
      },
      reconnectDelay: 5000,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,
      onConnect: () => {
        client.subscribe('/user/queue/consultation/call-response', (msg) => {
          try {
            const payload = JSON.parse(msg.body || '{}');
            const status = String(payload.status || '').toLowerCase();
            if (status === 'accepted') {
              setCallSignalStatus('accepted');
              setCallSignalMessage(`${payload.doctorName || selectedDoctor?.name || 'Physician'} accepted and is joining your call.`);
            } else if (status === 'rejected' || status === 'declined') {
              setCallSignalStatus('rejected');
              setCallSignalMessage(payload.reason || 'The doctor is not available right now. Please try another doctor.');
            } else if (status === 'ringing') {
              setCallSignalStatus('ringing');
              setCallSignalMessage(`Calling ${selectedDoctor?.name || 'the doctor'}...`);
            }
          } catch (_err) {}
        });

        client.subscribe('/topic/doctors/availability', (msg) => {
          try {
            const payload = JSON.parse(msg.body || '{}');
            const email = String(payload.email || '').toLowerCase().trim();
            if (!email) return;
            const nextAvailable = Boolean(payload.available);
            setDoctors((prev) =>
              prev.map((d) =>
                String(d.email || '').toLowerCase().trim() === email
                  ? { ...d, isAvailable: nextAvailable }
                  : d
              )
            );
            setSelectedDoctor((prev) =>
              prev && String(prev.email || '').toLowerCase().trim() === email
                ? { ...prev, isAvailable: nextAvailable }
                : prev
            );
          } catch (_err) {}
        });
      },
    });

    client.activate();
    stompClientRef.current = client;

    return () => {
      client.deactivate();
      stompClientRef.current = null;
    };
  }, [patientPhone, token, selectedDoctor?.name]);

  // Fetch doctors from backend
  useEffect(() => {
    fetch(`${BACKEND_BASE_URL}/api/consultation/doctors`)
      .then((res) => res.json())
      .then((data) => {
        if (data.doctors && data.doctors.length > 0) {
          setDoctors(data.doctors);
          setSelectedDoctor(data.doctors.find((d) => d.isAvailable) || data.doctors[0]);
        }
      })
      .catch(() => {});
  }, []);

  // Keep availability fresh without relying on the live socket: re-check every 5s and when the tab regains focus.
  // Only the Available/Busy flag is merged, so the doctor the patient picked stays selected.
  useEffect(() => {
    let stopped = false;
    const refresh = async () => {
      try {
        const res = await fetch(`${BACKEND_BASE_URL}/api/consultation/doctors`, { cache: 'no-store' });
        const data = await res.json();
        if (stopped || !Array.isArray(data?.doctors)) return;
        const flags = new Map(data.doctors.map((d) => [String(d.email || '').toLowerCase().trim(), Boolean(d.isAvailable)]));
        const merge = (d) => {
          const key = String(d?.email || '').toLowerCase().trim();
          return flags.has(key) && flags.get(key) !== Boolean(d.isAvailable) ? { ...d, isAvailable: flags.get(key) } : d;
        };
        setDoctors((prev) => {
          const next = prev.map(merge);
          return next.some((d, i) => d !== prev[i]) ? next : prev;
        });
        setSelectedDoctor((prev) => (prev ? merge(prev) : prev));
      } catch (_e) {}
    };
    const timer = setInterval(refresh, 5000);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);

  // Sync transcript when patient name or scenario changes
  const handleScenarioChange = (sc) => {
    setSelectedScenario(sc);
    setActiveTranscript(sc.dialogue(patientName));
  };

  useEffect(() => {
    return registerTool({
      name: 'ui_select_consultation_doctor',
      description: 'Select an attending physician and/or clinical presentation scenario on the Consultation Studio.',
      risk: 'read',
      targetAgentId: 'consult.doctor.select',
      parametersSchema: {
        type: 'object',
        properties: {
          doctorSlug: { type: 'string' },
          scenarioId: { type: 'string' },
        },
      },
      handler: async ({ doctorSlug, scenarioId } = {}) => {
        let matchedDoctor = null;
        if (doctorSlug) {
          const targetSlug = toAgentSlug(doctorSlug);
          matchedDoctor = doctors.find(
            (d) => toAgentSlug(d.email || d.name) === targetSlug || toAgentSlug(d.name).includes(targetSlug)
          );
          if (matchedDoctor) setSelectedDoctor(matchedDoctor);
        }
        let matchedScenario = null;
        if (scenarioId) {
          matchedScenario = clinicalScenarios.find((s) => s.id === scenarioId);
          if (matchedScenario) {
            setSelectedScenario(matchedScenario);
            setActiveTranscript(matchedScenario.dialogue(patientName));
          }
        }
        return {
          selectedDoctor: matchedDoctor?.name || selectedDoctor?.name,
          selectedScenario: matchedScenario?.id || selectedScenario?.id,
        };
      },
    });
  }, [registerTool, doctors, patientName, selectedDoctor?.name, selectedScenario?.id]);

  const handleNameChange = (newName) => {
    setPatientName(newName);
    if (!isEditingTranscript) {
      setActiveTranscript(selectedScenario.dialogue(newName));
    }
  };

  // Timer for active call
  useEffect(() => {
    let timer;
    if (callActive) {
      timer = setInterval(() => {
        setCallDuration((prev) => prev + 1);
      }, 1000);
    } else {
      setCallDuration(0);
    }
    return () => clearInterval(timer);
  }, [callActive]);

  // Records only this patient's own microphone. The doctor's side records theirs and the server merges both.
  const startRecording = async () => {
    if (recordingRef.current) return;
    try {
      micRef.current = await startOwnMicRecording();
      recordingRef.current = true;
    } catch (err) {
      console.warn('[Consultation] Recording initialization failed:', err.message);
      recordingRef.current = false;
      setScribeError(`Could not start your microphone. ${err.message || ''}`.trim());
    }
  };

  // Resolves to this patient's recording, or null when nothing was captured.
  const stopRecording = async () => {
    if (!micRef.current || !recordingRef.current) return null;
    recordingRef.current = false;
    const mic = micRef.current;
    micRef.current = null;
    return mic.stop();
  };

  // Mount Live Jitsi Meet External API (Health-Desk Pattern)
  useEffect(() => {
    if (!callActive || !roomData?.roomId) return;

    let retryTimer = null;
    let isDisposed = false;

    const initJitsi = () => {
      if (isDisposed) return;

      if (window.JitsiMeetExternalAPI && jitsiContainerRef.current) {
        jitsiContainerRef.current.innerHTML = '';
        const cleanRoom = roomData.roomId.replace(/[^a-zA-Z0-9]/g, '');

        try {
          const api = new window.JitsiMeetExternalAPI(JITSI_DOMAIN, {
            roomName: cleanRoom,
            width: '100%',
            height: '100%',
            parentNode: jitsiContainerRef.current,
            userInfo: { displayName: patientName || 'Patient' },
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
                'fullscreen',
                'hangup',
                'settings',
                'tileview',
              ],
              SHOW_CONFERENCE_NAME: false,
              SHOW_JITSI_WATERMARK: false,
              SHOW_WATERMARK_FOR_GUESTS: false,
              SHOW_POWERED_BY: false,
              SHOW_PROMOTIONAL_CLOSE_PAGE: false,
              BRAND_WATERMARK_LINK: '',
              DEFAULT_LOGO_URL: '',
              APP_NAME: 'Smart Telehealth Platform',
              HIDE_INVITE_MORE_HEADER: true,
              FILMSTRIP_ONLY: false,
              DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
              SHOW_CHROME_EXTENSION_BANNER: false,
              RECENT_LIST_ENABLED: false,
            },
          });

          jitsiApiRef.current = api;

          api.addEventListeners({
            // Leaving the room (hang-up, dropped connection, kicked) pauses the visit instead of ending it,
            // so the patient can rejoin the same room. Only "Complete Consultation" ends it.
            videoConferenceLeft: () => {
              if (!hasEndedRef.current) setCallLeft(true);
            },
            readyToClose: () => {
              if (!hasEndedRef.current) setCallLeft(true);
            },
            videoConferenceJoined: () => setCallLeft(false),
          });

          jitsiContainerRef.current.api = api;

          // Start ambient recording
          startRecording();
        } catch (jitsiErr) {
          console.error('[Consultation] Jitsi instantiation failed:', jitsiErr);
        }
      } else {
        retryTimer = setTimeout(initJitsi, 200);
      }
    };

    initJitsi();

    return () => {
      isDisposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      // The recording is not stopped here: a rejoin remounts Jitsi and must keep the same recording.
      if (jitsiContainerRef.current?.api) {
        try {
          jitsiContainerRef.current.api.dispose();
        } catch (_e) {}
      }
    };
  }, [callActive, roomData, jitsiSession]);

  // Stop the microphone only when the page itself goes away.
  useEffect(() => () => {
    if (recordingRef.current) stopRecording();
  }, []);

  const ACTIVE_CALL_KEY = 'telehealth_active_call';
  const rememberCall = (room, doctor) => {
    try {
      localStorage.setItem(ACTIVE_CALL_KEY, JSON.stringify({
        roomId: room.roomId,
        roomUrl: room.roomUrl,
        doctorEmail: doctor?.email || '',
        doctorName: doctor?.name || '',
        patientPhone,
        savedAt: Date.now(),
      }));
    } catch (_e) {}
  };
  const forgetCall = () => {
    try { localStorage.removeItem(ACTIVE_CALL_KEY); } catch (_e) {}
    setResumableCall(null);
  };

  // On load, offer to rejoin a call that was not finished (kept for 3 hours).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(ACTIVE_CALL_KEY) || 'null');
      if (saved?.roomId && Date.now() - Number(saved.savedAt || 0) < 3 * 3600 * 1000) setResumableCall(saved);
      else if (saved) localStorage.removeItem(ACTIVE_CALL_KEY);
    } catch (_e) {}
  }, []);

  const rejoinCall = (saved = resumableCall) => {
    if (!saved?.roomId) return;
    const doc = doctors.find((d) => String(d.email || '').toLowerCase() === String(saved.doctorEmail || '').toLowerCase());
    if (doc) setSelectedDoctor(doc);
    hasEndedRef.current = false;
    setRoomData({ roomId: saved.roomId, roomUrl: saved.roomUrl });
    setCallLeft(false);
    setScribeError('');
    setConsultationResult(null);
    setCallActive(true);
    setJitsiSession((n) => n + 1);
    setResumableCall(null);
  };

  const startCall = async () => {
    if (selectedDoctor && !selectedDoctor.isAvailable) {
      setCallSignalStatus('rejected');
      setCallSignalMessage(`${selectedDoctor.name || 'This doctor'} is not available right now. Please choose a doctor marked Available.`);
      return;
    }
    hasEndedRef.current = false;
    setAudioSentToDoctor(false);
    setScribeError('');
    setIsCreatingRoom(true);
    setCallSignalStatus('ringing');
    setCallSignalMessage(`Calling ${selectedDoctor?.name || 'the doctor'}...`);

    const fallbackRoomId = `TeleHealth${Date.now().toString(36)}`;
    let createdRoom = {
      roomId: fallbackRoomId,
      roomUrl: `https://${JITSI_DOMAIN}/${fallbackRoomId}`,
    };

    try {
      const doFetch = authFetch || fetch;
      const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/room/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientPhone,
          doctorEmail: selectedDoctor?.email,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.room?.roomId) {
          createdRoom = data.room;
        }
      }
    } catch (_e) {
      // Keep fallback room
    } finally {
      setRoomData(createdRoom);
      rememberCall(createdRoom, selectedDoctor);

      if (stompClientRef.current?.connected) {
        stompClientRef.current.publish({
          destination: '/app/consultation/create',
          body: JSON.stringify({
            doctorEmail: selectedDoctor?.email,
            meetingUuid: createdRoom.roomId,
            roomId: createdRoom.roomId,
            roomUrl: createdRoom.roomUrl,
            patientName,
            patientPhone,
            allergies,
            scenario: selectedScenario?.id || selectedScenario?.title,
          }),
        });
      }

      setIsCreatingRoom(false);
      setCallActive(true);
      setConsultationResult(null);
      setSavedConsultationId(null);
    }
  };

  const endCallAndScribe = async () => {
    if (hasEndedRef.current) return;
    hasEndedRef.current = true;
    forgetCall();
    setCallLeft(false);
    setCallActive(false);
    setScribeProcessing(true);

    const recording = await stopRecording();
    await sendAudioForScribing(recording);
  };

  const sendAudioForScribing = async (recording) => {
    try {
      let data = null;
      let audioError = '';
      setScribeError('');
      const doFetch = authFetch || fetch;

      if (recording) {
        try {
          if (!roomData?.roomId) throw new Error('This call has no room id, so the doctor cannot match your audio.');
          await uploadOwnTrack({
            doFetch,
            meetingUuid: roomData.roomId,
            role: 'patient',
            recording,
            patientPhone,
            doctorEmail: selectedDoctor?.email,
          });
          setAudioSentToDoctor(true);
          setConsultationResult(null);
          return;
        } catch (uploadErr) {
          audioError = uploadErr.message || 'Your audio could not be sent.';
        }
      }

      if ((!data || !data.success) && activeTranscript.trim()) {
        // No usable recording: scribe the notes the user typed
        const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/scribe/simulate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            patientPhone,
            patientAllergies: allergies,
            doctorEmail: selectedDoctor?.email,
            transcript: activeTranscript,
          }),
        });
        if (res.ok) {
          data = await res.json();
        }
      }

      if (!data || !data.success) {
        throw new Error(audioError || 'No recording was captured, so no note was produced. Check the microphone and try again.');
      }

      if (data?.consultationId) {
        setSavedConsultationId(data.consultationId);
      } else {
        // Persist to Electronic Health Record
        const saveRes = await doFetch(`${BACKEND_BASE_URL}/api/consultation/save-note`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            patientPhone,
            doctorEmail: selectedDoctor?.email,
            meetingUuid: roomData?.roomId || `meet-${Date.now()}`,
            clinicalData: data.clinicalData,
            triage: data.triage,
            transcript: data.transcript || activeTranscript,
          }),
        });
        if (saveRes.ok) {
          const saveData = await saveRes.json();
          if (saveData.consultationId) {
            setSavedConsultationId(saveData.consultationId);
          }
        }
      }

      setConsultationResult(data);
    } catch (err) {
      // Nothing is made up when scribing fails; the user sees why and can retry.
      setConsultationResult(null);
      setScribeError(err.message || 'The consultation note could not be created.');
    } finally {
      setScribeProcessing(false);
    }
  };

  // Re-check allergy conflicts with backend safety engine
  const recheckAllergies = async (updatedRx) => {
    try {
      const doFetch = authFetch || fetch;
      const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/check-allergy-conflict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientAllergies: allergies,
          prescribedMedicines: updatedRx,
        }),
      });
      if (!res.ok) return;
      const analysis = await res.json();
      setConsultationResult((prev) =>
        prev
          ? {
              ...prev,
              allergyAnalysis: {
                hasConflict: Boolean(analysis.hasConflict),
                criticalCount: analysis.criticalCount || 0,
                conflicts: Array.isArray(analysis.conflicts) ? analysis.conflicts : [],
              },
            }
          : prev
      );
    } catch (_e) {}
  };

  // Safe substitution action
  const handleApplySubstitute = async (drugToReplace, substituteDrug) => {
    if (!consultationResult?.clinicalData?.prescription) return;

    const updatedRx = consultationResult.clinicalData.prescription.map((rx) => {
      if (rx.medicine.toLowerCase().includes(drugToReplace.toLowerCase())) {
        return {
          ...rx,
          medicine: substituteDrug,
          // The substitute needs its own dose from the doctor; nothing is carried over or guessed.
          dosage: '',
          frequency: '',
          duration: '',
          instructions: '',
        };
      }
      return rx;
    });

    const updatedConflicts = consultationResult.allergyAnalysis?.conflicts?.filter(
      (c) => !c.drug.toLowerCase().includes(drugToReplace.toLowerCase())
    ) || [];

    setConsultationResult({
      ...consultationResult,
      clinicalData: {
        ...consultationResult.clinicalData,
        prescription: updatedRx,
      },
      allergyAnalysis: {
        hasConflict: updatedConflicts.length > 0,
        criticalCount: updatedConflicts.length,
        conflicts: updatedConflicts,
      },
    });
    await recheckAllergies(updatedRx);
  };

  // Remove medication + re-run allergy check
  const handleRemoveMedication = async (index) => {
    const updated = [...consultationResult.clinicalData.prescription];
    updated.splice(index, 1);
    setConsultationResult({
      ...consultationResult,
      clinicalData: { ...consultationResult.clinicalData, prescription: updated },
    });
    await recheckAllergies(updated);
  };

  // Add medication + validate Schedule X / dosage + re-run allergy check
  const handleAddMedication = async () => {
    setMedFormError(null);
    const item = {
      medicine: newMedName.trim(),
      dosage: newMedDose.trim(),
      frequency: newMedFreq,
      duration: newMedDuration.trim(),
      instructions: newMedInstructions.trim(),
    };
    const check = normalizeRxCheck(item);
    if (!check.isValid) {
      setMedFormError(check.errors.join('. '));
      return;
    }
    if (check.isScheduleX) {
      setMedFormError(`Schedule X controlled drug ("${item.medicine}") is restricted in teleconsultations per Telemedicine Practice Guidelines.`);
      return;
    }

    const updated = [...(consultationResult.clinicalData.prescription || []), item];
    setConsultationResult({
      ...consultationResult,
      clinicalData: { ...consultationResult.clinicalData, prescription: updated },
    });
    setNewMedName('');
    setNewMedDose('');
    setNewMedDuration('3 days');
    setShowAddMedForm(false);
    await recheckAllergies(updated);
    if (check.warnings.length > 0) {
      setMedFormError(check.warnings.join('. '));
    }
  };

  // Download PDF (updates existing consultation in-place via consultationId when present)
  const handleDownloadPdf = async () => {
    setPdfGenerating(true);
    try {
      const doFetch = authFetch || fetch;
      const saveRes = await doFetch(`${BACKEND_BASE_URL}/api/consultation/save-note`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          consultationId: savedConsultationId || undefined,
          meetingUuid: roomData?.roomId || undefined,
          patientPhone,
          doctorEmail: selectedDoctor?.email,
          clinicalData: consultationResult.clinicalData,
          triage: consultationResult.triage,
          transcript: activeTranscript,
        }),
      });
      if (!saveRes.ok) {
        throw new Error(`HTTP ${saveRes.status}`);
      }
      const data = await saveRes.json();
      const cid = data.consultationId || savedConsultationId;
      if (cid) {
        setSavedConsultationId(cid);
        window.open(`${BACKEND_BASE_URL}/api/consultation/prescription/pdf/${cid}`, '_blank');
      }
    } catch (_e) {
      alert('Your prescription could not be prepared. Please try again in a moment.');
    } finally {
      setPdfGenerating(false);
    }
  };

  // Multi-select allergy pill toggler & custom allergy adder
  const activeAllergyTokens = useMemo(
    () =>
      String(allergies || '')
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter((s) => s && s.toLowerCase() !== 'none'),
    [allergies]
  );

  const toggleAllergyPill = (val) => {
    if (val === 'None') {
      setAllergies('None');
      return;
    }
    const exists = activeAllergyTokens.some((t) => t.toLowerCase() === val.toLowerCase());
    const next = exists
      ? activeAllergyTokens.filter((t) => t.toLowerCase() !== val.toLowerCase())
      : [...activeAllergyTokens, val];
    setAllergies(next.length > 0 ? next.join(', ') : 'None');
  };

  const handleAddCustomAllergy = () => {
    const trimmed = customAllergyInput.trim();
    if (!trimmed) return;
    if (!activeAllergyTokens.some((t) => t.toLowerCase() === trimmed.toLowerCase())) {
      setAllergies([...activeAllergyTokens, trimmed].join(', '));
    }
    setCustomAllergyInput('');
  };

  const formatTimer = (seconds) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans">
      <Script src={JITSI_EXTERNAL_API_URL} strategy="afterInteractive" />
      <Header />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {/* Clean Page Header without banned kickers */}
        <div className="flex flex-col md:flex-row md:items-end justify-between pb-6 border-b border-slate-200 gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">
              Talk to a doctor
            </h1>
            <p className="mt-3 max-w-2xl rounded-2xl border border-blue-300 bg-blue-50 px-5 py-4 text-lg text-blue-900 leading-relaxed">
              <strong>What to do here:</strong> Follow the 3 steps below, from top to bottom. When you are ready, press the big blue button to start your video call.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/patient/records"
              className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 text-lg font-semibold text-slate-900 flex items-center gap-2 border border-slate-300 transition"
            >
              <FileText className="w-5 h-5 text-blue-700" />
              My records
            </Link>
            <Link
              href="/patient/pharmacies"
              className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 text-lg font-semibold text-slate-900 flex items-center gap-2 border border-slate-300 transition"
            >
              <MapPin className="w-5 h-5 text-blue-700" />
              Nearby pharmacies
            </Link>
          </div>
        </div>

        {/* Rejoin an unfinished call after a reload or a dropped connection */}
        {!callActive && resumableCall && (
          <div role="status" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 px-5 py-4">
            <p className="text-lg text-slate-900">
              Your call with {resumableCall.doctorName || 'your doctor'} is still open.
            </p>
            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={() => rejoinCall()} data-agent-id="consult.btn.rejoin-saved" className="min-h-12 px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-lg font-semibold">
                Rejoin call
              </button>
              <button type="button" onClick={forgetCall} className="min-h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-900 text-lg font-semibold">
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* STAGE 1: Intake & Setup */}
        {!callActive && !scribeProcessing && !consultationResult && (
          <div className="mt-8 max-w-4xl mx-auto space-y-8">
            {/* Left 8 Cols: Doctors, Patient Intake & Dynamic Scenarios */}
            <div className="space-y-8">
              {/* Doctor Selector */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-3">
                    <Stethoscope className="w-7 h-7 text-blue-700" />
                    1. Choose a doctor
                  </h2>
                  <span className="text-lg text-slate-700">Tap a doctor who is &quot;Available&quot;</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {doctors.map((doc) => {
                    const docSlug = toAgentSlug(doc.email || doc.name);
                    return (
                    <button
                      key={doc.email}
                      type="button"
                      onClick={() => setSelectedDoctor(doc)}
                      data-agent-id="consult.doctor.select"
                      data-agent-entity-id={docSlug}
                      data-agent-action="select-doctor"
                      data-agent-risk="read"
                      data-agent-label={`Select ${doc.name}`}
                      className={`text-left p-5 rounded-2xl border-2 transition ${
                        selectedDoctor?.email === doc.email
                          ? 'border-blue-600 bg-blue-50 text-slate-900'
                          : 'border-slate-300 bg-white text-slate-700 hover:border-slate-500'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-bold text-xl text-slate-900">{doc.name}</span>
                        <span
                          className={`text-base font-semibold px-3 py-1 rounded-full border ${
                            doc.isAvailable
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                              : 'bg-slate-100 text-slate-700 border-slate-300'
                          }`}
                        >
                          {doc.isAvailable ? 'Available' : 'Busy'}
                        </span>
                      </div>
                      <div className="text-lg text-blue-800 font-semibold">{doc.specialty}</div>
                      <div className="text-lg text-slate-700 mt-1">{doc.clinicName}</div>
                    </button>
                    );
                  })}
                </div>
              </div>

              {/* Patient Identity & Allergy Profile Card */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-3 mb-5">
                  <User className="w-7 h-7 text-emerald-700" />
                  2. Check your details and allergies
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 text-lg">
                  <div className="sm:col-span-2">
                    <label htmlFor="consult-name" className="block text-lg text-slate-900 font-semibold mb-2">Your full name</label>
                    <input
                      id="consult-name"
                      type="text"
                      value={patientName}
                      onChange={(e) => handleNameChange(e.target.value)}
                      className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-4 py-2.5 text-slate-900 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-600 text-lg"
                      placeholder="For example: Ramesh Kumar"
                    />
                  </div>

                  <div>
                    <label htmlFor="consult-phone" className="block text-lg text-slate-900 font-semibold mb-2">Your phone number</label>
                    <input
                      id="consult-phone"
                      type="text"
                      value={patientPhone}
                      onChange={(e) => setPatientPhone(e.target.value)}
                      className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-4 py-2.5 text-slate-900 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-600 text-lg font-mono"
                      placeholder="10-digit mobile number"
                    />
                  </div>

                  <div>
                    <span className="block text-lg text-slate-900 font-semibold mb-2">Your age and gender</span>
                    <div className="flex gap-3">
                      <input
                        aria-label="Your age"
                        placeholder="Age"
                        type="text"
                        value={patientAge}
                        onChange={(e) => setPatientAge(e.target.value)}
                        className="w-24 min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-slate-900 text-center text-lg"
                      />
                      <select
                        aria-label="Your gender"
                        value={patientGender}
                        onChange={(e) => setPatientGender(e.target.value)}
                        className="flex-1 min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-slate-900 text-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Interactive Allergy Safety Profile */}
                <div className="mt-5 pt-4 border-t border-slate-200">
                  <p className="block text-xl font-bold text-slate-900 mb-1">
                    Allergy check
                  </p>
                  <p className="text-lg text-slate-700 mb-3">Tap every medicine you are allergic to. If none, tap &quot;No allergies&quot;.</p>
                  <div className="flex flex-wrap gap-3 mb-4">
                    {[
                      { label: 'Penicillin (Amoxicillin)', value: 'Penicillin' },
                      { label: 'Sulfa antibiotics', value: 'Sulfa' },
                      { label: 'Pain killers (Ibuprofen, Aspirin)', value: 'NSAIDs' },
                      { label: 'No allergies', value: 'None' },
                    ].map((item) => {
                      const isSelected =
                        item.value === 'None'
                          ? activeAllergyTokens.length === 0
                          : activeAllergyTokens.some((t) => t.toLowerCase() === item.value.toLowerCase());
                      return (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => toggleAllergyPill(item.value)}
                          data-agent-id="consult.allergy.toggle"
                          data-agent-entity-id={toAgentSlug(item.value)}
                          data-agent-action="toggle-allergy"
                          data-agent-risk="write"
                          data-agent-label={`Toggle allergy ${item.value}`}
                          className={`min-h-12 text-lg px-5 py-2 rounded-xl border-2 transition ${
                            isSelected
                              ? 'bg-amber-50 border-amber-600 text-amber-900 font-semibold'
                              : 'bg-white border-slate-300 text-slate-800 hover:text-slate-900'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>

                  <label htmlFor="consult-allergy-input" className="block text-lg text-slate-900 font-semibold mb-2">Another allergy (optional)</label>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                    <input
                      id="consult-allergy-input"
                      type="text"
                      value={customAllergyInput}
                      onChange={(e) => setCustomAllergyInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddCustomAllergy();
                        }
                      }}
                      data-agent-id="consult.allergy.input"
                      data-agent-action="input-allergy"
                      data-agent-risk="read"
                      data-agent-label="Custom Drug Allergy Input"
                      placeholder="For example: Codeine"
                      className="flex-1 min-h-12 bg-white border border-slate-300 rounded-xl px-4 py-2 text-slate-900 text-lg placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomAllergy}
                      data-agent-id="consult.allergy.add"
                      data-agent-action="add-allergy"
                      data-agent-risk="write"
                      data-agent-label="Add Custom Allergy"
                      className="min-h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 text-lg font-semibold text-slate-900 border border-slate-300 transition"
                    >
                      Add to list
                    </button>
                  </div>
                  <div className="mt-3 text-lg text-slate-700">
                    Your allergies: <span className="text-amber-900 font-semibold">{allergies || 'None'}</span>
                  </div>
                </div>
              </div>

              {/* Dynamic Clinical Scenario & Chief Complaint Presets */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <div className="hidden" aria-hidden="true">
                  <h2>
                    <Activity className="w-4 h-4" />
                    Visit type
                  </h2>
                </div>

                <div className="hidden">
                  {clinicalScenarios.map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => handleScenarioChange(sc)}
                      data-agent-id="consult.scenario.select"
                      data-agent-entity-id={toAgentSlug(sc.id)}
                      data-agent-action="select-scenario"
                      data-agent-risk="read"
                      data-agent-label={sc.title}
                      className={`text-left p-3.5 rounded-xl border transition ${
                        selectedScenario.id === sc.id
                          ? 'border-purple-300 bg-purple-50 text-slate-900'
                          : 'border-slate-200 bg-white/90 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div className="font-semibold text-base text-slate-900 mb-1">{sc.title}</div>
                      <div className="text-base text-slate-700 leading-relaxed mb-1.5">{sc.summary}</div>
                      <div className="text-base text-purple-700 font-mono">Candidate Rx: {sc.prescriptionCandidate}</div>
                    </button>
                  ))}
                </div>

                {/* Consultation Dialogue Live Preview / Scratchpad */}
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <label htmlFor="consult-notes" className="text-xl font-bold text-slate-900 flex items-center gap-2">
                      <Edit3 className="w-6 h-6 text-slate-700" />
                      Notes for the doctor (optional)
                    </label>
                  </div>
                  <p className="text-lg text-slate-700 mb-2">Write anything you want the doctor to know, such as how you feel or when it started.</p>

                  <textarea
                    id="consult-notes"
                    rows={5}
                    value={activeTranscript}
                    onChange={(e) => {
                      setActiveTranscript(e.target.value);
                      setIsEditingTranscript(true);
                    }}
                    className="w-full min-h-32 bg-white border border-slate-300 rounded-xl p-4 text-lg text-slate-900 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* Right 4 Cols: Launch Studio Summary */}
            <div className="space-y-8">
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-300 flex items-center justify-center text-blue-700 mb-4">
                  <Video className="w-6 h-6" />
                </div>
                <h3 className="text-2xl font-bold text-slate-900">3. Start your video call</h3>
                <p className="text-lg text-slate-700 mt-2 leading-relaxed">
                  You will talk to <strong>{selectedDoctor?.name || 'the doctor you chose'}</strong>{patientName ? <> as <strong>{patientName}</strong></> : null}. Please allow your camera and microphone if your phone or computer asks.
                </p>

                <div className="my-6 space-y-3 text-lg text-slate-700">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                    <span>Doctor connection is ready</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                    <span>Your voice will be recorded for your visit notes</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                    <span>Visit notes will be written for you</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                    <span>Allergy check is on</span>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-lg mb-6">
                  <div className="text-slate-700">Your allergies:</div>
                  <div className="text-amber-900 font-semibold">{allergies || 'Not provided yet'}</div>
                </div>

                {isEmergency && (
                  <div className="mb-4 p-5 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-lg space-y-3">
                    <div className="font-bold text-xl text-rose-900 flex items-center gap-2">
                      <AlertTriangle className="w-6 h-6 text-rose-700 shrink-0" />
                      This may be an emergency
                    </div>
                    <p className="text-lg text-rose-900">
                      Your earlier answers sounded serious. Please call 108 or 112 right now.
                    </p>
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <a
                        href="tel:108"
                        className="min-h-12 inline-flex items-center px-5 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-bold text-lg"
                      >
                        Call 108
                      </a>
                      <button
                        type="button"
                        onClick={clearEmergencyFlag}
                        className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-900 text-lg font-semibold"
                      >
                        I am fine, continue
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={startCall}
                  disabled={isCreatingRoom || isEmergency || !selectedDoctor?.isAvailable}
                  data-agent-id="consult.btn.start-call"
                  data-agent-action="start-call"
                  data-agent-risk="write"
                  data-agent-label="Launch Live Jitsi Consultation"
                  className="w-full min-h-14 py-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-xl transition flex items-center justify-center gap-3 disabled:opacity-60"
                >
                  {isCreatingRoom ? (
                    <>
                      <Loader2 className="w-6 h-6 animate-spin" />
                      Getting your video call ready...
                    </>
                  ) : (
                    <>
                      <Video className="w-6 h-6" />
                      Start video call
                    </>
                  )}
                </button>
                {selectedDoctor && !selectedDoctor.isAvailable && (
                  <p role="status" className="mt-4 text-lg text-amber-900 rounded-xl bg-amber-50 border border-amber-300 p-4">
                    {selectedDoctor.name} is not available right now. Please go back to step 1 and choose a doctor marked &quot;Available&quot;.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STAGE 2: Real Jitsi Meet Video Consultation Room */}
        {callActive && (
          <div className="mt-6 bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col ">
            {/* Room Header Bar */}
            <div className="px-6 py-4 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="w-3 h-3 rounded-full bg-emerald-600 animate-pulse" />
                <div>
                  <div className="text-xl font-bold text-slate-900 flex flex-wrap items-center gap-2">
                    Video call with {selectedDoctor?.name}
                    <span className="text-base px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-300">
                      {roomData?.roomId ? 'Call is live' : 'Connecting...'}
                    </span>
                  </div>
                  <div className="text-lg text-slate-700">
                    {patientName} · Phone: {patientPhone} · Allergies: {allergies || 'None'}
                  </div>
                </div>
              </div>

              {/* Call Actions & Timer */}
              <div className="flex flex-wrap items-center gap-3">
                {callSignalStatus && (
                  <div
                    className={`px-4 py-2 rounded-xl border text-lg font-medium flex items-center gap-2 ${
                      callSignalStatus === 'accepted'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : callSignalStatus === 'rejected'
                        ? 'bg-rose-50 border-rose-300 text-rose-900'
                        : 'bg-amber-50 border-amber-300 text-amber-900'
                    }`}
                  >
                    <Radio className="w-5 h-5 animate-pulse" />
                    <span>{callSignalMessage || `Status: ${callSignalStatus}`}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const clean = (roomData?.roomId || `TeleHealth${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9]/g, '');
                    window.open(
                      `/consultation/live-call?meetingId=${clean}&patientPhone=${patientPhone}&doctorEmail=${selectedDoctor?.email}&role=patient&name=${encodeURIComponent(patientName)}&allergies=${encodeURIComponent(allergies)}`,
                      '_blank'
                    );
                  }}
                  data-agent-id="consult.btn.fullscreen"
                  data-agent-action="open-fullscreen"
                  data-agent-risk="read"
                  data-agent-label="Open Fullscreen Studio"
                  className="min-h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 text-lg font-semibold text-slate-900 border border-slate-300 flex items-center gap-2 transition"
                  title="Open the video call in a bigger window"
                >
                  <ExternalLink className="w-5 h-5 text-blue-700" />
                  <span>Open bigger window</span>
                </button>

                <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-50 border border-slate-200 text-lg font-mono text-emerald-800">
                  <Clock className="w-5 h-5" />
                  <span>{formatTimer(callDuration)}</span>
                </div>
              </div>
            </div>

            {/* Embedded Live Jitsi Container */}
            <div className="relative w-full h-[540px] bg-black">
              <div
                ref={jitsiContainerRef}
                className="w-full h-full bg-black"
                style={{ minHeight: '540px' }}
              />
              {callLeft && (
                <div role="dialog" aria-label="You left the call" className="absolute inset-0 flex items-center justify-center bg-white/90 p-6">
                  <div className="max-w-md text-center">
                    <h3 className="text-2xl font-bold text-slate-900">You are out of the call</h3>
                    <p className="mt-2 text-lg text-slate-700">
                      The room is still open for {selectedDoctor?.name || 'your doctor'}. Rejoin to carry on, or finish the visit to get your notes.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => { setCallLeft(false); setJitsiSession((n) => n + 1); }}
                        data-agent-id="consult.btn.rejoin"
                        className="min-h-12 px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-lg font-semibold"
                      >
                        Rejoin call
                      </button>
                      <button
                        type="button"
                        onClick={endCallAndScribe}
                        className="min-h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-900 text-lg font-semibold"
                      >
                        Finish visit
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Call Controls & Ambient Scribing End Action */}
            <div className="px-6 py-4 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-lg text-slate-700">
                <span className="w-3 h-3 rounded-full bg-emerald-600 animate-pulse" />
                <span className="font-medium">Your voice is being recorded for your visit notes</span>
              </div>

              <button
                type="button"
                onClick={endCallAndScribe}
                data-agent-id="consult.btn.end-call"
                data-agent-action="end-call"
                data-agent-risk="write"
                data-agent-label="Complete Consultation and Process AI Scribe"
                className="min-h-12 px-6 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-bold text-lg flex items-center gap-2 transition"
              >
                <PhoneOff className="w-5 h-5" />
                <span>End call and get my notes</span>
              </button>
            </div>
          </div>
        )}

        {/* STAGE 3: Scribe Processing State */}
        {scribeProcessing && (
          <div className="mt-12 text-center py-16 bg-white border border-slate-200 rounded-2xl p-8 max-w-xl mx-auto">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 border border-blue-300 flex items-center justify-center text-blue-700 mx-auto mb-4 animate-spin">
              <Sparkles className="w-7 h-7" />
            </div>
            <h3 className="text-2xl font-bold text-slate-900">Sending your audio</h3>
            <p className="text-lg text-slate-700 mt-2 max-w-md mx-auto leading-relaxed">
              Your voice goes to the doctor's notes. Please keep this page open for a moment.
            </p>
          </div>
        )}

        {audioSentToDoctor && !scribeProcessing && !consultationResult && (
          <div role="status" className="mt-8 max-w-xl mx-auto p-5 rounded-2xl bg-white border border-emerald-300 text-emerald-900 text-lg leading-relaxed">
            <div className="font-semibold text-slate-900 mb-1">Thank you</div>
            Your audio was sent to the doctor's notes.
          </div>
        )}

        {scribeError && !scribeProcessing && !consultationResult && (
          <div role="alert" className="mt-8 max-w-xl mx-auto p-5 rounded-2xl bg-white border border-rose-300 text-rose-900 text-lg leading-relaxed">
            <div className="font-semibold text-slate-900 mb-1">The note could not be created</div>
            {scribeError}
          </div>
        )}

        {/* STAGE 4: Consultation Completed - AI Clinical Note & Safety Engine */}
        {consultationResult && (
          <div className="mt-8 space-y-6">
            <div className="p-6 bg-white border border-slate-200 rounded-2xl">
              {/* Header Status */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center justify-center text-emerald-700">
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-2xl font-bold text-slate-900">Your visit is saved</h3>
                    <p className="text-lg text-slate-700">
                      {patientName} · Doctor: {selectedDoctor?.name}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-lg text-slate-700">How urgent:</span>
                  <span
                    className={`text-lg font-bold px-3 py-1 rounded-full border ${
                      consultationResult.triage?.severity === 'High' || consultationResult.triage?.severity === 'Critical'
                        ? 'bg-rose-50 text-rose-800 border-rose-300'
                        : consultationResult.triage?.severity === 'Medium'
                        ? 'bg-amber-50 text-amber-800 border-amber-300'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-300'
                    }`}
                  >
                    {consultationResult.triage?.severity || 'Medium'} Urgency
                  </span>
                </div>
              </div>

              {/* Module 3 SAFETY ALERT: Drug-Allergy Conflict Detection */}
              {consultationResult.allergyAnalysis?.hasConflict && (
                <div className="mt-6 p-4 rounded-xl bg-rose-50 border border-rose-300 text-rose-800">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <div className="text-xl font-bold text-rose-900">
                        Allergy warning: please talk to your doctor before taking this medicine
                      </div>
                      {consultationResult.allergyAnalysis.conflicts.map((conflict, cIdx) => (
                        <div key={cIdx} className="mt-2 text-lg text-rose-900 leading-relaxed">
                          <p>
                            <strong>Prescribed Medication &quot;{conflict.drug}&quot;</strong> conflicts with patient&apos;s recorded allergy to <strong>{conflict.allergyMatch}</strong> ({conflict.risk} Risk).
                          </p>
                          <p className="text-lg text-rose-900 mt-1">{conflict.reason}</p>

                          {conflict.recommendedAlternatives && conflict.recommendedAlternatives.length > 0 && (
                            <div className="mt-3 flex flex-wrap items-center gap-3">
                              <span className="text-lg text-slate-800">Safer choice:</span>
                              <button
                                type="button"
                                onClick={() => handleApplySubstitute(conflict.drug, conflict.recommendedAlternatives[0])}
                                className="min-h-12 px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-lg flex items-center gap-2 transition"
                              >
                                <CheckCircle2 className="w-5 h-5" />
                                Switch to {conflict.recommendedAlternatives[0]}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Clinical Entities Grid */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-lg text-slate-700 font-semibold mb-1">What the doctor found</div>
                  <div className="text-xl font-bold text-slate-900">
                    {consultationResult.clinicalData?.diagnosis?.[0] || 'Not recorded'}
                  </div>
                  <div className="mt-2 text-lg text-slate-700">
                    Symptoms: {consultationResult.clinicalData?.symptoms?.join(', ') || 'Not recorded'}
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-lg text-slate-700 font-semibold mb-1">Your body readings</div>
                  <div className="text-lg text-emerald-800 space-y-1">
                    <div>Blood pressure: {consultationResult.clinicalData?.vitals?.bloodPressure || 'Not recorded'}</div>
                    <div>
                      Temperature: {consultationResult.clinicalData?.vitals?.temperature || 'Not recorded'} | Oxygen: {consultationResult.clinicalData?.vitals?.spo2 || 'Not recorded'}
                    </div>
                    <div>Pulse: {consultationResult.clinicalData?.vitals?.pulse || 'Not recorded'}</div>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-lg text-slate-700 font-semibold mb-1">Why this urgency</div>
                  <div className="text-lg text-slate-700 leading-relaxed">
                    {consultationResult.triage?.rationale || 'Standard clinical review with reassuring vitals.'}
                  </div>
                  <div className="mt-2 text-lg text-blue-800 font-semibold">
                    See a doctor within: {consultationResult.triage?.recommendedUrgencyHours || 24} hours
                  </div>
                </div>
              </div>

              {/* Prescribed Medications Table with In-Place Editing */}
              <div className="mt-6">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-xl font-bold text-slate-900">
                    Your medicines ({consultationResult.clinicalData?.prescription?.length || 0})
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowAddMedForm(!showAddMedForm)}
                    className="min-h-12 px-4 text-lg text-blue-800 hover:text-blue-900 font-semibold flex items-center gap-2"
                  >
                    <Plus className="w-5 h-5" />
                    {showAddMedForm ? 'Cancel' : 'Add a medicine'}
                  </button>
                </div>

                {/* Add Medication Form */}
                {showAddMedForm && (
                  <div className="p-5 mb-3 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-lg">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-slate-900 font-semibold mb-1">Medicine name</label>
                        <input
                          type="text"
                          value={newMedName}
                          onChange={(e) => setNewMedName(e.target.value)}
                          placeholder="e.g. Paracetamol"
                          className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2 text-slate-900 text-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-900 font-semibold mb-1">How much</label>
                        <input
                          type="text"
                          value={newMedDose}
                          onChange={(e) => setNewMedDose(e.target.value)}
                          placeholder="650mg"
                          className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2 text-slate-900 text-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-900 font-semibold mb-1">How often</label>
                        <select
                          value={newMedFreq}
                          onChange={(e) => setNewMedFreq(e.target.value)}
                          className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2 text-slate-900 text-lg"
                        >
                          {freqOptions.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-900 font-semibold mb-1">For how long</label>
                        <input
                          type="text"
                          value={newMedDuration}
                          onChange={(e) => setNewMedDuration(e.target.value)}
                          placeholder="3 days"
                          className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2 text-slate-900 text-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-900 font-semibold mb-1">How to take it</label>
                        <input
                          type="text"
                          value={newMedInstructions}
                          onChange={(e) => setNewMedInstructions(e.target.value)}
                          className="w-full min-h-12 bg-white border border-slate-300 rounded-xl px-3 py-2 text-slate-900 text-lg"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          type="button"
                          onClick={handleAddMedication}
                          className="w-full min-h-12 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-lg transition"
                        >
                          Add medicine
                        </button>
                      </div>
                    </div>
                    {medFormError && (
                      <div className="text-lg text-rose-900 bg-rose-50 border border-rose-300 rounded-xl px-4 py-3 flex items-center gap-2">
                        <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0" />
                        <span>{medFormError}</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="border border-slate-200 rounded-xl overflow-x-auto bg-slate-50">
                  <table className="w-full text-left text-lg min-w-[640px]">
                    <thead className="bg-white border-b border-slate-200 text-slate-700">
                      <tr>
                        <th className="p-3">Medicine</th>
                        <th className="p-3">How much</th>
                        <th className="p-3">How often</th>
                        <th className="p-3">Duration</th>
                        <th className="p-3">How to take it</th>
                        <th className="p-3 text-right">Remove</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-slate-900">
                      {consultationResult.clinicalData?.prescription?.map((rx, idx) => {
                        const rowCheck = normalizeRxCheck(rx);
                        return (
                          <tr key={idx} className="hover:bg-white">
                            <td className="p-3 font-medium text-slate-900">
                              <div className="flex flex-wrap items-center gap-2">
                                <span>{rx.medicine}</span>
                                {rowCheck.isScheduleX && (
                                  <span className="text-base px-2 py-1 rounded bg-rose-50 text-rose-900 border border-rose-300 font-semibold">
                                    Restricted medicine
                                  </span>
                                )}
                                {!rowCheck.isValid && (
                                  <span className="text-base px-2 py-1 rounded bg-amber-50 text-amber-900 border border-amber-300">
                                    {rowCheck.errors[0]}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-3">{rx.dosage}</td>
                            <td className="p-3 text-blue-800">{rx.frequency}</td>
                            <td className="p-3">{rx.duration}</td>
                            <td className="p-3 text-slate-700">{rx.instructions}</td>
                            <td className="p-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleRemoveMedication(idx)}
                                className="min-h-12 px-4 inline-flex items-center gap-2 rounded-xl border border-slate-300 text-rose-800 hover:bg-rose-50 font-semibold transition"
                                title="Remove this medicine"
                              >
                                <Trash2 className="w-5 h-5" />
                                Remove
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Action Buttons: PDF Download & Reset */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setConsultationResult(null);
                    setCallActive(false);
                  }}
                  className="min-h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-lg font-semibold text-slate-900 transition"
                >
                  Talk to a doctor again
                </button>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={pdfGenerating}
                    onClick={handleDownloadPdf}
                    data-agent-id="consult.btn.download-pdf"
                    data-agent-action="download-pdf"
                    data-agent-risk="read"
                    data-agent-label="Download Official Prescription PDF"
                    className="min-h-12 px-6 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-bold text-lg flex items-center gap-2 transition"
                  >
                    <Download className="w-5 h-5" />
                    {pdfGenerating ? 'Preparing your prescription...' : 'Download prescription'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
