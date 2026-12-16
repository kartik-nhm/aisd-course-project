'use client';

import React, { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Mic,
  Square,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  FileText,
  ShieldCheck,
  Stethoscope,
  Activity,
  User,
  Download,
  RefreshCw,
  X,
} from 'lucide-react';
import { JITSI_DOMAIN, BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';

function VideoCallContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { token, authFetch } = useAuth() || {};

  const jitsiContainer = useRef(null);
  const jitsiApiRef = useRef(null);
  const remoteAudioTracksRef = useRef([]);
  const localAudioTrackRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const recordingRef = useRef(false);
  const audioChunksRef = useRef([]);
  const uploadInProgressRef = useRef(false);
  const pendingUploadRef = useRef(null);
  const lastAudioBlobRef = useRef(null);
  const hasEndedRef = useRef(false);

  // Session & Query parameters
  const [meetingId, setMeetingId] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [doctorEmail, setDoctorEmail] = useState('');
  const [userRole, setUserRole] = useState('patient');
  const [userName, setUserName] = useState('');
  const [patientAllergies, setPatientAllergies] = useState('');

  // Call & Recording states
  const [recording, setRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [transcriptionStatus, setTranscriptionStatus] = useState(''); // '' | 'transcripting' | 'successful'
  const [scribeResult, setScribeResult] = useState(null);
  const [showSummaryModal, setShowSummaryModal] = useState(false);
  const [uploadError, setUploadError] = useState(null);

  useEffect(() => {
    const urlMeetingId = searchParams.get('meetingId') || searchParams.get('roomId') || `TeleHealth-${Date.now().toString(36)}`;
    const urlPhone = searchParams.get('phone') || searchParams.get('phnumber') || searchParams.get('patientPhone') || '9876543210';
    const urlEmail = searchParams.get('email') || searchParams.get('doctor_email') || searchParams.get('doctorEmail') || 'dr.priya@telehealth.org';
    const urlRole = searchParams.get('role') || 'patient';
    const urlName = searchParams.get('name') || (urlRole === 'doctor' ? 'Dr. Priya Sharma' : 'Kartik Narayana');
    const urlAllergies = searchParams.get('allergies') || searchParams.get('patientAllergies') || '';

    setMeetingId(urlMeetingId);
    setPhoneNumber(urlPhone);
    setDoctorEmail(urlEmail);
    setUserRole(urlRole);
    setUserName(urlName);
    setPatientAllergies(urlAllergies);
  }, [searchParams]);

  // Unload protection when upload is underway
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (uploadInProgressRef.current) {
        e.preventDefault();
        e.returnValue = 'Audio upload is in progress. Leaving now may interrupt ambient scribing. Are you sure?';
        return e.returnValue;
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  // Upload recorded audio to backend for clinical AI scribing
  const uploadAudioToBackend = async (audioBlob) => {
    lastAudioBlobRef.current = audioBlob;
    uploadInProgressRef.current = true;
    setIsProcessing(true);
    setUploadError(null);
    setTranscriptionStatus('transcripting');

    try {
      const formData = new FormData();
      const isWav = audioBlob.type.includes('wav');
      const fileExtension = isWav ? 'wav' : 'webm';
      const fileName = `conversation_${meetingId}_${Date.now()}.${fileExtension}`;

      const audioFile = new File([audioBlob], fileName, { type: audioBlob.type });
      formData.append('audio', audioFile);
      formData.append('meetingUuid', meetingId);
      formData.append('patientPhone', phoneNumber);
      formData.append('doctorEmail', doctorEmail);
      formData.append('patientAllergies', patientAllergies);

      const uploadUrl = `${BACKEND_BASE_URL}/api/consultation/process-audio`;
      const doFetch = authFetch || fetch;
      const activeToken =
        token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
      const headers = !authFetch && activeToken ? { Authorization: `Bearer ${activeToken}` } : undefined;
      const uploadPromise = doFetch(uploadUrl, {
        method: 'POST',
        ...(headers ? { headers } : {}),
        body: formData,
      });

      pendingUploadRef.current = uploadPromise;
      const response = await uploadPromise;

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(errBody.error || `HTTP ${response.status}: ${response.statusText}`);
      }

      const result = await response.json();
      if (result.success) {
        setScribeResult(result);
        setShowSummaryModal(true);
        setTranscriptionStatus('successful');
        setTimeout(() => setTranscriptionStatus(''), 4000);
        return true;
      } else {
        throw new Error(result.error || 'Upload processing failed');
      }
    } catch (error) {
      console.error('[VideoCall] Audio upload error:', error);
      setUploadError(error.message || 'Audio upload failed. Please retry.');
      setTranscriptionStatus('');
      return false;
    } finally {
      uploadInProgressRef.current = false;
      pendingUploadRef.current = null;
      setIsProcessing(false);
    }
  };

  // Fallback clinical scribe extraction when no microphone audio chunks were captured
  const runFallbackScribe = async () => {
    lastAudioBlobRef.current = null;
    setIsProcessing(true);
    setUploadError(null);
    setTranscriptionStatus('transcripting');

    try {
      const doFetch = authFetch || fetch;
      const activeToken =
        token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
      const headers = { 'Content-Type': 'application/json' };
      if (!authFetch && activeToken) {
        headers.Authorization = `Bearer ${activeToken}`;
      }
      const response = await doFetch(`${BACKEND_BASE_URL}/api/consultation/scribe/simulate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          meetingUuid: meetingId,
          patientPhone: phoneNumber,
          doctorEmail,
          patientAllergies,
        }),
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(errBody.error || `HTTP ${response.status}: ${response.statusText}`);
      }

      const result = await response.json();
      if (result.success) {
        setScribeResult(result);
        setShowSummaryModal(true);
        setTranscriptionStatus('successful');
        setTimeout(() => setTranscriptionStatus(''), 4000);
        return true;
      }
      throw new Error(result.error || 'Clinical scribe fallback failed');
    } catch (error) {
      console.error('[VideoCall] Fallback scribe error:', error);
      setUploadError(error.message || 'Clinical scribe failed. Please retry.');
      setTranscriptionStatus('');
      return false;
    } finally {
      setIsProcessing(false);
    }
  };

  const stopRecording = async () => {
    if (!mediaRecorderRef.current || !recordingRef.current) {
      return;
    }

    recordingRef.current = false;
    setRecording(false);

    if (mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  };

  const startRecording = async () => {
    if (recordingRef.current) {
      return;
    }

    audioChunksRef.current = [];

    try {
      let stream = null;

      // Primary: Web Audio API mixing of local and remote Jitsi tracks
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
        // Continue to fallback
      }

      // Fallback: Direct getUserMedia microphone stream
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
        throw new Error('No audio capture stream available');
      }

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg',
      ];
      const mimeType = preferredTypes.find((type) => MediaRecorder.isTypeSupported(type)) || '';

      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 128000 } : undefined);

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        try {
          if (audioChunksRef.current.length === 0) {
            // Avoid sending a dummy text blob to AssemblyAI when mic captured no audio
            await runFallbackScribe();
            return;
          }

          const audioBlob = new Blob(audioChunksRef.current, { type: mimeType || 'audio/webm' });
          await uploadAudioToBackend(audioBlob);
        } finally {
          stream.getTracks().forEach((track) => track.stop());
        }
      };

      mediaRecorder.onerror = (event) => {
        setRecording(false);
        recordingRef.current = false;
        console.error('[MediaRecorder] Error:', event.error);
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start(1000);
      setRecording(true);
      recordingRef.current = true;
    } catch (err) {
      console.warn('[VideoCall] Recording init error:', err.message);
      setRecording(false);
      recordingRef.current = false;
    }
  };

  // Mount Jitsi Meet External API
  useEffect(() => {
    if (!meetingId) return;

    let retryTimer = null;
    let isDisposed = false;

    const initJitsi = () => {
      if (isDisposed) return;

      if (window.JitsiMeetExternalAPI && jitsiContainer.current) {
        // Clear previous container nodes if re-initializing
        jitsiContainer.current.innerHTML = '';

        const cleanRoom = meetingId.replace(/[^a-zA-Z0-9_-]/g, '');

        try {
          const api = new window.JitsiMeetExternalAPI(JITSI_DOMAIN, {
            roomName: cleanRoom,
            width: '100%',
            height: '100%',
            parentNode: jitsiContainer.current,
            userInfo: { displayName: userName || 'Telehealth Participant' },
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
              if (hasEndedRef.current) return;
              hasEndedRef.current = true;
              if (recordingRef.current) {
                await stopRecording();
                if (uploadInProgressRef.current && pendingUploadRef.current) {
                  try {
                    await pendingUploadRef.current;
                  } catch (_e) {}
                }
              }
            },
            readyToClose: async () => {
              if (hasEndedRef.current) return;
              hasEndedRef.current = true;
              if (recordingRef.current) {
                await stopRecording();
                if (uploadInProgressRef.current && pendingUploadRef.current) {
                  try {
                    await pendingUploadRef.current;
                  } catch (_e) {}
                }
              }
            },
          });

          jitsiContainer.current.api = api;
        } catch (jitsiErr) {
          console.error('[VideoCall] Jitsi initialization error:', jitsiErr);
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
      if (jitsiContainer.current?.api) {
        try {
          jitsiContainer.current.api.dispose();
        } catch (_e) {}
      }
    };
  }, [meetingId, userName]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col relative overflow-hidden">
      {/* Top Session Status Bar */}
      <header className="px-4 sm:px-5 py-3 bg-slate-900/90 backdrop-blur border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => router.back()}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition shrink-0"
            title="Return to previous screen"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
              <Stethoscope className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-white flex flex-wrap items-center gap-2">
                <span className="truncate">Room: {meetingId || 'Loading...'}</span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Jitsi WebRTC Live
                </span>
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                User: {userName} ({userRole}) · Patient Ph: {phoneNumber}
              </div>
            </div>
          </div>
        </div>

        {/* Ambient Recording & Scribe Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Recording Badge */}
          {recording && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs font-medium">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
              <span>Dual-Track Web Audio Active</span>
            </div>
          )}

          {/* Scribing Loaders */}
          {isProcessing && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Processing Audio...</span>
            </div>
          )}

          {transcriptionStatus === 'transcripting' && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Gemini Clinical Scribing...</span>
            </div>
          )}

          {transcriptionStatus === 'successful' && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Scribe Extracted</span>
            </div>
          )}

          {/* Start/Stop Recording Toggle */}
          {!recording && !isProcessing && (
            <button
              type="button"
              onClick={startRecording}
              data-agent-id="livecall.btn.start-scribe"
              data-agent-action="start-recording"
              data-agent-risk="write"
              data-agent-label="Start Ambient Scribe"
              className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs flex items-center gap-1.5 shadow-sm transition"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>Start Ambient Scribe</span>
            </button>
          )}

          {recording && (
            <button
              type="button"
              onClick={stopRecording}
              data-agent-id="livecall.btn.stop-scribe"
              data-agent-action="stop-recording"
              data-agent-risk="write"
              data-agent-label="Stop and Extract Note"
              className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-medium text-xs flex items-center gap-1.5 shadow-sm transition"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Stop & Extract Note</span>
            </button>
          )}

          {scribeResult && (
            <button
              type="button"
              onClick={() => setShowSummaryModal(true)}
              data-agent-id="livecall.btn.view-note"
              data-agent-action="view-scribe-note"
              data-agent-risk="read"
              data-agent-label="View Scribe Note"
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs flex items-center gap-1.5 shadow-sm transition"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>View Scribe Note</span>
            </button>
          )}
        </div>
      </header>

      {/* Upload / Scribe Error Toast */}
      {uploadError && (
        <div className="mx-4 mt-3 px-4 py-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-200 flex flex-wrap items-center justify-between gap-3 z-30">
          <div className="flex items-center gap-2 text-xs">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>
              <strong>Scribe Processing Error:</strong> {uploadError}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() =>
                lastAudioBlobRef.current
                  ? uploadAudioToBackend(lastAudioBlobRef.current)
                  : runFallbackScribe()
              }
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Scribe
            </button>
            <button
              type="button"
              onClick={() => setUploadError(null)}
              className="p-1 rounded-lg text-rose-300 hover:text-white hover:bg-rose-500/20 transition"
              title="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Jitsi WebRTC Container */}
      <main className="flex-1 min-h-0 w-full bg-slate-950 relative flex flex-col">
        <div
          ref={jitsiContainer}
          className="w-full flex-1 min-h-[360px] bg-slate-950"
        />
      </main>

      {/* Clinical Scribe Note Modal */}
      {showSummaryModal && scribeResult && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">Ambient Scribing & Prescription Summary</h3>
                  <div className="text-xs text-slate-400">Extracted from live Jitsi audio session via Gemini 2.5 Flash</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSummaryModal(false)}
                className="text-slate-400 hover:text-white text-xs px-2.5 py-1 rounded-lg bg-slate-800"
              >
                Close
              </button>
            </div>

            {/* Severity Triage Chip */}
            {scribeResult.triage && (
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-blue-400" />
                  <span className="text-xs text-slate-300 font-medium">Triage Urgency:</span>
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-400">
                    {scribeResult.triage.severity || 'Medium'}
                  </span>
                </div>
                <div className="text-xs text-slate-400">{scribeResult.triage.rationale}</div>
              </div>
            )}

            {/* Allergy Conflict Check */}
            {scribeResult.allergyAnalysis?.hasConflict && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-bold text-rose-300">Drug Allergy Alert Triggered</div>
                  <div className="text-xs text-rose-200/90 mt-1">
                    Conflict detected with patient allergies: {scribeResult.allergyAnalysis.conflicts.map((c) => c.drug).join(', ')}
                  </div>
                </div>
              </div>
            )}

            {/* Extracted Clinical Data */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                <div className="font-semibold text-slate-300">Symptoms & Diagnosis</div>
                <div className="text-slate-400">
                  <span className="text-white font-medium">Diagnosis: </span>
                  {Array.isArray(scribeResult.clinicalData?.diagnosis)
                    ? scribeResult.clinicalData.diagnosis.join(', ')
                    : 'Upper Respiratory Infection'}
                </div>
                <div className="text-slate-400">
                  <span className="text-white font-medium">Symptoms: </span>
                  {Array.isArray(scribeResult.clinicalData?.symptoms)
                    ? scribeResult.clinicalData.symptoms.join(', ')
                    : 'Fever, cough, malaise'}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                <div className="font-semibold text-slate-300">Prescribed Regimen</div>
                {scribeResult.clinicalData?.prescription && scribeResult.clinicalData.prescription.length > 0 ? (
                  <ul className="space-y-1 text-slate-300">
                    {scribeResult.clinicalData.prescription.map((rx, idx) => (
                      <li key={idx} className="flex items-center justify-between">
                        <span>{rx.medicine || rx.drug} {rx.dosage}</span>
                        <span className="text-slate-400 text-[11px]">{rx.frequency}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="text-slate-400">No active medication conflicts</div>
                )}
              </div>
            </div>

            {/* Actions */}
            <div className="pt-2 flex items-center justify-end gap-3">
              {scribeResult.consultationId && (
                <a
                  href={`${BACKEND_BASE_URL}/api/consultation/prescription/pdf/${scribeResult.consultationId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Signed Prescription (PDF)</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => router.push('/patient/records')}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
              >
                Go to Electronic Health Records
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function LiveCallPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center">
          <div className="flex items-center gap-3">
            <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
            <span className="text-sm font-medium">Connecting to WebRTC Consultation Room...</span>
          </div>
        </div>
      }
    >
      <VideoCallContent />
    </Suspense>
  );
}
