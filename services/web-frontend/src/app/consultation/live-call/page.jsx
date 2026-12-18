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
    const urlMeetingId = searchParams.get('meetingId') || searchParams.get('roomId') || `TeleHealth${Date.now().toString(36)}`;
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

        const cleanRoom = meetingId.replace(/[^a-zA-Z0-9]/g, '');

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
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col relative overflow-hidden">
      {/* Top Session Status Bar */}
      <header className="px-4 sm:px-6 py-4 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => router.back()}
            className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 text-slate-900 text-lg font-semibold border border-slate-300 transition shrink-0 flex items-center gap-2"
            title="Return to previous screen"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Back</span>
          </button>
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700 shrink-0">
              <Stethoscope className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="text-lg font-bold text-slate-900 flex flex-wrap items-center gap-2">
                <span className="truncate">Call room: {meetingId || 'Loading...'}</span>
                <span className="text-base font-semibold px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-900 border border-emerald-300 flex items-center gap-1.5 shrink-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
                  Video call is live
                </span>
              </div>
              <div className="text-base text-slate-700 truncate">
                You: {userName} ({userRole}) · Patient phone: {phoneNumber}
              </div>
            </div>
          </div>
        </div>

        {/* Recording & note controls */}
        <div className="flex flex-wrap items-center gap-3">
          {recording && (
            <div className="flex items-center gap-2 px-4 min-h-12 rounded-xl bg-red-50 border border-red-300 text-red-900 text-base font-semibold">
              <span className="w-3 h-3 rounded-full bg-red-600 animate-pulse" />
              <span>Recording your microphone</span>
            </div>
          )}

          {isProcessing && (
            <div className="flex items-center gap-2 px-4 min-h-12 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-base font-semibold">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Sending your audio...</span>
            </div>
          )}

          {transcriptionStatus === 'waiting' && (
            <div className="flex items-center gap-2 px-4 min-h-12 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-base font-semibold">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Waiting for the patient's audio...</span>
            </div>
          )}

          {transcriptionStatus === 'transcripting' && (
            <div className="flex items-center gap-2 px-4 min-h-12 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-base font-semibold">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Writing the note...</span>
            </div>
          )}

          {sentToDoctor && (
            <div className="flex items-center gap-2 px-4 min-h-12 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-base font-semibold">
              <CheckCircle2 className="w-5 h-5" />
              <span>Your audio was sent to the doctor's notes.</span>
            </div>
          )}

          {transcriptionStatus === 'successful' && (
            <div className="flex items-center gap-2 px-4 min-h-12 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-base font-semibold">
              <CheckCircle2 className="w-5 h-5" />
              <span>Note is ready</span>
            </div>
          )}

          {!recording && !isProcessing && (
            <button
              type="button"
              onClick={startRecording}
              data-agent-id="livecall.btn.start-scribe"
              data-agent-action="start-recording"
              data-agent-risk="write"
              data-agent-label="Start Ambient Scribe"
              className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-lg flex items-center gap-2 transition"
            >
              <Mic className="w-5 h-5" />
              <span>Start writing the note</span>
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
              className="min-h-12 px-5 rounded-xl bg-red-700 hover:bg-red-800 text-white font-semibold text-lg flex items-center gap-2 transition"
            >
              <Square className="w-5 h-5" />
              <span>Stop and make the note</span>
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
              className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-lg flex items-center gap-2 transition"
            >
              <FileText className="w-5 h-5" />
              <span>View the note</span>
            </button>
          )}
        </div>
      </header>

      {/* Upload / note error */}
      {uploadError && (
        <div className="mx-4 mt-4 px-4 py-3 rounded-xl bg-red-50 border border-red-300 text-red-900 flex flex-wrap items-center justify-between gap-3 z-30">
          <div className="flex items-center gap-2 text-lg">
            <AlertTriangle className="w-6 h-6 text-red-700 shrink-0" />
            <span>
              <strong>Note could not be made.</strong> {uploadError}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => lastRecordingRef.current && processOwnTrack(lastRecordingRef.current)}
              className="min-h-12 px-5 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-lg font-semibold flex items-center gap-2 transition"
            >
              <RefreshCw className="w-5 h-5" />
              Try again
            </button>
            <button
              type="button"
              onClick={() => setUploadError(null)}
              className="min-h-12 px-4 rounded-xl border border-red-300 bg-white text-red-900 text-lg font-semibold flex items-center gap-2 hover:bg-red-100 transition"
              title="Dismiss"
            >
              <X className="w-5 h-5" />
              Close
            </button>
          </div>
        </div>
      )}

      {/* Video area (stays dark so video is easy to see) */}
      <main className="flex-1 min-h-0 w-full bg-slate-50 relative flex flex-col p-4">
        <div
          ref={jitsiContainer}
          className="w-full flex-1 min-h-[360px] bg-black rounded-2xl overflow-hidden"
        />
      </main>

      {/* Note summary modal */}
      {showSummaryModal && scribeResult && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center justify-center text-emerald-900">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-2xl font-bold text-slate-900">Visit note and medicines</h3>
                  <div className="text-base text-slate-700">Made from both microphones</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSummaryModal(false)}
                className="min-h-12 px-5 text-lg font-semibold text-slate-900 rounded-xl bg-white border border-slate-300 hover:bg-slate-100"
              >
                Close
              </button>
            </div>

            {scribeResult.partial && (
              <div className="px-4 py-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-lg">
                {scribeResult.warning || `This note was made from one side only. The ${scribeResult.missingTracks?.[0] || 'other'}'s audio is missing.`}
              </div>
            )}

            {scribeResult.triage && (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="w-5 h-5 text-blue-700" />
                  <span className="text-lg text-slate-900 font-semibold">How urgent:</span>
                  <span className="text-lg font-bold px-3 py-0.5 rounded-full bg-blue-50 text-blue-900 border border-blue-200">
                    {scribeResult.triage.severity || 'Medium'}
                  </span>
                </div>
                <div className="text-base text-slate-700">{scribeResult.triage.rationale}</div>
              </div>
            )}

            {scribeResult.allergyAnalysis?.hasConflict && (
              <div className="p-4 rounded-xl bg-red-50 border border-red-300 flex items-start gap-3">
                <AlertTriangle className="w-6 h-6 text-red-700 shrink-0 mt-0.5" />
                <div>
                  <div className="text-lg font-bold text-red-900">Allergy warning</div>
                  <div className="text-lg text-red-900 mt-1">
                    These medicines may conflict with the patient's allergies: {scribeResult.allergyAnalysis.conflicts.map((c) => c.drug).join(', ')}
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-lg">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="font-bold text-slate-900">Symptoms and diagnosis</div>
                <div className="text-slate-800">
                  <span className="text-slate-900 font-semibold">Diagnosis: </span>
                  {Array.isArray(scribeResult.clinicalData?.diagnosis) && scribeResult.clinicalData.diagnosis.length > 0
                    ? scribeResult.clinicalData.diagnosis.join(', ')
                    : 'Not recorded'}
                </div>
                <div className="text-slate-800">
                  <span className="text-slate-900 font-semibold">Symptoms: </span>
                  {Array.isArray(scribeResult.clinicalData?.symptoms) && scribeResult.clinicalData.symptoms.length > 0
                    ? scribeResult.clinicalData.symptoms.join(', ')
                    : 'Not recorded'}
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="font-bold text-slate-900">Medicines</div>
                {scribeResult.clinicalData?.prescription && scribeResult.clinicalData.prescription.length > 0 ? (
                  <ul className="space-y-1 text-slate-800">
                    {scribeResult.clinicalData.prescription.map((rx, idx) => (
                      <li key={idx} className="flex flex-wrap items-center justify-between gap-2">
                        <span>{rx.medicine || rx.drug} {rx.dosage}</span>
                        <span className="text-slate-700 text-base">{rx.frequency}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="text-slate-700">No medicines in this note</div>
                )}
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-end gap-3">
              {scribeResult.consultationId && (
                <a
                  href={`${BACKEND_BASE_URL}/api/consultation/prescription/pdf/${scribeResult.consultationId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-12 px-5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 text-lg font-semibold flex items-center gap-2 transition"
                >
                  <Download className="w-5 h-5" />
                  <span>Download prescription (PDF)</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => router.push('/patient/records')}
                className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-lg font-semibold transition"
              >
                Go to health records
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
        <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center">
          <div className="flex items-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-blue-700" />
            <span className="text-xl font-medium">Opening the video call room...</span>
          </div>
        </div>
      }
    >
      <VideoCallContent />
    </Suspense>
  );
}
