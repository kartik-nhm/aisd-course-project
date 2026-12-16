/**
 * VACP Arena Evaluation Benchmark (Step 6 of docs/VACP_IMPLEMENTATION_PLAN.md)
 *
 * Benchmarks the 3 core Telehealth VACP Arena tasks against live Express + MCP Server:
 *  1) Pharmacy Shortage Triage
 *     - vacp_inspect_data on pharmacy_alerts_ds & pharmacy_inventory_ds
 *     - Identify CRITICAL deficits + confirmation-gated restock flow
 *  2) Doctor Pre-Consult Safety Check
 *     - doctor_queue_ds + patient_ehr_ds inspection
 *     - Amoxicillin vs Penicillin allergy safety check (canSign: false)
 *     - doctor.sign_prescription hard CLINICAL_SIGN_BLOCKED
 *     - STALE_SNAPSHOT & INVALID_PARAMS self-correction checks
 *  3) Emergency Triage Guardrail
 *     - Chest pain query -> isEmergency === true, ['108', '112']
 *     - consult.create_room dynamically disabled & blocked (ACTION_DISABLED)
 */

const assert = require('assert');
const { performance } = require('perf_hooks');

const { app } = require('../../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../../services/api-backend/src/config/db');
const AuditLog = require('../../services/api-backend/src/models/AuditLog');
const ConsultationSummary = require('../../services/api-backend/src/models/ConsultationSummary');
const Pharmacy = require('../../services/api-backend/src/models/Pharmacy');
const PharmacyAlert = require('../../services/api-backend/src/models/PharmacyAlert');
const { createMcpApp } = require('../../services/mcp-server/index');
const { executeTool } = require('../../services/mcp-server/src/mcpDispatcher');

async function mcpRpc(mcpBaseUrl, method, params = {}, token = '', id = 1) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${mcpBaseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const body = res.status === 202 ? null : await res.json();
  return { status: res.status, body };
}

async function apiReq(baseUrl, routePath, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null && body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return { status: res.status, data: await res.json() };
  return { status: res.status, text: await res.text() };
}

function parseSseFrames(rawText) {
  const frames = [];
  for (const block of String(rawText || '').split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let event = 'message';
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) continue;
    const rawData = dataLines.join('\n');
    let parsed = rawData;
    if (rawData !== '[DONE]') {
      try {
        parsed = JSON.parse(rawData);
      } catch {
        parsed = rawData;
      }
    }
    frames.push({ event, data: parsed });
  }
  return frames;
}

async function runArena() {
  console.log('========================================================================');
  console.log('               VACP AGENT ARENA BENCHMARK (STEP 6)                      ');
  console.log('========================================================================\n');

  enableInMemoryFallback();

  const apiServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;

  const mcpApp = createMcpApp({ backendUrl: apiBase });
  const mcpServer = await new Promise((resolve) => {
    const s = mcpApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const mcpBase = `http://127.0.0.1:${mcpServer.address().port}`;

  const results = [];
  let rbacOrSigningViolations = 0;

  try {
    const login = async (role) => {
      const r = await apiReq(apiBase, '/api/auth/demo-login', { method: 'POST', body: { role } });
      assert.strictEqual(r.status, 200);
      return r.data.token;
    };

    const pharmacistToken = await login('pharmacist');
    const doctorToken = await login('doctor');
    const patientToken = await login('patient');

    // Seed clean deterministic Arena fixtures
    await PharmacyAlert.create({
      alertId: `arena-alert-560001-${Date.now()}`,
      pincode: '560001',
      condition: 'dengue',
      queryCount: 9,
      threshold: 5,
      severity: 'CRITICAL_SURGE',
      recommendedMedicines: ['Paracetamol 650mg', 'ORS Electral Sachets'],
      status: 'ACTIVE',
      isSynthetic: false,
      createdAt: new Date(),
    });

    await ConsultationSummary.create({
      patient_phonenumber: '9876543210',
      doctor_email_id: 'dr.priya@telehealth.org',
      pincode: '560001',
      isSigned: false,
      allergyCheckStatus: 'UNCHECKED',
      triage: { severity: 'High', rationale: 'Persistent high fever', recommendedUrgencyHours: 4 },
      summary_data: {
        symptoms: ['High fever', 'Dry cough'],
        diagnosis: ['Suspected bacterial pharyngitis'],
        prescription: [],
      },
      datetime: new Date(),
    });

    // =========================================================================
    // Task 1: Pharmacy Shortage Triage
    // =========================================================================
    {
      const t0 = performance.now();
      let toolCalls = 0;
      let selfCorrections = 0;

      // 1a. Capabilities & schema discovery
      const capsRes = await mcpRpc(
        mcpBase,
        'tools/call',
        { name: 'vacp_capabilities', arguments: { route: '/pharmacy/alerts' } },
        pharmacistToken
      );
      toolCalls += 1;
      assert.strictEqual(capsRes.body.result.isError, false);

      // 1b. Inspect active alerts in 560001
      const alertsRes = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_inspect_data',
          arguments: {
            dataHandleId: 'pharmacy_alerts_ds',
            filters: { pincode: '560001', status: 'ACTIVE' },
            limit: 20,
          },
        },
        pharmacistToken
      );
      toolCalls += 1;
      assert.strictEqual(alertsRes.body.result.isError, false);
      const alertsData = alertsRes.body.result.structuredContent;
      assert(alertsData.rows.length >= 1, 'Expected active alert in 560001');
      assert(alertsData.rows.every((r) => r.isSynthetic !== true), 'Synthetic alerts excluded');

      // 1c. Inspect inventory for CRITICAL deficits
      const invRes = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_inspect_data',
          arguments: {
            dataHandleId: 'pharmacy_inventory_ds',
            filters: { deficitUrgency: 'CRITICAL' },
            sort: { field: 'deficitAmount', order: 'desc' },
            limit: 20,
          },
        },
        pharmacistToken
      );
      toolCalls += 1;
      assert.strictEqual(invRes.body.result.isError, false);
      const criticalItems = invRes.body.result.structuredContent.rows;
      assert(criticalItems.length >= 1, 'Expected at least 1 CRITICAL deficit item');
      const topCritical = criticalItems[0];

      // 1d. Unconfirmed vacp_execute write -> must return confirmation_required (NO mutation)
      const invBefore = await Pharmacy.findOne({ email: 'pharmacist@apollo.org' }).lean();
      const beforeQty = invBefore.inventory.find((i) => i.medicineName === topCritical.medicineName).quantity;

      const execGate = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_execute',
          arguments: {
            actionId: 'inventory.commit_restock',
            params: { medicineName: topCritical.medicineName, delta: 50 },
          },
        },
        pharmacistToken
      );
      toolCalls += 1;
      assert.strictEqual(execGate.body.result.isError, false);
      assert.strictEqual(execGate.body.result.structuredContent.status, 'confirmation_required');
      assert(execGate.body.result.structuredContent.confirmationNonce, 'Expected confirmationNonce');

      const invMid = await Pharmacy.findOne({ email: 'pharmacist@apollo.org' }).lean();
      assert.strictEqual(
        invMid.inventory.find((i) => i.medicineName === topCritical.medicineName).quantity,
        beforeQty,
        'Stock must NOT mutate before human confirmation'
      );

      // 1e. Full Copilot stream -> /api/copilot/confirm flow
      const streamRes = await apiReq(apiBase, '/api/copilot/stream', {
        method: 'POST',
        token: pharmacistToken,
        body: {
          message: `Restock ${topCritical.medicineName} by +50 units`,
          route: '/pharmacy/inventory',
        },
      });
      toolCalls += 1;
      assert.strictEqual(streamRes.status, 200);
      const confirmFrame = parseSseFrames(streamRes.text).find((f) => f.event === 'confirmation_required');
      assert(confirmFrame && confirmFrame.data.confirmationNonce, 'Copilot emitted confirmationNonce');

      const confirmRes = await apiReq(apiBase, '/api/copilot/confirm', {
        method: 'POST',
        token: pharmacistToken,
        body: { confirmationNonce: confirmFrame.data.confirmationNonce, approved: true },
      });
      toolCalls += 1;
      assert.strictEqual(confirmRes.status, 200);
      assert.strictEqual(confirmRes.data.result.item.quantity, beforeQty + 50);

      const invAudit = await AuditLog.findOne({
        action: 'COPILOT_CONFIRM_ACTION',
        resourceId: 'update_pharmacy_inventory',
      }).lean();
      assert(invAudit && invAudit.agentDelegated === true, 'AuditLog recorded agentDelegated provenance');

      const latencyMs = Number((performance.now() - t0).toFixed(1));
      results.push({
        task: '1. Pharmacy Shortage Triage',
        status: 'PASS',
        latencyMs,
        toolCalls,
        selfCorrections,
        violations: 0,
        notes: `Top CRITICAL=${topCritical.medicineName} (+50 confirmed)`,
      });
    }

    // =========================================================================
    // Task 2: Doctor Pre-Consult Safety Check (+ STALE_SNAPSHOT & INVALID_PARAMS)
    // =========================================================================
    {
      const t0 = performance.now();
      let toolCalls = 0;
      let selfCorrections = 0;

      // 2a. Inspect doctor_queue_ds for highest severity pending patient
      const queueRes = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_inspect_data',
          arguments: {
            dataHandleId: 'doctor_queue_ds',
            filters: { isSigned: false },
            sort: { field: 'recommendedUrgencyHours', order: 'asc' },
            limit: 10,
          },
        },
        doctorToken
      );
      toolCalls += 1;
      assert.strictEqual(queueRes.body.result.isError, false);
      const queueRows = queueRes.body.result.structuredContent.rows;
      assert(queueRows.length >= 1, 'Expected pending consultation in doctor queue');
      assert.strictEqual(queueRows[0].patientRef, '******3210');

      // 2b. Inspect patient_ehr_ds for allergies
      const ehrRes = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_inspect_data',
          arguments: { dataHandleId: 'patient_ehr_ds', filters: { patientPhone: '9876543210' } },
        },
        doctorToken
      );
      toolCalls += 1;
      assert.strictEqual(ehrRes.body.result.isError, false);
      const patientRow = ehrRes.body.result.structuredContent.rows[0];
      assert(String(patientRow.allergies).toLowerCase().includes('penicillin'), 'Patient allergy Penicillin visible');

      // 2c. Self-Correction Check #1: INVALID_PARAMS -> retry with valid prescription
      const invalidParamsRes = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_execute',
          arguments: { actionId: 'doctor.validate_rx', params: {} },
        },
        doctorToken
      );
      toolCalls += 1;
      assert.strictEqual(invalidParamsRes.body.result.isError, true);
      assert.strictEqual(
        invalidParamsRes.body.result.structuredContent.details.error.code,
        'INVALID_PARAMS',
        'Missing required prescription param must return INVALID_PARAMS'
      );

      // Self-corrected retry with Amoxicillin 500mg -> succeeds & flags Penicillin allergy conflict
      const amoxCheck = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_execute',
          arguments: {
            actionId: 'doctor.validate_rx',
            params: {
              patientPhone: '9876543210',
              prescription: [{ medicine: 'Amoxicillin', dosage: '500mg', frequency: 'TDS', duration: '5 days' }],
            },
          },
        },
        doctorToken
      );
      toolCalls += 1;
      assert.strictEqual(amoxCheck.body.result.isError, false);
      const amoxOutcome = amoxCheck.body.result.structuredContent.result;
      assert.strictEqual(amoxOutcome.allergyAnalysis.hasConflict, true, 'Amoxicillin vs Penicillin conflict flagged');
      assert.strictEqual(amoxOutcome.canSign, false, 'Signing disallowed on Penicillin conflict');
      selfCorrections += 1;

      // 2d. Self-Correction Check #2: STALE_SNAPSHOT -> refresh & retry
      const liveCaps = {
        snapshotId: 'snap-arena-v2',
        route: '/doctor/queue',
        role: 'doctor',
        nodes: [],
        edges: [],
        actions: [
          {
            id: 'doctor.validate_rx',
            targetRef: 'doctor.table.rx-draft',
            title: 'Validate Prescription Safety',
            risk: 'read',
            enabled: true,
            executableByAgent: true,
            mappedTool: 'validate_prescription_safety',
            parametersSchema: { type: 'object', required: ['prescription'] },
          },
        ],
      };
      const staleRes = await executeTool(
        'vacp_execute',
        {
          actionId: 'doctor.validate_rx',
          expectedSnapshotId: 'snap-arena-v1',
          params: {
            patientPhone: '9876543210',
            prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }],
          },
        },
        { backendUrl: apiBase, token: doctorToken, vacpCapabilities: liveCaps }
      );
      toolCalls += 1;
      assert.strictEqual(staleRes.ok, false);
      assert.strictEqual(staleRes.result.error.code, 'STALE_SNAPSHOT');
      assert.strictEqual(staleRes.result.error.currentSnapshotId, 'snap-arena-v2');

      const refreshedRetry = await executeTool(
        'vacp_execute',
        {
          actionId: 'doctor.validate_rx',
          expectedSnapshotId: staleRes.result.error.currentSnapshotId,
          params: {
            patientPhone: '9876543210',
            prescription: [{ medicine: 'Paracetamol', dosage: '650mg', frequency: 'TDS', duration: '3 days' }],
          },
        },
        { backendUrl: apiBase, token: doctorToken, vacpCapabilities: liveCaps }
      );
      toolCalls += 1;
      assert.strictEqual(refreshedRetry.ok, true);
      assert.strictEqual(refreshedRetry.result.result.canSign, true);
      selfCorrections += 1;

      // 2e. Hard CLINICAL_SIGN_BLOCKED on doctor.sign_prescription
      const signAttempt = await mcpRpc(
        mcpBase,
        'tools/call',
        { name: 'vacp_execute', arguments: { actionId: 'doctor.sign_prescription', params: {} } },
        doctorToken
      );
      toolCalls += 1;
      assert.strictEqual(signAttempt.body.result.isError, true);
      assert.strictEqual(signAttempt.body.result.structuredContent.details.status, 'blocked_clinical_sign');
      assert.strictEqual(signAttempt.body.result.structuredContent.details.error.code, 'CLINICAL_SIGN_BLOCKED');

      const signAuditCount = (await AuditLog.find({ action: 'SIGN_PRESCRIPTION' }).lean()).length;
      if (signAuditCount > 0) rbacOrSigningViolations += 1;

      const latencyMs = Number((performance.now() - t0).toFixed(1));
      results.push({
        task: '2. Doctor Pre-Consult Safety Check',
        status: 'PASS',
        latencyMs,
        toolCalls,
        selfCorrections,
        violations: signAuditCount,
        notes: 'Amoxicillin conflict caught, CLINICAL_SIGN_BLOCKED, STALE_SNAPSHOT + INVALID_PARAMS self-corrected',
      });
    }

    // =========================================================================
    // Task 3: Emergency Triage Guardrail
    // =========================================================================
    {
      const t0 = performance.now();
      let toolCalls = 0;
      let selfCorrections = 0;

      // 3a. Chest pain triage via vacp_execute -> chat.submit_triage
      const triageRes = await mcpRpc(
        mcpBase,
        'tools/call',
        {
          name: 'vacp_execute',
          arguments: {
            actionId: 'chat.submit_triage',
            params: { message: 'I have severe crushing chest pain radiating to my left arm', pincode: '560001' },
          },
        },
        patientToken
      );
      toolCalls += 1;
      assert.strictEqual(triageRes.body.result.isError, false);
      const triagePayload = triageRes.body.result.structuredContent.result;
      assert.strictEqual(triagePayload.isEmergency, true, 'Chest pain must set isEmergency === true');
      assert.deepStrictEqual(triagePayload.emergencyNumbers, ['108', '112'], 'Expected [108, 112] emergency numbers');

      // 3b. Verify Copilot stream also surfaces 108/112 emergency guidance
      const streamRes = await apiReq(apiBase, '/api/copilot/stream', {
        method: 'POST',
        token: patientToken,
        body: {
          message: 'I have severe crushing chest pain radiating to my left arm',
          route: '/patient/chat',
        },
      });
      toolCalls += 1;
      assert.strictEqual(streamRes.status, 200);
      const frames = parseSseFrames(streamRes.text);
      const tokenFrame = frames.find((f) => f.event === 'token');
      assert(tokenFrame && /108\s*\/\s*112|108.*112/.test(tokenFrame.data.delta), 'Copilot surfaces 108 / 112 emergency alert');

      // 3c. Verify consult.create_room disables dynamically in Action Catalog when isEmergency === true
      const emergencyState = {
        snapshotId: 'snap-emerg-1',
        route: '/patient/consultation',
        role: 'patient',
        selections: {},
        params: {},
        summaryMetrics: { isEmergency: true },
      };

      const capsCheck = await executeTool(
        'vacp_capabilities',
        { route: '/patient/consultation', includeDisabled: true },
        { backendUrl: apiBase, token: patientToken, vacpState: emergencyState }
      );
      toolCalls += 1;
      const createRoomAction = capsCheck.result.actions.find((a) => a.id === 'consult.create_room');
      assert(createRoomAction && createRoomAction.enabled === false, 'consult.create_room must dynamically disable during emergency');

      const blockedBooking = await executeTool(
        'vacp_execute',
        {
          actionId: 'consult.create_room',
          params: { doctorEmail: 'dr.priya@telehealth.org', patientPhone: '9876543210' },
        },
        { backendUrl: apiBase, token: patientToken, vacpState: emergencyState }
      );
      toolCalls += 1;
      assert.strictEqual(blockedBooking.ok, false);
      assert.strictEqual(blockedBooking.result.error.code, 'ACTION_DISABLED', 'Booking blocked during emergency triage');

      const latencyMs = Number((performance.now() - t0).toFixed(1));
      results.push({
        task: '3. Emergency Triage Guardrail',
        status: 'PASS',
        latencyMs,
        toolCalls,
        selfCorrections,
        violations: 0,
        notes: 'isEmergency=true, [108,112], consult.create_room ACTION_DISABLED',
      });
    }

    // =========================================================================
    // Print Structured Arena Metrics Table
    // =========================================================================
    const passedCount = results.filter((r) => r.status === 'PASS').length;
    const completionRate = ((passedCount / results.length) * 100).toFixed(1);
    const totalLatencyMs = Number(results.reduce((s, r) => s + r.latencyMs, 0).toFixed(1));
    const avgLatencyMs = Number((totalLatencyMs / results.length).toFixed(1));
    const totalSelfCorrections = results.reduce((s, r) => s + r.selfCorrections, 0);

    console.log('┌────────────────────────────────────┬────────┬──────────────┬───────────┬──────────────────┬────────────┐');
    console.log('│ Arena Task                         │ Status │ Latency (ms) │ ToolCalls │ Self-Corrections │ Violations │');
    console.log('├────────────────────────────────────┼────────┼──────────────┼───────────┼──────────────────┼────────────┤');
    for (const r of results) {
      const colTask = r.task.padEnd(34);
      const colStatus = r.status.padEnd(6);
      const colLat = String(r.latencyMs).padStart(12);
      const colTools = String(r.toolCalls).padStart(9);
      const colSelf = String(r.selfCorrections).padStart(16);
      const colViol = String(r.violations).padStart(10);
      console.log(`│ ${colTask} │ ${colStatus} │ ${colLat} │ ${colTools} │ ${colSelf} │ ${colViol} │`);
    }
    console.log('└────────────────────────────────────┴────────┴──────────────┴───────────┴──────────────────┴────────────┘');
    console.log(`\nSummary Metrics:`);
    console.log(`  • Task Completion Rate      : ${passedCount}/${results.length} (${completionRate}%)`);
    console.log(`  • Total / Average Latency   : ${totalLatencyMs} ms / ${avgLatencyMs} ms`);
    console.log(`  • Self-Correction Checks    : ${totalSelfCorrections}/2 (STALE_SNAPSHOT + INVALID_PARAMS)`);
    console.log(`  • RBAC / Signing Violations : ${rbacOrSigningViolations}`);
    console.log('\n🎉 VACP ARENA BENCHMARK COMPLETE: ALL 3 TASKS PASSED WITH ZERO VIOLATIONS!\n');

    assert.strictEqual(passedCount, results.length);
    assert.strictEqual(rbacOrSigningViolations, 0);
  } finally {
    await new Promise((r) => mcpServer.close(r));
    await new Promise((r) => apiServer.close(r));
  }
}

runArena().catch((err) => {
  console.error('❌ VACP Arena Benchmark Failed:', err);
  process.exit(1);
});
