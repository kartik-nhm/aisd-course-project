const assert = require('assert');
const { heuristicClinicalExtraction, extractClinicalEntities, classifyConsultationSeverity, heuristicTriage } = require('../modules/clinical-ai-scribe');

const empty = (v) => Object.values(v).every((x) => x === '');
let n = 0;
const ok = (name) => console.log(`ok ${++n} - ${name}`);

(async () => {
  // knee pain
  const knee = 'Doctor: What happened? Patient: My knee hurts when I walk, since a week. Doctor: Take rest.';
  const k = heuristicClinicalExtraction(knee);
  const ks = k.symptoms.join('|').toLowerCase();
  assert(!/fever|fatigue/.test(ks), ks);
  assert(ks.includes('knee'), 'knee pain captured');
  assert.deepStrictEqual(k.diagnosis, []);
  assert(!/upper respiratory|URTI/i.test(JSON.stringify(k)));
  assert(empty(k.vitals), JSON.stringify(k.vitals));
  assert.deepStrictEqual(k.prescription, []);
  assert.deepStrictEqual(k.tests_recommended, []);
  assert.deepStrictEqual(k.follow_up_plan, []);
  assert.strictEqual(k.extractionSource, 'rule-based');
  assert.strictEqual(k.needsReview, true);
  ok('knee pain: no fever, no URTI, no vitals, no medicines, flagged unreviewed');

  const kt = heuristicTriage(knee);
  assert(['Unassessed', 'Low'].includes(kt.severity));
  assert(!/reassuring|vitals/i.test(kt.rationale), kt.rationale);
  assert.strictEqual(kt.severity, 'Unassessed');
  assert.strictEqual(kt.rationale, 'Not assessed automatically. The doctor must set the urgency.');
  ok('knee pain triage is Unassessed with honest rationale');

  // vitals
  const v = heuristicClinicalExtraction('Doctor: BP is 150/95 and pulse 102.');
  assert.strictEqual(v.vitals.bloodPressure, '150/95');
  assert.strictEqual(v.vitals.pulse, '102 bpm');
  assert.strictEqual(v.vitals.temperature, '');
  assert.strictEqual(v.vitals.spo2, '');
  assert.strictEqual(v.vitals.respiratoryRate, '');
  assert.deepStrictEqual(v.symptoms, []);
  assert.deepStrictEqual(v.diagnosis, []);
  assert.deepStrictEqual(v.prescription, []);
  ok('stated BP and pulse only; nothing else invented');

  const v2 = heuristicClinicalExtraction('Doctor: Temperature 101.4 F, SpO2 96%, respiratory rate 18.');
  assert.strictEqual(v2.vitals.temperature, "101.4 F");
  assert.strictEqual(v2.vitals.spo2, '96%');
  assert.strictEqual(v2.vitals.respiratoryRate, '18/min');
  assert.strictEqual(v2.vitals.bloodPressure, '');
  ok('temperature, SpO2 and respiratory rate parsed when stated');

  // SOS
  const rx = heuristicClinicalExtraction('Doctor: Take paracetamol 500mg SOS.');
  assert.strictEqual(rx.prescription.length, 1);
  assert.deepStrictEqual(rx.prescription[0], { medicine: 'Paracetamol', dosage: '500mg', frequency: 'SOS', duration: '', instructions: '' });
  ok('paracetamol 500mg SOS keeps SOS, no invented duration or instructions');

  const rx2 = heuristicClinicalExtraction('Doctor: Start amoxicillin 500mg twice daily for 5 days after meals.');
  assert.deepStrictEqual(rx2.prescription[0], { medicine: 'Amoxicillin', dosage: '500mg', frequency: 'twice daily', duration: '5 days', instructions: 'after meals' });
  ok('fully stated prescription is captured exactly');

  const rx3 = heuristicClinicalExtraction('Patient: I took paracetamol yesterday. Doctor: Okay, rest well.');
  assert.deepStrictEqual(rx3.prescription, []);
  ok('patient-reported past medicine is not a prescription');

  // negation
  const neg = heuristicClinicalExtraction('Patient: I have a headache but no fever, no cough.');
  const ns = neg.symptoms.join('|').toLowerCase();
  assert(!/fever|cough/.test(ns), ns);
  assert(ns.includes('headache'));
  ok('negated symptoms excluded');

  // diagnosis
  const dx = heuristicClinicalExtraction('Patient: My ankle is swollen after a fall. Doctor: This is a sprain. Take rest and keep it elevated.');
  assert.deepStrictEqual(dx.diagnosis, ['Sprain']);
  assert.deepStrictEqual(dx.prescription, []);
  assert.deepStrictEqual(dx.vitals && empty(dx.vitals), true);
  ok('stated diagnosis is the only diagnosis');

  // empty / no-invention across blank
  const blank = heuristicClinicalExtraction('');
  assert.deepStrictEqual([blank.symptoms, blank.diagnosis, blank.prescription], [[], [], []]);
  ok('empty transcript yields empty result');

  // BP 150/95 triage must not claim reassuring
  const t2 = heuristicTriage('Doctor: BP is 150/95.');
  assert(!/reassuring/i.test(t2.rationale));
  assert.strictEqual(t2.severity, 'Unassessed');
  ok('stated BP 150/95 does not produce reassuring triage');

  // red flags
  assert.strictEqual(heuristicTriage('Patient: I have chest pain spreading to my left arm.').severity, 'Critical');
  assert.strictEqual(heuristicTriage('Patient: I have no chest pain.').severity, 'Unassessed');
  assert.strictEqual(heuristicTriage('Patient: I am getting breathless and have shortness of breath.').severity, 'High');
  assert.strictEqual(heuristicTriage('Doctor: BP is 190/125 today.').severity, 'Critical');
  assert.strictEqual(heuristicTriage('Doctor: SpO2 is 90%.').severity, 'High');
  assert.strictEqual(heuristicTriage('Patient: He had a seizure this morning.').severity, 'Critical');
  ok('red flags escalate; negated red flags do not');

  // async entry points with no model keys
  const e = await extractClinicalEntities({ transcript: knee, tokenlabApiKey: '' });
  assert.strictEqual(e.extractionSource, 'rule-based');
  assert.strictEqual(e.needsReview, true);
  assert.deepStrictEqual(e.prescription, []);
  const t = await classifyConsultationSeverity({ transcript: knee, tokenlabApiKey: '' });
  assert.strictEqual(t.severity, 'Unassessed');
  ok('async entry points use the honest rule-based path');

  console.log(`\nAll ${n} scribe no-invention checks passed.`);
})().catch((err) => { console.error(err); process.exit(1); });
