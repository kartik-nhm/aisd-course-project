/**
 * Module 3: Clinical AI Scribe
 * File: mergeTracks.js
 *
 * Pure function that merges per-speaker transcripts (each participant recorded
 * only their own microphone) into one "Doctor: ... / Patient: ..." conversation
 * in time order. No I/O, no invented text.
 */

const ROLE_LABELS = { doctor: 'Doctor', patient: 'Patient' };
const ROLE_ORDER = ['doctor', 'patient'];

/**
 * @param {Array<{speakerRole:string, recordingStartedAt:number, text?:string,
 *   segments?:Array<{text:string,start:number,end?:number}>}>} tracks
 *   recordingStartedAt is epoch ms; segment start/end are seconds from that start.
 * @returns {{transcript:string, lines:Array, present:string[], missing:string[], partial:boolean}}
 */
function mergeTracks(tracks = []) {
  const lines = [];
  const present = new Set();

  for (const track of Array.isArray(tracks) ? tracks : []) {
    const role = String(track?.speakerRole || '').toLowerCase();
    if (!ROLE_LABELS[role]) continue;
    const base = Number(track.recordingStartedAt);
    if (!Number.isFinite(base)) continue;

    const segs = Array.isArray(track.segments)
      ? track.segments.filter((s) => String(s?.text || '').trim() && Number.isFinite(Number(s.start)))
      : [];
    const parts = segs.length
      ? segs.map((s) => ({ text: String(s.text).trim(), at: base + Number(s.start) * 1000 }))
      : String(track.text || '').trim()
        ? [{ text: String(track.text).trim(), at: base }]
        : [];
    if (parts.length === 0) continue;

    present.add(role);
    for (const p of parts) lines.push({ role, label: ROLE_LABELS[role], text: p.text, at: p.at });
  }

  lines.sort((a, b) => a.at - b.at || ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));

  // Join consecutive lines from the same speaker into one turn.
  const turns = [];
  for (const line of lines) {
    const last = turns[turns.length - 1];
    if (last && last.role === line.role) last.text += ` ${line.text}`;
    else turns.push({ ...line });
  }

  const missing = ROLE_ORDER.filter((r) => !present.has(r));
  return {
    transcript: turns.map((t) => `${t.label}: ${t.text}`).join('\n'),
    lines: turns,
    present: ROLE_ORDER.filter((r) => present.has(r)),
    missing,
    partial: present.size > 0 && missing.length > 0,
  };
}

module.exports = { mergeTracks, ROLE_LABELS };
