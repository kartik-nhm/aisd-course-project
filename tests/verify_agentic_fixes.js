/**
 * Focused checks for: role-filtered MCP tool list, pharmacist stock questions routed to
 * inventory tools, and the retry on a briefly unavailable model service.
 */
const assert = require('assert');
const { handleJsonRpcMessage } = require('../services/mcp-server/src/mcpDispatcher');
const { buildDeterministicPlan, summarizeStepResult } = require('../services/api-backend/src/routes/copilot.routes');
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
  assert((await names('')).length === 19, 'no sign-in keeps the full catalog');
  assert(patient.includes('find_nearby_pharmacies'), 'patients can search nearby pharmacies');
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

  const pAuth = { role: 'patient', phone: '9000000001' };
  let np = buildDeterministicPlan({ message: 'what are my nearest pharmacies near 560038', route: '/patient/consultation', effectiveRole: 'patient', auth: pAuth });
  assert.strictEqual(np.steps[0].name, 'find_nearby_pharmacies');
  assert.strictEqual(np.steps[0].args.pincode, '560038');
  np = buildDeterministicPlan({ message: 'what are my nearest pharamcies', route: '/', effectiveRole: 'patient', auth: pAuth, profilePincode: '580030' });
  assert.strictEqual(np.steps[0].args.pincode, '580030', 'uses the saved pincode when the browser cannot give a location');
  assert(/580030/.test(np.infoNote), 'tells the person which saved pincode was used');
  np = buildDeterministicPlan({ message: 'what are my nearest pharamcies', route: '/', effectiveRole: 'patient', auth: pAuth, profilePincode: '560001', uiTools: [{ name: 'ui_get_user_location', risk: 'read' }] });
  assert.strictEqual(np.steps[0].name, 'ui_get_user_location', 'asks for the current location before using a saved pincode');
  np = buildDeterministicPlan({ message: 'what are my nearest pharamcies', route: '/', effectiveRole: 'patient', auth: pAuth, profilePincode: '560001', uiTools: [{ name: 'ui_get_user_location', risk: 'read' }], locationFailed: true });
  assert.strictEqual(np.steps[0].args.pincode, '560001', 'after a declined location it falls back to the saved pincode');
  np = buildDeterministicPlan({ message: 'find a pharmacy near me', route: '/', effectiveRole: 'patient', auth: pAuth });
  assert.strictEqual(np.steps.length, 0, 'no pincode: asks instead of guessing');
  assert(/pincode/.test(np.infoNote));
  for (const q of ['so which all doctors are avaiable currently?', 'which doctors are available now', 'is any physician online']) {
    const dp = buildDeterministicPlan({ message: q, route: '/patient/pharmacies', effectiveRole: 'patient', auth: pAuth, vacpCapabilities: { actions: [], entities: [] } });
    assert.strictEqual(dp.steps[0]?.name, 'list_available_doctors', `"${q}" should list doctors, got ${dp.steps[0]?.name}`);
  }
  const unknown = buildDeterministicPlan({ message: 'blah blah', route: '/', effectiveRole: 'patient', auth: pAuth, vacpCapabilities: { actions: [], entities: [] } });
  assert.strictEqual(unknown.steps.length, 0, 'unrecognised questions get help text, not a technical capabilities dump');
  assert(/doctors are available/.test(unknown.infoNote));
  const help = buildDeterministicPlan({ message: 'hello can you help me', route: '/', effectiveRole: 'patient', auth: pAuth, vacpCapabilities: { actions: [], entities: [] } });
  assert.strictEqual(help.steps.length, 0);
  assert(!/JWT|HMAC|nonce|RBAC/i.test(help.infoNote), 'help text has no technical jargon');
  console.log('  ok  doctor questions match plurals and typos; unknown questions and "help" get plain guidance');

  let rp = buildDeterministicPlan({ message: 'Show my health records', route: '/patient/consultation', effectiveRole: 'patient', auth: { role: 'patient', email: 'x@y.test' }, accountPhone: '9000000001' });
  assert.strictEqual(rp.steps[0].name, 'get_patient_ehr');
  assert.strictEqual(rp.steps[0].args.patientPhone, '9000000001', 'uses the account phone when the token has none');
  rp = buildDeterministicPlan({ message: 'Show my health records', route: '/', effectiveRole: 'patient', auth: { role: 'patient', email: 'x@y.test' } });
  assert.strictEqual(rp.steps.length, 0, 'no phone: asks instead of calling the tool with nothing');
  assert(/phone number/.test(rp.infoNote) && !/patientPhone/.test(rp.infoNote));
  console.log('  ok  "show my records" finds the patient\'s own phone, or asks plainly; no raw tool error');

  const locTools = [{ name: 'ui_get_user_location', risk: 'read' }];
  np = buildDeterministicPlan({ message: 'what are my nearest pharamcies', route: '/', effectiveRole: 'patient', auth: pAuth, uiTools: locTools });
  assert.strictEqual(np.steps[0].name, 'ui_get_user_location', 'asks the browser for the location');
  assert.strictEqual(np.steps[0].args.resendMessage, 'what are my nearest pharamcies');
  np = buildDeterministicPlan({ message: 'what are my nearest pharamcies (using my current location)', route: '/', effectiveRole: 'patient', auth: pAuth, uiTools: locTools, sharedLocation: { lat: 12.97, lng: 77.64 } });
  assert.deepStrictEqual(np.steps[0].args, { lat: 12.97, lng: 77.64 }, 'uses the shared coordinates');
  assert.strictEqual(np.authoritative, true, 'model plan cannot replace it');
  console.log('  ok  patients get nearby pharmacies from a pincode, never a guessed one');

  const docs = [
    { name: 'Dr. A', specialty: 'Cardiology', email: 'a@secret.test', isAvailable: false },
    { name: 'Dr. B', specialty: 'General Medicine', email: 'b@secret.test', isAvailable: false },
  ];
  let said = summarizeStepResult('list_available_doctors', { doctors: docs });
  assert(/None of the 2 doctors is available right now/.test(said), 'says plainly that nobody is available');
  assert(!/@/.test(said) && !/Available doctors/.test(said), 'no email addresses and no misleading "Available doctors" heading');
  said = summarizeStepResult('list_available_doctors', { doctors: [{ ...docs[0], isAvailable: true }, docs[1]] });
  assert(/1 of 2 doctors is available right now/.test(said));
  assert(said.indexOf('Dr. A') < said.indexOf('Dr. B'), 'available doctors are listed first');
  console.log('  ok  the doctor list says who is available, hides emails and puts available doctors first');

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
