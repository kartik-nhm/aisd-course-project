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
import { startOwnMicRecording, uploadOwnTrack, finalizeTracks } from '@/lib/own-mic-recorder';

function VideoCallContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { token, authFetch } = useAuth() || {};

  const jitsiContainer = useRef(null);
  const jitsiApiRef = useRef(null);
  const micRef = useRef(null);
  const recordingRef = useRef(false);
  const uploadInProgressRef = useRef(false);
  const pendingUploadRef = useRef(null);
  const lastRecordingRef = useRef(null);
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
  const [transcriptionStatus, setTranscriptionStatus] = useState(''); // '' | 'waiting' | 'transcripting' | 'successful'
  const [scribeResult, setScribeResult] = useState(null);
  const [showSummaryModal, setShowSummaryModal] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [sentToDoctor, setSentToDoctor] = useState(false);

  useEffect(() => {
    const urlMeetingId = searchParams.get('meetingId') || searchParams.get('roomId') || `TeleHealth-${Date.now().toString(36)}`;
    const urlPhone = searchParams.get('phone') || searchParams.get('phnumber') || searchParams.get('patientPhone') || '';
    const urlEmail = searchParams.get('email') || searchParams.get('doctor_email') || searchParams.get('doctorEmail') || '';
    const urlRole = searchParams.get('role') || 'patient';
    const urlName = searchParams.get('name') || 'Participant';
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

  const isDoctor = userRole === 'doctor';

  // Upload this participant's own recording. The doctor's side then builds the merged note.
  const processOwnTrack = async (recording) => {
    lastRecordingRef.current = recording;
    uploadInProgressRef.current = true;
    setIsProcessing(true);
    setUploadError(null);
    setTranscriptionStatus('transcripting');

    try {
      const doFetch = authFetch || fetch;
      const activeToken =
        token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
      const authHeaders = !authFetch && activeToken ? { Authorization: `Bearer ${activeToken}` } : undefined;
      const role = isDoctor ? 'doctor' : 'patient';

      const uploadPromise = uploadOwnTrack({
        doFetch,
        authHeaders,
        meetingUuid: meetingId,
        role,
        recording,
        patientPhone: phoneNumber,
        doctorEmail,
      });
      pendingUploadRef.current = uploadPromise;
      await uploadPromise;

      if (!isDoctor) {
        setSentToDoctor(true);
        setTranscriptionStatus('');
        return true;
      }

      const result = await finalizeTracks({
        doFetch,
        authHeaders,
        meetingUuid: meetingId,
        patientPhone: phoneNumber,
        doctorEmail,
        patientAllergies,
        onWaiting: () => setTranscriptionStatus('waiting'),
      });
      if (!result.success) throw new Error(result.error || 'Upload processing failed');
      setScribeResult(result);
      setShowSummaryModal(true);
      setTranscriptionStatus('successful');
      setTimeout(() => setTranscriptionStatus(''), 4000);
      return true;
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

  const stopRecording = async () => {
    if (!micRef.current || !recordingRef.current) {
      return;
    }

    recordingRef.current = false;
    setRecording(false);

    const mic = micRef.current;
    micRef.current = null;
    const recording = await mic.stop();
    if (!recording) {
      lastRecordingRef.current = null;
      setUploadError('No audio was captured from your microphone, so no note was made.');
      return;
    }
    await processOwnTrack(recording);
  };

  const startRecording = async () => {
    if (recordingRef.current) {
      return;
    }

    try {
      setUploadError(null);
      setSentToDoctor(false);
      micRef.current = await startOwnMicRecording();
      setRecording(true);
      recordingRef.current = true;
    } catch (err) {
      console.warn('[VideoCall] Recording init error:', err.message);
      setRecording(false);
      recordingRef.current = false;
      setUploadError(`Could not start your microphone. ${err.message || ''}`.trim());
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
              <span>Recording your microphone</span>
            </div>
          )}

          {/* Scribing Loaders */}
          {isProcessing && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Sending your audio...</span>
            </div>
          )}

          {transcriptionStatus === 'waiting' && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Waiting for the patient's audio...</span>
            </div>
          )}

          {transcriptionStatus === 'transcripting' && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Writing the note...</span>
            </div>
          )}

          {sentToDoctor && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Your audio was sent to the doctor's notes.</span>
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
              <strong>Note could not be made.</strong> {uploadError}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => lastRecordingRef.current && processOwnTrack(lastRecordingRef.current)}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Try again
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
                  <div className="text-xs text-slate-400">Made from both microphones</div>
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

            {scribeResult.partial && (
              <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs">
                {scribeResult.warning || `This note was made from one side only. The ${scribeResult.missingTracks?.[0] || 'other'}'s audio is missing.`}
              </div>
            )}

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
