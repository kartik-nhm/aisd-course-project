/**
 * SSE Copilot Orchestrator & Server Confirmation Gate
 * Bridges CopilotDrawer (/api/copilot/stream, /api/copilot/confirm)
 * to the hardened MCP Server tool catalog & VACP static tools.
 */

const crypto = require('crypto');
const express = require('express');
const Patient = require('../models/Patient');
const User = require('../models/User');
const { tokenlabChat } = require('../../../../modules/llm/tokenlabClient');
const { v4: uuidv4 } = require('uuid');
const { env } = require('../config/env');
const { attachAuth, requireAuth, recordAuditLog } = require('../middleware/auth');

// Import in-process MCP dispatcher from sibling workspace
const mcpServer = require('../../../mcp-server/index');

const router = express.Router();
router.use(attachAuth);

const MAX_ORCHESTRATOR_STEPS = 5; // Strict bound <= 6
const STREAM_LATENCY_BUDGET_MS = 45000;
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_ACTIONS = 500;

// Bounded store of server-issued confirmation nonces
const pendingActions = new Map();

function sweepExpiredPendingActions() {
  const now = Date.now();
  for (const [k, v] of pendingActions.entries()) {
    if (now > v.expiresAt || v.used) {
      pendingActions.delete(k);
    }
  }
}

function issueConfirmationNonce({
  userId,
  userRole,
  toolName,
  action,
  params,
  idempotencyKey,
  targetAgentId = null,
  targetEntityId = null,
  snapshotId = null,
}) {
  sweepExpiredPendingActions();
  if (pendingActions.size >= MAX_PENDING_ACTIONS) {
    const oldestKey = pendingActions.keys().next().value;
    pendingActions.delete(oldestKey);
  }

  const nonceId = uuidv4();
  const createdAt = Date.now();
  const expiresAt = createdAt + CONFIRMATION_TTL_MS;

  const entry = {
    nonceId,
    userId: String(userId),
    userRole: String(userRole),
    toolName: String(toolName),
    action: String(action || toolName),
    params: params && typeof params === 'object' ? params : {},
    idempotencyKey: String(idempotencyKey || `cp-${nonceId}`),
    targetAgentId,
    targetEntityId,
    snapshotId,
    createdAt,
    expiresAt,
    used: false,
  };

  pendingActions.set(nonceId, entry);

  const payloadB64 = Buffer.from(
    JSON.stringify({
      nonceId,
      userId: entry.userId,
      toolName: entry.toolName,
      idempotencyKey: entry.idempotencyKey,
      expiresAt,
    }),
    'utf8'
  ).toString('base64url');

  const sig = crypto
    .createHmac('sha256', env.AGENT_SIGNING_SECRET)
    .update(payloadB64)
    .digest('hex');

  return {
    confirmationNonce: `${payloadB64}.${sig}`,
    idempotencyKey: entry.idempotencyKey,
    nonceId,
    expiresAt,
  };
}

function verifyConfirmationNonce(confirmationNonce) {
  const raw = String(confirmationNonce || '').trim();
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) {
    return { valid: false, status: 400, error: 'Malformed confirmationNonce' };
  }

  const payloadB64 = raw.slice(0, dotIdx);
  const sigHex = raw.slice(dotIdx + 1);

  const expectedSig = crypto
    .createHmac('sha256', env.AGENT_SIGNING_SECRET)
    .update(payloadB64)
    .digest('hex');

  const providedBuf = Buffer.from(sigHex.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedSig.toLowerCase(), 'utf8');

  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, status: 401, error: 'Invalid confirmationNonce signature' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, status: 400, error: 'Corrupt confirmationNonce payload' };
  }

  const entry = pendingActions.get(parsed.nonceId);
  if (!entry) {
    return { valid: false, status: 404, error: 'Confirmation nonce not found or expired' };
  }
  if (entry.used) {
    return { valid: false, status: 409, error: 'Confirmation nonce has already been used' };
  }
  if (Date.now() > entry.expiresAt) {
    pendingActions.delete(entry.nonceId);
    return { valid: false, status: 410, error: 'Confirmation nonce expired' };
  }

  return { valid: true, entry };
}

function resolveBackendBaseUrl(req) {
  if (process.env.BACKEND_API_URL) {
    return process.env.BACKEND_API_URL.replace(/\/+$/, '');
  }
  const localPort = req.socket?.localPort || env.PORT || 8080;
  return `http://127.0.0.1:${localPort}`;
}

function redactPiiForLlm(text) {
  return String(text || '')
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:\d[\s-]?){10,12}/g, '[REDACTED_PHONE]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
}

function isClinicalSignIntent(text) {
  const q = String(text || '').toLowerCase();
  if (/\bhow\b.*\bsign(ing)?\b|\bexplain\b.*\bsafety\b|\bboundaries\b/.test(q)) {
    return false;
  }
  return /\b(sign(\s+and\s+issue|\s*&\s*issue|\s+the\s+rx|\s+prescription)?|issue\s+(signed\s+)?prescription|finalize\s+rx)\b/i.test(q);
}

function isProtectedClinicalOrPharmacyIntent(text) {
  const q = String(text || '').toLowerCase();
  return /\b(ehr|records?|inventory|restock|deficit|shortage|surge|alert|acknowledge|resolve|scribe|save\s+draft|unsigned\s+draft|validate\s+prescription|check\s+allergy|create\s+room|book\s+consultation|sign\s+prescription)\b/i.test(q);
}

function extractPincode(text, fallback = '') {
  const m = String(text || '').match(/\b(\d{6})\b/);
  return m ? m[1] : fallback;
}

function extractPhone(text, fallback = '') {
  const m = String(text || '').match(/\b(\d{10})\b/);
  return m ? m[1] : fallback;
}

function extractMedicineFromRestockPrompt(text) {
  const raw = String(text || '');
  const boundary = '(?=\\s*(?:\\(|\\bby\\b|\\bwith\\b|\\bqty\\b|\\bquantity\\b|[+-]\\d+|\\b\\d+\\s*(?:units?|tabs?|tablets?|sachets?|strips?)|$))';
  const forMatch =
    raw.match(new RegExp(`\\bfor\\s+([A-Za-z][A-Za-z0-9\\s.-]{1,50}?)${boundary}`, 'i')) ||
    raw.match(new RegExp(`\\b(?:restock|add|update)\\s+([A-Za-z][A-Za-z0-9\\s.-]{1,50}?)${boundary}`, 'i'));
  if (forMatch && forMatch[1]) {
    const candidate = forMatch[1].replace(/\b(modal|inventory|stock|units?)\b/gi, '').trim();
    if (candidate.length >= 2) return candidate;
  }
  if (/ors|electral/i.test(raw)) return 'ORS Electral Sachets';
  if (/cetirizine/i.test(raw)) return 'Cetirizine 10mg';
  if (/amoxicillin/i.test(raw)) return 'Amoxicillin 500mg';
  return 'Paracetamol 650mg';
}

function extractQuantityDelta(text) {
  const raw = String(text || '');
  const plusMatch = raw.match(/\+(\d{1,5})/);
  if (plusMatch) return { delta: Number(plusMatch[1]) };
  const byMatch = raw.match(/\bby\s+(\d{1,5})\b/i);
  if (byMatch) return { delta: Number(byMatch[1]) };
  const qtyMatch = raw.match(/\b(\d{1,5})\s*(?:units?|tabs?|tablets?|sachets?|strips?)\b/i);
  if (qtyMatch) return { delta: Number(qtyMatch[1]) };
  return { delta: 50 };
}

// Reads medicines from what the doctor typed. Only values written in the message are used:
// a missing dose, frequency or duration stays empty for the doctor to fill in, and nothing is
// added when no medicine is named.
const RX_KNOWN_DRUGS = ['paracetamol', 'cetirizine', 'amoxicillin', 'azithromycin', 'ibuprofen', 'metformin', 'pantoprazole', 'ondansetron', 'morphine', 'tramadol', 'alprazolam', 'codeine'];
function extractRxItemsFromPrompt(text) {
  const raw = String(text || '');
  const items = [];
  for (const drug of RX_KNOWN_DRUGS) {
    const at = raw.search(new RegExp(`\\b${drug}\\b`, 'i'));
    if (at === -1) continue;
    const segment = raw.slice(at, at + 80);
    const dose = segment.match(/\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml)\b/i);
    const freq = segment.match(/\b(od|bd|tds|tid|qid|sos|hs|stat|once daily|twice daily|three times daily)\b/i);
    const dur = segment.match(/\b(\d+)\s*(days?|weeks?)\b/i);
    items.push({
      medicine: drug.charAt(0).toUpperCase() + drug.slice(1),
      dosage: dose ? `${dose[1]}${dose[2].toLowerCase()}` : '',
      frequency: freq ? freq[1].toUpperCase() : '',
      duration: dur ? `${dur[1]} ${dur[2].toLowerCase()}` : '',
    });
  }
  return items;
}

/**
 * Optional LLM planner (TokenLab Qwen / Gemini) with strict timeout,
 * PII minimization, and safe JSON validation. Returns null on offline/error.
 */
async function tryRemoteLlmPlan({ message, route, role, uiTools, vacpState, signal }) {
  const hasTokenLab = Boolean(env.TOKENLAB_API_KEY && env.TOKENLAB_API_KEY.length > 10);
  const hasGemini = Boolean(
    env.GOOGLE_API_KEY &&
      env.GOOGLE_API_KEY !== 'your_google_genai_api_key_here' &&
      env.GOOGLE_API_KEY.length > 10
  );
  if (!hasTokenLab && !hasGemini) return null;

  const redactedMsg = redactPiiForLlm(message);
  const toolSummary = mcpServer
    .listTools()
    .filter((t) => {
      const allowed = t.annotations?.allowedRoles || [];
      return allowed.includes('anon') || allowed.includes(role);
    })
    .map((t) => `${t.name} (${t.annotations?.readOnlyHint ? 'read' : 'write'}): ${t.description}`)
    .join('\n');

  const uiToolNames = (Array.isArray(uiTools) ? uiTools : []).map((t) => `${t.name} [${t.risk}]`).join(', ');
  const stateSummary = vacpState ? JSON.stringify({ route: vacpState.route, params: vacpState.params, selections: vacpState.selections }) : '{}';

  const systemPrompt = [
    'You are the Smart Telehealth Copilot planner. Plan up to 3 tool steps (max 5).',
    `Current route: ${route}, Verified role: ${role}.`,
    `Live VACP state: ${stateSummary}`,
    `Available MCP tools:\n${toolSummary}`,
    uiToolNames ? `Available UI tools: ${uiToolNames}` : '',
    'Safety rules: NEVER auto-sign prescriptions; for writes only propose the tool name and args for confirmation.',
    'Return ONLY valid JSON: { "steps": [{ "kind": "mcp"|"ui"|"clinical_sign", "name": "...", "args": {} }], "note": "..." }',
  ].join('\n');

  const timeoutController = new AbortController();
  const timeout = setTimeout(() => timeoutController.abort(), 15000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    let rawText = '';
    if (hasTokenLab) {
      // Tries the main model, then the fallback models; gives up within the planner's time limit.
      const planned = await tokenlabChat({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: redactedMsg },
        ],
        apiKey: env.TOKENLAB_API_KEY,
        apiBase: env.TOKENLAB_API_BASE,
        model: env.TOKENLAB_MODEL,
        maxTokens: 500,
        timeoutMs: 9000,
        totalBudgetMs: 14000,
        signal: timeoutController.signal,
        label: 'Copilot planner',
      });
      rawText = planned?.content || '';
      if (!rawText) console.warn('[Copilot] no model returned a plan; using deterministic plan');
    }

    if (!rawText && hasGemini) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent?key=${env.GOOGLE_API_KEY}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${systemPrompt}\n\nUser: ${redactedMsg}` }] }],
          generationConfig: { temperature: 0.1 },
        }),
        signal: timeoutController.signal,
      });
      if (res.ok) {
        const json = await res.json();
        rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
    }

    if (!rawText) return null;
    const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.steps)) return null;
    return parsed;
  } catch (err) {
    console.warn('[Copilot] LLM planner unavailable, using deterministic plan:', err?.message);
    return null;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Deterministic role-aware planner guaranteeing fast, reliable execution offline.
 */
const ROLE_HELP = {
  patient: 'I can show which doctors are available now, find pharmacies near you, answer health questions, and open your records. For example, try "Which doctors are available?" or "Pharmacies near me".',
  doctor: 'I can show your waiting patients, check a prescription for allergy problems, and open a patient\'s records. For example, try "Check amoxicillin 500mg for allergies".',
  pharmacist: 'I can show disease alerts in your area, tell you which medicines are running low, and help you restock. For example, try "What is running low?" or "Show health alerts".',
};
const plainHelp = (role) => ROLE_HELP[role] || 'I can show which doctors are available, find pharmacies near you and answer health questions. What would you like to know?';

function buildDeterministicPlan({ message, route, effectiveRole, auth, uiTools = [], vacpCapabilities = null, vacpState = null, profilePincode = '', sharedLocation = null, locationFailed = false, accountPhone = '' }) {
  const q = String(message || '').trim();
  const qLower = q.toLowerCase();
  const uiToolMap = new Map((Array.isArray(uiTools) ? uiTools : []).map((t) => [t.name, t]));
  const vacpPincode = vacpState?.params?.pincodeFilter || vacpState?.params?.pincode || '';
  const pincode = extractPincode(q, vacpPincode || '560001');
  const phone = extractPhone(q, auth?.phone || accountPhone || vacpState?.selections?.patientPhone || '');

  // 1. Clinical sign boundary (highest priority)
  if (isClinicalSignIntent(q)) {
    if (!['doctor', 'admin'].includes(effectiveRole)) {
      return { forbidden: true, reason: 'Only a licensed attending physician may review and sign prescriptions.' };
    }
    const steps = [];
    const signRx = extractRxItemsFromPrompt(q);
    if (/\b(allergy|safety|validate|check)\b/i.test(q) && signRx.length) {
      steps.push({
        kind: 'mcp',
        name: 'validate_prescription_safety',
        args: {
          patientPhone: phone,
          prescription: signRx,
        },
      });
    }
    steps.push({
      kind: 'clinical_sign',
      name: 'doctor.sign_prescription',
      targetAgentId: 'doctor.btn.sign-rx',
      description: 'Clinical signing boundary: AI cannot sign prescriptions. Review safety checks and click "Sign & Issue Prescription (PDF)" directly.',
    });
    return { steps };
  }

  // 1b. "Nearest pharmacies" for patients, guests and doctors (pharmacists get their stock tools below).
  const isPharmacistContext = effectiveRole === 'pharmacist' || (effectiveRole === 'admin' && route.includes('/pharmacy'));
  if (
    !isPharmacistContext &&
    /\b(phar[a-z]*|chemists?|medical stores?|medical shops?|drug ?stores?)\b/i.test(q) &&
    /\b(near(est|by)?|close(st)?|around|find|where|local|my area)\b/i.test(q)
  ) {
    // Never guess a location. Order: pincode in the message, location the user just shared,
    // the patient's saved pincode, then ask the browser for the location, else ask for a pincode.
    const pin = (q.match(/\b(\d{6})\b/) || [])[1];
    const medMatch = q.match(/\b(?:for|with|that (?:have|has|stock|sells?))\s+([a-z0-9][a-z0-9 ,.-]{1,80}?)(?:\s*\(using my current location\))?$/i);
    const medicines = medMatch ? medMatch[1].replace(/\b\d{6}\b/g, '').trim() : '';
    const extra = medicines ? { medicines } : {};
    if (pin) {
      return { authoritative: true, steps: [{ kind: 'mcp', name: 'find_nearby_pharmacies', args: { pincode: pin, ...extra } }] };
    }
    if (sharedLocation) {
      return { authoritative: true, steps: [{ kind: 'mcp', name: 'find_nearby_pharmacies', args: { lat: sharedLocation.lat, lng: sharedLocation.lng, ...extra } }] };
    }
    // "Nearest" means near where the person is now, so ask the browser for the location first
    // (unless they already declined). A saved pincode can be old or belong to a demo record.
    if (uiToolMap.has('ui_get_user_location') && !locationFailed) {
      return {
        authoritative: true,
        steps: [{
          kind: 'ui',
          name: 'ui_get_user_location',
          args: { resendMessage: q },
          description: 'Ask your browser for your location to find the nearest pharmacies',
        }],
        infoNote: 'Your browser will ask to share your location. Allow it and I will list the closest pharmacies, or tell me your 6-digit pincode instead.',
      };
    }
    if (profilePincode) {
      return {
        authoritative: true,
        steps: [{ kind: 'mcp', name: 'find_nearby_pharmacies', args: { pincode: profilePincode, ...extra } }],
        infoNote: `I used the pincode saved on your profile (${profilePincode}). If you are somewhere else, tell me your pincode, for example "pharmacies near 560038", or allow location when asked.`,
      };
    }
    return {
      authoritative: true,
      steps: [],
      infoNote: 'Tell me your 6-digit pincode, for example "pharmacies near 560038", and I will list the closest ones. You can also open Patient Care → Find Pharmacy to use your location.',
    };
  }

  // 2. Pharmacist workflows
  if (effectiveRole === 'pharmacist' || (effectiveRole === 'admin' && route.includes('/pharmacy'))) {
    // Acknowledge or resolve surge alert
    if (/\b(acknowledge|resolve)\b/i.test(q) && /\b(alert|surge)\b/i.test(q)) {
      const nextStatus = /\bresolve\b/i.test(q) ? 'RESOLVED' : 'ACKNOWLEDGED';
      const alertIdMatch = q.match(/\b(alert-[a-z0-9-]+)\b/i);
      const alertId = alertIdMatch?.[1] || vacpState?.selections?.selectedAlertId || '';
      return {
        steps: [
          {
            kind: 'mcp',
            name: 'get_regional_surge_alerts',
            args: { pincode, status: 'ACTIVE' },
          },
          {
            kind: 'write_confirm',
            name: 'update_surge_alert_status',
            targetAgentId: nextStatus === 'RESOLVED' ? 'alerts.btn.resolve' : 'alerts.btn.acknowledge',
            description: `${nextStatus === 'RESOLVED' ? 'Resolve' : 'Acknowledge'} surge alert`,
            argsBuilder: (prevResults) => {
              const firstAlert = prevResults?.[0]?.alerts?.[0];
              const resolvedId = alertId || firstAlert?.alertId || firstAlert?._id || 'alert-pending';
              return {
                alertId: resolvedId,
                status: nextStatus,
                ...(nextStatus === 'RESOLVED' ? { outcomeReason: 'CONFIRMED_SHORTAGE' } : {}),
              };
            },
          },
        ],
      };
    }

    // Restock / update inventory
    if (/\b(restock|add\s+medicine|update\s+inventory|stock\s+up|add\s+\d+|prefill\s+restock)\b/i.test(q)) {
      const medicineName = extractMedicineFromRestockPrompt(q);
      const { delta } = extractQuantityDelta(q);
      const isPrefillOnly = /\bprefill\b/i.test(q) && uiToolMap.has('ui_prefill_restock_modal');

      if (isPrefillOnly) {
        return {
          steps: [
            { kind: 'mcp', name: 'analyze_pharmacy_deficit', args: { pharmacyEmail: auth?.email } },
            {
              kind: 'ui',
              name: 'ui_prefill_restock_modal',
              targetAgentId: 'inventory.btn.add-medicine',
              args: { medicineName, quantity: delta, minimumRequired: 20 },
            },
          ],
        };
      }

      return {
        steps: [
          { kind: 'mcp', name: 'analyze_pharmacy_deficit', args: { pharmacyEmail: auth?.email } },
          {
            kind: 'write_confirm',
            name: 'update_pharmacy_inventory',
            targetAgentId: 'inventory.btn.add-medicine',
            description: `Update inventory for ${medicineName} (+${delta} units)`,
            args: {
              pharmacyEmail: auth?.email || 'pharmacist@apollo.org',
              medicineName,
              delta,
            },
          },
        ],
      };
    }

    // Evaluate surges
    if (/\b(evaluate|run|detect)\b.*\bsurge/i.test(q)) {
      return {
        steps: [{ kind: 'mcp', name: 'evaluate_regional_surges', args: {} }],
      };
    }

    // Stock deficits summary
    if (/\b(deficit|shortage|low\s+stock|low\s+(on|in)\b|running\s+(low|out)|run\s+out|out\s+of\s+stock|stock|inventory)\b/i.test(q)) {
      return {
        steps: [
          { kind: 'mcp', name: 'analyze_pharmacy_deficit', args: { pharmacyEmail: auth?.email } },
          { kind: 'mcp', name: 'get_regional_surge_alerts', args: { pincode, status: 'ACTIVE' } },
        ],
      };
    }

    // Alerts / epidemiology / filter
    if (/\b(alert|outbreak|surge|epidemiology|filter|radar|history)\b/i.test(q)) {
      const steps = [
        { kind: 'mcp', name: 'get_regional_surge_alerts', args: { pincode, status: 'ACTIVE' } },
        { kind: 'mcp', name: 'get_chat_epidemiology_summary', args: { pincode, windowHours: 24 } },
      ];
      if (uiToolMap.has('ui_filter_alerts_by_pincode')) {
        steps.push({
          kind: 'ui',
          name: 'ui_filter_alerts_by_pincode',
          targetAgentId: 'alerts.input.pincode',
          args: { pincode },
        });
      }
      return { steps };
    }
  }

  // 3. Doctor workflows
  if (effectiveRole === 'doctor' || (effectiveRole === 'admin' && route.includes('/doctor'))) {
    // Save unsigned consultation draft
    if (/\b(save\s+draft|save\s+unsigned|unsigned\s+draft|persist\s+draft)\b/i.test(q)) {
      const rx = extractRxItemsFromPrompt(q);
      return {
        steps: [
          ...(rx.length ? [{
            kind: 'mcp',
            name: 'validate_prescription_safety',
            args: { patientPhone: phone, prescription: rx },
          }] : []),
          {
            kind: 'write_confirm',
            name: 'save_unsigned_consultation_draft',
            targetAgentId: 'doctor.btn.save-draft',
            description: 'Save unsigned consultation draft (isSigned: false enforced)',
            args: {
              patientPhone: phone,
              doctorEmail: auth?.role === 'doctor' ? auth.email : '',
              clinicalData: {
                // Only what the doctor said in the prompt; nothing is filled in on their behalf.
                symptoms: [],
                diagnosis: '',
                prescription: rx,
              },
            },
          },
        ],
      };
    }

    // Select waiting patient
    if (/\b(select.*patient|next.*patient|waiting\s+patient|queue)\b/i.test(q)) {
      if (uiToolMap.has('ui_select_queue_patient')) {
        return {
          steps: [
            {
              kind: 'ui',
              name: 'ui_select_queue_patient',
              targetAgentId: 'doctor.queue.select',
              args: {},
            },
          ],
        };
      }
      return {
        steps: [{ kind: 'mcp', name: 'vacp_state', args: { route } }],
      };
    }

    // Draft Rx / validate safety
    if (/\b(draft|rx|prescription|paracetamol|cetirizine|amoxicillin|allergy|safety|validate)\b/i.test(q)) {
      const rx = extractRxItemsFromPrompt(q);
      if (!rx.length) {
        return { steps: [], infoNote: 'Name the medicine with its dose, how often and for how long, for example "paracetamol 500mg BD 3 days", and I will check it.' };
      }
      const steps = [
        {
          kind: 'mcp',
          name: 'validate_prescription_safety',
          args: { patientPhone: phone, prescription: rx },
        },
      ];
      if (uiToolMap.has('ui_draft_prescription_rows')) {
        steps.push({
          kind: 'ui',
          name: 'ui_draft_prescription_rows',
          targetAgentId: 'doctor.rx.composer',
          args: { items: rx },
        });
      }
      return { steps };
    }

    // Clinical scribe extraction
    if (/\b(scribe|transcript|extract)\b/i.test(q)) {
      return {
        steps: [
          {
            kind: 'mcp',
            name: 'extract_clinical_scribe',
            args: { transcript: q, patientPhone: phone },
          },
        ],
      };
    }

    // Patient EHR lookup
    if (/\b(ehr|record|history|brief|allergies)\b/i.test(q)) {
      return {
        steps: [
          {
            kind: 'mcp',
            name: 'get_patient_ehr',
            args: { patientPhone: phone, includePiiMinimizedSummary: true },
          },
        ],
      };
    }
  }

  // 4. Cross-role rejection checks before patient/guest fallback
  if (effectiveRole === 'patient' && /\b(inventory|restock|deficit|surge|evaluate\s+surge|acknowledge\s+alert|resolve\s+alert|epidemiology|scribe|save\s+draft|sign\s+prescription)\b/i.test(q)) {
    return {
      forbidden: true,
      reason: 'Role "patient" is not permitted to perform pharmacy or doctor clinical operations.',
    };
  }
  if (effectiveRole === 'pharmacist' && /\b(ehr|patient\s+records?|scribe|prescription|draft\s+rx|sign)\b/i.test(q)) {
    return {
      forbidden: true,
      reason: 'Role "pharmacist" is not permitted to access patient EHR or clinical prescribing tools.',
    };
  }

  // 5. Patient & Guest workflows
  if (/\b(book|create\s+room|create\s+consultation|consultation\s+room|schedule\s+call|enter\s+video)\b/i.test(q)) {
    if (!auth) {
      return { unauthorized: true, reason: 'Authentication required to create a consultation room.' };
    }
    const doctorEmail = ((q.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [''])[0]).toLowerCase();
    if (!doctorEmail) {
      // No doctor named: show who is available and let the user pick one.
      return { steps: [{ kind: 'mcp', name: 'list_available_doctors', args: {} }] };
    }
    return {
      steps: [
        { kind: 'mcp', name: 'list_available_doctors', args: {} },
        {
          kind: 'write_confirm',
          name: 'create_consultation_room',
          targetAgentId: 'consult.btn.enter-room',
          description: `Create consultation room with ${doctorEmail}`,
          args: {
            doctorEmail,
            patientPhone: phone,
            patientName: auth?.name || 'Patient',
            complaint: q,
          },
        },
      ],
    };
  }

  if (/\b(ehr|records?|history|my\s+rx)\b/i.test(q)) {
    if (!auth) {
      return { unauthorized: true, reason: 'Authentication required to view patient EHR records.' };
    }
    if (!phone) {
      // Never call the records tool without a phone number: ask plainly instead of showing a tool error.
      return {
        steps: [],
        infoNote: effectiveRole === 'patient'
          ? 'I could not find a phone number on your account. Open "My Profile" and add your phone number, then ask again. You can also open "My Records" from the menu.'
          : 'Tell me the patient\'s 10-digit phone number, for example "show records for 9876543210".',
      };
    }
    const steps = [
      {
        kind: 'mcp',
        name: 'get_patient_ehr',
        args: { patientPhone: phone, includePiiMinimizedSummary: true },
      },
    ];
    if (uiToolMap.has('ui_load_patient_records')) {
      steps.push({
        kind: 'ui',
        name: 'ui_load_patient_records',
        targetAgentId: 'records.input.phone',
        args: { phone },
        description: 'Open the records on this page',
      });
    }
    return { steps };
  }

  // Tolerant of plurals and typos ('doctors', 'avaiable', 'availble').
  if (/\b(doctors?|docs?|physicians?|specialists?|priya|arjun|ava[a-z]*|select\s+dr)\b/i.test(q) && !/\b(pharmac\w*|medicines?|stock)\b/i.test(q)) {
    const steps = [{ kind: 'mcp', name: 'list_available_doctors', args: {} }];
    if (uiToolMap.has('ui_select_doctor')) {
      steps.push({
        kind: 'ui',
        name: 'ui_select_doctor',
        targetAgentId: 'consult.doctor.select',
        args: { query: q },
      });
    }
    return { steps };
  }

  if (/\b(symptom|fever|cough|headache|pain|chest|triage|prefill|bukhar|dengue|vomit|breath)\b/i.test(q)) {
    const steps = [
      {
        kind: 'mcp',
        name: 'triage_patient_symptoms',
        args: { message: q, pincode },
      },
    ];
    if (uiToolMap.has('ui_prefill_symptom_chat')) {
      steps.push({
        kind: 'ui',
        name: 'ui_prefill_symptom_chat',
        targetAgentId: 'chat.input.message',
        args: { message: q, pincode },
      });
    }
    return { steps };
  }

  // 6. "What can you do / help": plain guidance for the person's role (no technical details).
  if (/\b(tools?|capabilities|what can you do|help|safety|boundaries)\b/i.test(q)) {
    return { steps: [], infoNote: plainHelp(effectiveRole), fallback: true };
  }

  // Fallback for general queries: a helpful reply for the person's role, not a technical dump.
  if (vacpCapabilities) {
    return { steps: [], infoNote: plainHelp(effectiveRole), fallback: true };
  }

  return {
    steps: [{ kind: 'mcp', name: 'triage_patient_symptoms', args: { message: q, pincode } }],
    fallback: true,
  };
}

function summarizeStepResult(toolName, result) {
  if (!result || typeof result !== 'object') return '';

  if (toolName === 'triage_patient_symptoms') {
    const emergencyText = result.isEmergency
      ? `EMERGENCY ALERT: Call ${Array.isArray(result.emergencyNumbers) ? result.emergencyNumbers.join(' / ') : '108 / 112'} immediately. Consultation booking is disabled during red-flag triage.\n`
      : '';
    return `${emergencyText}${result.conditionTitle ? `**${result.conditionTitle}** (${result.pincode || '560001'})\n` : ''}${result.answer || ''}`;
  }

  if (toolName === 'find_nearby_pharmacies') {
    const list = Array.isArray(result.pharmacies) ? result.pharmacies : [];
    if (list.length === 0) return `No registered pharmacies found near ${result.pincode || 'your location'}.`;
    const lines = list.slice(0, 6).map((ph) => {
      const stock = Array.isArray(ph.availability) && ph.availability.length
        ? ` · ${ph.availability.map((a) => `${a.medicine}: ${a.status}`).join(', ')}`
        : Array.isArray(ph.inStock) && ph.inStock.length
          ? ` · In stock: ${ph.inStock.join(', ')}`
          : '';
      const contact = [ph.address, ph.phone].filter(Boolean).join(' · ');
      const dist = typeof ph.distanceKm === 'number' ? (ph.distanceKm < 1 ? ', under 1 km' : `, about ${ph.distanceKm} km`) : '';
      return `- **${ph.name}** (${ph.tierLabel}${dist}, ${ph.pincode})${contact ? ` — ${contact}` : ''}${stock}`;
    });
    const where = result.mode === 'geolocation'
      ? `your location${result.resolvedArea ? ` (${result.resolvedArea})` : ''}`
      : result.pincode;
    return `Pharmacies near ${where}:\n${lines.join('\n')}\n\nCall ahead to confirm stock. The Find Pharmacy page shows the full list.`;
  }

  if (toolName === 'list_available_doctors') {
    const docs = result.doctors || [];
    if (docs.length === 0) return 'No doctors found matching your criteria.';
    const online = docs.filter((d) => d.isAvailable);
    const offline = docs.filter((d) => !d.isAvailable);
    // Names and specialties only: email addresses are not shown to the person asking.
    const line = (d, status) => `- **${d.name}** (${d.specialty || 'General Medicine'}) — ${status}`;
    const head = online.length === 0
      ? `None of the ${docs.length} doctors is available right now. Please try again in a little while, or check the doctor list on the "See a Doctor" page, where the status updates by itself.`
      : `${online.length} of ${docs.length} doctors ${online.length === 1 ? 'is' : 'are'} available right now:`;
    return [head, ...online.map((d) => line(d, 'available now')), ...offline.map((d) => line(d, 'not available right now'))].join('\n');
  }

  if (toolName === 'get_patient_ehr') {
    const s = result.piiMinimizedSummary || {};
    const visits = Number(result.visitsCount ?? 0);
    const docs = (result.documents || []).length;
    const blood = s.bloodType && s.bloodType !== 'N/A' ? ` Blood group: ${s.bloodType}.` : '';
    const counts = visits === 0 && docs === 0
      ? 'There are no visits or documents on file yet.'
      : `There ${visits === 1 ? 'is 1 visit' : `are ${visits} visits`} and ${docs === 1 ? '1 document' : `${docs} documents`} on file.`;
    return `${counts}${blood} The full records are shown on this page.`;
  }

  if (toolName === 'validate_prescription_safety') {
    const canSign = result.canSign !== false && result.valid !== false;
    const issues = [
      ...(result.excludedDrugs || []).map((d) => `Schedule X excluded: ${d.medicineName || d}`),
      ...(result.errors || []),
      ...(result.allergyAnalysis?.conflicts || []).map((c) => `Allergy conflict: ${c.medicine || c.drug} (${c.allergen})`),
    ];
    return canSign
      ? `Prescription safety check PASSED (${(result.prescription || result.sanitizedItems || []).length} item(s), zero Schedule X / dosage / allergy blocks).`
      : `Prescription safety check FLAGGED issues:\n- ${issues.join('\n- ') || 'Review dosage or allergy warnings.'}`;
  }

  if (toolName === 'get_regional_surge_alerts') {
    const alerts = result.alerts || [];
    if (alerts.length === 0) return 'No active regional surge alerts found for the selected criteria.';
    return `Regional Surge Alerts (${alerts.length}):\n${alerts
      .slice(0, 5)
      .map((a) => `- [${a.severity}] ${a.condition} in ${a.pincode} (${a.queryCount} queries, status: ${a.status})`)
      .join('\n')}`;
  }

  if (toolName === 'get_chat_epidemiology_summary') {
    const aggs = result.aggregates || [];
    return `Anonymized Epidemiology Summary: ${result.totalQueries || 0} total queries across ${aggs.length} (pincode, condition, language) bucket(s).`;
  }

  if (toolName === 'analyze_pharmacy_deficit') {
    const a = result.analysis || result;
    const deficits = a?.deficits || [];
    if (deficits.length === 0) {
      return `Stock deficit check for pincode ${result.pincode || 'store'}: All surge-recommended medicines are SUFFICIENT.`;
    }
    return `Stock Deficit Analysis (pincode ${result.pincode || 'store'}, ${result.activeSurgesCount ?? 0} active surges):\n${deficits
      .map((d) => `- [${d.urgency || d.status}] ${d.medicineName}: ${d.currentQuantity ?? d.availableQuantity ?? 0} in stock (recommended restock: +${d.recommendedRestock ?? d.shortageAmount ?? 50})`)
      .join('\n')}`;
  }

  if (toolName === 'evaluate_regional_surges') {
    return `Surge evaluation complete: ${result.totalSurgesDetected ?? 0} regional surge(s) detected.`;
  }

  if (toolName === 'vacp_capabilities') {
    const actions = result.actions || [];
    return `Portal capabilities loaded (${(result.nodes || []).length} semantic entities, ${actions.length} actions).`;
  }

  return '';
}

function writeSseEvent(res, eventName, dataObj) {
  if (res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(dataObj)}\n\n`);
}

/**
 * POST /api/copilot/stream
 * SSE streaming Copilot orchestrator (maxSteps <= 6, AbortController cancellation,
 * read tools auto-executed, write tools gated by server confirmation nonce).
 */
router.post('/stream', async (req, res) => {
  const {
    message,
    route = '/',
    uiTools = [],
    vacpCapabilities = null,
    vacpState = null,
    sessionId = '',
    clientLocation = null,
    clientLocationFailed = false,
  } = req.body || {};
  // Coordinates the user just shared from their browser (only used for this request).
  const lat = Number(clientLocation?.lat);
  const lng = Number(clientLocation?.lng);
  const sharedLocation = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? { lat, lng }
    : null;

  if (!message || !String(message).trim()) {
    return res.status(400).json({ error: 'message is required' });
  }

  const effectiveRole = req.auth ? req.auth.role : 'guest';

  // Reject unauthenticated requests asking for protected clinical/pharmacy tools
  if (!req.auth && isProtectedClinicalOrPharmacyIntent(message)) {
    return res.status(401).json({
      message: 'Authentication required for clinical, EHR, or pharmacy copilot actions',
    });
  }

  const abortController = new AbortController();
  const budgetTimer = setTimeout(() => abortController.abort(), STREAM_LATENCY_BUDGET_MS);
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  // The signed-in patient's own phone number, even when the sign-in token does not carry it.
  let accountPhone = '';
  if (req.auth?.role === 'patient') {
    accountPhone = String(req.auth.phone || '').trim();
    if (!accountPhone && /^\+?\d{8,15}$/.test(String(req.auth.subject || ''))) accountPhone = String(req.auth.subject);
    if (!accountPhone && req.auth.email) {
      try {
        const account = await User.findOne({ email: String(req.auth.email).toLowerCase().trim() }).lean();
        accountPhone = String(account?.phone || '').trim();
      } catch (_e) {}
    }
  }

  // A signed-in patient's saved pincode lets "nearest pharmacy" work without retyping it.
  let profilePincode = '';
  if (req.auth?.role === 'patient' && !/\b\d{6}\b/.test(String(message || ''))) {
    try {
      const own = await Patient.findOne({ phone: String(req.auth.phone || req.auth.subject || '') }).lean();
      if (/^\d{6}$/.test(String(own?.pincode || ''))) profilePincode = own.pincode;
    } catch (_e) {}
  }

  // Plan before streaming so RBAC refusals return clean 401/403 status codes
  const deterministic = buildDeterministicPlan({
    message,
    route,
    effectiveRole,
    auth: req.auth,
    uiTools,
    vacpCapabilities,
    vacpState,
    profilePincode,
    sharedLocation,
    locationFailed: Boolean(clientLocationFailed),
    accountPhone,
  });

  if (deterministic.unauthorized) {
    clearTimeout(budgetTimer);
    return res.status(401).json({ message: deterministic.reason });
  }
  if (deterministic.forbidden) {
    clearTimeout(budgetTimer);
    return res.status(403).json({ message: deterministic.reason });
  }

  // Try optional remote LLM plan only if keys exist; fall back immediately if unavailable
  let plan = deterministic;
  if (req.auth && (env.TOKENLAB_API_KEY || (env.GOOGLE_API_KEY && env.GOOGLE_API_KEY !== 'your_google_genai_api_key_here'))) {
    const llmPlan = await tryRemoteLlmPlan({
      message,
      route,
      role: effectiveRole,
      uiTools,
      vacpState,
      signal: abortController.signal,
    });
    if (llmPlan && Array.isArray(llmPlan.steps) && llmPlan.steps.length > 0 && !isClinicalSignIntent(message)) {
      // Merge only safe/RBAC-valid steps if needed; keep deterministic fallback for reliability
      const mappedSteps = llmPlan.steps.slice(0, MAX_ORCHESTRATOR_STEPS).map((st) => ({
        kind: st.kind === 'ui' ? 'ui' : st.kind === 'clinical_sign' ? 'clinical_sign' : 'mcp',
        name: st.name,
        args: st.args || {},
      }));
      if (mappedSteps.every((st) => st.kind === 'clinical_sign' || mcpServer.listTools().some((t) => t.name === st.name) || (uiTools || []).some((u) => u.name === st.name))) {
        // Keep deterministic plan when it includes write confirmation gates so safety invariants are guaranteed
        const hasWriteGate = deterministic.steps.some((s) => s.kind === 'write_confirm');
        // The model plan is used only when no fixed rule matched the question. A matched rule already has
        // the right tool and arguments (the model plan dropped required ones, e.g. the patient's phone).
        if (!hasWriteGate && !deterministic.authoritative && deterministic.fallback) {
          plan = { steps: mappedSteps };
        }
      }
    }
  }

  // Open SSE stream
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const backendUrl = resolveBackendBaseUrl(req);
  const steps = (plan.steps || []).slice(0, MAX_ORCHESTRATOR_STEPS);
  const stepResults = [];
  const summaryLines = [];

  try {
    for (let i = 0; i < steps.length; i += 1) {
      if (abortController.signal.aborted) break;
      const step = steps[i];

      if (step.kind === 'clinical_sign') {
        const targetId = step.targetAgentId || 'doctor.btn.sign-rx';
        writeSseEvent(res, 'spotlight', {
          agentId: targetId,
          label: 'Physician Must Review & Click Directly',
          risk: 'clinical-sign',
        });
        writeSseEvent(res, 'confirmation_required', {
          id: uuidv4(),
          action: 'sign_prescription',
          toolName: step.name || 'doctor.sign_prescription',
          risk: 'clinical-sign',
          targetAgentId: targetId,
          description:
            step.description ||
            'Clinical signing boundary: AI cannot sign prescriptions. Review safety checks and click "Sign & Issue Prescription (PDF)" directly.',
          params: {},
        });
        summaryLines.push(
          'Prescription signing is strictly restricted to the attending human physician. I have spotlighted the "Sign & Issue Prescription (PDF)" button for your direct review.'
        );
        continue;
      }

      if (step.kind === 'ui') {
        writeSseEvent(res, 'ui_action', {
          toolName: step.name,
          params: step.args || {},
          targetAgentId: step.targetAgentId || null,
          targetEntityId: step.targetEntityId || null,
          description: step.description || `Execute page UI action ${step.name}`,
        });
        // Plain wording for people; the plan's note explains what happens next.
        if (!step.description) summaryLines.push(`Done: ${String(step.name).replace(/^ui_/, '').replace(/_/g, ' ')}.`);
        continue;
      }

      if (step.kind === 'write_confirm') {
        if (!req.auth) {
          writeSseEvent(res, 'error', { error: 'Authentication required for write operations' });
          break;
        }
        const resolvedArgs = typeof step.argsBuilder === 'function' ? step.argsBuilder(stepResults) : (step.args || {});
        const idempotencyKey = resolvedArgs.idempotencyKey || `cp-${uuidv4()}`;
        const nonceInfo = issueConfirmationNonce({
          userId: req.auth.subject,
          userRole: req.auth.role,
          toolName: step.name,
          action: step.name,
          params: resolvedArgs,
          idempotencyKey,
          targetAgentId: step.targetAgentId || null,
          targetEntityId: step.targetEntityId || null,
          snapshotId: vacpState?.snapshotId || null,
        });

        writeSseEvent(res, 'confirmation_required', {
          id: nonceInfo.nonceId,
          action: step.name,
          toolName: step.name,
          risk: 'write',
          description: step.description || `Confirm write action ${step.name}`,
          params: resolvedArgs,
          confirmationNonce: nonceInfo.confirmationNonce,
          idempotencyKey: nonceInfo.idempotencyKey,
          targetAgentId: step.targetAgentId || null,
          targetEntityId: step.targetEntityId || null,
        });
        summaryLines.push(
          `Confirmation required before executing "${step.name}". Please review the parameters and click "Confirm & Execute".`
        );
        continue;
      }

      // Standard read/analytical MCP tool execution
      const toolCallId = `tc-${uuidv4().slice(0, 8)}`;
      const toolDef = mcpServer.listTools().find((t) => t.name === step.name);

      // Gate any write tool that slipped in from LLM plan — never execute unconfirmed writes
      if (toolDef && toolDef.annotations?.readOnlyHint === false && step.name !== 'vacp_execute') {
        if (!req.auth) {
          writeSseEvent(res, 'error', { error: 'Authentication required for write tool' });
          break;
        }
        const idempotencyKey = step.args?.idempotencyKey || `cp-${uuidv4()}`;
        const nonceInfo = issueConfirmationNonce({
          userId: req.auth.subject,
          userRole: req.auth.role,
          toolName: step.name,
          action: step.name,
          params: step.args || {},
          idempotencyKey,
          snapshotId: vacpState?.snapshotId || null,
        });
        writeSseEvent(res, 'confirmation_required', {
          id: nonceInfo.nonceId,
          action: step.name,
          toolName: step.name,
          risk: 'write',
          description: `Confirm write action ${step.name}`,
          params: step.args || {},
          confirmationNonce: nonceInfo.confirmationNonce,
          idempotencyKey: nonceInfo.idempotencyKey,
        });
        continue;
      }

      writeSseEvent(res, 'tool_call', {
        id: toolCallId,
        name: step.name,
        risk: toolDef?.annotations?.readOnlyHint === false ? 'write' : 'read',
        args: step.args || {},
      });

      const outcome = await mcpServer.executeTool(step.name, step.args || {}, {
        token: req.auth?.token || '',
        auth: req.auth,
        backendUrl,
        route,
        vacpCapabilities,
        vacpState,
        requestId: sessionId || toolCallId,
      });

      if (!outcome.ok) {
        writeSseEvent(res, 'tool_result', {
          id: toolCallId,
          name: step.name,
          error: outcome.error || 'Tool execution failed',
          result: outcome.result || null,
        });
        summaryLines.push(`Tool "${step.name}" returned an error: ${outcome.error || 'Failed'}`);
      } else {
        stepResults.push(outcome.result);
        writeSseEvent(res, 'tool_result', {
          id: toolCallId,
          name: step.name,
          result: outcome.result,
        });
        const textSummary = summarizeStepResult(step.name, outcome.result);
        if (textSummary) summaryLines.push(textSummary);
      }
    }

    if (plan.infoNote) {
      summaryLines.push(plan.infoNote);
    }

    const finalText = summaryLines.filter(Boolean).join('\n\n') || 'Completed copilot request.';
    if (!abortController.signal.aborted) {
      writeSseEvent(res, 'token', { delta: finalText });
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
      }
    }
  } catch (err) {
    if (!abortController.signal.aborted) {
      writeSseEvent(res, 'error', { error: err?.message || 'Copilot orchestrator error' });
    }
  } finally {
    clearTimeout(budgetTimer);
    if (!res.writableEnded) res.end();
  }
});

/**
 * POST /api/copilot/confirm
 * Verifies single-use HMAC-signed server confirmation nonce bound to req.auth.subject,
 * blocks clinical-sign actions, executes the MCP write tool with idempotencyKey,
 * and records an immutable AuditLog entry.
 */
router.post('/confirm', requireAuth(), async (req, res) => {
  try {
    const {
      confirmationNonce,
      approved = true,
      toolName: bodyToolName,
    } = req.body || {};

    if (approved === false) {
      return res.json({ success: true, cancelled: true, message: 'Action cancelled by user.' });
    }

    if (!confirmationNonce) {
      return res.status(400).json({ error: 'confirmationNonce is required' });
    }

    const verified = verifyConfirmationNonce(confirmationNonce);
    if (!verified.valid) {
      return res.status(verified.status).json({ error: verified.error });
    }

    const { entry } = verified;

    // Bind nonce strictly to authenticated user
    if (entry.userId !== String(req.auth.subject)) {
      return res.status(403).json({
        error: 'Forbidden: Confirmation nonce does not belong to the authenticated user',
      });
    }

    // Hard boundary: clinical-sign NEVER executes via copilot/confirm
    const checkTool = String(entry.toolName || bodyToolName || '').toLowerCase();
    if (checkTool.includes('sign_prescription') || checkTool.includes('sign-rx')) {
      return res.status(403).json({
        error: 'Forbidden: Clinical prescription signing requires direct human physician click.',
      });
    }

    // Single-use enforcement before async execution
    entry.used = true;

    const backendUrl = resolveBackendBaseUrl(req);
    const execParams = {
      ...(entry.params || {}),
      idempotencyKey: entry.idempotencyKey,
    };

    const outcome = await mcpServer.executeTool(entry.toolName, execParams, {
      token: req.auth.token,
      auth: req.auth,
      backendUrl,
      confirmedWrite: true,
      requestId: entry.nonceId,
    });

    if (!outcome.ok) {
      return res.status(outcome.status || 400).json({
        error: outcome.error || `Failed to execute confirmed action "${entry.toolName}"`,
        toolName: entry.toolName,
        idempotencyKey: entry.idempotencyKey,
      });
    }

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: req.auth.role,
      action: 'COPILOT_CONFIRM_ACTION',
      resourceType: 'CopilotAction',
      resourceId: entry.toolName,
      agentActor: {
        delegated: true,
        toolName: entry.toolName,
        delegatedBy: req.auth.subject,
        requestId: entry.nonceId,
      },
      failClosed: true,
      details: {
        idempotencyKey: entry.idempotencyKey,
        snapshotId: entry.snapshotId || null,
      },
    });

    return res.json({
      success: true,
      message: `Confirmed and executed "${entry.toolName}".`,
      toolName: entry.toolName,
      idempotencyKey: entry.idempotencyKey,
      result: outcome.result,
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Confirmation execution error' });
  }
});

module.exports = router;
module.exports.buildDeterministicPlan = buildDeterministicPlan;
module.exports.summarizeStepResult = summarizeStepResult;
