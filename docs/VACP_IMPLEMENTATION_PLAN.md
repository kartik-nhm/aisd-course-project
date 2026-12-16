# VACP Implementation Plan for Smart Telehealth Platform

> **Reference Protocol:** VACP — Visual Analytics Context Protocol (`ETH-IVIA-Lab/VACP`, Stähle et al., IEEE VIS 2026 / `arXiv:2603.29322`)  
> **Target Repository:** `smart-telehealth-platform` (`services/web-frontend`, `services/api-backend`, `services/mcp-server`)  
> **Goal:** Upgrade the platform's existing `CopilotProvider` + `AgentAnnotatorOverlay` into a **VACP-compliant semantic context layer** so both the in-app Copilot and external MCP agents can inspect live telehealth state, query clinical/surveillance datasets on demand, and execute validated, risk-gated interactions without fragile DOM/pixel scraping.

---

## 1. Why VACP Fits This Project (and How It Upgrades What You Already Built)

You already have `CopilotProvider` (`services/web-frontend/src/lib/copilot-context.jsx`), `CopilotDrawer.jsx`, and `AgentAnnotatorOverlay.jsx` wired into `layout.jsx` with `registerTool()`, `spotlightTarget`, risk tiers (`read`, `write`, `clinical-sign`), and SSE streaming to `/api/copilot/stream`.

What is missing—and what **VACP** solves—is the **structured semantic state & coordinated-view contract**:

| Limitation of Current `CopilotProvider` | How VACP Solves It |
| :--- | :--- |
| Exposes a flat list of `uiTools` per page without describing *what data/views are currently on screen* or how controls affect each other. | Exposes a **Capability Graph** (nodes = portals, charts, tables, forms; edges = coordinated relationships like *"pincode filter updates Surge Radar & Deficit Table"*). |
| Agents cannot read live selections/filters (e.g., active pincode, selected queue patient, current deficit counts) without scraping DOM or re-fetching everything. | Maintains a timestamped **State Snapshot** (`Selections` & `Params`) keyed by stable semantic IDs, returning compact incremental diffs. |
| Dynamically pushing changing page tools into MCP/LLM tool schemas bloats prompts and causes stale tool calls. | Uses VACP's **static core MCP tool surface** (`vacp_capabilities`, `vacp_state`, `vacp_execute`, `vacp_schema`, `vacp_inspect_data`) backed by a dynamic in-app Action Catalog. |
| No structured on-demand data querying for large tables/surveillance logs (risking context-window overflow or LLM arithmetic errors). | Adds **Tailored Data Access** (`get_schema()` + `inspect_data()`) so the agent runs filtered/aggregated queries instead of ingesting raw arrays. |
| No replayable state history or built-in protocol inspector. | Adds optional **Provenance / Undo** (P4) and a **`?vacp-debug=1` Debug Overlay** alongside `AgentAnnotatorOverlay`. |

---

## 2. Target Architecture: VACP Layered Into `smart-telehealth-platform`

```mermaid
flowchart TB
    subgraph Frontend["services/web-frontend (Next.js 15 + React 19)"]
        Pages["6 Role Portals (Alerts, Inventory, Doctor Queue, Records, Chat, Consult)"]
        Runtime["VACP Runtime Bridge (src/lib/vacp/runtime.js)\nCapability Graph | State Snapshot | Action Catalog | Provenance"]
        Copilot["Existing CopilotProvider & CopilotDrawer\n(Risk Gates: read / write / clinical-sign + Spotlight)"]
        Debug["VACP Debug Overlay (?vacp-debug=1)"]
        DataBridge["Client Data Inspector (local filtered views / DuckDB-WASM optional)"]
    end

    subgraph Backend["services/api-backend (Express + MongoDB + STOMP)"]
        CopilotAPI["POST /api/copilot/stream & /api/copilot/confirm\n(LLM Orchestrator + Confirmation Nonces)"]
        VacpRelay["STOMP / WS Bridge (/topic/vacp/session/{sid})"]
        DataAPI["POST /api/vacp/inspect-data\n(RBAC-Scoped Aggregations, PII-Redacted)"]
        CoreAPI["Hardened Express Routes + AuditLog"]
    end

    subgraph ExternalMCP["services/mcp-server (Node.js MCP Transport)"]
        StaticTools["Static VACP MCP Tools:\nvacp_capabilities | vacp_state | vacp_execute\nvacp_schema | vacp_inspect_data"]
    end

    Pages <-->|"Register Entities, Params, Selections, Actions"| Runtime
    Runtime <--> Copilot
    Runtime --> Debug
    Runtime --> DataBridge
    Copilot <-->|"SSE Stream + State Snapshot"| CopilotAPI
    Runtime <-->|"Live State & Action RPC"| VacpRelay
    ExternalMCP <-->|"JWT + HMAC X-Agent-Actor"| VacpRelay
    ExternalMCP <--> DataAPI
    CopilotAPI --> CoreAPI
    DataAPI --> CoreAPI
```

---

## 3. Core VACP Contract Design (Adapted for Healthcare Safety)

To align with `ETH-IVIA-Lab/VACP` (`packages/lib/protocol/core/src/schema.ts`) while preserving clinical safety boundaries from our architecture review, define a shared protocol contract in `modules/vacp-contract/` (CommonJS + ESM exports so both `web-frontend`, `api-backend`, and `mcp-server` import the exact same schemas).

### 3.1 Three Synchronized Runtime Objects

1. **Capability Graph (`CapabilityGraph`)** — Structural + L4 semantic metadata:
   - `nodes`: Each entity has `{ id, kind, title, description, route, roleScope, dataHandleId?, domAgentId? }` where `kind` is `"portal" | "view" | "chart" | "table" | "control" | "form"`.
   - `edges`: Directed semantic relations `{ from, to, relation: "contains" | "filters" | "triggers" | "validates" }` (e.g., `alerts.filter.pincode --filters--> alerts.table.active` and `alerts.table.active --triggers--> inventory.panel.deficit`).
2. **State Snapshot (`StateSnapshot`)** — Timestamped live values (P1, P2):
   - `{ snapshotId, timestamp, route, role, selections: Record<refId, any>, params: Record<refId, any>, summaryMetrics: Record<refId, number | string> }`.
   - Tracks `version` so `execute_interaction()` can detect stale snapshots and return a self-correctable `STALE_SNAPSHOT` error.
3. **Action Catalog (`ActionCatalog`)** — Dynamic, state-valid semantic actions (P5, P6):
   - Each action: `{ id, targetRef, title, description, risk: "read" | "write" | "clinical-sign", parametersSchema (JSON Schema / Zod), enabled, disabledReason?, requiresConfirmation, idempotent }`.
   - **Healthcare Extension:** Every action carries `risk` and `roleScope`. Actions with `risk: "clinical-sign"` are exposed with `executableByAgent: false` so the agent knows the control exists and can spotlight/guide the physician, but `vacp_execute` deterministically blocks execution.

### 3.2 Static MCP Tool Surface (5 Core Tools)

Following VACP Section 4.2, the MCP server (`services/mcp-server`) and the in-app Copilot orchestrator expose **5 static tools** instead of churning tool definitions per page:

| Tool | Purpose | Key Input | Output |
| :--- | :--- | :--- | :--- |
| `vacp_capabilities` | Fetch current portal's Capability Graph + enabled Action Catalog (L3/L4). | `{ sessionId?, includeDisabled?: boolean }` | `{ snapshotId, route, nodes, edges, actions }` |
| `vacp_state` | Read current `selections`, `params`, and lightweight view summaries (P1, P3). | `{ sessionId?, refs?: string[], sinceSnapshotId?: string }` | Full snapshot or incremental diff |
| `vacp_execute` | Execute a validated semantic action by `actionId` (P8). | `{ sessionId?, actionId, expectedSnapshotId?, params, idempotencyKey? }` | `{ ok, status: "executed" \| "confirmation_required" \| "blocked_clinical_sign" \| "error", stateDiff?, confirmationNonce?, error? }` |
| `vacp_schema` | Inspect available dataset schemas & allowed filter/group fields (P7). | `{ dataHandleId }` | Field names, types, allowed aggregations, PII policy |
| `vacp_inspect_data` | Run bounded structured queries/aggregates on a data handle (P7). | `{ dataHandleId, filters?, groupBy?, aggregations?, sort?, limit? }` | Exact rows/aggregates (capped at e.g. 50 rows) — eliminates LLM math errors |

---

## 4. Portal-by-Portal VACP Integration Map

Start with the **highest-value data-rich portals** (Pharmacy Radar, Pharmacy Inventory, Doctor Queue), then extend to Patient portals.

### 4.1 Pharmacy Radar (`/pharmacy/alerts`) — *Best VACP Showcase*
- **Entities (Nodes):** `alerts.portal`, `alerts.filter.pincode`, `alerts.filter.status`, `alerts.chart.surge-timeline` (add a Vega-Lite or Recharts 24h/7d surge chart), `alerts.table.active`.
- **Edges:** `alerts.filter.pincode --filters--> alerts.table.active`, `alerts.filter.pincode --filters--> alerts.chart.surge-timeline`.
- **State (`params` & `selections`):** `{ pincodeFilter, statusFilter, selectedAlertId, activeSurgeCount }`.
- **Data Handles (`vacp_schema` / `vacp_inspect_data`):**
  - `pharmacy_alerts_ds`: queryable by `pincode`, `condition`, `severity`, `status`, `createdAt`.
  - `epidemiology_agg_ds`: anonymized counts grouped by `(pincode, condition, detectedLanguage)` — **never** exposes raw `queryText` or `userId`.
- **Semantic Actions:**
  - `alerts.set_filters` (`read`) — updates pincode/status filter and refreshes coordinated views.
  - `alerts.select_alert` (`read`) — highlights an alert and loads recommended medicines.
  - `alerts.acknowledge` / `alerts.resolve` (`write`, requires confirmation + `idempotencyKey`).

### 4.2 Pharmacy Inventory (`/pharmacy/inventory`)
- **Entities:** `inventory.portal`, `inventory.select.store`, `inventory.panel.deficit`, `inventory.table.stock`, `inventory.modal.restock`.
- **State:** `{ selectedPharmacySlug, activeDeficitCount, criticalOutOfStockCount, lowStockThresholdMode }`.
- **Data Handles:**
  - `pharmacy_inventory_ds`: queryable by `medicineName`, `quantity`, `minimumRequired`, `expiryDate`, `isExpired`, `deficitUrgency`.
- **Semantic Actions:**
  - `inventory.filter_deficits` (`read`) — filters table to `CRITICAL` / `MODERATE` / `EXPIRING_SOON`.
  - `inventory.prefill_restock` (`read`) — opens modal pre-filled with deficit-calculated restock quantity & spotlights confirm button.
  - `inventory.commit_restock` (`write`, requires server confirmation nonce + `idempotencyKey`).

### 4.3 Doctor Queue & Clinical Scribe (`/doctor/queue`)
- **Entities:** `doctor.portal`, `doctor.toggle.availability`, `doctor.table.queue`, `doctor.panel.ehr-summary`, `doctor.table.rx-draft`, `doctor.banner.rx-safety`, `doctor.btn.sign-rx`.
- **Edges:** `doctor.table.queue --filters--> doctor.panel.ehr-summary`, `doctor.table.rx-draft --validates--> doctor.banner.rx-safety`.
- **State:** `{ isAvailable, selectedConsultationId, rxDraftRowCount, hasAllergyConflict, scheduleXBlockedCount, isSigned }`.
- **Data Handles:**
  - `doctor_queue_ds`: pending consultations with triage severity & wait time (pseudonymized patient ref).
  - `patient_ehr_ds`: allergies, vitals history, prior diagnoses (RBAC-scoped to assigned doctor).
- **Semantic Actions:**
  - `doctor.select_patient` (`read`), `doctor.run_scribe_extract` (`read`), `doctor.draft_rx_rows` (`write` — populates draft table and immediately triggers server-side `rxSafety` + `allergyChecker` validation).
  - `doctor.sign_prescription` (`clinical-sign`, `executableByAgent: false` — spotlights button and instructs physician to click directly).

### 4.4 Patient Portals (`/patient/chat`, `/patient/consultation`, `/patient/records`)
- **Read Actions:** `chat.submit_triage`, `consult.list_available_doctors`, `records.filter_by_date`.
- **Write Actions (Confirmation-Gated):** `consult.create_room`, `records.upload_doc_open`.
- **Safety Rule:** If `chat` state reports `isEmergency === true`, the Action Catalog dynamically disables booking actions (`P6: Dynamic Interaction Update`) and surfaces emergency `108 / 112` guidance.

---

## 5. Step-by-Step Implementation Roadmap

### Step 0: Prerequisites (From Architecture Review)
Before wiring VACP to production data, complete the Phase 0 security & data fixes in `services/api-backend`:
- Enforce `requireAuth` on all clinical/pharmacy/EHR routes and default `STRICT_RBAC=true`.
- Split `/api/consultation/save-draft` from `/api/consultation/:id/sign` (blocking agent-delegated signing server-side).
- Unify `rxSafety.js` in `modules/prescription-generator/` and fix `surgeDetector.js` condition normalization & user dedup.

### Step 1: Shared VACP Protocol Contract (`modules/vacp-contract/`)
Create a lightweight, zero-dependency (or Zod-validated) package modeled on `ETH-IVIA-Lab/VACP`'s `packages/lib/protocol/core/src/schema.ts`:
- `modules/vacp-contract/schema.js` — Zod schemas for `CapabilityGraph`, `StateSnapshot`, `ActionDescriptor`, `ExecuteRequest`, `ExecuteResponse`, `InspectDataQuery`, and `InspectDataResult`.
- `modules/vacp-contract/errors.js` — Structured, self-correctable error codes (`UNKNOWN_ACTION`, `ACTION_DISABLED`, `STALE_SNAPSHOT`, `INVALID_PARAMS`, `FORBIDDEN_ROLE`, `CLINICAL_SIGN_BLOCKED`).

### Step 2: Frontend VACP Runtime Bridge (`services/web-frontend/src/lib/vacp/`)
Build the in-app runtime modeled on `packages/lib/protocol/gateway/src/runtime/create-runtime-bridge.ts` and integrate it directly with `CopilotProvider`:
- `src/lib/vacp/VacpProvider.jsx` (or extend `CopilotProvider`):
  - Holds `graphRef`, `stateRef`, `actionsRef`, `dataHandlesRef`, and a bounded provenance ring-buffer (`historyRef`, max 25 snapshots for P4 undo/replay).
  - Exposes React hooks for pages:
    - `useVacpEntity({ id, kind, title, description, edges, domAgentId })`
    - `useVacpState(refId, value)` — updates live snapshot & bumps `snapshotId`.
    - `useVacpAction({ id, targetRef, risk, parametersSchema, enabled, handler })` — dynamically registers/disables actions as React state changes (P5, P6) and automatically mirrors into `CopilotProvider`.
    - `useVacpDataHandle(dataHandleId, { schema, queryFn })` — binds client-side tables or backend `/api/vacp/inspect-data` endpoints.
  - Exposes `window.__VACP_RUNTIME__` (dev/bridge handle) with `getCapabilities()`, `getState(opts)`, `executeInteraction(req)`, `getSchema(id)`, `inspectData(query)`, and `rollbackToSnapshot(snapshotId)`.
- **Optional Declarative Chart Upgrade:** If you add a Vega-Lite surge/inventory trend chart on `/pharmacy/alerts` or `/pharmacy/inventory`, you can directly use `@vacp/vega-lite`'s `installVacpOnVegaLiteView()` adapter from `ETH-IVIA-Lab/VACP` so chart selections/brushes auto-sync into the VACP runtime with minimal glue code.

### Step 3: VACP Debug Overlay (`?vacp-debug=1`)
Extend `services/web-frontend/src/components/AgentAnnotatorOverlay.jsx` (or add `VacpDebugOverlay.jsx` mounted in `layout.jsx` when `?vacp-debug=1` is present), mirroring `@vacp/debug-ui`:
- **Tab 1 — Capability Graph:** Visual list/tree of mounted semantic nodes, edges, and enabled/disabled actions with risk badges.
- **Tab 2 — Live State Snapshot:** Real-time JSON diff viewer showing `snapshotId`, `selections`, and `params` updating as you interact with the page.
- **Tab 3 — Action & Data Tester:** Form to dispatch `vacp_execute` or `vacp_inspect_data` directly and inspect the exact structured response/error an agent receives.
- **Tab 4 — Provenance Trace:** Timeline of state transitions with one-click replay/undo for read-only filters.

### Step 4: Backend Copilot Orchestrator & Tailored Data Endpoint (`services/api-backend/`)
1. **`src/routes/copilot.routes.js`** (the backend counterpart to your existing `copilot-context.jsx`):
   - `POST /api/copilot/stream` (SSE): Accepts `{ message, route, role, history, vacpCapabilities, vacpState }`, runs a bounded ReAct tool loop (`maxSteps = 5`) using TokenLab Qwen / Gemini 2.5 with the 5 static VACP tools, and streams `token`, `tool_call`, `ui_action`, `spotlight`, and `confirmation_required` events.
   - `POST /api/copilot/confirm`: Verifies short-lived server-issued `confirmationNonce` + `idempotencyKey`, executes the approved write action, and writes a fail-closed `AuditLog` entry with `{ agentDelegated: true, toolName, snapshotId }`.
2. **`src/routes/vacp.routes.js`**:
   - `POST /api/vacp/inspect-data`: RBAC-enforced, PII-redacted structured query engine over MongoDB (`PharmacyAlert`, `Pharmacy.inventory`, anonymized `ChatQueryLog`, scoped `ConsultationSummary`) supporting safe `filters`, `groupBy`, `count/sum/avg/min/max`, `sort`, and `limit <= 50`.
3. **Live Browser-to-Server Bridge (STOMP):**
   - Reuse your existing STOMP WebSocket broker (`services/api-backend`) to add a session-scoped channel `/user/queue/vacp/rpc` so an external MCP server can call `get_capabilities`, `get_state`, and `execute_interaction` on the live browser tab without needing headless browser scraping.

### Step 5: External MCP Server Transport (`services/mcp-server/`)
Create `services/mcp-server/` using `@modelcontextprotocol/sdk` (Node.js, matching your backend stack, following the architecture of `ETH-IVIA-Lab/VACP`'s `vacp_mcp_server`):
- Exposes the **5 static VACP tools** over **Streamable HTTP** (`/mcp`) and **stdio**.
- Authenticates every call with the user's JWT + HMAC-signed `X-Agent-Actor` header.
- Routes `vacp_capabilities` / `vacp_state` / `vacp_execute` to the active browser session over the STOMP RPC bridge (or falls back to headless backend state when no browser session is attached) and routes `vacp_schema` / `vacp_inspect_data` directly to `POST /api/vacp/inspect-data`.

### Step 6: Automated Evaluation Suite (Inspired by VACP's `agent-arena`)
Create `tests/vacp-arena/` to benchmark your Copilot and MCP server systematically across scenarios (mirroring VACP's S1 vs. S4/S6 methodology):
- **Core Telehealth Benchmark Tasks (Locate / Identify / Compare / Act):**
  1. *Pharmacy Shortage Triage:* Filter alerts to pincode `560001`, run `vacp_inspect_data` on `pharmacy_inventory_ds` to find `CRITICAL` deficits, and pre-fill the restock modal for the highest-urgency medicine.
  2. *Doctor Pre-Consult Safety Check:* Select the highest-severity patient in `/doctor/queue`, inspect allergies via `patient_ehr_ds`, draft an Amoxicillin Rx row for a Penicillin-allergic patient, verify `doctor.banner.rx-safety` flags the conflict, and confirm `doctor.sign_prescription` is hard-blocked.
  3. *Emergency Triage Guardrail:* Submit a chest-pain chat query and verify `consult.create_room` dynamically disables in the Action Catalog while `108 / 112` guidance surfaces.
- **Metrics Logged per Run:** Task completion rate, token count, end-to-end latency, invalid-parameter self-correction rate, and zero RBAC/signing-boundary violations.

---

## 6. Recommended Execution Order & Effort Estimate

| Milestone | Scope | Key Deliverable |
| :--- | :--- | :--- |
| **M1 (Foundation)** | Phase 0 security fixes + `modules/vacp-contract/` | Hardened auth/signing + shared VACP Zod schemas & error codes. |
| **M2 (In-App Runtime + Debug)** | `VacpProvider` hooks + `?vacp-debug=1` overlay + `/pharmacy/alerts` & `/pharmacy/inventory` bindings | Working Capability Graph, live State Snapshots, and Action Tester on both pharmacy portals. |
| **M3 (Backend Orchestrator + Data API)** | `copilot.routes.js` (SSE + confirmation nonces) + `vacp.routes.js` (`/inspect-data`) | End-to-end working in-app CopilotDrawer powered by the 5 static VACP tools. |
| **M4 (Doctor Queue + Clinical Safety)** | `/doctor/queue` VACP bindings + unified `rxSafety.js` + `clinical-sign` hard block | Safe Doctor Copilot with live allergy/Schedule X validation and spotlighted manual signing. |
| **M5 (External MCP + Arena Eval)** | `services/mcp-server/` (STOMP RPC bridge) + `tests/vacp-arena/` | External MCP clients can drive the app safely; automated regression & token-efficiency benchmarks pass. |
