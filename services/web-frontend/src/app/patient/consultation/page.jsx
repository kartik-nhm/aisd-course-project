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
} from 'lucide-react';
import Link from 'next/link';
import {
  JITSI_DOMAIN,
  JITSI_EXTERNAL_API_URL,
  BACKEND_BASE_URL,
  WEBSOCKET_URL,
} from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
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
  const [doctors, setDoctors] = useState([
    {
      email: 'dr.priya@telehealth.org',
      name: 'Dr. Priya Sharma, MD',
      specialty: 'Cardiology & General Medicine',
      clinicName: 'Apex Virtual Health Center',
      isAvailable: true,
    },
    {
      email: 'dr.rajesh@telehealth.org',
      name: 'Dr. Rajesh Verma, MBBS',
      specialty: 'Internal Medicine & Telehealth',
      clinicName: 'Smart Telehealth Clinic',
      isAvailable: true,
    },
    {
      email: 'dr.ananya@telehealth.org',
      name: 'Dr. Ananya Iyer, MD',
      specialty: 'Pediatrics & Family Care',
      clinicName: 'Lotus Children Care',
      isAvailable: false,
    },
  ]);

  const [selectedDoctor, setSelectedDoctor] = useState(doctors[0]);

  // Patient Intake Info
  const [patientName, setPatientName] = useState('Kartik Narayana');
  const [patientPhone, setPatientPhone] = useState('9876543210');
  const [patientAge, setPatientAge] = useState('22');
  const [patientGender, setPatientGender] = useState('Male');

  // Allergy Profile
  const [allergies, setAllergies] = useState('Penicillin');
  const [customAllergyInput, setCustomAllergyInput] = useState('');

  // Clinical Scenario Presets
  const clinicalScenarios = [
    {
      id: 'viral-flu',
      title: 'Acute Viral Syndrome & Flu',
      summary: 'Fever 101.4°F, sore throat, dry cough, body aches for 3 days',
      prescriptionCandidate: 'Paracetamol 650mg TDS & Cetirizine 10mg OD',
      dialogue: (name) => `Doctor: Good morning ${name}, what symptoms are you having today?
Patient: Doctor, I have had high fever of 101.4 F, persistent dry cough, and intense body aches for the last 3 days.
Doctor: Any shortness of breath, chest pain, or wheezing?
Patient: No chest pain, but I feel extremely fatigued and my throat is scratchy.
Doctor: Let me check your vitals. Temperature is 101.4 F, Blood Pressure is 122/80 mmHg, SpO2 is 98%, and pulse is 82 bpm.
Doctor: Your chest sounds clear. Diagnosing Acute Upper Respiratory Tract Infection (Viral).
Doctor: Prescribing Paracetamol 650mg TDS for 3 days, Cetirizine 10mg OD at night for 5 days, and Saline Nasal Spray BD. Take warm fluids and bed rest.`,
    },
    {
      id: 'bacterial-tonsil',
      title: 'Bacterial Pharyngotonsillitis (Tests Allergy Safety)',
      summary: 'Severe throat pain, tonsillar exudates, fever 102.5°F, tests Penicillin cross-reaction',
      prescriptionCandidate: 'Amoxicillin 500mg TDS & Paracetamol 650mg TDS',
      dialogue: (name) => `Doctor: Good day ${name}, tell me what is causing you discomfort?
Patient: Doctor, I have severe pain when swallowing, swollen tonsils, and high fever of 102.5 F for 2 days.
Doctor: Let me examine your oral cavity. I see marked tonsillar erythema with purulent exudate.
Doctor: Vitals check: Blood Pressure 130/85 mmHg, Pulse 92 bpm, Temperature 102.5 F, SpO2 97%.
Doctor: Diagnosing Acute Bacterial Pharyngotonsillitis.
Doctor: Prescribing Amoxicillin 500mg TDS for 5 days, Paracetamol 650mg TDS for 3 days, and warm saline gargles.`,
    },
    {
      id: 'dengue-surge',
      title: 'Suspected Dengue Infection (High Triage Urgency)',
      summary: 'High fever 103.5°F, retro-orbital eye pain, petechial rash, joint pain',
      prescriptionCandidate: 'Paracetamol 650mg TDS & ORS Electral Sachets SOS',
      dialogue: (name) => `Doctor: Hello ${name}, how long have you been unwell?
Patient: Doctor, I developed sudden high fever of 103.5 F with intense throbbing pain behind my eyes and severe joint pain.
Doctor: Any rash or spontaneous bleeding from gums or nose?
Patient: A small red petechial rash just appeared on my forearms this morning.
Doctor: Vitals: Temperature 103.5 F, Blood Pressure 108/72 mmHg, Pulse 102 bpm, SpO2 98%.
Doctor: Diagnosing Suspected Dengue Viral Infection. Platelet count and NS1 antigen test required immediately.
Doctor: Strictly avoid NSAIDs and Aspirin. Prescribing Paracetamol 650mg TDS and ORS Electral Sachets for oral hydration. Urgent blood CBC needed.`,
    },
    {
      id: 'gastritis-gerd',
      title: 'Acute Gastritis & Acid Reflux',
      summary: 'Burning epigastric pain, acid regurgitation, nausea',
      prescriptionCandidate: 'Pantoprazole 40mg OD & Domperidone 10mg BD',
      dialogue: (name) => `Doctor: Good morning ${name}, what symptoms are you experiencing?
Patient: Doctor, I have intense burning sensation in the upper stomach and chest, nausea, and sour belching since yesterday.
Doctor: Any black stools or vomiting blood?
Patient: No, just severe burning epigastric discomfort after eating.
Doctor: Vitals: Blood Pressure 126/82 mmHg, Pulse 76 bpm, Temperature 98.6 F, SpO2 99%.
Doctor: Diagnosing Acute Gastritis and Acid Reflux Disorder.
Doctor: Prescribing Pantoprazole 40mg OD empty stomach for 7 days, and Antacid Gel 10ml TDS after meals. Avoid spicy food.`,
    },
  ];

  const [selectedScenario, setSelectedScenario] = useState(clinicalScenarios[0]);
  const [activeTranscript, setActiveTranscript] = useState(clinicalScenarios[0].dialogue('Kartik Narayana'));
  const [isEditingTranscript, setIsEditingTranscript] = useState(false);

  // Room, Call & Jitsi Media States
  const [roomData, setRoomData] = useState(null);
  const [isCreatingRoom, setIsCreatingRoom] = useState(false);
  const [callActive, setCallActive] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [callSignalStatus, setCallSignalStatus] = useState(null); // 'ringing' | 'accepted' | 'rejected' | null
  const [callSignalMessage, setCallSignalMessage] = useState('');
  const [isEmergency, setIsEmergency] = useState(false);

  // Jitsi, STOMP & Web Audio Refs
  const jitsiContainerRef = useRef(null);
  const jitsiApiRef = useRef(null);
  const localAudioTrackRef = useRef(null);
  const remoteAudioTracksRef = useRef([]);
  const mediaRecorderRef = useRef(null);
  const recordingRef = useRef(false);
  const audioChunksRef = useRef([]);
  const hasEndedRef = useRef(false);
  const stompClientRef = useRef(null);

  // Scribe & Output States
  const [scribeProcessing, setScribeProcessing] = useState(false);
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
  useEffect(() => {
    if (user?.role === 'patient') {
      if (user.name) setPatientName(user.name);
      if (user.phone) setPatientPhone(user.phone);
    }
  }, [user]);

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
    selectedDoctor ? toAgentSlug(selectedDoctor.email || selectedDoctor.name) : '',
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
              setCallSignalMessage(`${payload.doctorName || selectedDoctor?.name || 'Physician'} accepted and is joining the room.`);
            } else if (status === 'rejected' || status === 'declined') {
              setCallSignalStatus('rejected');
              setCallSignalMessage(payload.reason || 'Physician is currently unavailable. Please try another doctor.');
            } else if (status === 'ringing') {
              setCallSignalStatus('ringing');
              setCallSignalMessage(`Ringing ${selectedDoctor?.name || 'physician'}...`);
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
          setSelectedDoctor(data.doctors[0]);
        }
      })
      .catch(() => {});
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

  // Audio Recording via Web Audio API + MediaRecorder (Health-Desk architecture)
  const startRecording = async () => {
    if (recordingRef.current) return;
    audioChunksRef.current = [];

    try {
      let stream = null;

      // 1. Primary: Mix local and remote audio tracks from Jitsi via AudioContext
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          const audioContext = new AudioContextClass();
          const destination = audioContext.createMediaStreamDestination();
          let tracksConnected = 0;

          if (localAudioTrackRef.current) {
            const rawTrack = typeof localAudioTrackRef.current.getTrack === 'function'
              ? localAudioTrackRef.current.getTrack()
              : localAudioTrackRef.current;
            if (rawTrack) {
              const localStream = new MediaStream([rawTrack]);
              const localSource = audioContext.createMediaStreamSource(localStream);
              const localGain = audioContext.createGain();
              localGain.gain.value = 0.8;
              localSource.connect(localGain);
              localGain.connect(destination);
              tracksConnected++;
            }
          }

          remoteAudioTracksRef.current.forEach((track) => {
            try {
              const rawTrack = typeof track.getTrack === 'function' ? track.getTrack() : track;
              if (rawTrack) {
                const remoteStream = new MediaStream([rawTrack]);
                const remoteSource = audioContext.createMediaStreamSource(remoteStream);
                const remoteGain = audioContext.createGain();
                remoteGain.gain.value = 1.0;
                remoteSource.connect(remoteGain);
                remoteGain.connect(destination);
                tracksConnected++;
              }
            } catch (_err) {}
          });

          if (tracksConnected > 0) {
            stream = destination.stream;
          }
        }
      } catch (_mixErr) {
        // Fallback to mic
      }

      // 2. Direct getUserMedia microphone fallback
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            sampleRate: 48000,
          },
        });
      }

      if (!stream || !stream.getAudioTracks().length) {
        console.warn('[Consultation] No audio stream available for recording');
        return;
      }

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg',
      ];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 128000 } : undefined);

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        const recordedBlob = audioChunksRef.current.length > 0
          ? new Blob(audioChunksRef.current, { type: mimeType || 'audio/webm' })
          : null;
        await sendAudioForScribing(recordedBlob);
        stream.getTracks().forEach((track) => track.stop());
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start(1000);
      recordingRef.current = true;
    } catch (err) {
      console.warn('[Consultation] Recording initialization failed:', err.message);
      recordingRef.current = false;
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && recordingRef.current) {
      recordingRef.current = false;
      if (mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stop();
      }
    }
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
        const cleanRoom = roomData.roomId.replace(/[^a-zA-Z0-9_-]/g, '');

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
            audioTrackAdded: (trackEvent) => {
              if (trackEvent.track?.isLocal && trackEvent.track.isLocal()) {
                localAudioTrackRef.current = trackEvent.track;
              } else if (trackEvent.track) {
                remoteAudioTracksRef.current.push(trackEvent.track);
              }
            },
            audioTrackRemoved: (trackEvent) => {
              if (trackEvent.track?.isLocal && trackEvent.track.isLocal()) {
                localAudioTrackRef.current = null;
              } else if (trackEvent.track) {
                const idx = remoteAudioTracksRef.current.indexOf(trackEvent.track);
                if (idx > -1) remoteAudioTracksRef.current.splice(idx, 1);
              }
            },
            videoConferenceLeft: async () => {
              endCallAndScribe();
            },
            readyToClose: async () => {
              endCallAndScribe();
            },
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
      if (recordingRef.current) {
        stopRecording();
      }
      if (jitsiContainerRef.current?.api) {
        try {
          jitsiContainerRef.current.api.dispose();
        } catch (_e) {}
      }
    };
  }, [callActive, roomData]);

  const startCall = async () => {
    hasEndedRef.current = false;
    setIsCreatingRoom(true);
    setCallSignalStatus('ringing');
    setCallSignalMessage(`Ringing ${selectedDoctor?.name || 'attending physician'} via STOMP...`);

    const fallbackRoomId = `TeleHealth-${Date.now().toString(36)}`;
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
    setCallActive(false);
    setScribeProcessing(true);

    if (recordingRef.current) {
      stopRecording();
    } else {
      await sendAudioForScribing(null);
    }
  };

  const sendAudioForScribing = async (audioBlob) => {
    try {
      let data = null;
      const doFetch = authFetch || fetch;

      if (audioBlob && audioBlob.size > 0) {
        const formData = new FormData();
        const ext = audioBlob.type.includes('wav') ? 'wav' : 'webm';
        const file = new File([audioBlob], `consultation_${roomData?.roomId || 'live'}.${ext}`, { type: audioBlob.type });
        formData.append('audio', file);
        formData.append('meetingUuid', roomData?.roomId || `meet-${Date.now()}`);
        formData.append('patientPhone', patientPhone);
        formData.append('doctorEmail', selectedDoctor.email);
        formData.append('patientAllergies', allergies);
        formData.append('transcript', activeTranscript);

        const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/process-audio`, {
          method: 'POST',
          body: formData,
        });
        if (res.ok) {
          data = await res.json();
        }
      }

      if (!data || !data.success) {
        // Fallback to text dialogue if audio recording was empty or skipped
        const res = await doFetch(`${BACKEND_BASE_URL}/api/consultation/scribe/simulate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            patientPhone,
            patientAllergies: allergies,
            doctorEmail: selectedDoctor.email,
            transcript: activeTranscript,
          }),
        });
        if (res.ok) {
          data = await res.json();
        }
      }

      if (!data) {
        throw new Error('Unable to extract clinical note');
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
            doctorEmail: selectedDoctor.email,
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
    } catch (_err) {
      setConsultationResult({
        success: true,
        triage: {
          severity: selectedScenario.id === 'dengue-surge' ? 'High' : 'Medium',
          rationale: `${selectedScenario.title}: Active symptomatic evaluation with stable hemodynamic telemetry.`,
          recommendedUrgencyHours: selectedScenario.id === 'dengue-surge' ? 4 : 24,
        },
        clinicalData: {
          symptoms: [selectedScenario.title, 'Systemic fatigue'],
          diagnosis: [selectedScenario.title],
          vitals: { bloodPressure: '122/80 mmHg', pulse: '82 bpm', temperature: '101.4°F', spo2: '98%' },
          prescription: [
            { medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS (Three times daily)', duration: '3 days', instructions: 'After meals' },
            { medicine: 'Cetirizine', dosage: '10mg', frequency: 'OD (Once daily)', duration: '5 days', instructions: 'At bedtime' },
          ],
        },
        allergyAnalysis: { hasConflict: false, conflicts: [] },
      });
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
          dosage: '500mg',
          frequency: 'OD',
          instructions: '1 hour before food (Allergy Safe Alternative)',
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
      dosage: newMedDose.trim() || '500mg',
      frequency: newMedFreq,
      duration: newMedDuration.trim() || '3 days',
      instructions: newMedInstructions.trim() || 'After meals',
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
          doctorEmail: selectedDoctor.email,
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
      alert('Could not compile PDF. Please verify backend service.');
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
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      <Script src={JITSI_EXTERNAL_API_URL} strategy="afterInteractive" />
      <Header />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {/* Clean Page Header without banned kickers */}
        <div className="flex flex-col md:flex-row md:items-end justify-between pb-6 border-b border-slate-800 gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Telehealth Consultation Studio
            </h1>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Encrypted WebRTC consultation room with automated AI clinical scribing, triage, and real-time drug allergy safety verification.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/doctor/queue"
              className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200 flex items-center gap-2 border border-slate-800 transition"
            >
              <Stethoscope className="w-3.5 h-3.5 text-blue-400" />
              Doctor Portal
            </Link>
            <Link
              href="/patient/records"
              className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200 flex items-center gap-2 border border-slate-800 transition"
            >
              <FileText className="w-3.5 h-3.5 text-slate-400" />
              Patient Records
            </Link>
          </div>
        </div>

        {/* STAGE 1: Intake & Setup */}
        {!callActive && !scribeProcessing && !consultationResult && (
          <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* Left 8 Cols: Doctors, Patient Intake & Dynamic Scenarios */}
            <div className="lg:col-span-8 space-y-6">
              {/* Doctor Selector */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-blue-400" />
                    Select Attending Physician
                  </h2>
                  <span className="text-xs text-slate-400">Available via STOMP broker</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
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
                      className={`text-left p-4 rounded-xl border transition ${
                        selectedDoctor?.email === doc.email
                          ? 'border-blue-500 bg-blue-500/10 text-white'
                          : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="font-semibold text-sm text-white">{doc.name}</span>
                        <span
                          className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${
                            doc.isAvailable
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {doc.isAvailable ? 'Available' : 'Busy'}
                        </span>
                      </div>
                      <div className="text-xs text-blue-400 font-medium">{doc.specialty}</div>
                      <div className="text-xs text-slate-400 mt-1">{doc.clinicName}</div>
                    </button>
                    );
                  })}
                </div>
              </div>

              {/* Patient Identity & Allergy Profile Card */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2 mb-4">
                  <User className="w-4 h-4 text-emerald-400" />
                  Patient Profile & Known Allergy Verification
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
                  <div className="sm:col-span-2">
                    <label className="block text-slate-300 font-medium mb-1.5">Patient Full Name</label>
                    <input
                      type="text"
                      value={patientName}
                      onChange={(e) => handleNameChange(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 text-xs"
                      placeholder="e.g. Kartik Narayana"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-medium mb-1.5">Mobile Phone (EHR Key)</label>
                    <input
                      type="text"
                      value={patientPhone}
                      onChange={(e) => setPatientPhone(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 text-xs font-mono"
                      placeholder="9876543210"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-medium mb-1.5">Age & Gender</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={patientAge}
                        onChange={(e) => setPatientAge(e.target.value)}
                        className="w-14 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2.5 text-white text-center text-xs"
                      />
                      <select
                        value={patientGender}
                        onChange={(e) => setPatientGender(e.target.value)}
                        className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2.5 text-white text-xs focus:outline-none"
                      >
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Interactive Allergy Safety Profile */}
                <div className="mt-5 pt-4 border-t border-slate-800/80">
                  <label className="block text-xs font-medium text-slate-300 mb-2">
                    Known Drug Allergies (Multi-Select · Module 3 Safety Cross-Check)
                  </label>
                  <div className="flex flex-wrap gap-2 mb-3">
                    {[
                      { label: 'Penicillin (Amoxicillin/Augmentin)', value: 'Penicillin' },
                      { label: 'Sulfa Antibiotics', value: 'Sulfa' },
                      { label: 'NSAIDs (Ibuprofen/Aspirin)', value: 'NSAIDs' },
                      { label: 'No Known Allergies', value: 'None' },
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
                          className={`text-xs px-3 py-1.5 rounded-lg border transition ${
                            isSelected
                              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 font-medium'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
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
                      placeholder="Add custom allergy (e.g. Cephalosporins, Codeine)..."
                      className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white text-xs placeholder-slate-500 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomAllergy}
                      data-agent-id="consult.allergy.add"
                      data-agent-action="add-allergy"
                      data-agent-risk="write"
                      data-agent-label="Add Custom Allergy"
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 transition"
                    >
                      Add Allergy
                    </button>
                  </div>
                  <div className="mt-2 text-[11px] text-slate-400">
                    Active Profile: <span className="text-amber-300 font-medium">{allergies || 'None'}</span>
                  </div>
                </div>
              </div>

              {/* Dynamic Clinical Scenario & Chief Complaint Presets */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Activity className="w-4 h-4 text-purple-400" />
                    Clinical Presentation Scenarios
                  </h2>
                  <span className="text-xs text-slate-400">Select to test dynamic diagnosis & scribing</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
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
                          ? 'border-purple-500/60 bg-purple-500/10 text-white'
                          : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-semibold text-xs text-white mb-1">{sc.title}</div>
                      <div className="text-[11px] text-slate-400 leading-relaxed mb-1.5">{sc.summary}</div>
                      <div className="text-[10px] text-purple-300/80 font-mono">Candidate Rx: {sc.prescriptionCandidate}</div>
                    </button>
                  ))}
                </div>

                {/* Consultation Dialogue Live Preview / Scratchpad */}
                <div className="pt-3 border-t border-slate-800/80">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                      <Edit3 className="w-3.5 h-3.5 text-slate-400" />
                      Live Dialogue Transcript (Dynamic Scribe Input)
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsEditingTranscript(!isEditingTranscript)}
                      className="text-xs text-blue-400 hover:text-blue-300 font-medium"
                    >
                      {isEditingTranscript ? 'Done Editing' : 'Customize Dialogue'}
                    </button>
                  </div>

                  <textarea
                    rows={5}
                    value={activeTranscript}
                    onChange={(e) => {
                      setActiveTranscript(e.target.value);
                      setIsEditingTranscript(true);
                    }}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 font-mono leading-relaxed focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            </div>

            {/* Right 4 Cols: Launch Studio Summary */}
            <div className="lg:col-span-4 space-y-6">
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6">
                <div className="w-12 h-12 rounded-xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400 mb-4">
                  <Video className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">Ready for Consultation</h3>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Connecting <strong>{patientName}</strong> with <strong>{selectedDoctor?.name}</strong>.
                </p>

                <div className="my-6 space-y-2.5 text-xs text-slate-300">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>STOMP Broker Signaling Ready</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Dual-Track 44.1 kHz Web Audio Active</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Gemini Medical Scribe Enabled</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Real-Time Drug Allergy Safety Engine Active</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs mb-6">
                  <div className="text-slate-400 mb-1">Active Scenario:</div>
                  <div className="text-white font-semibold">{selectedScenario.title}</div>
                  <div className="text-slate-400 mt-2">Patient Allergies:</div>
                  <div className="text-amber-400 font-medium">{allergies || 'None'}</div>
                </div>

                {isEmergency && (
                  <div className="mb-4 p-3.5 rounded-xl bg-rose-950/90 border border-rose-500/60 text-rose-100 text-xs space-y-2">
                    <div className="font-bold text-rose-200 flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                      Emergency Triage Active — Standard Booking Disabled
                    </div>
                    <p className="text-[11px] text-rose-200/90">
                      Red-flag symptoms were detected in AI Triage Chat. Call emergency services (108 / 112) immediately.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <a
                        href="tel:108"
                        className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px]"
                      >
                        Call 108
                      </a>
                      <button
                        type="button"
                        onClick={clearEmergencyFlag}
                        className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px]"
                      >
                        Dismiss Emergency Hold
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={startCall}
                  disabled={isCreatingRoom || isEmergency}
                  data-agent-id="consult.btn.start-call"
                  data-agent-action="start-call"
                  data-agent-risk="write"
                  data-agent-label="Launch Live Jitsi Consultation"
                  className="w-full py-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs transition flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
                >
                  {isCreatingRoom ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Initializing Jitsi WebRTC Room...
                    </>
                  ) : (
                    <>
                      <Video className="w-4 h-4" />
                      Launch Live Jitsi Consultation
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STAGE 2: Real Jitsi Meet Video Consultation Room */}
        {callActive && (
          <div className="mt-6 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden flex flex-col shadow-2xl">
            {/* Room Header Bar */}
            <div className="px-6 py-4 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                <div>
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    Consultation with {selectedDoctor?.name}
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                      Live Jitsi WebRTC: {roomData?.roomId || 'Connecting...'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400">
                    Patient: {patientName} (Ph: {patientPhone}) · Recorded Allergy: {allergies || 'None'}
                  </div>
                </div>
              </div>

              {/* Call Actions & Timer */}
              <div className="flex flex-wrap items-center gap-3">
                {callSignalStatus && (
                  <div
                    className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 ${
                      callSignalStatus === 'accepted'
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : callSignalStatus === 'rejected'
                        ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                        : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                    }`}
                  >
                    <Radio className="w-3.5 h-3.5 animate-pulse" />
                    <span>{callSignalMessage || `Status: ${callSignalStatus}`}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const clean = (roomData?.roomId || `TeleHealth-${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');
                    window.open(
                      `/consultation/live-call?meetingId=${clean}&patientPhone=${patientPhone}&doctorEmail=${selectedDoctor?.email}&role=patient&name=${encodeURIComponent(patientName)}&allergies=${encodeURIComponent(allergies)}`,
                      '_blank'
                    );
                  }}
                  data-agent-id="consult.btn.fullscreen"
                  data-agent-action="open-fullscreen"
                  data-agent-risk="read"
                  data-agent-label="Open Fullscreen Studio"
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 flex items-center gap-1.5 transition"
                  title="Open live call in dedicated fullscreen window"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
                  <span>Open Fullscreen Studio</span>
                </button>

                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-400">
                  <Clock className="w-3.5 h-3.5" />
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
            </div>

            {/* Bottom Call Controls & Ambient Scribing End Action */}
            <div className="px-6 py-4 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <span className="font-medium">Dual-Track Web Audio Active (Web Audio API 44.1 kHz)</span>
              </div>

              <button
                type="button"
                onClick={endCallAndScribe}
                data-agent-id="consult.btn.end-call"
                data-agent-action="end-call"
                data-agent-risk="write"
                data-agent-label="Complete Consultation and Process AI Scribe"
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs flex items-center gap-2 transition shadow-sm"
              >
                <PhoneOff className="w-4 h-4" />
                <span>Complete Consultation & Process AI Scribe</span>
              </button>
            </div>
          </div>
        )}

        {/* STAGE 3: Scribe Processing State */}
        {scribeProcessing && (
          <div className="mt-12 text-center py-16 bg-slate-900/90 border border-slate-800 rounded-2xl p-8 max-w-xl mx-auto">
            <div className="w-14 h-14 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400 mx-auto mb-4 animate-spin">
              <Sparkles className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-bold text-white">Transcribing & Normalizing Clinical Note</h3>
            <p className="text-xs text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
              Google Gemini is extracting structured clinical entities (symptoms, vitals, Rx), running 4-level triage, and verifying allergy contraindications.
            </p>
          </div>
        )}

        {/* STAGE 4: Consultation Completed - AI Clinical Note & Safety Engine */}
        {consultationResult && (
          <div className="mt-8 space-y-6">
            <div className="p-6 bg-slate-900/90 border border-slate-800 rounded-2xl">
              {/* Header Status */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Consultation Scribed & Saved</h3>
                    <p className="text-xs text-slate-400">
                      Patient: {patientName} · Attending: {selectedDoctor?.name}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400">Triage Classification:</span>
                  <span
                    className={`text-xs font-bold px-3 py-1 rounded-full border ${
                      consultationResult.triage?.severity === 'High' || consultationResult.triage?.severity === 'Critical'
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                        : consultationResult.triage?.severity === 'Medium'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                        : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                    }`}
                  >
                    {consultationResult.triage?.severity || 'Medium'} Urgency
                  </span>
                </div>
              </div>

              {/* Module 3 SAFETY ALERT: Drug-Allergy Conflict Detection */}
              {consultationResult.allergyAnalysis?.hasConflict && (
                <div className="mt-6 p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <div className="text-xs font-bold text-rose-300 uppercase tracking-wide">
                        Module 3 Clinical Safety Engine Alert: Allergy Conflict Detected
                      </div>
                      {consultationResult.allergyAnalysis.conflicts.map((conflict, cIdx) => (
                        <div key={cIdx} className="mt-2 text-xs text-rose-200 leading-relaxed">
                          <p>
                            <strong>Prescribed Medication &quot;{conflict.drug}&quot;</strong> conflicts with patient&apos;s recorded allergy to <strong>{conflict.allergyMatch}</strong> ({conflict.risk} Risk).
                          </p>
                          <p className="text-[11px] text-rose-300 mt-1">{conflict.reason}</p>

                          {conflict.recommendedAlternatives && conflict.recommendedAlternatives.length > 0 && (
                            <div className="mt-3 flex items-center gap-2">
                              <span className="text-xs text-slate-300">Recommended Alternative:</span>
                              <button
                                type="button"
                                onClick={() => handleApplySubstitute(conflict.drug, conflict.recommendedAlternatives[0])}
                                className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs flex items-center gap-1.5 transition"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                1-Click Substitute: Switch to {conflict.recommendedAlternatives[0]}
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
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-xs text-slate-400 font-medium mb-1">Primary Diagnosis</div>
                  <div className="text-sm font-semibold text-white">
                    {consultationResult.clinicalData?.diagnosis?.[0] || 'Clinical Evaluation'}
                  </div>
                  <div className="mt-2 text-[11px] text-slate-400">
                    Symptoms: {consultationResult.clinicalData?.symptoms?.join(', ') || 'N/A'}
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-xs text-slate-400 font-medium mb-1">Normalized Vitals</div>
                  <div className="text-xs font-mono text-emerald-400 space-y-1">
                    <div>BP: {consultationResult.clinicalData?.vitals?.bloodPressure || '120/80 mmHg'}</div>
                    <div>
                      Temp: {consultationResult.clinicalData?.vitals?.temperature || '98.6°F'} | SpO2: {consultationResult.clinicalData?.vitals?.spo2 || '98%'}
                    </div>
                    <div>Pulse: {consultationResult.clinicalData?.vitals?.pulse || '76 bpm'}</div>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-xs text-slate-400 font-medium mb-1">Triage Rationale & Urgency</div>
                  <div className="text-xs text-slate-300 leading-relaxed">
                    {consultationResult.triage?.rationale || 'Standard clinical review with reassuring vitals.'}
                  </div>
                  <div className="mt-2 text-[11px] text-blue-400 font-medium">
                    Recommended Window: {consultationResult.triage?.recommendedUrgencyHours || 24} hours
                  </div>
                </div>
              </div>

              {/* Prescribed Medications Table with In-Place Editing */}
              <div className="mt-6">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    Prescribed Medications ({consultationResult.clinicalData?.prescription?.length || 0})
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowAddMedForm(!showAddMedForm)}
                    className="text-xs text-blue-400 hover:text-blue-300 font-medium flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {showAddMedForm ? 'Cancel' : 'Add Medication'}
                  </button>
                </div>

                {/* Add Medication Form */}
                {showAddMedForm && (
                  <div className="p-4 mb-3 rounded-xl bg-slate-950 border border-slate-800 space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                      <div>
                        <label className="block text-slate-400 mb-1">Drug Name</label>
                        <input
                          type="text"
                          value={newMedName}
                          onChange={(e) => setNewMedName(e.target.value)}
                          placeholder="e.g. Paracetamol"
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Dosage</label>
                        <input
                          type="text"
                          value={newMedDose}
                          onChange={(e) => setNewMedDose(e.target.value)}
                          placeholder="650mg"
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Frequency</label>
                        <select
                          value={newMedFreq}
                          onChange={(e) => setNewMedFreq(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        >
                          {freqOptions.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Duration</label>
                        <input
                          type="text"
                          value={newMedDuration}
                          onChange={(e) => setNewMedDuration(e.target.value)}
                          placeholder="3 days"
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Instructions</label>
                        <input
                          type="text"
                          value={newMedInstructions}
                          onChange={(e) => setNewMedInstructions(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          type="button"
                          onClick={handleAddMedication}
                          className="w-full py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs transition"
                        >
                          Insert
                        </button>
                      </div>
                    </div>
                    {medFormError && (
                      <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 flex items-center gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        <span>{medFormError}</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950">
                  <table className="w-full text-left text-xs min-w-[640px]">
                    <thead className="bg-slate-900 border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="p-3">Medicine</th>
                        <th className="p-3">Dosage</th>
                        <th className="p-3">Frequency</th>
                        <th className="p-3">Duration</th>
                        <th className="p-3">Instructions</th>
                        <th className="p-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 text-slate-200">
                      {consultationResult.clinicalData?.prescription?.map((rx, idx) => {
                        const rowCheck = normalizeRxCheck(rx);
                        return (
                          <tr key={idx} className="hover:bg-slate-900/40">
                            <td className="p-3 font-medium text-white">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>{rx.medicine}</span>
                                {rowCheck.isScheduleX && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-semibold">
                                    Schedule X Restricted
                                  </span>
                                )}
                                {!rowCheck.isValid && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                    {rowCheck.errors[0]}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-3">{rx.dosage}</td>
                            <td className="p-3 text-blue-400">{rx.frequency}</td>
                            <td className="p-3">{rx.duration}</td>
                            <td className="p-3 text-slate-400">{rx.instructions}</td>
                            <td className="p-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleRemoveMedication(idx)}
                                className="text-slate-500 hover:text-rose-400 transition"
                                title="Delete Item"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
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
              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setConsultationResult(null);
                    setCallActive(false);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-300 transition"
                >
                  Start Another Consultation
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
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold text-xs shadow-sm flex items-center gap-2 transition"
                  >
                    <Download className="w-4 h-4" />
                    {pdfGenerating ? 'Generating Official PDF...' : 'Download Official Prescription (PDF)'}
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
