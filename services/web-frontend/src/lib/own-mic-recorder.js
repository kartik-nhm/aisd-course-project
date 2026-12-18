// Each participant records only their own microphone. The server merges both tracks.
import { BACKEND_BASE_URL } from '@/lib/runtime-config';

const PREFERRED_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

/**
 * Starts recording the local microphone.
 * Returns { startedAt, stop } where stop() resolves to
 * { blob, startedAt, mimeType } or null when nothing was captured.
 * startedAt is the epoch time in milliseconds when recording began.
 */
export async function startOwnMicRecording() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      'Browser microphone capture requires HTTPS or http://localhost (blocked on plain HTTP LAN IPs).'
    );
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('No microphone was found.');
  }

  const mimeType =
    typeof MediaRecorder !== 'undefined'
      ? PREFERRED_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || ''
      : '';
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  const handle = { startedAt: Date.now() };

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  recorder.onstart = () => {
    handle.startedAt = Date.now();
  };

  const finished = new Promise((resolve) => {
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (chunks.length === 0) return resolve(null);
      const type = recorder.mimeType || mimeType || 'audio/webm';
      resolve({ blob: new Blob(chunks, { type }), startedAt: handle.startedAt, mimeType: type });
    };
    recorder.onerror = () => {
      stream.getTracks().forEach((t) => t.stop());
      resolve(null);
    };
  });

  recorder.start(1000);
  handle.stop = () => {
    if (recorder.state === 'recording') recorder.stop();
    else if (recorder.state === 'inactive') return Promise.resolve(null);
    return finished;
  };
  return handle;
}

async function readError(response) {
  const body = await response.json().catch(() => ({}));
  return body.error || `HTTP ${response.status}: ${response.statusText}`;
}

/** Sends this participant's own recording. role is 'doctor' or 'patient'. */
export async function uploadOwnTrack({ doFetch, authHeaders, meetingUuid, role, recording, patientPhone, doctorEmail }) {
  const ext = recording.mimeType.includes('mp4') ? 'm4a' : recording.mimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('audio', new File([recording.blob], `${role}_${meetingUuid}.${ext}`, { type: recording.mimeType }));
  form.append('meetingUuid', meetingUuid);
  form.append('speakerRole', role);
  form.append('recordingStartedAt', String(recording.startedAt));
  if (patientPhone) form.append('patientPhone', patientPhone);
  if (doctorEmail) form.append('doctorEmail', doctorEmail);

  const response = await doFetch(`${BACKEND_BASE_URL}/api/consultation/process-audio-track`, {
    method: 'POST',
    ...(authHeaders ? { headers: authHeaders } : {}),
    body: form,
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Doctor side: merges both tracks and builds the note. While the patient's track has not
 * arrived it asks again every few seconds for up to waitMs, then finalizes with what exists.
 * The result has partial: true and missingTracks when only one side was received.
 */
export async function finalizeTracks({
  doFetch,
  authHeaders,
  meetingUuid,
  patientPhone,
  doctorEmail,
  patientAllergies,
  waitMs = 30000,
  intervalMs = 3000,
  onWaiting,
}) {
  const post = async (extra) => {
    const response = await doFetch(`${BACKEND_BASE_URL}/api/consultation/finalize-tracks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(authHeaders || {}) },
      body: JSON.stringify({
        meetingUuid,
        ...(patientPhone ? { patientPhone } : {}),
        ...(doctorEmail ? { doctorEmail } : {}),
        ...(patientAllergies ? { patientAllergies } : {}),
        ...extra,
      }),
    });
    return response;
  };

  const deadline = Date.now() + waitMs;
  for (;;) {
    const response = await post({ requireBoth: true });
    if (response.ok && response.status !== 202) return response.json();
    const waiting = response.status === 202 || response.status === 404;
    if (!waiting) throw new Error(await readError(response));
    if (Date.now() + intervalMs > deadline) break;
    if (onWaiting) onWaiting();
    await sleep(intervalMs);
  }

  const last = await post({});
  if (!last.ok) throw new Error(await readError(last));
  return last.json();
}
