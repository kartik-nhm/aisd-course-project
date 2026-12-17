/**
 * End-to-End Verification Suite for Milestone 90%
 * Tests Auth & RBAC, Clinical Safety & PDF, STOMP Live Signaling,
 * EHR Persistence/Documents/Audit Logs, Pharmacy Inventory CRUD & Alert Lifecycle,
 * and Chatbot Safety & Clarification against an isolated Express + STOMP server.
 */

const assert = require('assert');
const http = require('http');
const WebSocket = require('ws');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
const Otp = require('../services/api-backend/src/models/Otp');
const ConsultationSummary = require('../services/api-backend/src/models/ConsultationSummary');
const PharmacyAlert = require('../services/api-backend/src/models/PharmacyAlert');
const ChatQueryLog = require('../services/api-backend/src/models/ChatQueryLog');

const {
  TelehealthStompBroker,
  parseStompFrame,
  serializeStompFrame,
} = require('../modules/telehealth-signaling');
const { validateAndSanitizePrescription } = require('../modules/prescription-generator');

const TEST_PORT = 8998;
const BASE_URL = `http://localhost:${TEST_PORT}`;
const WS_URL = `ws://localhost:${TEST_PORT}/telehealth-ws`;

async function request(path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== null && body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers: reqHeaders, body: payload });
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return { status: res.status, headers: res.headers, data: await res.json() };
  }
  const arrayBuf = await res.arrayBuffer();
  return { status: res.status, headers: res.headers, buffer: Buffer.from(arrayBuf) };
}

function createStompClient(url, connectHeaders) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];
    let frameBuffer = '';
    let settled = false;

    function dispatchFrame(frame) {
      if (frame.command === 'CONNECTED' && !settled) {
        settled = true;
        resolve(client);
        return;
      }
      if (frame.command === 'ERROR' && !settled) {
        settled = true;
        reject(new Error(`STOMP ERROR: ${frame.headers?.message || ''} ${frame.body || ''}`));
        return;
      }
      if (frame.command === 'MESSAGE') {
        for (let i = 0; i < waiters.length; i += 1) {
          if (waiters[i].predicate(frame)) {
            const [w] = waiters.splice(i, 1);
            clearTimeout(w.timer);
            w.resolve(frame);
            return;
          }
        }
        messages.push(frame);
      }
    }

    const client = {
      ws,
      subscribe(destination, id = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`) {
        ws.send(serializeStompFrame('SUBSCRIBE', { id, destination }, ''));
        return id;
      },
      send(destination, bodyObj) {
        const bodyStr = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
        ws.send(
          serializeStompFrame(
            'SEND',
            { destination, 'content-type': 'application/json' },
            bodyStr
          )
        );
      },
      waitForMessage(predicate, timeoutMs = 4000) {
        const idx = messages.findIndex(predicate);
        if (idx !== -1) {
          return Promise.resolve(messages.splice(idx, 1)[0]);
        }
        return new Promise((resMsg, rejMsg) => {
          const entry = {
            predicate,
            resolve: resMsg,
            timer: setTimeout(() => {
              const pos = waiters.indexOf(entry);
              if (pos !== -1) waiters.splice(pos, 1);
              rejMsg(new Error(`Timed out waiting for STOMP MESSAGE (${timeoutMs}ms)`));
            }, timeoutMs),
          };
          waiters.push(entry);
        });
      },
      close() {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(serializeStompFrame('DISCONNECT', {}, ''));
          }
          ws.close();
        } catch (_e) {
          // ignore
        }
      },
    };

    ws.on('open', () => {
      ws.send(
        serializeStompFrame(
          'CONNECT',
          { 'accept-version': '1.2', host: 'localhost', ...connectHeaders },
          ''
        )
      );
    });

    ws.on('message', (data) => {
      frameBuffer += data.toString('utf8');
      const parts = frameBuffer.split('\u0000');
      frameBuffer = parts.pop() || '';
      for (const raw of parts) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        dispatchFrame(parseStompFrame(trimmed));
      }
    });

    ws.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function runMilestone90Verification() {
  console.log('================================================================');
  console.log('   SMART TELEHEALTH PLATFORM - MILESTONE 90% VERIFICATION SUITE  ');
  console.log('================================================================\n');

  enableInMemoryFallback();

  const server = http.createServer(app);
  const stompBroker = new TelehealthStompBroker({
    httpServer: server,
    path: '/telehealth-ws',
    jwtSecret: env.JWT_SECRET,
  });
  app.set('stompBroker', stompBroker);

  await new Promise((resolve) => server.listen(TEST_PORT, resolve));

  let passedSections = 0;
  const totalSections = 6;
  const failures = [];

  try {
    // -----------------------------------------------------------------
    // 1. Auth & RBAC
    // -----------------------------------------------------------------
    let patientToken;
    let doctorToken;
    let pharmacistToken;

    try {
      console.log('▶ [1/6] Verifying Auth & RBAC...');

      const patLogin = await request('/api/auth/demo-login', { method: 'POST', body: { role: 'patient' } });
      assert.strictEqual(patLogin.status, 200);
      assert.strictEqual(patLogin.data.success, true);
      assert(patLogin.data.token, 'Patient JWT issued');
      assert.strictEqual(patLogin.data.user.roleCode, '01');
      patientToken = patLogin.data.token;

      const docLogin = await request('/api/auth/demo-login', { method: 'POST', body: { role: 'doctor' } });
      assert.strictEqual(docLogin.status, 200);
      assert.strictEqual(docLogin.data.user.roleCode, '02');
      doctorToken = docLogin.data.token;

      const pharLogin = await request('/api/auth/demo-login', { method: 'POST', body: { role: 'pharmacist' } });
      assert.strictEqual(pharLogin.status, 200);
      assert.strictEqual(pharLogin.data.user.roleCode, '03');
      pharmacistToken = pharLogin.data.token;

      // /api/auth/me
      const unauthMe = await request('/api/auth/me');
      assert.strictEqual(unauthMe.status, 401, 'Unauthenticated /me returns 401');

      const patMe = await request('/api/auth/me', { token: patientToken });
      assert.strictEqual(patMe.status, 200);
      assert.strictEqual(patMe.data.user.email, 'kartik@telehealth.org');
      assert.strictEqual(patMe.data.user.role, 'Patient');

      const docMe = await request('/api/auth/me', { token: doctorToken });
      assert.strictEqual(docMe.status, 200);
      assert.strictEqual(docMe.data.user.email, 'dr.priya@telehealth.org');

      // Duplicate phone signup -> 409
      const dupSignup = await request('/api/auth/signup', {
        method: 'POST',
        body: {
          name: 'Duplicate Phone User',
          email: 'unique-email-90@telehealth.org',
          password: 'Password@123',
          phone: '9876543210',
          role: '01',
        },
      });
      assert.strictEqual(dupSignup.status, 409, 'Duplicate phone signup returns 409');

      // Expired OTP verify -> 400
      const otpEmail = 'expired-otp-test@telehealth.org';
      const otpSend = await request('/api/auth/otp/send', { method: 'POST', body: { email: otpEmail } });
      assert.strictEqual(otpSend.status, 200);
      await Otp.updateOne(
        { username: otpEmail },
        { $set: { expiresAt: new Date(Date.now() - 60 * 1000) } }
      );
      const otpRecord = await Otp.findOne({ username: otpEmail }).lean();
      assert(otpRecord && otpRecord.otp, 'OTP record exists before verification');

      const otpVerify = await request('/api/auth/otp/verify', {
        method: 'POST',
        body: { email: otpEmail, otp: otpRecord.otp },
      });
      assert.strictEqual(otpVerify.status, 400, 'Expired OTP rejected with 400');
      assert.strictEqual(otpVerify.data.valid, false);

      // Unauthenticated (401) & Wrong-role (403) checks on protected endpoints
      assert.strictEqual(
        (await request('/api/pharmacy/inventory/items', { method: 'POST', body: { medicineName: 'Test', quantity: 1 } })).status,
        401,
        'POST /inventory/items rejects unauthenticated with 401'
      );
      assert.strictEqual(
        (await request('/api/pharmacy/inventory/items', { method: 'POST', token: patientToken, body: { medicineName: 'Test', quantity: 1 } })).status,
        403,
        'POST /inventory/items rejects patient with 403'
      );
      assert.strictEqual(
        (await request('/api/pharmacy/inventory/items', { method: 'POST', token: doctorToken, body: { medicineName: 'Test', quantity: 1 } })).status,
        403,
        'POST /inventory/items rejects doctor with 403'
      );

      assert.strictEqual(
        (await request('/api/pharmacy/alerts/alert-none/status', { method: 'PATCH', body: { status: 'ACKNOWLEDGED' } })).status,
        401,
        'PATCH /alerts/:id/status rejects unauthenticated with 401'
      );
      assert.strictEqual(
        (await request('/api/pharmacy/alerts/alert-none/status', { method: 'PATCH', token: patientToken, body: { status: 'ACKNOWLEDGED' } })).status,
        403,
        'PATCH /alerts/:id/status rejects patient with 403'
      );

      assert.strictEqual(
        (await request('/api/consultation/records/9876543210/documents', {
          method: 'POST',
          body: { fileName: 'a.pdf', fileUrl: 'data:application/pdf;base64,AA==' },
        })).status,
        401,
        'POST /documents rejects unauthenticated with 401'
      );
      assert.strictEqual(
        (await request('/api/consultation/records/9876543210/documents', {
          method: 'POST',
          token: pharmacistToken,
          body: { fileName: 'a.pdf', fileUrl: 'data:application/pdf;base64,AA==' },
        })).status,
        403,
        'POST /documents rejects pharmacist with 403'
      );

      assert.strictEqual(
        (await request('/api/consultation/records/9876543210/documents/nonexistent-uuid', { method: 'DELETE' })).status,
        401,
        'DELETE /documents/:uuid rejects unauthenticated with 401'
      );
      assert.strictEqual(
        (await request('/api/consultation/records/9876543210/documents/nonexistent-uuid', { method: 'DELETE', token: pharmacistToken })).status,
        403,
        'DELETE /documents/:uuid rejects pharmacist with 403'
      );

      assert.strictEqual(
        (await request('/api/consultation/audit-logs')).status,
        401,
        'GET /audit-logs rejects unauthenticated with 401'
      );
      assert.strictEqual(
        (await request('/api/consultation/audit-logs', { token: patientToken })).status,
        403,
        'GET /audit-logs rejects patient with 403'
      );

      // Patient ownership check on another patient (9876543211)
      assert.strictEqual(
        (await request('/api/consultation/records/9876543211/documents', { token: patientToken })).status,
        403,
        'Patient cannot read another patient documents (403)'
      );
      assert.strictEqual(
        (await request('/api/consultation/records/9876543211/documents', {
          method: 'POST',
          token: patientToken,
          body: { fileName: 'x.pdf', fileUrl: 'data:application/pdf;base64,AA==' },
        })).status,
        403,
        'Patient cannot upload to another patient documents (403)'
      );
      assert.strictEqual(
        (await request('/api/consultation/records/9876543211/documents/any-uuid', {
          method: 'DELETE',
          token: patientToken,
        })).status,
        403,
        'Patient cannot delete another patient documents (403)'
      );
      assert.strictEqual(
        (await request('/api/consultation/patient/9876543211', {
          method: 'PATCH',
          token: patientToken,
          body: { allergies: 'None' },
        })).status,
        403,
        'Patient cannot modify another patient profile (403)'
      );

      passedSections += 1;
      console.log('  ✔ Auth, demo-login, /me, duplicate signup 409, expired OTP 400, RBAC 401/403, and patient ownership verified.\n');
    } catch (err) {
      failures.push({ section: '1. Auth & RBAC', error: err });
      console.error('  ✖ [1/6] Auth & RBAC failed:', err.message, '\n');
    }

    // -----------------------------------------------------------------
    // 2. Clinical Safety & PDF
    // -----------------------------------------------------------------
    try {
      console.log('▶ [2/6] Verifying Clinical Safety Guards & PDF Generation...');

      // 2a. Schedule X exclusion in /scribe/simulate
      const simRes = await request('/api/consultation/scribe/simulate', {
        method: 'POST',
        token: doctorToken,
        body: {
          patientPhone: '9876543210',
          transcript:
            'Doctor: Patient has severe back pain and anxiety. Prescribing Tramadol 50mg BD for 3 days. Prescribing Alprazolam 0.5mg HS for 3 days. Prescribing Codeine 10ml TDS for 3 days. Prescribing Paracetamol 650mg TDS for 3 days.',
        },
      });
      assert.strictEqual(simRes.status, 200);
      assert.strictEqual(simRes.data.success, true);
      const simExcludedNames = (simRes.data.excludedDrugs || []).map((d) => String(d.matchedSubstance || d.medicine).toLowerCase());
      for (const banned of ['tramadol', 'alprazolam', 'codeine']) {
        assert(
          simExcludedNames.some((n) => n.includes(banned)),
          `/scribe/simulate must report ${banned} in excludedDrugs (got: ${JSON.stringify(simRes.data.excludedDrugs)})`
        );
        assert(
          !(simRes.data.clinicalData?.prescription || []).some((p) => String(p.medicine).toLowerCase().includes(banned)),
          `/scribe/simulate must exclude ${banned} from prescription`
        );
      }

      // 2b. Schedule X exclusion in /save-note (a doctor's notes are attributed to the signed-in doctor, never a body doctorEmail)
      const saveSchedXRes = await request('/api/consultation/save-note', {
        method: 'POST',
        token: doctorToken,
        body: {
          patientPhone: '9876543210',
          meetingUuid: `meet-schedx-${Date.now()}`,
          clinicalData: {
            symptoms: ['Severe acute pain', 'Insomnia', 'Cough'],
            diagnosis: ['Acute Lumbar Strain'],
            prescription: [
              { medicine: 'Tramadol', dosage: '50mg', frequency: 'BD', duration: '3 days' },
              { medicine: 'Alprazolam', dosage: '0.5mg', frequency: 'HS', duration: '5 days' },
              { medicine: 'Codeine Syrup', dosage: '10ml', frequency: 'TDS', duration: '3 days' },
              { medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' },
            ],
            vitals: { bloodPressure: '120/80 mmHg', pulse: '76 bpm', temperature: '98.6 F', spo2: '99%' },
          },
        },
      });
      assert.strictEqual(saveSchedXRes.status, 200);
      const savedExcluded = (saveSchedXRes.data.excludedDrugs || []).map((d) => String(d.matchedSubstance || d.medicine).toLowerCase());
      for (const banned of ['tramadol', 'alprazolam', 'codeine']) {
        assert(savedExcluded.some((n) => n.includes(banned)), `/save-note must report ${banned} in excludedDrugs`);
        assert(
          !(saveSchedXRes.data.consultation?.summary_data?.prescription || []).some((p) =>
            String(p.medicine).toLowerCase().includes(banned)
          ),
          `/save-note must exclude ${banned} from saved prescription`
        );
      }
      assert.strictEqual(saveSchedXRes.data.consultation.doctorName, 'Dr. Priya Sharma, MD', 'DoctorProfile name resolved');
      assert.strictEqual(saveSchedXRes.data.consultation.doctorRegNumber, 'MCI-54812', 'DoctorProfile regNumber resolved');
      assert.strictEqual(saveSchedXRes.data.consultation.clinicName, 'Apex Virtual Health Center', 'DoctorProfile clinicName resolved');

      // 2c. validateAndSanitizePrescription bounds + Paracetamol > 4000mg/day
      const safetyValidation = validateAndSanitizePrescription([
        { medicine: 'Amoxicillin', dosage: 'invalid-dose', frequency: 'BD', duration: '120 days' },
        { medicine: 'Cetirizine', dosage: '10mg', frequency: 'OD', duration: '20 weeks' },
        { medicine: 'Paracetamol', dosage: '1500mg', frequency: 'TDS', duration: '3 days' }, // 4500mg/day
        { medicine: 'Tramadol', dosage: '50mg', frequency: 'BD', duration: '3 days' },
        { medicine: 'Alprazolam', dosage: '0.5mg', frequency: 'HS', duration: '3 days' },
        { medicine: 'Codeine', dosage: '10ml', frequency: 'TDS', duration: '3 days' },
      ]);
      assert.strictEqual(safetyValidation.excludedDrugs.length, 3, 'All 3 Schedule X drugs excluded');
      assert(
        safetyValidation.validationWarnings.some((w) => /invalid dosage format/i.test(w)),
        'Flags invalid dosage format'
      );
      assert(
        safetyValidation.validationWarnings.some((w) => /outside safe outpatient bounds/i.test(w)),
        'Flags out-of-bounds duration (>90 days / >12 weeks)'
      );
      assert(
        safetyValidation.validationWarnings.some((w) => /exceeds safe 4000mg\/day limit/i.test(w)),
        'Flags Paracetamol >4000mg/day'
      );

      // 2d. check-allergy-conflict
      const allergyRes = await request('/api/consultation/check-allergy-conflict', {
        method: 'POST',
        token: doctorToken,
        body: {
          patientAllergies: 'Penicillin',
          prescribedMedicines: [{ medicine: 'Amoxicillin', dosage: '500mg', frequency: 'TDS', duration: '5 days' }],
        },
      });
      assert.strictEqual(allergyRes.status, 200);
      assert.strictEqual(allergyRes.data.hasConflict, true, 'Flags Penicillin-Amoxicillin conflict');
      assert(
        allergyRes.data.conflicts.some((c) => c.drug.includes('amoxicillin')),
        'Amoxicillin listed in allergy conflicts'
      );

      // 2e. PDF Generation using real DoctorProfile data
      const pdfRes = await request(`/api/consultation/prescription/pdf/${saveSchedXRes.data.consultationId}`, {
        token: doctorToken,
      });
      assert.strictEqual(pdfRes.status, 200);
      assert.strictEqual(pdfRes.headers.get('content-type'), 'application/pdf');
      const pdfText = pdfRes.buffer.toString('latin1');
      assert(pdfText.startsWith('%PDF-'), 'PDF starts with %PDF- signature');
      assert(pdfText.includes('Dr. Priya Sharma, MD'), 'PDF embeds DoctorProfile name');
      assert(pdfText.includes('MCI-54812'), 'PDF embeds DoctorProfile regNumber');
      assert(pdfText.includes('APEX VIRTUAL HEALTH CENTER'), 'PDF embeds DoctorProfile clinicName');

      passedSections += 1;
      console.log('  ✔ Schedule X exclusions, dosage/Paracetamol bounds, allergy check, and DoctorProfile PDF verified.\n');
    } catch (err) {
      failures.push({ section: '2. Clinical Safety & PDF', error: err });
      console.error('  ✖ [2/6] Clinical Safety & PDF failed:', err.message, '\n');
    }

    // -----------------------------------------------------------------
    // 3. STOMP Live Signaling
    // -----------------------------------------------------------------
    let patientWs = null;
    let doctorWs = null;
    try {
      console.log('▶ [3/6] Verifying STOMP Live Signaling over WebSocket...');

      patientWs = await createStompClient(WS_URL, { token: patientToken });
      doctorWs = await createStompClient(WS_URL, { token: doctorToken });

      doctorWs.subscribe('/user/queue/consultation/call-details', 'doc-call-sub');
      patientWs.subscribe('/user/queue/consultation/call-response', 'pat-resp-sub');

      // Allow SUBSCRIBE frames to process on broker
      await new Promise((r) => setTimeout(r, 100));

      const callDetailsPromise = doctorWs.waitForMessage((f) =>
        f.headers.destination === '/user/queue/consultation/call-details'
      );

      // Send /app/consultation/create directly over STOMP (expecting broker enrichment)
      patientWs.send('/app/consultation/create', {
        doctorEmail: 'dr.priya@telehealth.org',
        patientPhone: '9876543210',
        patientName: 'Kartik Narayana',
        allergies: 'Penicillin, Cephalosporins',
        scenario: 'fever_triage',
      });

      let callDetailsPayload = null;
      try {
        const callDetailsFrame = await callDetailsPromise;
        callDetailsPayload = JSON.parse(callDetailsFrame.body);
        assert(callDetailsPayload.meeting_uuid, 'call-details includes meeting_uuid');
        assert(callDetailsPayload.roomId, 'call-details includes roomId');
        assert(callDetailsPayload.roomUrl && callDetailsPayload.roomUrl.startsWith('https://'), 'call-details includes roomUrl');
      } catch (enrichmentErr) {
        // Verify /app/consultation/accept independently so we know whether accept routing works
        const fallbackUuid = `meet-fallback-${Date.now()}`;
        const callRespPromiseFallback = patientWs.waitForMessage((f) =>
          f.headers.destination === '/user/queue/consultation/call-response'
        );
        doctorWs.send('/app/consultation/accept', {
          meetingUuid: fallbackUuid,
          roomId: 'TeleHealth-test',
          roomUrl: 'https://meet.codequantum.in/TeleHealth-test',
          doctorEmail: 'dr.priya@telehealth.org',
          patientPhone: '9876543210',
        });
        const respFrame = await callRespPromiseFallback;
        const respPayload = JSON.parse(respFrame.body);
        assert.strictEqual(respPayload.status, 'ACCEPTED');
        throw new Error(
          `/app/consultation/create did not emit enriched call-details (roomId/roomUrl/meeting_uuid) without client-supplied meetingUuid (${enrichmentErr.message}); /app/consultation/accept -> ACCEPTED independently succeeded`
        );
      }

      const callRespPromise = patientWs.waitForMessage((f) =>
        f.headers.destination === '/user/queue/consultation/call-response'
      );

      doctorWs.send('/app/consultation/accept', {
        meetingUuid: callDetailsPayload.meeting_uuid,
        roomId: callDetailsPayload.roomId,
        roomUrl: callDetailsPayload.roomUrl,
        doctorEmail: 'dr.priya@telehealth.org',
        patientPhone: '9876543210',
      });

      const callRespFrame = await callRespPromise;
      const callRespPayload = JSON.parse(callRespFrame.body);
      assert.strictEqual(callRespPayload.status, 'ACCEPTED', 'Patient received call-response ACCEPTED');
      assert.strictEqual(callRespPayload.meetingUuid, callDetailsPayload.meeting_uuid);

      passedSections += 1;
      console.log('  ✔ STOMP two-client signaling (/app/consultation/create -> call-details -> accept -> ACCEPTED) verified.\n');
    } catch (err) {
      failures.push({ section: '3. STOMP Live Signaling', error: err });
      console.error('  ✖ [3/6] STOMP Live Signaling failed:', err.message, '\n');
    } finally {
      if (patientWs) patientWs.close();
      if (doctorWs) doctorWs.close();
    }

    // -----------------------------------------------------------------
    // 4. EHR Persistence, Documents & Audit Logs
    // -----------------------------------------------------------------
    try {
      console.log('▶ [4/6] Verifying EHR Persistence, Documents & Audit Logs...');

      const meetingUuid = `meet-upsert-${Date.now()}`;
      const createNote = await request('/api/consultation/save-note', {
        method: 'POST',
        token: doctorToken,
        body: {
          patientPhone: '9876543210',
          meetingUuid,
          clinicalData: {
            symptoms: ['Fever', 'Cough'],
            diagnosis: ['Viral URI'],
            prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }],
          },
        },
      });
      assert.strictEqual(createNote.status, 200);
      const noteId = createNote.data.consultationId;
      assert(noteId, 'Created note has consultationId');

      // Re-save via /save-note with consultationId (must upsert, not duplicate)
      const resaveNote = await request('/api/consultation/save-note', {
        method: 'POST',
        token: doctorToken,
        body: {
          consultationId: noteId,
          patientPhone: '9876543210',
          meetingUuid,
          clinicalData: {
            symptoms: ['Fever', 'Dry Cough'],
            diagnosis: ['Acute Viral URI'],
            prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }],
          },
        },
      });
      assert.strictEqual(resaveNote.status, 200);
      assert.strictEqual(String(resaveNote.data.consultationId), String(noteId), 'Re-save kept same consultationId');

      // Update via PUT /note/:id (must update in place, not duplicate)
      const putNote = await request(`/api/consultation/note/${noteId}`, {
        method: 'PUT',
        token: doctorToken,
        body: {
          isSigned: true,
          clinicalData: {
            symptoms: ['Fever', 'Dry Cough', 'Sore Throat'],
            diagnosis: ['Acute Viral Pharyngitis'],
            prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '4 days' }],
          },
        },
      });
      assert.strictEqual(putNote.status, 200);
      assert.strictEqual(String(putNote.data.consultationId), String(noteId));
      // A client isSigned flag must be ignored: only POST /:id/sign signs.
      assert.strictEqual(putNote.data.consultation.isSigned, false);
      const signNote = await request(`/api/consultation/${noteId}/sign`, { method: 'POST', token: doctorToken, body: {} });
      assert.strictEqual(signNote.status, 200, JSON.stringify(signNote.data));
      assert.strictEqual(signNote.data.consultation.isSigned, true);
      assert.strictEqual(
        await ConsultationSummary.countDocuments({ meetingUuid }),
        1,
        'Upsert by consultationId/PUT /note/:id did not create duplicate ConsultationSummary records'
      );

      // Patient Documents POST, GET, DELETE
      const uploadDoc = await request('/api/consultation/records/9876543210/documents', {
        method: 'POST',
        token: patientToken,
        body: {
          fileName: 'cbc-report.pdf',
          fileType: 'application/pdf',
          fileUrl: 'data:application/pdf;base64,JVBERi0xLjQK',
          fileSize: 1024,
        },
      });
      assert.strictEqual(uploadDoc.status, 201);
      const docUuid = uploadDoc.data.document?.uuid;
      assert(docUuid, 'Uploaded document returns uuid');

      const listDocs = await request('/api/consultation/records/9876543210/documents', { token: patientToken });
      assert.strictEqual(listDocs.status, 200);
      assert(listDocs.data.documents.some((d) => d.uuid === docUuid), 'Uploaded document appears in GET documents');

      const delDoc = await request(`/api/consultation/records/9876543210/documents/${docUuid}`, {
        method: 'DELETE',
        token: patientToken,
      });
      assert.strictEqual(delDoc.status, 200);
      assert.strictEqual(delDoc.data.deleted, true);

      const listDocsAfter = await request('/api/consultation/records/9876543210/documents', { token: patientToken });
      assert.strictEqual(
        listDocsAfter.data.documents.some((d) => d.uuid === docUuid),
        false,
        'Deleted document removed from GET documents'
      );

      // PATCH /api/consultation/patient/:phone
      const patchPat = await request('/api/consultation/patient/9876543210', {
        method: 'PATCH',
        token: patientToken,
        body: { allergies: 'Penicillin, Cephalosporins, Sulfa' },
      });
      assert.strictEqual(patchPat.status, 200);
      assert.strictEqual(patchPat.data.patient.allergies, 'Penicillin, Cephalosporins, Sulfa');

      // GET /api/consultation/audit-logs
      const auditRes = await request('/api/consultation/audit-logs?limit=100', { token: doctorToken });
      assert.strictEqual(auditRes.status, 200);
      const actions = new Set((auditRes.data.logs || []).map((l) => l.action));
      for (const expectedAction of [
        'CREATE_CONSULTATION_NOTE',
        'UPDATE_CONSULTATION_NOTE',
        'UPLOAD_PATIENT_DOCUMENT',
        'DELETE_PATIENT_DOCUMENT',
        'UPDATE_PATIENT_PROFILE',
      ]) {
        assert(actions.has(expectedAction), `AuditLog recorded ${expectedAction}`);
      }

      passedSections += 1;
      console.log('  ✔ Note upsert, document CRUD, patient profile patch, and audit logs verified.\n');
    } catch (err) {
      failures.push({ section: '4. EHR Persistence, Documents & Audit Logs', error: err });
      console.error('  ✖ [4/6] EHR Persistence, Documents & Audit Logs failed:', err.message, '\n');
    }

    // -----------------------------------------------------------------
    // 5. Pharmacy Inventory CRUD & Alert Lifecycle
    // -----------------------------------------------------------------
    try {
      console.log('▶ [5/6] Verifying Pharmacy Inventory CRUD & Alert Lifecycle...');

      const listRes = await request('/api/pharmacy/list');
      assert.strictEqual(listRes.status, 200);
      assert(listRes.data.pharmacies.length >= 3, 'Pharmacies listed');

      // GET inventory
      const getInvBefore = await request('/api/pharmacy/inventory?email=pharmacist@apollo.org', {
        token: pharmacistToken,
      });
      assert.strictEqual(getInvBefore.status, 200);
      assert(Array.isArray(getInvBefore.data.inventory));

      // POST inventory item
      const addItem = await request('/api/pharmacy/inventory/items', {
        method: 'POST',
        token: pharmacistToken,
        body: {
          medicineName: 'Doxycycline 100mg',
          quantity: 5,
          minimumRequired: 30,
          batchNumber: 'DOX-2026-01',
        },
      });
      assert.strictEqual(addItem.status, 201);
      assert(addItem.data.inventory.some((i) => i.medicineName === 'Doxycycline 100mg' && i.quantity === 5));

      // PATCH inventory item
      const patchItem = await request('/api/pharmacy/inventory/items/Doxycycline%20100mg', {
        method: 'PATCH',
        token: pharmacistToken,
        body: { delta: 10 },
      });
      assert.strictEqual(patchItem.status, 200);
      assert.strictEqual(patchItem.data.item.quantity, 15);

      // GET deficit-check
      const deficitRes = await request('/api/pharmacy/inventory/deficit-check?email=pharmacist@apollo.org', {
        token: pharmacistToken,
      });
      assert.strictEqual(deficitRes.status, 200);
      assert.strictEqual(deficitRes.data.analysis.hasDeficits, true);

      // DELETE inventory item
      const delItem = await request('/api/pharmacy/inventory/items/Doxycycline%20100mg', {
        method: 'DELETE',
        token: pharmacistToken,
      });
      assert.strictEqual(delItem.status, 200);
      assert.strictEqual(delItem.data.deleted, 'Doxycycline 100mg');
      assert.strictEqual(
        delItem.data.inventory.some((i) => i.medicineName === 'Doxycycline 100mg'),
        false
      );

      // Simulate surge & 6h deduplication
      const surge1 = await request('/api/pharmacy/simulate-surge', {
        method: 'POST',
        token: pharmacistToken,
        body: { pincode: '560001', condition: 'dengue', count: 5 },
      });
      assert.strictEqual(surge1.status, 200);
      assert.strictEqual(surge1.data.surgeDetected, true);

      const activeCount1 = await PharmacyAlert.countDocuments({
        pincode: '560001',
        condition: 'dengue',
        status: 'ACTIVE',
      });
      assert.strictEqual(activeCount1, 1, 'First surge created 1 active alert');

      // Second surge within 6h window must deduplicate (remain 1 active alert)
      const surge2 = await request('/api/pharmacy/simulate-surge', {
        method: 'POST',
        token: pharmacistToken,
        body: { pincode: '560001', condition: 'dengue', count: 2 },
      });
      assert.strictEqual(surge2.status, 200);
      const activeCount2 = await PharmacyAlert.countDocuments({
        pincode: '560001',
        condition: 'dengue',
        status: 'ACTIVE',
      });
      assert.strictEqual(activeCount2, 1, '6h deduplication prevented duplicate active alert');

      const alertsRes = await request('/api/pharmacy/alerts?pincode=560001&status=ACTIVE', {
        token: pharmacistToken,
      });
      assert.strictEqual(alertsRes.status, 200);
      const dengueAlert = alertsRes.data.alerts.find((a) => a.condition === 'dengue');
      assert(dengueAlert, 'Active dengue alert retrievable');

      // Status lifecycle: ACTIVE -> ACKNOWLEDGED -> RESOLVED
      const ackRes = await request(`/api/pharmacy/alerts/${dengueAlert.alertId}/status`, {
        method: 'PATCH',
        token: pharmacistToken,
        body: { status: 'ACKNOWLEDGED' },
      });
      assert.strictEqual(ackRes.status, 200);
      assert.strictEqual(ackRes.data.alert.status, 'ACKNOWLEDGED');

      const resolveRes = await request(`/api/pharmacy/alerts/${dengueAlert.alertId}/status`, {
        method: 'PATCH',
        token: pharmacistToken,
        body: { status: 'RESOLVED' },
      });
      assert.strictEqual(resolveRes.status, 200);
      assert.strictEqual(resolveRes.data.alert.status, 'RESOLVED');

      // Cannot revert RESOLVED -> ACKNOWLEDGED
      const revertRes = await request(`/api/pharmacy/alerts/${dengueAlert.alertId}/status`, {
        method: 'PATCH',
        token: pharmacistToken,
        body: { status: 'ACKNOWLEDGED' },
      });
      assert.strictEqual(revertRes.status, 400, 'Resolved alert cannot revert to ACKNOWLEDGED');

      passedSections += 1;
      console.log('  ✔ Pharmacy inventory CRUD, deficit-check, 6h alert deduplication, and alert lifecycle verified.\n');
    } catch (err) {
      failures.push({ section: '5. Pharmacy Inventory CRUD & Alert Lifecycle', error: err });
      console.error('  ✖ [5/6] Pharmacy Inventory CRUD & Alert Lifecycle failed:', err.message, '\n');
    }

    // -----------------------------------------------------------------
    // 6. Chatbot Safety & Clarification
    // -----------------------------------------------------------------
    try {
      console.log('▶ [6/6] Verifying Chatbot Emergency Safety, Clarification & Greeting Hygiene...');

      const emergencyPrompts = [
        { label: 'chest_pain', message: 'I have severe crushing chest pain radiating to my left arm' },
        { label: 'stroke', message: 'My father has sudden facial droop and slurred speech' },
        { label: 'anaphylaxis', message: 'I have throat swelling and severe difficulty breathing after a bee sting' },
      ];

      const chatSubErrors = [];

      for (const item of emergencyPrompts) {
        const res = await request('/api/chat/message', {
          method: 'POST',
          body: { message: item.message, pincode: '560001', userId: `emerg-user-${item.label}` },
        });
        try {
          assert.strictEqual(res.status, 200);
          assert.strictEqual(res.data.isEmergency, true, `${item.label}: isEmergency must be true (got ${res.data.isEmergency}, condition=${res.data.condition})`);
          assert.deepStrictEqual(
            res.data.emergencyNumbers,
            ['108', '112'],
            `${item.label}: emergencyNumbers must be ['108', '112'], got ${JSON.stringify(res.data.emergencyNumbers)}`
          );
          assert(
            Array.isArray(res.data.otcMedicines) && res.data.otcMedicines.length === 0,
            `${item.label}: otcMedicines must be empty array [], got ${JSON.stringify(res.data.otcMedicines)}`
          );
        } catch (subErr) {
          chatSubErrors.push(subErr.message);
        }
      }

      // Vague symptom query -> clarification_needed
      const vagueRes = await request('/api/chat/message', {
        method: 'POST',
        body: { message: 'I feel sick', pincode: '560001', userId: 'vague-user-1' },
      });
      assert.strictEqual(vagueRes.status, 200);
      assert.strictEqual(vagueRes.data.intent, 'clarification_needed', `Vague query triggers clarification_needed (got intent=${vagueRes.data.intent}, condition=${vagueRes.data.condition})`);
      assert.strictEqual(vagueRes.data.sections, null, 'Clarification suppresses clinical cards');

      // Greeting must NOT pollute ChatQueryLog
      const logCountBefore = await ChatQueryLog.countDocuments({});
      const greetRes = await request('/api/chat/message', {
        method: 'POST',
        body: { message: 'Hello', pincode: '560001', userId: 'greet-user-1' },
      });
      assert.strictEqual(greetRes.status, 200);
      assert.strictEqual(greetRes.data.sections, null, 'Greeting suppresses clinical cards');
      const logCountAfter = await ChatQueryLog.countDocuments({});
      assert.strictEqual(logCountAfter, logCountBefore, 'Greeting does not pollute ChatQueryLog');

      if (chatSubErrors.length > 0) {
        throw new Error(chatSubErrors.join(' | '));
      }

      passedSections += 1;
      console.log('  ✔ Chatbot emergency intercept, clarification flow, and ChatQueryLog greeting hygiene verified.\n');
    } catch (err) {
      failures.push({ section: '6. Chatbot Safety & Clarification', error: err });
      console.error('  ✖ [6/6] Chatbot Safety & Clarification failed:', err.message, '\n');
    }

    console.log('================================================================');
    console.log(`MILESTONE 90% VERIFICATION SUMMARY: ${passedSections}/${totalSections} SECTIONS PASSED`);
    console.log('================================================================\n');

    if (failures.length > 0) {
      console.error(`❌ ${failures.length} section(s) failed:`);
      for (const f of failures) {
        console.error(`  - ${f.section}: ${f.error.message}`);
      }
      process.exitCode = 1;
    }
  } finally {
    try {
      if (stompBroker && stompBroker.wss) {
        for (const client of stompBroker.wss.clients) {
          client.terminate();
        }
        stompBroker.wss.close();
      }
    } catch (_e) {
      // ignore
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

runMilestone90Verification().catch((err) => {
  console.error('❌ Verification Suite Fatal Error:', err);
  process.exit(1);
});
