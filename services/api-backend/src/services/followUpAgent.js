/**
 * Follow-up agent.
 *
 * After a doctor signs a consultation the agent plans check-ins, sends them when
 * they fall due, reads the patient's replies and tells the treating doctor when
 * a patient is getting worse, has stopped the medicine, reports a danger sign or
 * has gone quiet.
 *
 * Boundaries (by design):
 *  - It only collects and summarises what the patient says. It never gives
 *    treatment advice and never changes a prescription.
 *  - Danger signs are caught by the deterministic red-flag gate before any model runs.
 *  - Whether to escalate is decided by fixed rules, never by the model.
 *  - If the model is unavailable it falls back to plain keyword rules and says so.
 */
const FollowUp = require('../models/FollowUp');
const { env } = require('../config/env');
const { detectRedFlags } = require('../../../../modules/multilingual-chatbot/redFlags');
const { fetchWithRetry } = require('../../../../modules/clinical-ai-scribe/speechToText');

const HOUR = 3600 * 1000;
const MISSED_AFTER_HOURS = 48;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const LEVEL_RANK = { none: 0, review: 1, urgent: 2 };

function offsetsHours() {
  const raw = process.env.FOLLOWUP_OFFSETS_HOURS || '24,72,168';
  const list = raw.split(',').map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n > 0);
  return list.length ? list : [24, 72, 168];
}

function cleanList(v) {
  return (Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean);
}

function medicineNames(summaryData) {
  return cleanList((summaryData?.prescription || []).map((m) => (typeof m === 'string' ? m : m?.medicine || m?.drug)));
}

/** Fixed, readable questions. No model involved, so they are always safe to send. */
function buildQuestion({ index, total, diagnosis, medicines }) {
  const cond = diagnosis[0] ? ` for ${diagnosis[0]}` : '';
  const meds = medicines.length ? ` Are you taking ${medicines.slice(0, 4).join(', ')} as the doctor prescribed?` : '';
  if (index === 0) {
    return `How are you feeling since your consultation${cond}? Is it better, about the same, or worse?${meds}`;
  }
  if (index === total - 1) {
    return `Has the problem${cond} gone away? Please tell us if you still have symptoms or any new ones.${meds}`;
  }
  return `A quick check-in${cond}: how are your symptoms today compared with the day you saw the doctor?${meds}`;
}

/** Creates the plan for a signed consultation. Safe to call twice. */
async function createFollowUpPlan(consultation, { now = new Date() } = {}) {
  if (!consultation || !consultation.isSigned) return null;
  const consultationId = String(consultation._id);
  const existing = await FollowUp.findOne({ consultationId }).lean();
  if (existing) return existing;

  const diagnosis = cleanList(consultation.summary_data?.diagnosis);
  const symptoms = cleanList(consultation.summary_data?.symptoms);
  const medicines = medicineNames(consultation.summary_data);
  const offsets = offsetsHours();
  const base = consultation.signedAt ? new Date(consultation.signedAt) : now;

  return FollowUp.create({
    consultationId,
    patient_phonenumber: consultation.patient_phonenumber,
    doctor_email_id: consultation.doctor_email_id,
    diagnosis,
    symptoms,
    medicines,
    // Set explicitly: the in-memory fallback store does not apply schema defaults.
    status: 'ACTIVE',
    escalation: { level: 'none', reason: '', at: null, acknowledgedBy: '', acknowledgedAt: null, doctorNote: '' },
    checkIns: offsets.map((h, index) => ({
      dueAt: new Date(base.getTime() + h * HOUR),
      status: 'PENDING',
      question: buildQuestion({ index, total: offsets.length, diagnosis, medicines }),
    })),
  });
}

/* ---------------------------- reading the reply ---------------------------- */

const RULES = {
  worse: /\b(worse|worsen(ed|ing)?|getting worse|more (pain|severe)|increased|higher|not (getting )?better|no improvement|same or worse)\b|बढ़|ज्यादा खराब|jyada kharab|kharab ho/i,
  better: /\b(better|improv(ed|ing)|much better|recovered|gone|cured|fine now|no (more )?(pain|fever|symptoms))\b|ठीक हूं|theek hai|aaram/i,
  same: /\b(same|unchanged|no change|still)\b/i,
  stopped: /\b(stopped|quit|not taking|not been taking|didn'?t take|did not take|ran out|finished early|skipped|missed (my )?(dose|doses|medicine|tablet))\b|नहीं ली|nahi li|dawai band/i,
  taking: /\b(taking|took|have been taking|on time|regularly|as prescribed|completed the course)\b|le raha|le rahi/i,
};

function ruleBasedAssessment(text) {
  const t = String(text || '');
  let trend = 'unclear';
  if (RULES.worse.test(t)) trend = 'worse';
  else if (RULES.better.test(t)) trend = 'better';
  else if (RULES.same.test(t)) trend = 'same';
  let adherence = 'unknown';
  if (RULES.stopped.test(t)) adherence = 'stopped';
  else if (RULES.taking.test(t)) adherence = 'taking';
  return {
    trend,
    adherence,
    newSymptoms: [],
    summary: t.length > 240 ? `${t.slice(0, 237)}...` : t,
    source: 'rule-based',
  };
}

const ASSESS_PROMPT = `You read one patient's reply to a post-consultation check-in. Output ONLY a JSON object:
{"trend":"better|same|worse|unclear","adherence":"taking|missed|stopped|unknown","new_symptoms":["..."],"summary":"one short sentence"}
Rules: report only what the patient actually said. Do not guess, diagnose or give medical advice.
If the reply does not say, use "unclear" or "unknown". "summary" restates the patient's reply for their doctor.`;

function extractJson(text) {
  const s = String(text || '').replace(/```json|```/gi, '').trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a === -1 || b === -1) throw new Error('no JSON in model output');
  return JSON.parse(s.slice(a, b + 1));
}

async function llmAssessment(text, followUp) {
  if (!env.TOKENLAB_API_KEY) return null;
  try {
    const res = await fetchWithRetry(
      `${String(env.TOKENLAB_API_BASE || 'https://api.tokenlab.amd.com/v1').replace(/\/+$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.TOKENLAB_API_KEY}` },
        body: JSON.stringify({
          model: env.TOKENLAB_MODEL || 'Qwen3.8-27B',
          temperature: 0.1,
          max_tokens: 300,
          reasoning_effort: 'none',
          messages: [
            { role: 'system', content: ASSESS_PROMPT },
            {
              role: 'user',
              content: `Condition: ${followUp.diagnosis.join(', ') || 'not stated'}\nMedicines: ${followUp.medicines.join(', ') || 'none'}\nPatient reply: ${text}`,
            },
          ],
        }),
      },
      30000
    );
    if (!res.ok) return null;
    const json = await res.json();
    const parsed = extractJson(json?.choices?.[0]?.message?.content);
    const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
    return {
      trend: pick(parsed.trend, ['better', 'same', 'worse', 'unclear'], 'unclear'),
      adherence: pick(parsed.adherence, ['taking', 'missed', 'stopped', 'unknown'], 'unknown'),
      newSymptoms: cleanList(parsed.new_symptoms).slice(0, 8),
      summary: String(parsed.summary || '').slice(0, 300),
      source: 'llm',
    };
  } catch (err) {
    console.warn('[FollowUp] model assessment failed, using keyword rules:', err.message);
    return null;
  }
}

/**
 * Reads a reply. The red-flag gate runs first; its result cannot be overridden by the model.
 */
async function assessReply(text, followUp) {
  const redFlag = detectRedFlags(text, {});
  const base = (await llmAssessment(text, followUp)) || ruleBasedAssessment(text);
  if (redFlag) {
    return {
      ...base,
      redFlag: redFlag.category,
      redFlagLevel: redFlag.isEmergency || redFlag.isCrisis ? 'urgent' : 'review',
      redFlagInfo: {
        title: redFlag.title,
        narrative: redFlag.narrative,
        emergencyNumbers: redFlag.emergencyNumbers || null,
        helplines: redFlag.helplines || null,
        isEmergency: Boolean(redFlag.isEmergency),
        isCrisis: Boolean(redFlag.isCrisis),
      },
    };
  }
  return { ...base, redFlag: '', redFlagLevel: 'none' };
}

/** Fixed escalation rules. Returns { level, reason }. */
function decideEscalation(assessment) {
  if (assessment.redFlagLevel === 'urgent') {
    return { level: 'urgent', reason: `Patient reported a danger sign (${assessment.redFlag.replace(/_/g, ' ')}).` };
  }
  if (assessment.redFlagLevel === 'review') {
    return { level: 'review', reason: `Patient reported a warning sign (${assessment.redFlag.replace(/_/g, ' ')}).` };
  }
  if (assessment.trend === 'worse') return { level: 'review', reason: 'Patient says they are getting worse.' };
  if (assessment.adherence === 'stopped' || assessment.adherence === 'missed') {
    return { level: 'review', reason: 'Patient is not taking the prescribed medicine.' };
  }
  if (assessment.newSymptoms?.length) {
    return { level: 'review', reason: `Patient reports new symptoms: ${assessment.newSymptoms.join(', ')}.` };
  }
  return { level: 'none', reason: '' };
}

function applyEscalation(followUp, { level, reason }, at) {
  const current = followUp.escalation || { level: 'none' };
  if (level === 'none') return current;
  const supersede = current.level === 'none' || current.acknowledgedAt || LEVEL_RANK[level] > LEVEL_RANK[current.level];
  return supersede ? { level, reason, at, acknowledgedBy: '', acknowledgedAt: null, doctorNote: '' } : current;
}

/** Stores a patient's reply for check-in `index`, runs the assessment and escalates if needed. */
async function recordReply(followUpId, index, text, { now = new Date() } = {}) {
  const followUp = await FollowUp.findById(followUpId).lean();
  if (!followUp) return { error: 'NOT_FOUND' };
  const ci = (followUp.checkIns || [])[index];
  if (!ci) return { error: 'NOT_FOUND' };
  if (ci.status === 'ANSWERED') return { error: 'ALREADY_ANSWERED' };
  if (ci.status === 'PENDING') return { error: 'NOT_DUE' };

  const assessment = await assessReply(text, followUp);
  const decision = decideEscalation(assessment);

  const checkIns = followUp.checkIns.map((c, i) => (i === index
    ? {
        ...c,
        status: 'ANSWERED',
        answeredAt: now,
        answer: text,
        assessment: {
          trend: assessment.trend,
          adherence: assessment.adherence,
          newSymptoms: assessment.newSymptoms || [],
          redFlag: assessment.redFlag,
          summary: assessment.summary,
          source: assessment.redFlag ? 'red-flag' : assessment.source,
        },
      }
    : c));

  const escalation = applyEscalation(followUp, decision, now);
  const status = escalation.level !== 'none' && !escalation.acknowledgedAt
    ? 'ESCALATED'
    : checkIns.every((c) => c.status === 'ANSWERED' || c.status === 'MISSED') ? 'COMPLETED' : 'ACTIVE';

  const updated = await FollowUp.findOneAndUpdate(
    { _id: followUp._id },
    { $set: { checkIns, escalation, status } },
    { new: true }
  );
  return { followUp: updated, assessment, escalated: decision.level !== 'none' };
}

/* -------------------------------- scheduler -------------------------------- */

/** Sends due check-ins, marks unanswered ones missed, escalates silent patients. */
async function runFollowUpTick({ now = new Date(), stompBroker = null } = {}) {
  const open = await FollowUp.find({ status: { $in: ['ACTIVE', 'ESCALATED'] } }).lean();
  let sent = 0;
  let missed = 0;
  let escalated = 0;

  for (const fu of open) {
    let changed = false;
    let escalation = fu.escalation || { level: 'none' };
    const checkIns = (fu.checkIns || []).map((c) => {
      const due = new Date(c.dueAt).getTime();
      if (c.status === 'PENDING' && due <= now.getTime()) {
        sent += 1;
        changed = true;
        stompBroker?.broadcastToTopic?.(`/topic/patient/${fu.patient_phonenumber}/followup`, {
          type: 'FOLLOW_UP_DUE',
          followUpId: String(fu._id),
        });
        return { ...c, status: 'SENT', sentAt: now };
      }
      if (c.status === 'SENT' && due + MISSED_AFTER_HOURS * HOUR <= now.getTime()) {
        missed += 1;
        changed = true;
        return { ...c, status: 'MISSED' };
      }
      return c;
    });
    if (!changed) continue;

    const missedCount = checkIns.filter((c) => c.status === 'MISSED').length;
    if (missedCount >= 2 && escalation.level === 'none') {
      escalation = applyEscalation(fu, { level: 'review', reason: 'Patient has not answered two check-ins in a row.' }, now);
      escalated += 1;
    }
    const status = escalation.level !== 'none' && !escalation.acknowledgedAt
      ? 'ESCALATED'
      : checkIns.every((c) => c.status === 'ANSWERED' || c.status === 'MISSED') ? 'COMPLETED' : 'ACTIVE';
    await FollowUp.findOneAndUpdate({ _id: fu._id }, { $set: { checkIns, escalation, status } });
  }
  return { checked: open.length, sent, missed, escalated };
}

let activeHandle = null;

function stopFollowUpWorker() {
  if (activeHandle?.timer) clearInterval(activeHandle.timer);
  activeHandle = null;
}

function startFollowUpWorker({ stompBroker = null, intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  stopFollowUpWorker();
  const timer = setInterval(() => {
    runFollowUpTick({ stompBroker }).catch((err) => console.error('[FollowUp] tick error:', err.message));
  }, Math.max(1000, Number(intervalMs) || DEFAULT_INTERVAL_MS));
  if (typeof timer.unref === 'function') timer.unref();
  activeHandle = { timer, stop: stopFollowUpWorker };
  return activeHandle;
}

module.exports = {
  createFollowUpPlan,
  recordReply,
  assessReply,
  decideEscalation,
  ruleBasedAssessment,
  runFollowUpTick,
  startFollowUpWorker,
  stopFollowUpWorker,
  buildQuestion,
};
