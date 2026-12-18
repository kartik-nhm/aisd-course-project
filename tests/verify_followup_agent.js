/**
 * Verifies the follow-up agent: planning on signing, scheduled check-ins, reply
 * assessment, escalation rules, red-flag safety notice, doctor inbox and access control.
 * Plain node + assert, in-memory store, model disabled (keyword rules), port 8294.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
env.TOKENLAB_API_KEY = ''; // deterministic: no model calls
process.env.FOLLOWUP_OFFSETS_HOURS = '24,72,168';
const Patient = require('../services/api-backend/src/models/Patient');

const PORT = 8294;
const BASE = `http://localhost:${PORT}`;
const HOUR = 3600 * 1000;

async function request(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const mint = (claims) => jwt.sign(claims, env.JWT_SECRET, { expiresIn: '1h' });
const doctorToken = (email) => mint({ sub: email, email, name: 'Dr Test', role: 'Doctor', roleCode: '02' });
const patientToken = (phone) => mint({ sub: phone, phone, name: 'Patient', role: 'Patient', roleCode: '01' });
const adminToken = () => mint({ sub: 'admin@example.test', email: 'admin@example.test', name: 'Admin', role: 'admin' });

const paracetamol = { medicine: 'Paracetamol', dosage: '500mg', frequency: 'Twice daily', duration: '3 days' };

async function main() {
  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(PORT, r));
  const ok = (name) => console.log(`  ok  ${name}`);
  try {
    const doc = doctorToken('followup.a@example.test');
    const otherDoc = doctorToken('followup.b@example.test');
    const admin = adminToken();
    const phones = { a: '9200000001', b: '9200000002', c: '9200000003' };
    for (const [k, phone] of Object.entries(phones)) await Patient.create({ name: `FU ${k}`, phone, allergies: 'None' });

    const signNote = async (phone) => {
      const d = await request('/api/consultation/save-note', {
        method: 'POST', token: doc,
        body: { patientPhone: phone, clinicalData: { symptoms: ['fever'], diagnosis: ['Viral fever'], prescription: [paracetamol] } },
      });
      assert.strictEqual(d.status, 200, JSON.stringify(d.data));
      const s = await request(`/api/consultation/${d.data.consultationId}/sign`, { method: 'POST', token: doc, body: {} });
      assert.strictEqual(s.status, 200, JSON.stringify(s.data));
      return s.data;
    };
    const mine = async (phone) => (await request('/api/followups/mine', { token: patientToken(phone) })).data.followUps;
    const run = (hours, base) => request('/api/followups/run', { method: 'POST', token: admin, body: { asOf: new Date(base + hours * HOUR).toISOString() } });

    // 1. Signing plans three check-ins; nothing is visible to answer yet.
    const signedA = await signNote(phones.a);
    const t0 = new Date(signedA.signedAt).getTime();
    let listA = await mine(phones.a);
    assert.strictEqual(listA.length, 1);
    assert.strictEqual(listA[0].checkIns.length, 3);
    assert.ok(listA[0].checkIns.every((c) => c.status === 'PENDING' && c.question === ''));
    assert.deepStrictEqual(listA[0].medicines, ['Paracetamol']);
    ok('signing plans three check-ins, questions hidden until due');

    // 2. Not due yet.
    const early = await request(`/api/followups/${listA[0].id}/checkins/0/reply`, { method: 'POST', token: patientToken(phones.a), body: { text: 'better' } });
    assert.strictEqual(early.status, 409);
    ok('reply before the check-in is open is refused');

    // 3. Scheduler opens the first check-in.
    const tick1 = await run(25, t0);
    assert.strictEqual(tick1.status, 200);
    assert.strictEqual(tick1.data.sent, 1);
    listA = await mine(phones.a);
    assert.strictEqual(listA[0].checkIns[0].status, 'SENT');
    assert.ok(/Viral fever/.test(listA[0].checkIns[0].question) && /Paracetamol/.test(listA[0].checkIns[0].question));
    ok('scheduler opens a due check-in with a personal question');

    // 4. Access control.
    const stranger = await request(`/api/followups/${listA[0].id}/checkins/0/reply`, { method: 'POST', token: patientToken(phones.b), body: { text: 'hi' } });
    assert.strictEqual(stranger.status, 404);
    const nonAdminRun = await request('/api/followups/run', { method: 'POST', token: doc, body: {} });
    assert.strictEqual(nonAdminRun.status, 403);
    const tooLong = await request(`/api/followups/${listA[0].id}/checkins/0/reply`, { method: 'POST', token: patientToken(phones.a), body: { text: 'x'.repeat(1001) } });
    assert.strictEqual(tooLong.status, 400);
    const anon = await request('/api/followups/mine');
    assert.strictEqual(anon.status, 401);
    ok('other patients, non-admin scheduler runs, oversized replies and anonymous calls are refused');

    // 5. A worsening reply escalates to the treating doctor.
    const r1 = await request(`/api/followups/${listA[0].id}/checkins/0/reply`, { method: 'POST', token: patientToken(phones.a), body: { text: 'I am feeling worse and I stopped taking the medicine' } });
    assert.strictEqual(r1.status, 200, JSON.stringify(r1.data));
    assert.strictEqual(r1.data.doctorNotified, true);
    assert.strictEqual(r1.data.safetyNotice, null);
    const again = await request(`/api/followups/${listA[0].id}/checkins/0/reply`, { method: 'POST', token: patientToken(phones.a), body: { text: 'better' } });
    assert.strictEqual(again.status, 409);
    let inbox = await request('/api/followups/doctor/inbox', { token: doc });
    assert.strictEqual(inbox.data.needsAttention.length, 1);
    const item = inbox.data.needsAttention[0];
    assert.strictEqual(item.escalation.level, 'review');
    assert.strictEqual(item.checkIns[0].assessment.trend, 'worse');
    assert.strictEqual(item.checkIns[0].assessment.adherence, 'stopped');
    const otherInbox = await request('/api/followups/doctor/inbox', { token: otherDoc });
    assert.strictEqual(otherInbox.data.needsAttention.length, 0);
    ok('worse + stopped medicine escalates to the treating doctor only, one answer per check-in');

    // 6. A danger sign upgrades to urgent and shows the patient a safety notice immediately.
    await run(73, t0);
    const r2 = await request(`/api/followups/${listA[0].id}/checkins/1/reply`, { method: 'POST', token: patientToken(phones.a), body: { text: 'I have severe chest pain and cannot breathe' } });
    assert.strictEqual(r2.status, 200, JSON.stringify(r2.data));
    assert.ok(r2.data.safetyNotice, 'patient gets a safety notice');
    assert.strictEqual(r2.data.safetyNotice.isEmergency, true);
    inbox = await request('/api/followups/doctor/inbox', { token: doc });
    assert.strictEqual(inbox.data.needsAttention[0].escalation.level, 'urgent');
    assert.strictEqual(inbox.data.needsAttention[0].checkIns[1].assessment.source, 'red-flag');
    ok('danger sign gives an immediate safety notice and raises the flag to urgent');

    // 7. Doctor acknowledges once.
    const ack = await request(`/api/followups/${item.id}/acknowledge`, { method: 'POST', token: doc, body: { note: 'Called the patient' } });
    assert.strictEqual(ack.status, 200, JSON.stringify(ack.data));
    assert.strictEqual(ack.data.followUp.escalation.doctorNote, 'Called the patient');
    const ack2 = await request(`/api/followups/${item.id}/acknowledge`, { method: 'POST', token: doc, body: {} });
    assert.strictEqual(ack2.status, 409);
    const wrongDoc = await request(`/api/followups/${item.id}/acknowledge`, { method: 'POST', token: otherDoc, body: {} });
    assert.strictEqual(wrongDoc.status, 404);
    ok('doctor acknowledges with a note; repeat and wrong-doctor calls are refused');

    // 8. A patient who gets better is not escalated.
    const signedB = await signNote(phones.b);
    const tb = new Date(signedB.signedAt).getTime();
    await run(25, tb);
    const listB = await mine(phones.b);
    const idB = listB.find((f) => f.consultationId === String(signedB.consultationId)).id;
    const rb = await request(`/api/followups/${idB}/checkins/0/reply`, { method: 'POST', token: patientToken(phones.b), body: { text: 'Much better, taking the medicine regularly' } });
    assert.strictEqual(rb.data.doctorNotified, false);
    ok('a recovering patient is not escalated');

    // 9. A silent patient is flagged after two missed check-ins.
    const signedC = await signNote(phones.c);
    const tc = new Date(signedC.signedAt).getTime();
    await run(25, tc);
    await run(73, tc);
    let ibx = await request('/api/followups/doctor/inbox', { token: doc });
    assert.ok(!ibx.data.needsAttention.some((f) => f.patientPhone === phones.c), 'one missed check-in is not enough');
    await run(121, tc);
    ibx = await request('/api/followups/doctor/inbox', { token: doc });
    const silent = ibx.data.needsAttention.find((f) => f.patientPhone === phones.c);
    assert.ok(silent, 'two missed check-ins escalate');
    assert.ok(/not answered/.test(silent.escalation.reason));
    ok('two unanswered check-ins flag a silent patient');

    console.log('\nAll follow-up agent checks passed.');
  } finally {
    await new Promise((r) => server.close(r));
  }
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
