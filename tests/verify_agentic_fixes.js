/**
 * Focused checks for: role-filtered MCP tool list, pharmacist stock questions routed to
 * inventory tools, and the retry on a briefly unavailable model service.
 */
const assert = require('assert');
const { handleJsonRpcMessage } = require('../services/mcp-server/src/mcpDispatcher');
const { buildDeterministicPlan } = require('../services/api-backend/src/routes/copilot.routes');
const { fetchWithRetry } = require('../modules/clinical-ai-scribe/speechToText');
const http = require('http');

async function names(role) {
  const res = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, role ? { auth: { role, subject: 't', email: 't@x.test' } } : {});
  return res.result.tools.map((t) => t.name);
}

(async () => {
  const patient = await names('patient');
  assert(patient.includes('triage_patient_symptoms'));
  for (const hidden of ['update_pharmacy_inventory', 'analyze_pharmacy_deficit', 'update_surge_alert_status', 'evaluate_regional_surges']) {
    assert(!patient.includes(hidden), `patient must not be offered ${hidden}`);
  }
  const doctor = await names('doctor');
  assert(doctor.includes('get_patient_ehr') && !doctor.includes('update_pharmacy_inventory'));
  const pharmacist = await names('pharmacist');
  assert(pharmacist.includes('analyze_pharmacy_deficit') && !pharmacist.includes('get_patient_ehr'));
  assert((await names('')).length === 18, 'no sign-in keeps the full catalog');
  console.log('  ok  tool list is filtered by role');

  const auth = { role: 'pharmacist', email: 'p@x.test' };
  for (const q of [
    'which pharmacies near 560038 are low on paracetamol',
    'am I running out of amoxicillin',
    'what is low in stock',
  ]) {
    const plan = buildDeterministicPlan({ message: q, route: '/pharmacy/inventory', effectiveRole: 'pharmacist', auth });
    assert.strictEqual(plan.steps?.[0]?.name, 'analyze_pharmacy_deficit', `"${q}" should check stock, got ${JSON.stringify(plan.steps?.[0]?.name)}`);
  }
  console.log('  ok  pharmacist stock questions go to the inventory tools');

  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    res.statusCode = calls === 1 ? 503 : 200;
    res.end('{}');
  });
  await new Promise((r) => server.listen(8295, r));
  const r = await fetchWithRetry('http://localhost:8295/', {}, 5000);
  server.close();
  assert.strictEqual(r.status, 200);
  assert.strictEqual(calls, 2);
  console.log('  ok  a 503 from the model service is retried once');
  console.log('\nAll agentic fix checks passed.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
