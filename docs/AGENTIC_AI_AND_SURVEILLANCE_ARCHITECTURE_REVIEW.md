# Technical Review & Improvement Blueprint: Agentic AI & Surveillance Architecture

> **Reviewed Document:** `docs/AGENTIC_AI_AND_SURVEILLANCE_ARCHITECTURE.md`  
> **Repository:** `smart-telehealth-platform`  
> **Review Focus:** Codebase-verified shortfalls, scope feasibility, clinical & security risks, data/ML viability, and concrete architectural improvements.

---

## 1. Executive Verdict & Scope Feasibility Matrix

The reviewed architecture document accurately diagnoses the current state of the pharmacy alert pipeline (deterministic rule engine, not an ML model) and proposes a clean conceptual split between a Frontend UI-Action Layer and a Backend MCP Server.

However, cross-checking the blueprint against the actual codebase reveals **critical security gaps, existing pipeline bugs, schema/runtime mismatches, and premature ML assumptions**. Implementing the proposed scopes directly on top of the current codebase would expose PHI, allow unauthenticated prescription signing, silently miss real outbreaks, and produce unreliable shortage forecasts.

| Proposed Scope | Can It Achieve Its Goal As Written? | Feasibility Rating | Primary Blockers |
| :--- | :--- | :--- | :--- |
| **Scope 1: Backend MCP Server** (`services/mcp-server/`) | **No (unsafe as written)** | **High (after Phase 0 fixes)** | `STRICT_RBAC` defaults to `false`; key clinical/pharmacy routes lack `requireAuth`; `isSigned: false` is not enforced server-side; no idempotency or delegated-actor audit verification. |
| **Scope 2: Frontend UI Grounding** (`data-agent-*`, SoM, WebMCP) | **Partially (over-engineered)** | **Medium-High** | `navigator.modelContext` (WebMCP) is experimental/non-standard; vision-based SoM is redundant for a first-party app; UI-only `clinical-sign` locks are trivially bypassable; no orchestrator/streaming/error-recovery design. |
| **Scope 3: Learning Shortage Model** (Stages 1–4) | **No (data & statistical gaps)** | **Low–Medium** | Existing `surgeDetector.js` has aggregation & dedup bugs; no POS/dispensing data for burn-rate; sparse pincode counts break raw EWMA/z-scores; synthetic surge logs poison real baselines; no ML stack or background scheduler. |

---

## 2. Critical Security, RBAC & Clinical-Safety Shortfalls

These issues **must** be resolved before introducing any autonomous or semi-autonomous agent layer.

### 2.1 Default-Open Authentication (`STRICT_RBAC` Defaults to `false`)
- **Codebase Reality:** In `services/api-backend/src/config/env.js`, `STRICT_RBAC` is `process.env.STRICT_RBAC === 'true'` (default `false`). In `src/middleware/auth.js`, `requireRoleIfAuthenticated()` lets unauthenticated requests pass through whenever `STRICT_RBAC` is `false`. Additionally, `attachAuth()` silently converts invalid or expired JWTs into `req.auth = null` instead of returning `401`.
- **Exposed Routes Mapped to MCP Tools:** Several endpoints wrapped by the proposed MCP catalog have **zero auth middleware** today:
  - `POST /api/consultation/room/create`, `POST /api/consultation/scribe/simulate`, `POST /api/consultation/process-audio`, `POST /api/consultation/check-allergy-conflict`
  - `POST /api/pharmacy/evaluate-surges`, `POST /api/pharmacy/log-query`, `POST /api/pharmacy/simulate-surge`, `GET /api/pharmacy/alerts`, `GET /api/pharmacy/inventory`
  - `GET /api/chat/history`
- **Risk:** The architecture doc's *"Zero-Bypass Auth"* claim fails immediately—any MCP call that omits or sends an expired JWT bypasses RBAC completely.

### 2.2 Broken "Hard Safety Invariant" on Prescription Signing
- **Codebase Reality:** In `services/api-backend/src/routes/consultation.routes.js` (`persistConsultationNote`), signing permission is evaluated as:
  ```js
  const canSign = !req.auth || req.auth.role === 'doctor' || req.auth.role === 'admin';
  ```
  Because `!req.auth` evaluates to `true`, **unauthenticated callers can set `isSigned: true`**. Even with auth enabled, enforcing `isSigned: false` inside an MCP wrapper or via a frontend `data-agent-risk="clinical-sign"` attribute is **not a security boundary**—an agent holding a doctor's JWT (or a prompt-injected client) can still hit `POST /api/consultation/save-note` or `PUT /api/consultation/note/:id` directly.
- **Additional Gap:** `GET /api/consultation/prescription/pdf/:consultationId` generates and serves a printable prescription PDF **even when `isSigned === false`**, with no draft watermark or signing gate.

### 2.3 Unauthenticated PII Leakage
- **Codebase Reality:** `GET /api/chat/history` returns raw `queryText` and `userId` for the last 50 chats without authentication, contradicting the blueprint's assumption that `get_chat_epidemiology_summary` returns anonymized aggregates without PII. Likewise, `GET /api/consultation/records/:patientPhone` permits unauthenticated reads when `STRICT_RBAC` is `false`.

### 2.4 Prompt Injection & Indirect Injection (Unaddressed)
- The blueprint does not address **indirect prompt injection**, which is a primary threat vector in healthcare agentic systems:
  - Patient chat messages, consultation transcripts, and uploaded EHR documents (`PatientDocument`) are untrusted inputs.
  - When a Doctor Copilot runs `doctor_pre_consult_brief` or `extract_clinical_scribe`, adversarial text embedded in a patient's record or transcript could hijack the LLM planner to invoke privileged doctor tools (`save_unsigned_consultation_draft`, `create_consultation_room`) or manipulate medication dosages.

### 2.5 Non-Immutable Audit Trail & Missing Agent Provenance
- **Codebase Reality:** `AuditLog.js` is a standard mutable Mongoose collection (not append-only or tamper-evident), and `recordAuditLog()` catches and swallows write failures with `console.warn`.
- Furthermore, because the MCP server forwards the user's JWT over HTTP to Express, Express routes have no verified way to know a request was agent-delegated unless an authenticated delegation header/token claim is passed and validated server-side.

### 2.6 Weak Default Secrets & CORS
- `env.js` falls back to `JWT_SECRET = 'smart_telehealth_dev_secret_key_123'` and `CORS_ORIGIN = '*'`. Anyone knowing the dev fallback can mint arbitrary `doctor` or `admin` JWTs to call the MCP server.

---

## 3. Codebase-to-Blueprint Mismatches & Existing Pipeline Bugs

Even before adding ML or agents, the existing surveillance and safety modules contain bugs that undermine the architecture doc's assumptions.

### 3.1 `surgeDetector.js` Groups Before Normalizing Conditions
- In `modules/pharmacy-alerts/surgeDetector.js`, the MongoDB `$group` stage groups by raw `$detectedCondition` *before* `normalizeCondition()` runs in JavaScript.
- **Effect:** Synonym/vernacular variants (e.g., `"bukhar"`, `"jwara"`, `"fever"`, `"viral fever"`) are counted in separate buckets. Four `"fever"` logs + three `"bukhar"` logs in the same pincode fail to reach `threshold = 5` and silently miss an outbreak.

### 3.2 Broken User Deduplication Collapses Anonymous Web Traffic
- `chat.routes.js` defaults `userId` to the static string `'patient-web'`, and `pharmacy.routes.js` (`/log-query`) defaults `userId` to `'anonymous'`.
- Because `surgeDetector.js` deduplicates on `{ pincode, condition, userId }`, **100 distinct unauthenticated patients chatting from the web portal in pincode `560001` collapse into `queryCount = 1`**, preventing surges from ever triggering.
- Conversely, if `userId` is `null`/omitted, `{ $ifNull: ['$userId', '$_id'] }` treats every individual message as a unique patient, allowing a single user sending 5 messages to trigger a false outbreak.

### 3.3 Split & Drifting Prescription Safety Logic (`rx-safety.js` vs. Backend)
- The doc maps the backend MCP tool `validate_prescription_safety` to `validateAndSanitizePrescription` in `services/web-frontend/src/lib/rx-safety.js`.
- **Actual Codebase:**
  - `rx-safety.js` is a frontend ES Module (`export function validatePrescriptionItem`)—it does **not** export `validateAndSanitizePrescription` and cannot be cleanly required by the CommonJS backend.
  - The backend (`consultation.routes.js`) maintains a separate `FALLBACK_SCHEDULE_X_REGEX` that does **not** enforce the Paracetamol `>4000mg/day` hepatotoxicity check or dosage/duration regex validation that exists only in the frontend.
- **Risk:** Agents calling backend tools bypass frontend-only safety checks.

### 3.4 `inventoryManager.js` Substring Matching, Expiry Blindness & Race Conditions
- **Naive Substring Match:** `invName.includes(normalizedMed) || normalizedMed.includes(invName)` fails between strengths (`Paracetamol 650mg` vs. `Paracetamol 500mg`) and produces false matches on short strings (`ORS`, `Zinc`).
- **Expired Stock Counted as Available:** Pharmacy inventory items store `expiryDate`, yet `analyzeStockDeficit()` never filters out expired or near-expiry batches—expired stock is reported as `SUFFICIENT`.
- **Lost-Update Race Condition:** `POST`/`PATCH`/`DELETE /api/pharmacy/inventory/items` reads the full `inventory` array into memory and writes it back with `$set: { inventory }`. Concurrent edits by a pharmacist and an agent will silently overwrite each other.

### 3.5 Runtime & Environment Discrepancies
- **In-Memory Fallback Breaks Multi-Service Architecture:** When MongoDB is offline, `api-backend` falls back to an in-process `inMemoryStore.js`. A separate `services/mcp-server` or `services/ai-service` cannot share in-memory data, and server restarts erase all telemetry and baselines.
- **Minor Version Drift:** The architecture doc cites `Next.js 16 + React 19`, while `services/web-frontend/package.json` actually runs `next: ^15.1.0` and `react: ^19.0.0`.

---

## 4. Feasibility Gaps in the "Learning Shortage Model" (Section 2.4)

| Stage | Proposed Approach | Why It Fails or Stalls in Practice | What Is Needed Instead |
| :--- | :--- | :--- | :--- |
| **Stage 1: Per-Pincode EWMA / Z-Score** | 14–30 day rolling $\mu_{p,c}, \sigma^2_{p,c}$ with $z \ge 2.5$. | Sparse per-pincode counts (e.g., `0, 0, 1, 0, 0`) drive $\sigma \to 0$, causing extreme false-positive z-scores on 1–2 chats and violating Gaussian assumptions. | **Poisson-Gamma (Empirical Bayes) or CDC EARS C2** baseline with minimum variance floor and spatial pooling across adjacent pincodes. |
| **Stage 2: Consultation & Rx Fusion** | Fuse `ConsultationSummary` diagnoses & prescriptions mapped via patient `pincode`. | `ConsultationSummary` has no `pincode` field (requires joining `Patient`, where `pincode` is optional/unverified). Diagnoses and medicine names are unnormalized free text. | Snapshot `pincode` onto `ConsultationSummary` at creation; map diagnoses to canonical syndrome/ICD-10 codes and medicines to canonical generic+strength SKUs (INN/RxNorm). |
| **Stage 3: Burn-Rate & Days-of-Supply** | Train GBDT/regression in `services/ai-service` on `InventoryMovement` deltas. | **No POS / dispensing feed exists.** Pharmacists only update inventory manually during occasional restocks, not per sale—so `InventoryMovement` does not measure true depletion rate. Also, `services/ai-service/requirements.txt` has no ML/stats libraries (`scikit-learn`, `statsmodels`, `pandas`) and no job scheduler. | Defer GBDT forecasting until real stock-depletion telemetry exists (POS sync or daily closing-stock check-ins). Use deterministic demand multipliers (active surge cases $\times$ standard regimen units) as an intermediate proxy. |
| **Stage 4: Closed-Loop Feedback** | Learn from `ACKNOWLEDGED` / `RESOLVED` vs. ignored alerts. | Pharmacists often ignore alerts during rush hours or click `Acknowledge` just to clear notifications, creating noisy/biased labels. | Add explicit resolution reason codes (`CONFIRMED_SHORTAGE`, `RESTOCKED`, `ALREADY_SUFFICIENT`, `FALSE_ALARM`) before using alert outcomes for threshold calibration. |
| **Data Hygiene (All Stages)** | Log all queries to `ChatQueryLog`. | `POST /api/pharmacy/simulate-surge` writes fake `sim-user-*` rows directly into `ChatQueryLog`, which will **poison** production baselines and ML training data. | Add `isSynthetic: boolean` to `ChatQueryLog` and `PharmacyAlert`, and hard-filter `isSynthetic: { $ne: true }` in all surveillance and training pipelines. |

---

## 5. Feasibility & Engineering Gaps in the Frontend Agentic Layer (Section 4)

1. **WebMCP (`navigator.modelContext`) Is Not Production-Ready:**  
   `navigator.modelContext` is an early experimental specification not universally supported across browsers. Making it a core dependency risks dead code. Make a first-party **React `CopilotToolRegistry` + Backend Streamable HTTP MCP** the primary architecture, with WebMCP as an optional thin adapter.
2. **Vision Set-of-Mark (SoM) Is Redundant for First-Party UI Actions:**  
   Because you own both the React frontend and Express backend, driving in-app workflows via screenshot + numbered DOM marks (`click mark #2`) adds latency, token cost, and fragility (modals, scroll offsets, mobile layouts). Furthermore, proposed IDs like `inventory.btn.restock-Paracetamol 650mg` and `consult.doctor.select-{email}` embed spaces/dots/PII into DOM attributes.
   - **Recommendation:** Use structured MCP tools + `CopilotToolRegistry` UI intents for in-app actions, keep `data-agent-id` with sanitized slug/UUID keys for **UI spotlighting & guided confirmations**, and reserve the SoM overlay strictly for Playwright E2E testing or external browser-agent demos.
3. **Missing Orchestrator, Streaming, Latency & Failure-Handling Design:**  
   Section 3 draws an `Agent Orchestrator` box without defining:
   - **Hosting:** Where the tool-calling loop runs (dedicated route in `api-backend` or `mcp-server`, never directly from the browser with API keys).
   - **Latency Budget:** TokenLab Qwen already has a `25s` timeout in `chat.routes.js`; a 4-step tool loop could stall for 60–100s without SSE streaming, step caps (`maxSteps <= 6`), and cancellation support.
   - **Idempotency:** Mutating tools like `update_pharmacy_inventory` with `delta: +50` have no `idempotencyKey`. If an LLM retries after a network timeout, stock is double-incremented (`+100`).
   - **Partial Failure Recovery:** Multi-step prompts (e.g., restocking 4 deficit medicines) need transactional or per-item status reporting so the user sees exactly which writes succeeded or failed.
4. **Healthcare Compliance & Privacy (India Telemedicine Guidelines & DPDP Act 2023):**  
   - Sending patient transcripts, phone numbers, or EHR records to external LLM providers (TokenLab Qwen, Google Gemini) requires explicit user consent disclosure and **PII minimization/pseudonymization** (strip phone numbers and names before LLM calls; re-bind locally by session/record ID).

---

## 6. Concrete Improvements & Revised Rollout Plan

Replace the original 3-phase rollout with a **4-phase, security-first sequence** that fixes foundational blockers before introducing agents or statistical learning.

### Phase 0: Security, Safety & Data-Integrity Prerequisites (Do First)
1. **Harden Auth & RBAC (`services/api-backend`):**
   - Fail startup if `NODE_ENV === 'production'` and `JWT_SECRET` is missing/default or `STRICT_RBAC !== 'true'`.
   - Enforce `requireAuth` on all clinical, EHR, and pharmacy mutation/PII endpoints; return `401` on invalid/expired JWTs instead of silently setting `req.auth = null`.
   - Restrict `GET /api/chat/history` to `['pharmacist', 'admin']` and return only aggregated counts by `(pincode, condition, detectedLanguage)`—never raw `queryText` or `userId`.
2. **Enforce Server-Side Clinical Signing Boundary:**
   - Split `POST /api/consultation/save-draft` (always forces `isSigned: false`) from `POST /api/consultation/:id/sign` (requires `doctor` role, rejects `agentDelegated` tokens, and validates safety checks server-side).
   - Block `GET /api/consultation/prescription/pdf/:consultationId` for unsigned notes, or stamp a prominent `UNSIGNED DRAFT — NOT VALID FOR DISPENSING` watermark.
3. **Unify Prescription Safety Engine:**
   - Move `rx-safety.js` logic (Schedule X list, dosage/duration regexes, Paracetamol >4g/day guard, allergy cross-reactivity) into a single canonical backend module `modules/prescription-generator/rxSafety.js` and expose it via `POST /api/consultation/validate-prescription` for both the Next.js UI and MCP server.
4. **Fix Existing Surveillance & Inventory Bugs:**
   - Normalize `detectedCondition` on write *and* inside `surgeDetector.js` before `$group`.
   - Replace static `'patient-web'`/`'anonymous'` `userId` defaults with a privacy-preserving daily rotating hash (`HMAC(sessionId || ip + userAgent, dailySalt)`) so unique anonymous patients deduplicate accurately without storing PII.
   - Add `isSynthetic: Boolean` to `ChatQueryLog` and `PharmacyAlert` so `/simulate-surge` never contaminates real surveillance.
   - Upgrade `inventoryManager.js` to match on canonical `genericName + strength` (with alias table), ignore expired batches (`expiryDate < now`), and use atomic MongoDB positional updates (`arrayFilters`) instead of overwriting the full `inventory` array.

### Phase 1: Hardened Backend MCP Server & Orchestrator
- Implement `services/mcp-server/` with **Streamable HTTP** (`/mcp`) and **stdio** transports, backed by real MongoDB (disable in-memory fallback when MCP is enabled).
- **Delegated-Actor Provenance:** Pass a short-lived HMAC-signed `X-Agent-Actor` header (`{ toolName, delegatedBy, requestId }`) from `mcp-server` to `api-backend` so Express enforces agent restrictions (e.g., blocking `/sign`) and records verifiable `agentDelegated: true` entries in `AuditLog`.
- **Fail-Closed Auditing for Clinical/Inventory Writes:** Critical mutations (`UPDATE_PHARMACY_INVENTORY`, `SIGN_PRESCRIPTION`, `UPDATE_ALERT_STATUS`) should fail if audit persistence fails, and every write tool must accept an `idempotencyKey`.
- **Prompt-Injection Guardrails:** Wrap untrusted EHR/chat content in strict XML/JSON data delimiters in MCP resource outputs, enforce strict Zod schema validation on all tool inputs, and require a server-issued short-lived confirmation token for `write` tools invoked by the Copilot.

### Phase 2: Pragmatic Frontend Copilot & UI Grounding
- Build a React `CopilotToolRegistry` + streaming SSE Copilot drawer backed by the Phase 1 MCP server (add `navigator.modelContext` only as an optional progressive enhancement).
- Annotate controls with sanitized, stable `data-agent-id` values (e.g., `inventory.btn.restock` + `data-agent-entity-id="<skuId>"`, never raw medicine names or emails).
- Use `data-agent-id` for **visual spotlighting + human confirmation modals** (`Confirm` triggers the direct user action or submits the server confirmation nonce). Keep the Set-of-Mark overlay behind a dev/test flag (`?som_debug=1`) for Playwright automation.

### Phase 3: Realistic Statistical Surveillance → Forecasting
1. **Immediate Upgrade (No External POS Needed):**
   - Snapshot `pincode` onto `ConsultationSummary`, normalize diagnoses/prescriptions to canonical IDs, and run a scheduled worker (`node-cron` or BullMQ, every 15–30 minutes) computing **Poisson-Gamma / EARS C2** anomaly scores per `(pincode, condition)` with spatial smoothing across nearby pincodes.
   - Fuse verified consultation counts with chat counts using weighted scoring (e.g., `1 confirmed doctor diagnosis = 3× weight of 1 anonymous chat query`).
   - Add explicit pharmacist alert outcome codes (`CONFIRMED_SHORTAGE`, `RESTOCKED`, `ALREADY_SUFFICIENT`, `FALSE_ALARM`) to capture clean feedback labels.
2. **Future ML Burn-Rate Stage (Gated on Data Readiness):**
   - Only enable 7-day SKU demand regression / Days-of-Supply forecasting once pharmacies supply regular stock-depletion telemetry (POS webhook or scheduled stock-count reconciliation) and at least 60–90 days of non-synthetic history exist.

---

## 7. Required Verification & Evaluation Harness

Before considering any phase complete, add automated verification covering:

1. **RBAC & Security Negative Tests:** Verify `401` on missing/expired JWTs, `403` on cross-role calls (e.g., `patient` calling `update_pharmacy_inventory`), and hard `403` when an agent-delegated token attempts to sign a prescription.
2. **Clinical Safety Regression Suite:** Verify identical Schedule X, Paracetamol >4g/day, duration, and Penicillin cross-reactivity outcomes across the UI, Express API, and MCP `validate_prescription_safety` tool.
3. **Prompt-Injection Red-Team Suite:** Feed adversarial instructions inside `ChatQueryLog`, `PatientDocument`, and consultation transcripts to verify the Copilot never executes unconfirmed write tools or overrides safety rules.
4. **Idempotency & Concurrency Tests:** Replay `update_pharmacy_inventory` with the same `idempotencyKey` (verifying stock increments once) and run parallel inventory updates on different SKUs (verifying zero lost updates).
5. **Surveillance Backtest:** Simulate multi-pincode seasonal baselines (urban high-volume vs. rural low-volume) with vernacular synonyms and synthetic noise to verify false-positive rate reduction and detection lead time over the flat `threshold = 5` rule.
