# Agentic AI Integration & Chat-Driven Pharmacy Shortage Intelligence

> **Repository:** `smart-telehealth-platform`  
> **Scope:** Technical audit of the existing chat-to-pharmacy alert pipeline, plus a concrete engineering blueprint for adding UI-grounded Agentic AI (DOM/button annotation, Set-of-Mark, WebMCP) and a Backend Model Context Protocol (MCP) server.

---

## 1. Executive Summary

This document answers two core architectural questions grounded directly in the current codebase:

1. **What is the real status of the model that "learns from chats to alert pharmacies of shortages"?**  
   Today, there is **no machine-learning, online-learning, or demand-forecasting model** that trains or updates weights from historical chats or pharmacy restock outcomes. What exists is a **deterministic, sliding-window threshold and rule engine** (`modules/pharmacy-alerts/surgeDetector.js` + `inventoryManager.js`) fed by an LLM/heuristic NLU classifier (`services/api-backend/src/routes/chat.routes.js`). It reliably detects multi-user spikes in communicable symptom queries and checks static shelf minimums, but it does not learn pincode baselines, forecast inventory burn rates, or adapt from feedback.
2. **How can Agentic AI be implemented on top of this platform?**  
   Because the platform already separates clean Next.js role portals (`Patient`, `Doctor`, `Pharmacist`), a JWT-authenticated Express gateway, STOMP WebSockets, and deterministic clinical safety validators, Agentic AI can be added cleanly in **two complementary layers**:
   - **Frontend UI-Action Layer:** Semantic `data-agent-*` button/input annotation, a Set-of-Mark (SoM) visual overlay, and a WebMCP / in-app Copilot tool bridge with strict risk-tiered human confirmation gates.
   - **Backend MCP Server:** Structured, RBAC-scoped MCP Tools, Resources, and Prompts mapped directly to your Express routes and `/modules` domain logic, with every mutation logged to `AuditLog`.

---

## 2. Status Audit: Chat-Driven Pharmacy Shortage & Alert Pipeline

### 2.1 End-to-End Flow Currently Implemented

```mermaid
flowchart LR
    User["Patient Chat (/patient/chat)"] -->|"POST /api/chat/message"| ChatRoute["chat.routes.js"]
    ChatRoute -->|"1. Primary NLU (JSON)"| Qwen["AMD TokenLab Qwen3.8-27B"]
    ChatRoute -->|"2. Cloud Fallback"| Gemini["Google Gemini 2.5 Flash"]
    ChatRoute -->|"3. Offline Fallback"| LocalNLU["semanticFallbackMatcher() (vectorRAGEngine.js)"]

    Qwen & Gemini & LocalNLU --> SafetyGate["buildSafeClinicalPayload() (Deterministic Cards)"]
    SafetyGate -->|"Skip greeting / clarification_needed"| Log["ChatQueryLog (MongoDB / inMemoryStore)"]

    Log -->|"24h Sliding Window + User Dedup"| Surge["detectSurges() (surgeDetector.js)"]
    Surge -->|"isCommunicable(cond) && uniqueUsers >= 5"| Dedup["6h Alert Dedup (pharmacy.routes.js)"]
    Dedup -->|"STOMP + Resend Email"| Dispatch["alertDispatcher.js"]
    Dispatch -->|"Live Push"| PharUI["/pharmacy/alerts"]

    PharUI -->|"GET /api/pharmacy/inventory/deficit-check"| Deficit["InventoryManager.analyzeStockDeficit()"]
```

### 2.2 Component-by-Component Implementation Reality

| Component | File(s) | What Actually Runs Today | Learning / Adaptive Capability |
| :--- | :--- | :--- | :--- |
| **Chat NLU & Protocol Classification** | [chat.routes.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/routes/chat.routes.js#L151-L339), [vectorRAGEngine.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/multilingual-chatbot/vectorRAGEngine.js#L899-L1213) | Calls `parseClinicalQueryWithQwen` (`Qwen3.8-27B`), falls back to `callGeminiIfAvailable` (`gemini-2.5-flash`), then `semanticFallbackMatcher`. Hydrates hardcoded protocols from `CLINICAL_KNOWLEDGE_BASE` via `buildSafeClinicalPayload()`. | **None.** Zero-shot inference + static lookup tables; does not fine-tune or learn from past triage errors. |
| **Python RAG Microservice** | [app.py](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/ai-service/app.py), [rag_engine.py](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/multilingual-chatbot/rag_engine.py) | FastAPI service with optional Pinecone + `intfloat/e5-base-v2` embeddings and regex/heuristic scribe & triage helpers. | **None.** Static retrieval only (and active Express `/api/chat/message` does not depend on it). |
| **Chat Telemetry Store** | [ChatQueryLog.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/models/ChatQueryLog.js), [inMemoryStore.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/config/inMemoryStore.js#L892-L933) | Stores `queryText`, `detectedCondition`, `pincode`, `detectedLanguage`, `isVernacular`, `userId`, `createdAt`. In-memory fallback seeds 4 `fever` entries in pincode `560001` (`SEED_CHAT_LOGS`). | **Storage only.** Indexed on `{ pincode, detectedCondition, createdAt }`. |
| **Surge Detection Engine** | [surgeDetector.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/pharmacy-alerts/surgeDetector.js#L108-L180) | Aggregates `ChatQueryLog` over `PHARMACY_SURGE_WINDOW_HOURS` (`24`h), deduplicates by `{ pincode, condition, userId }`, filters to `COMMUNICABLE_CONDITIONS` (excluding `NON_COMMUNICABLE_CONDITIONS` like trauma/migraine), checks `queryCount >= PHARMACY_SURGE_THRESHOLD` (`5`). | **None.** Flat global threshold (`5`), static severity (`>= threshold * 2` → `CRITICAL_SURGE`), static `ESSENTIAL_MEDICINES_MAP`. |
| **Alert Deduplication & Dispatch** | [pharmacy.routes.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/routes/pharmacy.routes.js#L39-L102), [alertDispatcher.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/pharmacy-alerts/alertDispatcher.js) | Deduplicates `PharmacyAlert` per `{ pincode, condition }` over 6 hours (`ALERT_DEDUP_WINDOW_MS`), updates `queryCount`, broadcasts via STOMP (`/topic/pharmacy/alerts/{pincode}`), and sends optional Resend emails. | **None.** `ACKNOWLEDGED` / `RESOLVED` transitions are audited but not used as training signals. |
| **Inventory Shortage / Deficit Check** | [inventoryManager.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/pharmacy-alerts/inventoryManager.js#L16-L69) | Compares pharmacy `inventory` (`quantity < minimumRequired`, default `20`) against `recommendedMedicines` via substring match; suggests `Math.max(50, minRequired - foundQty)`. | **None.** Snapshot threshold check only; no velocity, burn-rate, or days-to-stockout prediction. |

### 2.3 Specific Technical Gaps Preventing "Learning" & True Shortage Prediction

1. **No Baseline Normalization Across Pincodes:**  
   `PHARMACY_SURGE_THRESHOLD = 5` is identical for a dense commercial pincode (`560001`) and a low-population rural pincode. A dense pincode might normally see 10–15 fever chats/day without an outbreak, causing constant false alarms, while 4 cases in a tiny village might be a genuine cluster.
2. **No Velocity / Burn-Rate / Days-of-Supply Forecasting:**  
   `InventoryManager.analyzeStockDeficit()` does not examine how fast a pharmacy's stock is dropping over time. Having `45` units of `Paracetamol 650mg` looks `SUFFICIENT` against `minimumRequired: 40`, even if the store is dispensing 25 units/day during a local fever spike (meaning < 2 days until stockout).
3. **Consultation Diagnoses & Prescriptions Are Not Fused Into Surveillance:**  
   The file header in [surgeDetector.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/pharmacy-alerts/surgeDetector.js#L5-L6) mentions aggregating *"anonymized patient chatbot queries and clinical consultation logs"*, but `detectSurges()` only queries `ChatQueryLog`. Verified doctor diagnoses and prescribed SKUs in [ConsultationSummary.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/models/ConsultationSummary.js) are never used.
4. **Static Disease-to-Medicine Mapping:**  
   `ESSENTIAL_MEDICINES_MAP` cannot learn regional prescribing shifts (e.g., doctors in a pincode prescribing `Dolo 650` or `Cefixime` instead of `Paracetamol 500mg` during an outbreak).
5. **No Closed-Loop Outcome Feedback:**  
   When a pharmacist clicks **Acknowledge** or **Resolve** on `/pharmacy/alerts` (`PATCH /api/pharmacy/alerts/:alertId/status`) or restocks an item (`PATCH /api/pharmacy/inventory/items/:medicineName`), no model records whether the alert predicted a real shortage or was a false alarm.
6. **Reactive-Only Execution:**  
   `detectSurges()` only runs when an HTTP endpoint (`/api/chat/message`, `/api/pharmacy/log-query`, `/api/pharmacy/evaluate-surges`, `/api/pharmacy/simulate-surge`) is called—there is no scheduled forecasting worker.

### 2.4 Roadmap to Upgrade It Into a Genuine Learning Shortage Model

To turn the current rule engine into a model that genuinely learns from chats and predicts pharmacy shortages:

1. **Stage 1 — Per-Pincode Baseline Anomaly Detection (Statistical Learning):**
   - Maintain rolling 14-day / 30-day hourly or daily counts per `(pincode, condition)` in a `SurveillanceBaseline` collection.
   - Compute Exponentially Weighted Moving Average ($\mu_{p,c}$) and variance ($\sigma^2_{p,c}$) or a seasonal Poisson baseline.
   - Trigger an alert when the 24h deduplicated count exceeds both a floor (`>= 3`) and a z-score / Poisson upper confidence bound (e.g., $z \ge 2.5$).
2. **Stage 2 — Multi-Signal Feature Fusion:**
   - Combine **early leading signal** (`ChatQueryLog` velocity + vernacular urgency keywords) with **high-precision clinical signal** (`ConsultationSummary.summary_data.diagnosis` and `prescription` frequencies mapped via patient `pincode`).
   - Learn dynamic condition-to-SKU demand weights $w_{c \to m}$ from actual `ConsultationSummary.summary_data.prescription` items issued during verified surges.
3. **Stage 3 — Inventory Burn-Rate & Shortage Forecasting:**
   - Log an `InventoryMovement` event whenever `POST /api/pharmacy/inventory/items` or `PATCH /api/pharmacy/inventory/items/:medicineName` changes stock (`delta`, `timestamp`, `source`).
   - Train a lightweight regression / gradient-boosted or hierarchical Poisson model in `services/ai-service` predicting expected 7-day SKU demand $\hat{D}_{p,m}$ from:
     - recent chat surge velocity for conditions mapped to SKU $m$,
     - recent doctor prescriptions for SKU $m$ in pincode $p$,
     - historical depletion rate of pharmacy $s$, and day-of-week/seasonality.
   - Alert on **Predicted Days-of-Supply** ($\text{current\_qty} / \hat{d}_{s,m} < \text{lead\_time\_days}$) rather than static `minimumRequired`.
4. **Stage 4 — Closed-Loop Feedback Calibration:**
   - Track pharmacist actions (`ACKNOWLEDGED`, `RESOLVED`, immediate restock within 24h vs. ignored/dismissed) to recalibrate alert thresholds and reduce alert fatigue per pincode.

---

## 3. Target Agentic AI Architecture

```mermaid
flowchart TB
    subgraph Browser["Client Layer (Next.js 16 + React 19)"]
        UI["6 Portals: Chat, Consultation, Doctor Queue, Records, Alerts, Inventory"]
        DOM["Semantic DOM Attributes (data-agent-id, data-agent-action, data-agent-risk)"]
        Overlay["Set-of-Mark (SoM) Visual Annotator & Highlight Rings"]
        WebMCP["In-App Copilot / WebMCP Bridge (navigator.modelContext)"]
        Confirm["Human-in-the-Loop Confirmation Modal"]
    end

    subgraph AgentRuntime["Agent Orchestrator / External MCP Client"]
        LLM["LLM Planner (Qwen3.8-27B / Gemini 2.5)"]
    end

    subgraph MCP["MCP Server Layer (services/mcp-server or /mcp)"]
        Tools["Typed MCP Tools (Patient, Scribe/Rx, Pharmacy)"]
        Resources["MCP Resources (telehealth://...)"]
        Prompts["MCP Prompts (Workflows)"]
    end

    subgraph Core["Platform Core (services/api-backend)"]
        Auth["JWT Auth + RBAC (auth.js)"]
        Safety["Deterministic Safety Gates (buildSafeClinicalPayload, rx-safety, allergyChecker)"]
        Modules["Domain Modules (1..5)"]
        Audit["Immutable AuditLog"]
    end

    UI --- DOM
    DOM --> Overlay
    UI <--> WebMCP
    WebMCP <--> Confirm
    LLM <-->|"Click/Fill [id] or Call UI Tool"| WebMCP
    LLM <-->|"MCP JSON-RPC (with User JWT)"| MCP
    MCP --> Auth
    Auth --> Safety
    Safety --> Modules
    Safety --> Audit
```

---

## 4. Implementing Frontend UI Grounding (Button Annotation, Set-of-Mark & WebMCP)

### 4.1 Semantic DOM Annotation Standard

Every interactive button, form input, tab, and row action across `services/web-frontend/src/app/` should expose four standardized attributes:

- `data-agent-id`: Stable dot-namespaced identifier (never relies on Tailwind utility classes or translated button labels).
- `data-agent-action`: Verb describing the action (`navigate`, `filter`, `select`, `submit`, `mutate-stock`, `sign-rx`).
- `data-agent-risk`: Governance tier:
  - `read` — Safe for an agent to execute autonomously (navigation, filtering, opening previews, running read-only checks).
  - `write` — Mutates non-clinical state or creates drafts; requires lightweight preview/confirmation (`create_room`, `restock_item`, `acknowledge_alert`).
  - `clinical-sign` — Legally or clinically binding (`sign_prescription`, `update_allergies`, `delete_inventory`); **must never auto-execute**—agent may focus, scroll to, and highlight the button, but the human user must click **Confirm**.
- `data-agent-label`: Concise human-readable description shown in the Copilot confirmation prompt.

### 4.2 Portal-by-Portal Annotation Map

| Portal / File | Target Control | Proposed `data-agent-id` | Risk Tier |
| :--- | :--- | :--- | :--- |
| [Header.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/components/Header.jsx) | Top nav links (`Consultation`, `Doctor Hub`, `AI Chat`, `Records & Rx`, `Pharmacy Radar`, `Inventory`) | `nav.link.{slug}` | `read` |
| [Header.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/components/Header.jsx#L24-L28) | Demo role switcher (`Patient`, `Doctor`, `Pharmacist`) | `auth.demo-switch.{role}` | `write` |
| [patient/chat/page.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/patient/chat/page.jsx) | Symptom input, pincode selector, send button, follow-up chips | `chat.input.message`, `chat.input.pincode`, `chat.btn.send`, `chat.chip.followup-{i}` | `read` |
| [patient/consultation/page.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/patient/consultation/page.jsx) | Doctor selector card, allergy input, scenario preset, `"Enter Video Consultation Room"`, `"End Call & Send to Clinical AI Scribe"` | `consult.doctor.select-{email}`, `consult.input.allergies`, `consult.btn.enter-room`, `consult.btn.end-and-scribe` | `write` |
| [doctor/queue/page.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/doctor/queue/page.jsx) | Availability toggle, queue patient row, add/delete Rx row, `"Sign & Issue Prescription (PDF)"` | `doctor.toggle.availability`, `doctor.queue.select-{id}`, `doctor.rx.add-row`, `doctor.rx.delete-{i}`, `doctor.btn.sign-and-issue` | `write` (`sign-and-issue` = `clinical-sign`) |
| [patient/records/page.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/patient/records/page.jsx) | Phone search input, `"Download Prescription (PDF)"`, upload document form, delete document | `records.input.phone`, `records.btn.download-pdf-{id}`, `records.btn.upload-doc`, `records.btn.delete-doc-{uuid}` | `read` (`upload`/`delete` = `write`) |
| [pharmacy/alerts/page.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/pharmacy/alerts/page.jsx) | Pincode filter, `"Acknowledge"`, `"Resolve"`, `"Trigger Dengue Outbreak Surge"` | `alerts.input.pincode`, `alerts.btn.acknowledge-{id}`, `alerts.btn.resolve-{id}`, `alerts.btn.simulate-surge` | `write` |
| [pharmacy/inventory/page.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/pharmacy/inventory/page.jsx) | Pharmacy store selector, `"Add Medicine"`, row `Edit` / `Restock` / `Delete` | `inventory.select.pharmacy`, `inventory.btn.add-medicine`, `inventory.btn.restock-{med}`, `inventory.btn.delete-{med}` | `write` |

### 4.3 Set-of-Mark (SoM) Visual Overlay & Manifest Generator

For browser-using agents (Playwright/Puppeteer vision agents or an embedded assistant):

1. Build a client component `src/components/AgentAnnotatorOverlay.jsx` mounted in [layout.jsx](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/app/layout.jsx) behind a flag (`?agent_mode=1` or Copilot active state).
2. When active, it queries `document.querySelectorAll('[data-agent-id]')` for visible elements (`rect.width > 0 && rect.height > 0`), assigns sequential indices `[1]..[N]`, renders non-intercepting (`pointer-events-none`) numbered badges at each element's top-left corner, and exposes `window.__TELEHEALTH_UI_MANIFEST__()` returning:

```json
{
  "route": "/pharmacy/inventory",
  "role": "pharmacist",
  "elements": [
    {
      "mark": 1,
      "agentId": "inventory.btn.add-medicine",
      "action": "open-modal",
      "risk": "write",
      "label": "Add Medicine",
      "disabled": false,
      "rect": { "x": 1042, "y": 148, "w": 138, "h": 38 }
    },
    {
      "mark": 2,
      "agentId": "inventory.btn.restock-Paracetamol 650mg",
      "action": "mutate-stock",
      "risk": "write",
      "label": "Restock Paracetamol 650mg (+50)",
      "disabled": false,
      "rect": { "x": 920, "y": 412, "w": 110, "h": 32 }
    }
  ]
}
```

3. **Why this works well:**
   - Vision agents can reference `"click mark #2"` unambiguously without fragile XPath/CSS selectors.
   - An in-app Copilot can **spotlight** `mark #2` with an animated ring and a floating confirmation popover (*"Restock Paracetamol 650mg by +50 units? [Confirm] [Cancel]"*) rather than executing behind the user's back.

### 4.4 WebMCP (`navigator.modelContext`) / In-App Copilot Tool Bridge

Alongside visual button annotation, each React page can register **high-level UI tools** while mounted (using `navigator.modelContext.registerTool` when supported, or a custom `CopilotToolRegistry` in React context):

- **`/doctor/queue` registers:**
  - `ui_draft_prescription_rows({ items })` — populates the editable prescription table in React state so `rx-safety.js` immediately renders Schedule X / dosage warnings and the allergy banner before the doctor clicks **Sign & Issue Prescription (PDF)**.
  - `ui_select_queue_patient({ patientNameOrId })` — switches the active consultation workspace tab.
- **`/pharmacy/inventory` registers:**
  - `ui_prefill_restock_modal({ medicineName, quantity, minimumRequired })` — opens the existing Add/Edit modal pre-filled with deficit-recommended numbers for pharmacist review.
- **`/patient/records` registers:**
  - `ui_load_patient_records({ phone })` — updates `phoneInput` / `activePhone` and triggers `fetchRecords` + `fetchDocuments`.

---

## 5. Backend MCP (Model Context Protocol) Server Design

### 5.1 Deployment Topology & Auth Model

- **Recommended Location:** `services/mcp-server/` (Node.js using `@modelcontextprotocol/sdk`), supporting both **stdio** (for local IDE/agent clients) and **Streamable HTTP** (`/mcp`, for the web Copilot or remote agent orchestrators).
- **Zero-Bypass Auth & Audit:**
  - The MCP server should **not** hold a super-admin DB bypass. Every tool call receives the caller's JWT (`Authorization: Bearer <token>`) and forwards it to the Express API (`http://localhost:8080/api/...`), or passes `req.auth` into the same `requireAuth` / `requireRoleIfAuthenticated` middleware ([auth.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/middleware/auth.js#L49-L78)).
  - Every write tool calls `recordAuditLog()` with `{ agentDelegated: true, toolName, userId, userRole }` so [AuditLog.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/models/AuditLog.js) records both the human principal and the tool invoked.

### 5.2 Proposed MCP Tool Catalog

#### Group 1: Patient Triage, Video & EHR Tools

| Tool Name | Underlying Route / Module | Input Schema | Allowed Roles | Safety / Behavior Rule |
| :--- | :--- | :--- | :--- | :--- |
| `triage_patient_symptoms` | `POST /api/chat/message` ([chat.routes.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/routes/chat.routes.js#L286)) | `{ message: string, pincode?: string, sessionId?: string, language?: string }` | `patient`, `doctor`, `anon` | Returns deterministic `buildSafeClinicalPayload` cards + `isEmergency` + `emergencyNumbers` (`108`/`112`). |
| `list_available_doctors` | `GET /api/consultation/doctors` & `/doctor-availability/check` | `{ specialty?: string, availableOnly?: boolean }` | `patient`, `doctor`, `admin` | Read-only. Checks live STOMP heartbeat registry (`DoctorAvailabilityRegistry`). |
| `create_consultation_room` | `POST /api/consultation/room/create` | `{ doctorEmail: string, patientPhone: string, patientName: string, complaint?: string }` | `patient`, `doctor` | Creates Jitsi WebRTC room UUID and triggers STOMP invite to doctor. |
| `get_patient_ehr` | `GET /api/consultation/records/:patientPhone` & `/documents` | `{ patientPhone: string }` | `patient` (self), `doctor` | Enforces `enforcePatientOwnershipOrRole`; returns allergies, vitals history, signed Rx, and uploaded documents. |

#### Group 2: Clinical Scribe & Prescription Safety Tools (Doctor Copilot)

| Tool Name | Underlying Route / Module | Input Schema | Allowed Roles | Safety / Behavior Rule |
| :--- | :--- | :--- | :--- | :--- |
| `extract_clinical_scribe` | `POST /api/consultation/scribe/simulate` / `modules/clinical-ai-scribe` | `{ transcript: string, vitals?: object }` | `doctor` | Extracts `symptoms`, `diagnosis`, `vitals`, `prescription[]`, and 4-tier `triage` (`Low`/`Medium`/`High`/`Critical`). |
| `validate_prescription_safety` | `POST /api/consultation/check-allergy-conflict` + `validateAndSanitizePrescription` ([rx-safety.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/web-frontend/src/lib/rx-safety.js), [allergyChecker.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/prescription-generator/allergyChecker.js)) | `{ patientPhone: string, prescription: Array<{ medicine, dosage, frequency, duration }> }` | `doctor` | **Read-only deterministic gate:** flags Schedule X narcotics, dosage/duration violations, Paracetamol overdose (>4g/day), and allergy cross-reactivity (e.g., Penicillin ↔ Amoxicillin). |
| `save_unsigned_consultation_draft` | `POST /api/consultation/save-note` ([consultation.routes.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/services/api-backend/src/routes/consultation.routes.js#L464)) | `{ patientPhone, doctorEmail, summaryData, triage, context }` | `doctor` | **Hard safety invariant:** Forces `isSigned: false` on agent-created drafts. Signing (`isSigned: true`) and PDF issuance remain physician-only UI actions. |

#### Group 3: Pharmacy Surveillance, Inventory & Shortage Tools

| Tool Name | Underlying Route / Module | Input Schema | Allowed Roles | Safety / Behavior Rule |
| :--- | :--- | :--- | :--- | :--- |
| `get_regional_surge_alerts` | `GET /api/pharmacy/alerts` | `{ pincode?: string, status?: "ACTIVE"\|"ACKNOWLEDGED"\|"RESOLVED"\|"ALL" }` | `pharmacist`, `admin`, `doctor` | Read-only query over `PharmacyAlert`. |
| `get_chat_epidemiology_summary` | `GET /api/chat/history` + `ChatQueryLog` aggregation | `{ pincode?: string, windowHours?: number }` | `pharmacist`, `admin` | Returns anonymized counts by `(pincode, condition, detectedLanguage)` without exposing raw PII. |
| `evaluate_regional_surges` | `POST /api/pharmacy/evaluate-surges` ([surgeDetector.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/pharmacy-alerts/surgeDetector.js)) | `{ threshold?: number, windowHours?: number }` | `pharmacist`, `admin` | Runs deduplicated communicable surge check and dispatches 6h-deduplicated STOMP/Resend alerts. |
| `analyze_pharmacy_deficit` | `GET /api/pharmacy/inventory/deficit-check` ([inventoryManager.js](file:///Users/kartiknhm/stuff/ai-assisted-software-development/project/smart-telehealth-platform/modules/pharmacy-alerts/inventoryManager.js)) | `{ pharmacyEmail: string }` | `pharmacist` (own store), `admin` | Compares store `inventory` against active pincode alerts and returns `CRITICAL`/`MODERATE` deficits. |
| `update_pharmacy_inventory` | `POST /api/pharmacy/inventory/items` & `PATCH /api/pharmacy/inventory/items/:medicineName` | `{ pharmacyEmail: string, medicineName: string, delta?: number, quantity?: number, minimumRequired?: number, batchNumber?: string, expiryDate?: string }` | `pharmacist` (own store), `admin` | **Requires explicit human confirmation** in Copilot; writes `AuditLog`. |
| `update_surge_alert_status` | `PATCH /api/pharmacy/alerts/:alertId/status` | `{ alertId: string, status: "ACKNOWLEDGED" \| "RESOLVED" }` | `pharmacist`, `admin` | Enforces `ACTIVE -> ACKNOWLEDGED -> RESOLVED` state machine and broadcasts `ALERT_STATUS_UPDATED` over STOMP. |

### 5.3 MCP Resources & Prompts

**MCP Resources (pull-based context for the agent):**
- `telehealth://patient/{phone}/summary` — Allergies, demographics, and last 5 `ConsultationSummary` records.
- `telehealth://pharmacy/{email}/inventory` — Current shelf SKUs, quantities, batches, and expiry dates.
- `telehealth://surveillance/{pincode}/active-alerts` — Active `PharmacyAlert` list + recommended restock medicines.
- `telehealth://clinical/protocols` — Read-only list of protocol IDs and contraindication rules from `CLINICAL_KNOWLEDGE_BASE`.

**MCP Prompts (reusable multi-step agent templates):**
- `pharmacist_shortage_triage(pharmacyEmail, pincode)`:
  1. Reads `get_regional_surge_alerts` + `get_chat_epidemiology_summary` + `analyze_pharmacy_deficit`.
  2. Ranks medicines by urgency (`CRITICAL` out-of-stock first) and estimates recommended order quantities.
  3. Opens or pre-fills the UI restock modal (or awaits pharmacist confirmation before calling `update_pharmacy_inventory`).
- `doctor_pre_consult_brief(patientPhone)`:
  1. Calls `get_patient_ehr` and summarizes critical allergies, recent vitals trends, and active medications before the Jitsi call starts.
- `patient_intake_to_booking(message, pincode, patientPhone)`:
  1. Calls `triage_patient_symptoms`.
  2. If `isEmergency === true`, immediately surfaces `108 / 112` guidance and halts booking.
  3. Otherwise calls `list_available_doctors` and offers to book via `create_consultation_room` upon patient confirmation.

---

## 6. Recommended Rollout Sequence

| Phase | Deliverable | Verification Target |
| :--- | :--- | :--- |
| **Phase 1: Backend MCP Server** | Create `services/mcp-server/` wrapping existing Express routes + JWT passthrough + `AuditLog` tagging (`agentDelegated: true`). | Unit tests verifying RBAC rejection (`403` when patient calls `update_pharmacy_inventory`) and `isSigned: false` enforcement on drafts. |
| **Phase 2: UI Annotation + WebMCP** | Add `data-agent-id` / `data-agent-risk` attributes across all 6 Next.js portals + `AgentAnnotatorOverlay` + Copilot confirmation drawer. | Playwright test verifying Set-of-Mark manifest completeness and confirming `clinical-sign` actions cannot fire without manual click. |
| **Phase 3: Learning Shortage Model** | Add `InventoryMovement` & `SurveillanceBaseline` models, per-pincode EWMA/Poisson anomaly scoring in `surgeDetector.js`, and `ConsultationSummary` Rx signal fusion in `services/ai-service`. | Backtest on synthetic + seeded multi-pincode time-series verifying lower false positives in high-volume pincodes and proactive days-to-stockout warnings. |
