# Senior Dev Feedback: Architectural Inversion for Clinical Chatbot & Surveillance

## Core Insight: The Pipeline is Inverted

Right now, the architecture places a brittle, hardcoded JavaScript lexical matcher (`vectorRAGEngine.js`) at the front of the pipeline to solve one of the hardest problems in NLP—parsing noisy, transliterated Kanglish/Hinglish and disambiguating clinical trauma mechanisms—while relegating a 27-billion-parameter multilingual LLM (`Qwen3.8-27B` on AMD TokenLab) to the very end of the pipeline just to write a 2-sentence wrapper around an already-chosen card.

---

### 1. What Is Actually Happening Under the Hood (And Why It Breaks)

#### A. Calling TF-IDF "Vector RAG" Masks a Brittle Lexical Matcher

In `vectorRAGEngine.js`, the system isn't doing semantic vector retrieval; it is running a manual string-replacement dictionary (`"tali" -> "tale"`, `"nusatet" -> "novu"`, `"panining" -> "paining"`) followed by bag-of-words TF-IDF cosine similarity.

* **Why it fails on Vernacular Code-Mixing:** Romanized Kannada and Hindi have zero spelling standardization. A patient in Hubballi might type *"nang tali nusatet"*, while another types *"nange thale novu aagtide"*, *"tali bisi agide"*, or *"headache aagathaide"*. A hardcoded typo normalizer only passes the exact test strings written by the developer and will miss the vast majority of real-world transliterations.
* **Negation Blindness:** TF-IDF is bag-of-words. If a patient types, *"I did **not** fall down, my stomach is just paining after dinner,"* TF-IDF sees the tokens `fall` + `stomach`, triggers the `+15.0` disambiguation boost, and misclassifies indigestion as **Blunt Abdominal Trauma**.

#### B. Combinatorial Explosion of Disambiguation Rules

Hardcoding heuristic score modifiers (`if mechanism == trauma && anatomy == abdomen -> +15.0 trauma, -10.0 gastroenteritis`) works for a 3-scenario demo, but collapses in clinical triage. What happens when a patient has chest pain after eating spicy food vs. chest pain radiating to the left jaw? Or fever with a rash vs. fever with a stiff neck? Maintaining manual weight matrices in JavaScript quickly turns into unmaintainable spaghetti where fixing one condition breaks three others.

#### C. Single-Turn Diagnostic Jumping Instead of Real Triage

The brief calls this a "triage-layer clinical intake engine," but the lifecycle immediately jumps from a single raw message (`"pet mein tez dard"`) to rendering OTC medication cards in `page.jsx`. Real clinical triage requires knowing when a symptom is **under-specified** and asking 1–2 clarifying red-flag questions (e.g., duration, fever, pregnancy, trauma) before locking in a protocol.

#### D. Flawed Epidemiological Telemetry in Module 5 (Outbreak Surveillance)

Logging every matched condition to `ChatQueryLog` and firing a STOMP WebSocket alert when `count >= 5` in 24 hours has three structural bugs:

1. **Non-Communicable False Alarms:** If 5 queries in a pincode match `trauma_abdominal` or `migraine`, pharmacies receive an outbreak surge alert. Trauma isn't contagious.
2. **Session Amplification:** If a single anxious patient sends 5 messages in one session about their stomach ache, `ChatQueryLog` increments 5 times and triggers a fake regional outbreak.
3. **Downstream Pollution:** Because Layer 2 (`vectorRAGEngine.js`) misclassifies negations and unseen Kanglish spellings, the surveillance dashboard is fed noisy data.

---

### 2. The Better Approach: Invert the Pipeline

Keep the **best engineering decision**—never letting the LLM invent OTC medications, dosages, or red flags, and keeping those locked in a deterministic guideline store—**but swap Layer 1/2 with Layer 3**.

Let the LLM do the **Natural Language Understanding (NLU), vernacular translation, negation handling, and clinical classification** via a single **Structured JSON Output** call at the front of the pipeline, and let deterministic Node.js code hydrate the verified medical cards afterward.

```
[Patient Query] ("kal inda biddini ಹೊಟ್ಟೆ ನೋವು" / "nang tali nusatet" / English)
       │
       ▼
1. NEURAL NLU & TRIAGE PARSER (Qwen3.8-27B via AMD TokenLab — Structured JSON Mode)
   ├─ Native Vernacular Understanding (Kanglish / Hinglish / English + Typos)
   ├─ Extracts Canonical Entities: { anatomy, mechanism, negations, severity, duration }
   ├─ Maps to Constrained Protocol ID Enum (or flags "NEEDS_CLARIFICATION")
   └─ Generates 2-Sentence Compassionate Narrative in Patient's Exact Language/Script
       │
       ├── [If TokenLab 503 / Timeout] ──> FALLBACK: Local Multilingual Embedding / Semantic Matcher
       │                                   + Negation-Aware BM25
       ▼
2. DETERMINISTIC CLINICAL SAFETY GATE (Node.js Ground-Truth Engine)
   ├─ Hydrates Hard-Pinned Cards (homeCare, otcMedicines, redFlags) by `protocol_id`
   ├─ Hard Contraindication Guard: Strips OTC / Forces ER Card if `mechanism == trauma` 
   │  or `red_flag_detected == true`
   └─ Nullifies Cards if `intent == greeting` or `status == NEEDS_CLARIFICATION`
       │
       ▼
3. DEDUPLICATED SYNDROMIC SURVEILLANCE (Module 5)
   ├─ Filters ONLY `is_communicable: true` protocols (AFI/Dengue, AGE/Diarrhea, ILI)
   ├─ Deduplicates by `UNIQUE(patientId, protocol_id, 24h_window)`
   └─ Broadcasts STOMP Alert with Mapped Pharmacy SKU Restock List (e.g., ORS, Paracetamol)
```

---

### 3. Concrete Improvements by Layer

| Component | Current Implementation | Recommended Upgrade |
| --- | --- | --- |
| **Vernacular & Typo Handling** | Hardcoded regex dictionary in `vectorRAGEngine.js:520-535` (`tali -> tale`) | **Zero-Shot LLM Normalization:** Let `Qwen3.8-27B` parse Kanglish/Hinglish natively and output canonical English clinical tokens alongside the vernacular response. |
| **Protocol Matching** | Sparse TF-IDF + manual `+15.0 / -10.0` score boosts | **Constrained Schema Classification:** Pass the 15+ protocol IDs and their clinical inclusion/exclusion criteria in the cached system prompt; force the LLM to return a strict JSON schema. |
| **Local Fallback (When GPU 503s)** | Falls back to the same lexical TF-IDF engine | **Local Semantic Fallback:** Clean negation-aware scoring with fallback protocol hydration. |
| **Surveillance Trigger** | Raw count `>= 5` on all logged queries in 24h | **Syndromic + Deduplicated Aggregation:** Only track infectious syndromes (`is_infectious: true`), deduplicate per user per 24h, and map conditions to pharmacy inventory categories. |

---

### 4. Implementation Blueprint

#### Step 1: Structured JSON Call in API Route (`chat.routes.js`)
Pass protocol IDs and inclusion/exclusion rules in `TRIAGE_SYSTEM_PROMPT`. Force Qwen to return JSON with:
* `intent`: `"greeting"` | `"clinical_triage"` | `"clarification_needed"`
* `detected_language`: `"en"` | `"hi_latn"` | `"kn_latn"`
* `clinical_extraction`: `{ canonical_symptoms, anatomical_site, mechanism, negated_findings, red_flags_present }`
* `matched_protocol_id`: `"trauma_abdominal"` | `"stomach"` | `"headache"` | `"fever"` | `"dengue"` | `"cough"` | `"chest_pain"` | `"menstruation"` | `"muscle_pain"` | `"back_pain"` | `"skin"` | `"none"`
* `physician_narrative`: 2-sentence empathetic response in patient's language.

#### Step 2: Deterministic Safety Firewall (`vectorRAGEngine.js`)
Hydrate cards from the hardcoded protocol store using `matched_protocol_id`.
* If `intent === 'greeting'`, set `sections = null`.
* If `isHighRisk` (`mechanism === 'blunt_trauma'` or `red_flags_present`), strip OTC NSAIDs and enforce trauma safety warnings.

#### Step 3: Outbreak Surveillance Guard (`detectSurges.js` & `chat.routes.js`)
* Set `surveillanceEligible: true` only on infectious/communicable protocols (`fever`, `dengue`, `stomach`, `cough`). Non-communicable conditions (`trauma_abdominal`, `migraine`, `menstruation`, `muscle_pain`, `back_pain`) are never flagged as contagious outbreaks.
* Deduplicate by unique patient session in 24h window.
