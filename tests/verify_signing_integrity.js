/**
 * Verifies prescription signing integrity and treating-relationship access control.
 * Plain node + assert, in-memory store, port 8293.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
const Patient = require('../services/api-backend/src/models/Patient');
const ConsultationSummary = require('../services/api-backend/src/models/ConsultationSummary');

const PORT = 8293;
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

const mint = (claims) => jwt.sign(claims, env.JWT_SECRET, { expiresIn: '1h' });
const doctorToken = (email) => mint({ sub: email, email, name: 'Dr Test', role: 'Doctor', roleCode: '02' });
const patientToken = (phone) => mint({ sub: phone, phone, name: 'Patient', role: 'Patient', roleCode: '01' });
const adminToken = () => mint({ sub: 'admin@example.test', email: 'admin@example.test', name: 'Admin', role: 'admin' });

const amoxicillin = { medicine: 'Amoxicillin', dosage: '500mg', frequency: 'Twice daily', duration: '5 days' };
const paracetamol = { medicine: 'Paracetamol', dosage: '500mg', frequency: 'Twice daily', duration: '3 days' };
const clinical = (rx) => ({ symptoms: ['sore throat'], diagnosis: ['Pharyngitis'], prescription: [rx] });

async function main() {
  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(PORT, r));
  const check = (name) => console.log(`  ok  ${name}`);
  try {
    const docA = doctorToken('signing.a@example.test');
    const docB = doctorToken('signing.b@example.test');
    const docC = doctorToken('signing.c@example.test'); // never sees these patients
    const admin = adminToken();
    const phoneAllergic = '9100000001';
    const phoneOther = '9100000002';
    const phoneUntreated = '9100000003';
    await Patient.create({ name: 'Allergic Pat', phone: phoneAllergic, allergies: 'Penicillin' });
    await Patient.create({ name: 'Other Pat', phone: phoneOther, allergies: 'None' });
    await Patient.create({ name: 'Untreated Pat', phone: phoneUntreated, allergies: 'Latex' });

    const draft = (token, phone, rx, extra = {}) => request('/api/consultation/save-note', {
      method: 'POST', token, body: { patientPhone: phone, clinicalData: clinical(rx), ...extra },
    });
    const sign = (token, id, body = {}) => request(`/api/consultation/${id}/sign`, { method: 'POST', token, body });

    // 1. Allergy cannot be removed by the request body.
    const d1 = await draft(docA, phoneAllergic, amoxicillin, { patientAllergies: 'None' });
    assert.strictEqual(d1.status, 200, JSON.stringify(d1.data));
    assert.strictEqual(d1.data.consultation.isSigned, false);
    assert.strictEqual(d1.data.allergyAnalysis.hasConflict, true, 'draft still sees the stored allergy');
    const id1 = d1.data.consultationId;
    const s1 = await sign(docA, id1, { patientAllergies: 'None' });
    assert.strictEqual(s1.status, 400, `sign must stay blocked: ${JSON.stringify(s1.data)}`);
    const v1 = await request('/api/consultation/validate-prescription', {
      method: 'POST', token: docA, body: { items: [amoxicillin], patientPhone: phoneAllergic, patientAllergies: 'None' },
    });
    assert.strictEqual(v1.data.canSign, false, 'validate-prescription also keeps stored allergies');
    check('allergy cannot be removed via request body');

    // 2. Client isSigned / signedAt ignored on save-note, save-draft, PUT.
    const forged = await draft(docA, phoneOther, paracetamol, {
      isSigned: true, signedAt: '2019-01-01T00:00:00Z', allergyOverride: true, overrideReason: 'x',
    });
    assert.strictEqual(forged.status, 200, JSON.stringify(forged.data));
    assert.strictEqual(forged.data.consultation.isSigned, false);
    assert.strictEqual(forged.data.consultation.signedAt, null);
    const noReasonDraft = await draft(docA, phoneOther, paracetamol, { allergyOverride: true });
    assert.strictEqual(noReasonDraft.status, 400, 'override without reason is 400 on save-note too');
    const idOther = forged.data.consultationId;
    const putForge = await request(`/api/consultation/note/${idOther}`, {
      method: 'PUT', token: docA, body: { isSigned: true, signedAt: '2019-01-01T00:00:00Z', clinicalData: clinical(paracetamol) },
    });
    assert.strictEqual(putForge.status, 200);
    assert.strictEqual(putForge.data.consultation.isSigned, false);
    check('client isSigned/signedAt ignored');

    // 3. Empty notes cannot be signed.
    const emptyDx = await request('/api/consultation/save-note', {
      method: 'POST', token: docA,
      body: { patientPhone: phoneOther, clinicalData: { symptoms: ['cough'], diagnosis: [], prescription: [] } },
    });
    const sEmptyDx = await sign(docA, emptyDx.data.consultationId);
    assert.strictEqual(sEmptyDx.status, 400);
    assert(/diagnosis/i.test(sEmptyDx.data.error), sEmptyDx.data.error);
    const emptyBody = await request('/api/consultation/save-note', {
      method: 'POST', token: docA,
      body: { patientPhone: phoneOther, clinicalData: { symptoms: [], diagnosis: ['Cold'], prescription: [] } },
    });
    const sEmptyBody = await sign(docA, emptyBody.data.consultationId);
    assert.strictEqual(sEmptyBody.status, 400);
    assert(/symptom|medicine/i.test(sEmptyBody.data.error), sEmptyBody.data.error);
    const emptyAll = await request('/api/consultation/save-note', {
      method: 'POST', token: docA, body: { patientPhone: phoneOther, clinicalData: {} },
    });
    assert.strictEqual((await sign(docA, emptyAll.data.consultationId)).status, 400);
    check('empty note cannot be signed');

    // 4. Another doctor cannot sign or edit someone else's note.
    assert.strictEqual((await sign(docB, idOther)).status, 403);
    const editByB = await request(`/api/consultation/note/${idOther}`, {
      method: 'PUT', token: docB, body: { clinicalData: clinical(paracetamol) },
    });
    assert.strictEqual(editByB.status, 403);
    const draftByB = await request('/api/consultation/save-draft', {
      method: 'POST', token: docB, body: { consultationId: idOther, clinicalData: clinical(paracetamol) },
    });
    assert.strictEqual(draftByB.status, 403);
    check('another doctor cannot sign or edit a note');

    // 5. Real signing: server clock, signer recorded, re-sign 409.
    const before = Date.now();
    const s2 = await sign(docA, idOther);
    assert.strictEqual(s2.status, 200, JSON.stringify(s2.data));
    assert.strictEqual(s2.data.isSigned, true);
    const at = new Date(s2.data.signedAt).getTime();
    assert(at >= before - 1000 && at <= Date.now() + 1000, 'signedAt comes from the server clock');
    assert.strictEqual(s2.data.consultation.doctor_email_id, 'signing.a@example.test');
    const AuditLog = require('../services/api-backend/src/models/AuditLog');
    const logs = await AuditLog.find({ action: 'SIGN_PRESCRIPTION', resourceId: String(idOther) }).lean();
    assert.strictEqual(logs.length, 1);
    assert.strictEqual(logs[0].details.signedBy, 'signing.a@example.test');
    assert.strictEqual((await sign(docA, idOther)).status, 409, 're-sign is 409');
    check('sign uses server time, records signer, re-sign 409');

    // 6. Signed note is immutable.
    const putSigned = await request(`/api/consultation/note/${idOther}`, {
      method: 'PUT', token: docA, body: { clinicalData: clinical(paracetamol) },
    });
    assert.strictEqual(putSigned.status, 409);
    const draftSigned = await request('/api/consultation/save-draft', {
      method: 'POST', token: docA, body: { consultationId: idOther, clinicalData: clinical(paracetamol) },
    });
    assert.strictEqual(draftSigned.status, 409);
    const noteSigned = await request('/api/consultation/save-note', {
      method: 'POST', token: docA, body: { consultationId: idOther, clinicalData: clinical(paracetamol), isSigned: false },
    });
    assert.strictEqual(noteSigned.status, 409);
    const stillSigned = await ConsultationSummary.findById(idOther).lean();
    assert.strictEqual(stillSigned.isSigned, true);
    check('PUT / save-draft / save-note on a signed note are 409');

    // 7. Override needs a reason; with a reason it signs and the PDF shows it.
    const noReason = await sign(docA, id1, { allergyOverride: true });
    assert.strictEqual(noReason.status, 400);
    assert(/overrideReason/.test(noReason.data.error), noReason.data.error);
    const blankReason = await sign(docA, id1, { allergyOverride: true, overrideReason: '   ' });
    assert.strictEqual(blankReason.status, 400);
    const withReason = await sign(docA, id1, { allergyOverride: true, overrideReason: 'Tolerated amoxicillin before, supervised' });
    assert.strictEqual(withReason.status, 200, JSON.stringify(withReason.data));
    assert.strictEqual(withReason.data.consultation.allergyCheckStatus, 'OVERRIDDEN');
    const ov = await AuditLog.find({ action: 'SIGN_PRESCRIPTION', resourceId: String(id1) }).lean();
    assert.strictEqual(ov[0].details.overrideReason, 'Tolerated amoxicillin before, supervised');
    assert.strictEqual(ov[0].details.overrideBy, 'signing.a@example.test');
    const pdf = await request(`/api/consultation/prescription/pdf/${id1}`, { token: docA });
    assert.strictEqual(pdf.status, 200);
    const pdfText = pdf.buffer.toString('latin1');
    assert(pdfText.includes('ALLERGY OVERRIDE'), 'PDF has an override notice');
    assert(pdfText.includes('Tolerated amoxicillin before, supervised'), 'PDF prints the reason');
    assert(!pdfText.includes('UNSIGNED DRAFT'), 'signed PDF is not a draft');
    check('override requires a reason and is printed on the PDF');

    // 8. Treating relationship.
    const noTreat = [
      await request(`/api/consultation/records/${phoneAllergic}`, { token: docC }),
      await request(`/api/consultation/records/${phoneAllergic}/documents`, { token: docC }),
      await request(`/api/consultation/patient/${phoneAllergic}`, { method: 'PATCH', token: docC, body: { allergies: 'None' } }),
      await request(`/api/consultation/prescription/pdf/${id1}`, { token: docC }),
      await request(`/api/consultation/records/${phoneUntreated}`, { token: docA }),
    ];
    noTreat.forEach((r, i) => assert.strictEqual(r.status, 403, `untreated access #${i} -> ${r.status}`));
    const stored = await Patient.findOne({ phone: phoneAllergic }).lean();
    assert.strictEqual(stored.allergies, 'Penicillin', 'untreated doctor did not change allergies');
    const treated = await request(`/api/consultation/records/${phoneAllergic}`, { token: docA });
    assert.strictEqual(treated.status, 200);
    const patchOk = await request(`/api/consultation/patient/${phoneAllergic}`, {
      method: 'PATCH', token: docA, body: { allergies: 'Penicillin, Sulfa' },
    });
    assert.strictEqual(patchOk.status, 200);
    assert.strictEqual((await request(`/api/consultation/records/${phoneAllergic}`, { token: admin })).status, 200, 'admin keeps access');
    assert.strictEqual((await request(`/api/consultation/prescription/pdf/${id1}`, { token: admin })).status, 200);
    assert.strictEqual((await request(`/api/consultation/records/${phoneAllergic}/documents`, { token: docA })).status, 200);
    check('doctor without a consultation gets 403; treating doctor and admin succeed');

    // 9. Fail closed on an empty phone.
    const emptyPhoneDoc = await request('/api/consultation/records/%20', { token: docA });
    assert.strictEqual(emptyPhoneDoc.status, 403);
    const emptyPhonePatch = await request('/api/consultation/patient/%20', { method: 'PATCH', token: docA, body: { name: 'x' } });
    assert.strictEqual(emptyPhonePatch.status, 403);
    const phoneless = mint({ sub: 'nophone', name: 'No Phone', role: 'Patient', roleCode: '01' });
    assert.strictEqual((await request(`/api/consultation/records/${phoneAllergic}`, { token: phoneless })).status, 403);
    check('empty phone fails closed');

    // 10. Patient-to-patient still blocked, own data allowed.
    const patTok = patientToken(phoneOther);
    assert.strictEqual((await request(`/api/consultation/records/${phoneAllergic}`, { token: patTok })).status, 403);
    assert.strictEqual((await request(`/api/consultation/prescription/pdf/${id1}`, { token: patTok })).status, 403);
    assert.strictEqual((await request(`/api/consultation/patient/${phoneAllergic}`, { method: 'PATCH', token: patTok, body: { allergies: 'None' } })).status, 403);
    assert.strictEqual((await request(`/api/consultation/records/${phoneOther}`, { token: patTok })).status, 200);
    assert.strictEqual((await request(`/api/consultation/prescription/pdf/${idOther}`, { token: patTok })).status, 200);
    check('patient-to-patient access still 403');

    // 11. Patient-started room creates a treating relationship for that doctor only.
    const roomPhone = '9100000004';
    await Patient.create({ name: 'Room Pat', phone: roomPhone, allergies: 'None' });
    const docRoom = doctorToken('signing.room@example.test');
    assert.strictEqual((await request(`/api/consultation/records/${roomPhone}`, { token: docRoom })).status, 403);
    const doctorStarted = await request('/api/consultation/room/create', {
      method: 'POST', token: docRoom, body: { patientPhone: roomPhone },
    });
    assert.strictEqual(doctorStarted.status, 200);
    assert.strictEqual((await request(`/api/consultation/records/${roomPhone}`, { token: docRoom })).status, 403, 'a doctor-started room grants nothing');
    const offlineAttempt = await request('/api/consultation/room/create', {
      method: 'POST', token: patientToken(roomPhone), body: { doctorEmail: 'signing.room@example.test' },
    });
    assert.strictEqual(offlineAttempt.status, 409, 'an offline doctor cannot be called');
    assert.strictEqual(offlineAttempt.data.code, 'DOCTOR_UNAVAILABLE');
    assert.strictEqual((await request(`/api/consultation/records/${roomPhone}`, { token: docRoom })).status, 403, 'a refused call grants nothing');
    require('../modules/telehealth-signaling').DoctorAvailabilityRegistry.setAvailable('signing.room@example.test');
    const patientStarted = await request('/api/consultation/room/create', {
      method: 'POST', token: patientToken(roomPhone), body: { doctorEmail: 'signing.room@example.test' },
    });
    assert.strictEqual(patientStarted.status, 200);
    assert.strictEqual((await request(`/api/consultation/records/${roomPhone}`, { token: docRoom })).status, 200);
    assert.strictEqual((await request(`/api/consultation/records/${roomPhone}`, { token: docC })).status, 403);
    check('patient-started consultation room grants the paired doctor access');

    console.log('verify_signing_integrity: all checks passed');
  } finally {
    await new Promise((r) => server.close(r));
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
