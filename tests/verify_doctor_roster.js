/**
 * Verifies the doctor patient roster, patient history and full-history PDF export.
 * Plain node + assert, in-memory store, port 8383.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
const Patient = require('../services/api-backend/src/models/Patient');
const AuditLog = require('../services/api-backend/src/models/AuditLog');

const PORT = 8383;
const BASE = `http://localhost:${PORT}`;

async function request(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) return { status: res.status, data: await res.json() };
  return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
}

function patientToken(phone) {
  return jwt.sign({ sub: phone, phone, name: 'Test patient', role: 'Patient', roleCode: '01' }, env.JWT_SECRET, { expiresIn: '1h' });
}

async function main() {
  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(PORT, r));
  try {
    const login = await request('/api/auth/demo-login', { method: 'POST', body: { role: 'doctor' } });
    assert.strictEqual(login.status, 200);
    const doctor = login.data.token;

    const phoneA = '9000000001';
    const phoneB = '9000000002';
    const phoneC = '9000000003'; // never seen by the doctor
    await Patient.create({ name: 'Roster Test A', phone: phoneA, allergies: 'Penicillin' });
    // phoneB has no Patient record on purpose: name must be null, never invented.

    const note = (phone, dx, med, isSigned) => request('/api/consultation/save-note', {
      method: 'POST',
      token: doctor,
      body: {
        patientPhone: phone,
        isSigned,
        clinicalData: {
          symptoms: ['cough'],
          diagnosis: [dx],
          vitals: { pulse: '78' },
          prescription: [{ medicine: med, dosage: '500mg', frequency: 'Twice daily', duration: '3 days' }],
        },
      },
    });
    const n1 = await note(phoneA, 'Viral fever', 'Paracetamol', true);
    assert.strictEqual(n1.status, 200, JSON.stringify(n1.data));
    // save-note never signs; only POST /:id/sign does.
    const signed1 = await request(`/api/consultation/${n1.data.consultationId}/sign`, { method: 'POST', token: doctor, body: {} });
    assert.strictEqual(signed1.status, 200, JSON.stringify(signed1.data));
    await new Promise((r) => setTimeout(r, 15));
    const n2 = await note(phoneB, 'Migraine', 'Ibuprofen', false);
    assert.strictEqual(n2.status, 200, JSON.stringify(n2.data));

    // Another doctor's patient (phoneC), written directly.
    const ConsultationSummary = require('../services/api-backend/src/models/ConsultationSummary');
    await ConsultationSummary.create({
      patient_phonenumber: phoneC,
      doctor_email_id: 'other.doctor@example.test',
      summary_data: { diagnosis: ['Asthma'] },
    });

    // Roster
    const roster = await request('/api/doctor/patients', { token: doctor });
    assert.strictEqual(roster.status, 200);
    // The in-memory store may carry its own seeded consultations; only look at this test's patients.
    const mine = new Set([phoneA, phoneB, phoneC]);
    const list = roster.data.patients.filter((p) => mine.has(p.phone));
    assert.deepStrictEqual(list.map((p) => p.phone), [phoneB, phoneA], 'newest first, own patients only');
    assert.strictEqual(list[0].name, null);
    assert.strictEqual(list[1].name, 'Roster Test A');
    assert.strictEqual(list[1].allergies, 'Penicillin');
    assert.strictEqual(list[1].visitCount, 1);
    assert.strictEqual(list[1].lastNoteSigned, true);
    assert.strictEqual(list[0].lastNoteSigned, false);
    assert.deepStrictEqual(list[0].lastDiagnosis, ['Migraine']);

    // Search by name, phone, diagnosis
    const byName = await request('/api/doctor/patients?search=roster%20test', { token: doctor });
    assert.deepStrictEqual(byName.data.patients.map((p) => p.phone), [phoneA]);
    const byPhone = await request(`/api/doctor/patients?search=${phoneB}`, { token: doctor });
    assert.deepStrictEqual(byPhone.data.patients.map((p) => p.phone), [phoneB]);
    const byDx = await request('/api/doctor/patients?search=migraine', { token: doctor });
    assert.deepStrictEqual(byDx.data.patients.map((p) => p.phone), [phoneB]);
    const none = await request('/api/doctor/patients?search=zzzz', { token: doctor });
    assert.strictEqual(none.data.patients.length, 0);
    const limited = await request('/api/doctor/patients?limit=1', { token: doctor });
    assert.strictEqual(limited.data.patients.length, 1);
    assert.strictEqual(limited.data.patients[0].phone, phoneB);

    // History + audit
    const hist = await request(`/api/doctor/patients/${phoneA}/history`, { token: doctor });
    assert.strictEqual(hist.status, 200);
    assert.strictEqual(hist.data.visits.length, 1);
    assert.deepStrictEqual(hist.data.visits[0].diagnosis, ['Viral fever']);
    const audits = await AuditLog.find({ action: 'VIEW_PATIENT_HISTORY' }).lean();
    assert(audits.some((a) => a.resourceId === phoneA), 'history read is audited');

    // Access control
    const pTokA = patientToken(phoneA);
    assert.strictEqual((await request('/api/doctor/patients', { token: pTokA })).status, 403);
    assert.strictEqual((await request('/api/doctor/patients')).status, 401);
    assert.strictEqual((await request(`/api/doctor/patients/${phoneC}/history`, { token: doctor })).status, 403);

    // PDF
    const pdf = await request(`/api/records/${phoneA}/history.pdf`, { token: pTokA });
    assert.strictEqual(pdf.status, 200);
    assert.strictEqual(pdf.buffer.slice(0, 4).toString(), '%PDF');
    assert.strictEqual((await request(`/api/records/${phoneB}/history.pdf`, { token: pTokA })).status, 403);
    const docPdf = await request(`/api/records/${phoneB}/history.pdf`, { token: doctor });
    assert.strictEqual(docPdf.buffer.slice(0, 4).toString(), '%PDF');
    assert.strictEqual((await request(`/api/records/${phoneC}/history.pdf`, { token: doctor })).status, 403);

    console.log('verify_doctor_roster: all checks passed');
  } finally {
    await new Promise((r) => server.close(r));
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
