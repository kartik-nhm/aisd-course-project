/**
 * Standalone Verification Suite for VACP Step 1 (Contract), Step 4.2 (vacp.routes.js),
 * and Step 4.3 (STOMP /user/queue/vacp/rpc bridge).
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');
const express = require('express');
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');

const vacpContract = require('../modules/vacp-contract');
const {
  VACP_ERROR_CODES,
  createVacpError,
  VACP_JSON_SCHEMAS,
  validateCapabilityGraph,
  validateStateSnapshot,
  validateActionDescriptor,
  validateExecuteRequest,
  validateExecuteResponse,
  validateInspectDataQuery,
  validateInspectDataResult,
  validateParamsAgainstSchema,
  computeStateDiff,
} = vacpContract;

const vacpRoutes = require('../services/api-backend/src/routes/vacp.routes');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
const PharmacyAlert = require('../services/api-backend/src/models/PharmacyAlert');
const ChatQueryLog = require('../services/api-backend/src/models/ChatQueryLog');
const AuditLog = require('../services/api-backend/src/models/AuditLog');
const {
  TelehealthStompBroker,
  STOMP_DESTINATIONS,
  parseStompFrame,
  serializeStompFrame,
} = require('../modules/telehealth-signaling');

function signToken(claims) {
  return jwt.sign(claims, env.JWT_SECRET, { expiresIn: '1h' });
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
          serializeStompFrame('SEND', { destination, 'content-type': 'application/json' }, bodyStr)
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
      ws.send(serializeStompFrame('CONNECT', { 'accept-version': '1.2', ...connectHeaders }, ''));
    });

    ws.on('message', (data) => {
      const chunk = data.toString('utf8');
      if (chunk === '\n') return;
      frameBuffer += chunk;
      const frames = frameBuffer.split('\u0000');
      frameBuffer = frames.pop() || '';
      for (const rawFrame of frames) {
        const trimmed = rawFrame.trim();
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

async function runTests() {
  console.log('1. Verifying modules/vacp-contract (CJS + ESM)...');

  // Verify ESM import works identically to CJS require
  const esmUrl = pathToFileURL(path.resolve(__dirname, '../modules/vacp-contract/index.mjs')).href;
  const esmContract = await import(esmUrl);
  assert.deepStrictEqual(Object.keys(esmContract.VACP_ERROR_CODES), Object.keys(VACP_ERROR_CODES));
  assert.strictEqual(typeof esmContract.computeStateDiff, 'function');

  // Error codes
  const expectedCodes = [
    'UNKNOWN_ACTION',
    'ACTION_DISABLED',
    'STALE_SNAPSHOT',
    'INVALID_PARAMS',
    'FORBIDDEN_ROLE',
    'CLINICAL_SIGN_BLOCKED',
    'UNKNOWN_DATA_HANDLE',
    'CONFIRMATION_REQUIRED',
  ];
  for (const code of expectedCodes) {
    assert.strictEqual(VACP_ERROR_CODES[code], code);
  }
  const staleErr = createVacpError(VACP_ERROR_CODES.STALE_SNAPSHOT, 'Snapshot mismatch', { expected: 'snap-1' });
  assert.strictEqual(staleErr.code, 'STALE_SNAPSHOT');
  assert.strictEqual(staleErr.recoverable, true);
  assert.strictEqual(staleErr.details.expected, 'snap-1');

  const signErr = createVacpError(VACP_ERROR_CODES.CLINICAL_SIGN_BLOCKED);
  assert.strictEqual(signErr.recoverable, false);

  // JSON Schemas exported
  assert.ok(VACP_JSON_SCHEMAS.CapabilityGraph);
  assert.ok(VACP_JSON_SCHEMAS.StateSnapshot);
  assert.ok(VACP_JSON_SCHEMAS.ActionDescriptor);
  assert.ok(VACP_JSON_SCHEMAS.ExecuteRequest);
  assert.ok(VACP_JSON_SCHEMAS.ExecuteResponse);
  assert.ok(VACP_JSON_SCHEMAS.InspectDataQuery);
  assert.ok(VACP_JSON_SCHEMAS.InspectDataResult);

  // CapabilityGraph validation
  const graphOk = validateCapabilityGraph({
    nodes: [
      { id: 'alerts.portal', kind: 'portal', title: 'Pharmacy Radar', route: '/pharmacy/alerts' },
      { id: 'alerts.table.active', kind: 'table', title: 'Active Alerts', dataHandleId: 'pharmacy_alerts_ds' },
    ],
    edges: [{ from: 'alerts.portal', to: 'alerts.table.active', relation: 'contains' }],
  });
  assert.strictEqual(graphOk.ok, true);
  assert.strictEqual(validateCapabilityGraph({ nodes: [{ id: '', kind: 'bad', title: '' }], edges: [] }).ok, false);

  // StateSnapshot & computeStateDiff
  const snap1 = validateStateSnapshot({
    snapshotId: 'snap-1',
    version: 1,
    timestamp: new Date().toISOString(),
    route: '/pharmacy/alerts',
    role: 'pharmacist',
    selections: { selectedAlertId: 'alert-1' },
    params: { pincodeFilter: '560001' },
    summaryMetrics: { activeSurgeCount: 2 },
  });
  assert.strictEqual(snap1.ok, true);

  const snap2 = validateStateSnapshot({
    snapshotId: 'snap-2',
    version: 2,
    timestamp: new Date().toISOString(),
    route: '/pharmacy/alerts',
    role: 'pharmacist',
    selections: { selectedAlertId: 'alert-2' },
    params: { pincodeFilter: '560001', statusFilter: 'ACTIVE' },
    summaryMetrics: {},
  });
  assert.strictEqual(snap2.ok, true);

  const diff = computeStateDiff(snap1.value, snap2.value);
  assert.strictEqual(diff.changed, true);
  assert.strictEqual(diff.selections.updated.selectedAlertId.from, 'alert-1');
  assert.strictEqual(diff.selections.updated.selectedAlertId.to, 'alert-2');
  assert.strictEqual(diff.params.added.statusFilter, 'ACTIVE');
  assert.deepStrictEqual(diff.summaryMetrics.removed, ['activeSurgeCount']);

  // ActionDescriptor clinical-sign rule
  const clinicalBad = validateActionDescriptor({
    id: 'doctor.sign_prescription',
    targetRef: 'doctor.btn.sign-rx',
    title: 'Sign Prescription',
    risk: 'clinical-sign',
    executableByAgent: true,
  });
  assert.strictEqual(clinicalBad.ok, false);

  const clinicalOk = validateActionDescriptor({
    id: 'doctor.sign_prescription',
    targetRef: 'doctor.btn.sign-rx',
    title: 'Sign Prescription',
    risk: 'clinical-sign',
    executableByAgent: false,
  });
  assert.strictEqual(clinicalOk.ok, true);

  // ExecuteRequest & ExecuteResponse & params validation
  assert.strictEqual(validateExecuteRequest({ actionId: 'alerts.set_filters', params: { pincode: '560001' } }).ok, true);
  assert.strictEqual(validateExecuteResponse({ ok: false, status: 'blocked_clinical_sign', error: signErr }).ok, true);
  assert.strictEqual(validateExecuteResponse({ ok: true, status: 'error' }).ok, false);
  assert.strictEqual(
    validateParamsAgainstSchema(
      { pincode: '560001' },
      { type: 'object', required: ['pincode'], properties: { pincode: { type: 'string', minLength: 6 } } }
    ).ok,
    true
  );

  // InspectDataQuery limit <= 50 & injection prevention
  assert.strictEqual(validateInspectDataQuery({ dataHandleId: 'pharmacy_alerts_ds', limit: 51 }).ok, false);
  assert.strictEqual(validateInspectDataQuery({ dataHandleId: 'pharmacy_alerts_ds', filters: { $where: '1==1' } }).ok, false);
  const validQuery = validateInspectDataQuery({
    dataHandleId: 'pharmacy_alerts_ds',
    filters: { pincode: '560001' },
    groupBy: 'severity',
    aggregations: [{ op: 'sum', field: 'queryCount', as: 'totalQueries' }],
    sort: { field: 'totalQueries', direction: 'desc' },
    limit: 10,
  });
  assert.strictEqual(validQuery.ok, true);
  assert.strictEqual(
    validateInspectDataResult({
      ok: true,
      dataHandleId: 'pharmacy_alerts_ds',
      totalMatched: 1,
      rows: [{ severity: 'CRITICAL_SURGE', totalQueries: 10 }],
      aggregates: { totalQueries: 10 },
      schema: { dataHandleId: 'pharmacy_alerts_ds' },
    }).ok,
    true
  );

  console.log('2. Verifying services/api-backend/src/routes/vacp.routes.js...');
  enableInMemoryFallback();

  // Seed non-synthetic & synthetic alerts + synthetic chat log
  await PharmacyAlert.create({
    alertId: 'vacp-real-alert-1',
    pincode: '560001',
    condition: 'fever',
    queryCount: 8,
    threshold: 5,
    severity: 'CRITICAL_SURGE',
    recommendedMedicines: ['Paracetamol 650mg'],
    status: 'ACTIVE',
    isSynthetic: false,
  });
  await PharmacyAlert.create({
    alertId: 'vacp-synth-alert-1',
    pincode: '560001',
    condition: 'dengue',
    queryCount: 15,
    threshold: 5,
    severity: 'CRITICAL_SURGE',
    recommendedMedicines: ['ORS'],
    status: 'ACTIVE',
    isSynthetic: true,
  });
  await ChatQueryLog.create({
    queryText: 'SECRET PII SYNTHETIC QUERY',
    detectedCondition: 'dengue',
    pincode: '560001',
    detectedLanguage: 'English',
    isVernacular: false,
    userId: 'secret-user-999',
    isSynthetic: true,
  });

  const expressApp = express();
  expressApp.use(express.json());
  expressApp.use('/api/vacp', vacpRoutes);

  const server = http.createServer(expressApp);
  const broker = new TelehealthStompBroker({ httpServer: server, jwtSecret: env.JWT_SECRET });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/telehealth-ws`;

  async function api(routePath, { method = 'GET', token = null, body = null } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== null) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    const pharmacistToken = signToken({ sub: 'usr-phar-1', role: '03', email: 'pharmacist@apollo.org', name: 'Apollo' });
    const doctorToken = signToken({ sub: 'usr-doc-1', role: '02', email: 'dr.priya@telehealth.org', name: 'Dr Priya' });
    const patientToken = signToken({ sub: '9876543210', role: '01', phone: '9876543210', name: 'Kartik' });
    const adminToken = signToken({ sub: 'usr-admin-1', role: '04', email: 'admin@telehealth.org', name: 'Admin' });

    // Unauthenticated rejected with 401
    assert.strictEqual((await api('/api/vacp/schema')).status, 401);
    assert.strictEqual((await api('/api/vacp/inspect-data', { method: 'POST', body: { dataHandleId: 'pharmacy_alerts_ds' } })).status, 401);

    // Schema discovery per role
    const patSchemas = await api('/api/vacp/schema', { token: patientToken });
    assert.strictEqual(patSchemas.status, 200);
    assert.deepStrictEqual(patSchemas.data.handles.map((h) => h.dataHandleId), ['patient_ehr_ds']);

    const pharSchemaOne = await api('/api/vacp/schema/pharmacy_inventory_ds', { token: pharmacistToken });
    assert.strictEqual(pharSchemaOne.status, 200);

    const postSchemaRes = await api('/api/vacp/schema', {
      method: 'POST',
      token: doctorToken,
      body: { dataHandleId: 'doctor_queue_ds' },
    });
    assert.strictEqual(postSchemaRes.status, 200);
    assert.strictEqual(postSchemaRes.data.dataHandleId, 'doctor_queue_ds');

    // RBAC cross-role block
    const patAlertsDenied = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: patientToken,
      body: { dataHandleId: 'pharmacy_alerts_ds' },
    });
    assert.strictEqual(patAlertsDenied.status, 403);
    assert.strictEqual(patAlertsDenied.data.error.code, 'FORBIDDEN_ROLE');

    // pharmacy_alerts_ds excludes synthetic unless includeSynthetic: true
    const alertsDefault = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: pharmacistToken,
      body: { dataHandleId: 'pharmacy_alerts_ds', filters: { pincode: '560001' } },
    });
    assert.strictEqual(alertsDefault.status, 200);
    assert.strictEqual(alertsDefault.data.rows.some((r) => r.alertId === 'vacp-real-alert-1'), true);
    assert.strictEqual(alertsDefault.data.rows.some((r) => r.alertId === 'vacp-synth-alert-1'), false);

    const alertsWithSynth = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: pharmacistToken,
      body: { dataHandleId: 'pharmacy_alerts_ds', filters: { pincode: '560001', includeSynthetic: true } },
    });
    assert.strictEqual(alertsWithSynth.data.rows.some((r) => r.alertId === 'vacp-synth-alert-1'), true);

    // epidemiology_agg_ds always aggregates, excludes synthetic, never exposes queryText or userId
    const epiRes = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: pharmacistToken,
      body: { dataHandleId: 'epidemiology_agg_ds', filters: { pincode: '560001' } },
    });
    assert.strictEqual(epiRes.status, 200);
    assert.ok(epiRes.data.rows.length >= 1);
    for (const row of epiRes.data.rows) {
      assert.strictEqual(row.queryText, undefined);
      assert.strictEqual(row.userId, undefined);
      assert.notStrictEqual(row.detectedCondition, 'dengue'); // synthetic excluded
    }
    const epiRawProbe = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: adminToken,
      body: { dataHandleId: 'epidemiology_agg_ds', filters: { queryText: 'bukhar' } },
    });
    assert.strictEqual(epiRawProbe.status, 400);
    assert.strictEqual(epiRawProbe.data.error.code, 'INVALID_PARAMS');

    // pharmacy_inventory_ds scoped strictly to req.auth.email & computes deficitUrgency
    const invRes = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: pharmacistToken,
      body: { dataHandleId: 'pharmacy_inventory_ds', filters: { deficitUrgency: 'CRITICAL' } },
    });
    assert.strictEqual(invRes.status, 200);
    assert.ok(invRes.data.rows.length >= 1);
    assert.ok(invRes.data.rows.every((r) => r.pharmacyEmail === 'pharmacist@apollo.org' && r.deficitUrgency === 'CRITICAL'));

    const invCrossStore = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: pharmacistToken,
      body: { dataHandleId: 'pharmacy_inventory_ds', filters: { pharmacyEmail: 'indiranagar@apollo.com' } },
    });
    assert.strictEqual(invCrossStore.status, 403);

    // doctor_queue_ds masks patient phone & omits raw transcript
    const docQueueRes = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: doctorToken,
      body: { dataHandleId: 'doctor_queue_ds' },
    });
    assert.strictEqual(docQueueRes.status, 200);
    assert.ok(docQueueRes.data.rows.length >= 1);
    assert.strictEqual(docQueueRes.data.rows[0].patientRef, '******3210');
    assert.strictEqual(docQueueRes.data.rows[0].patient_phonenumber, undefined);
    assert.strictEqual(docQueueRes.data.rows[0].context, undefined);

    // patient_ehr_ds masks phone for doctor, scopes patient to own phone
    const docEhrRes = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: doctorToken,
      body: { dataHandleId: 'patient_ehr_ds', filters: { patientPhone: '9876543210' } },
    });
    assert.strictEqual(docEhrRes.status, 200);
    assert.strictEqual(docEhrRes.data.rows.length, 1);
    assert.strictEqual(docEhrRes.data.rows[0].phone, '******3210');

    const patOtherBlocked = await api('/api/vacp/inspect-data', {
      method: 'POST',
      token: patientToken,
      body: { dataHandleId: 'patient_ehr_ds', filters: { patientPhone: '9876543211' } },
    });
    assert.strictEqual(patOtherBlocked.status, 403);

    // AuditLog persisted
    const audits = await AuditLog.find({ action: 'VACP_INSPECT_DATA' }).lean();
    assert.ok(audits.length >= 4);

    console.log('3. Verifying modules/telehealth-signaling/stompBroker.js VACP RPC bridge...');
    assert.strictEqual(STOMP_DESTINATIONS.QUEUE_VACP_RPC, '/user/queue/vacp/rpc');
    assert.strictEqual(STOMP_DESTINATIONS.APP_VACP_RPC_RESPONSE, '/app/vacp/rpc-response');

    const browserClient = await createStompClient(wsUrl, { token: pharmacistToken, sessionId: 'sess-ph-1' });
    const otherClient = await createStompClient(wsUrl, { token: doctorToken });

    browserClient.subscribe(STOMP_DESTINATIONS.QUEUE_VACP_RPC, 'vacp-rpc-sub');
    await new Promise((r) => setTimeout(r, 80));

    assert.strictEqual(broker.hasVacpSubscriber('pharmacist@apollo.org'), true);
    assert.strictEqual(broker.hasVacpSubscriber('nobody@telehealth.org'), false);

    // Reject immediately when no subscriber exists
    await assert.rejects(
      () => broker.requestVacpRpc({ targetUser: 'nobody@telehealth.org', payload: { method: 'get_state' }, timeoutMs: 200 }),
      (err) => err.code === 'NO_ACTIVE_SESSION'
    );

    // Round-trip RPC + verify spoofed reply from other user is ignored
    const rpcPromise = broker.requestVacpRpc({
      targetUser: 'pharmacist@apollo.org',
      payload: { method: 'get_state', params: { refs: ['alerts.filter.pincode'] } },
      timeoutMs: 2000,
    });

    const rpcMsg = await browserClient.waitForMessage((f) => f.headers.destination === STOMP_DESTINATIONS.QUEUE_VACP_RPC);
    const rpcPayload = JSON.parse(rpcMsg.body);
    assert.strictEqual(rpcPayload.method, 'get_state');
    assert.ok(rpcPayload.correlationId);

    // Attempt spoofed reply from doctor socket (must be ignored)
    otherClient.send(STOMP_DESTINATIONS.APP_VACP_RPC_RESPONSE, {
      correlationId: rpcPayload.correlationId,
      ok: true,
      result: { spoofed: true },
    });

    // Send legitimate reply from pharmacist browser socket
    browserClient.send(STOMP_DESTINATIONS.APP_VACP_RPC_RESPONSE, {
      correlationId: rpcPayload.correlationId,
      ok: true,
      result: { snapshotId: 'snap-live-1', params: { pincodeFilter: '560001' } },
    });

    const rpcResult = await rpcPromise;
    assert.strictEqual(rpcResult.ok, true);
    assert.strictEqual(rpcResult.result.snapshotId, 'snap-live-1');
    assert.strictEqual(rpcResult.result.spoofed, undefined);

    // Verify timeout behavior
    await assert.rejects(
      () =>
        broker.requestVacpRpc({
          targetUser: { sessionId: 'sess-ph-1' },
          payload: { method: 'slow_op' },
          timeoutMs: 120,
        }),
      (err) => err.code === 'VACP_RPC_TIMEOUT'
    );

    // Verify /app/vacp/rpc round-trip for authenticated client
    const rpcCallerClient = await createStompClient(wsUrl, { token: pharmacistToken });
    rpcCallerClient.subscribe(STOMP_DESTINATIONS.QUEUE_VACP_RPC_RESPONSE, 'vacp-rpc-resp-sub');
    await new Promise((r) => setTimeout(r, 80));

    rpcCallerClient.send(STOMP_DESTINATIONS.APP_VACP_RPC, {
      correlationId: 'client-corr-1',
      method: 'get_capabilities',
      params: {},
    });

    const forwardedMsg = await browserClient.waitForMessage(
      (f) => f.headers.destination === STOMP_DESTINATIONS.QUEUE_VACP_RPC && JSON.parse(f.body).correlationId === 'client-corr-1'
    );
    const forwardedBody = JSON.parse(forwardedMsg.body);
    assert.strictEqual(forwardedBody.method, 'get_capabilities');

    browserClient.send(STOMP_DESTINATIONS.APP_VACP_RPC_RESPONSE, {
      correlationId: 'client-corr-1',
      ok: true,
      result: { route: '/pharmacy/alerts' },
    });

    const callerReply = await rpcCallerClient.waitForMessage(
      (f) => f.headers.destination === STOMP_DESTINATIONS.QUEUE_VACP_RPC_RESPONSE
    );
    assert.strictEqual(JSON.parse(callerReply.body).result.route, '/pharmacy/alerts');

    browserClient.close();
    otherClient.close();
    rpcCallerClient.close();

    console.log('ALL VACP INFRASTRUCTURE CHECKS PASSED!');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runTests().catch((err) => {
  console.error('VACP verification failed:', err);
  process.exit(1);
});
