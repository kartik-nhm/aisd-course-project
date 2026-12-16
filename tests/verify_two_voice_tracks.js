const assert = require('assert');
const { mergeTracks } = require('../modules/clinical-ai-scribe/mergeTracks');

const T0 = 1_700_000_000_000;

// Interleaves by absolute time, with different recording start times.
let r = mergeTracks([
  { speakerRole: 'patient', recordingStartedAt: T0 + 2000, segments: [
    { text: 'I have a fever.', start: 0.5, end: 2 },       // T0+2.5s
    { text: 'Since two days.', start: 6, end: 7 },          // T0+8s
  ] },
  { speakerRole: 'doctor', recordingStartedAt: T0, segments: [
    { text: 'What brings you in?', start: 0, end: 2 },      // T0
    { text: 'How long?', start: 4, end: 5 },                // T0+4s
    { text: 'Take paracetamol.', start: 10, end: 12 },      // T0+10s
  ] },
]);
assert.strictEqual(r.transcript, [
  'Doctor: What brings you in?',
  'Patient: I have a fever.',
  'Doctor: How long?',
  'Patient: Since two days.',
  'Doctor: Take paracetamol.',
].join('\n'));
assert.strictEqual(r.partial, false);
assert.deepStrictEqual(r.missing, []);

// Consecutive same-speaker segments join into one turn.
r = mergeTracks([{ speakerRole: 'doctor', recordingStartedAt: T0, segments: [
  { text: 'Hello.', start: 0 }, { text: 'Please sit.', start: 1 } ] },
  { speakerRole: 'patient', recordingStartedAt: T0, segments: [{ text: 'Thanks.', start: 3 }] }]);
assert.strictEqual(r.transcript, 'Doctor: Hello. Please sit.\nPatient: Thanks.');

// One track only: partial, names the missing side.
r = mergeTracks([{ speakerRole: 'patient', recordingStartedAt: T0, segments: [{ text: 'My head hurts.', start: 1 }] }]);
assert.strictEqual(r.transcript, 'Patient: My head hurts.');
assert.strictEqual(r.partial, true);
assert.deepStrictEqual(r.missing, ['doctor']);

// Track without segments falls back to its whole text at the recording start.
r = mergeTracks([
  { speakerRole: 'doctor', recordingStartedAt: T0 + 5000, text: 'Take rest.' },
  { speakerRole: 'patient', recordingStartedAt: T0, text: 'I feel weak.' },
]);
assert.strictEqual(r.transcript, 'Patient: I feel weak.\nDoctor: Take rest.');

// Ties go to the doctor first; unknown roles, bad times and empty text are ignored.
r = mergeTracks([
  { speakerRole: 'patient', recordingStartedAt: T0, segments: [{ text: 'B', start: 0 }] },
  { speakerRole: 'doctor', recordingStartedAt: T0, segments: [{ text: 'A', start: 0 }] },
  { speakerRole: 'nurse', recordingStartedAt: T0, segments: [{ text: 'X', start: 0 }] },
  { speakerRole: 'doctor', recordingStartedAt: 'bad', segments: [{ text: 'Y', start: 0 }] },
]);
assert.strictEqual(r.transcript, 'Doctor: A\nPatient: B');

// No tracks: empty, nothing invented.
for (const input of [[], undefined, [{ speakerRole: 'doctor', recordingStartedAt: T0, segments: [], text: '  ' }]]) {
  r = mergeTracks(input);
  assert.strictEqual(r.transcript, '');
  assert.strictEqual(r.partial, false);
  assert.deepStrictEqual(r.present, []);
}

console.log('verify_two_voice_tracks: all assertions passed');

// Word timings are grouped into phrases at pauses (shape taken from a real Sarvam job output).
const { extractSegments } = require('../modules/clinical-ai-scribe/sarvamStt');
const segs = extractSegments({ words: [
  { text: 'Hello,', start: 0.011, end: 0.5 }, { text: 'what', start: 0.7, end: 0.9 },
  { text: 'Please', start: 11.995, end: 12.2 }, { text: 'sit.', start: 12.3, end: 12.6 },
] });
assert.deepStrictEqual(segs, [
  { text: 'Hello, what', start: 0.011, end: 0.9 },
  { text: 'Please sit.', start: 11.995, end: 12.6 },
]);
assert.deepStrictEqual(extractSegments({ segments: [{ text: 'a b', start: 1, end: 2 }] }), [{ text: 'a b', start: 1, end: 2 }]);
assert.deepStrictEqual(extractSegments({ transcript: 'x', timestamps: null }), []);
console.log('verify_two_voice_tracks: sarvam segment parsing passed');
