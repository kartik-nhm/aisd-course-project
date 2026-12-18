const { s } = require('./schema');
const { callBackend } = require('./httpClient');
const {
  wrapUntrustedData,
  maskPhone,
  pseudonymizePatientRef,
  redactPiiText,
  generateIdempotencyKey,
} = require('./security');
const {
  handleVacpCapabilities,
  handleVacpState,
  handleVacpExecute,
  handleVacpSchema,
  handleVacpInspectData,
} = require('./vacpBridge');

const MAX_TOOL_IDEMPOTENCY_ENTRIES = 500;
const toolIdempotencyCache = new Map();

function rememberIdempotentResult(cacheKey, value) {
  if (toolIdempotencyCache.size >= MAX_TOOL_IDEMPOTENCY_ENTRIES) {
    const oldest = toolIdempotencyCache.keys().next().value;
    toolIdempotencyCache.delete(oldest);
  }
  toolIdempotencyCache.set(cacheKey, value);
}

function formatToolResult(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    isError,
  };
}

function buildWriteIdempotencyKey(args, toolName) {
  const provided = String(args?.idempotencyKey || '').trim();
  return provided || generateIdempotencyKey(`mcp-${toolName}`);
}

const RxItemSchema = s.object({
  medicineName: s.string({ min: 1, max: 200, trim: true }).optional(),
  medicine: s.string({ min: 1, max: 200, trim: true }).optional(),
  dosage: s.string({ max: 100, trim: true }).optional(),
  frequency: s.string({ max: 100, trim: true }).optional(),
  duration: s.string({ max: 100, trim: true }).optional(),
  notes: s.string({ max: 300, trim: true }).optional(),
});

const TOOL_DEFINITIONS = [
  // ── Group 1: Patient Triage, Video & EHR ────────────────────────────────────
  {
    name: 'triage_patient_symptoms',
    title: 'Triage Patient Symptoms',
    description: 'Run multilingual symptom triage with deterministic clinical protocol cards and emergency (108/112) safety gating.',
    category: 'patient',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'admin', 'pharmacist', 'anon'],
    requiresIdempotency: false,
    inputSchema: s.object({
      message: s.string({ min: 1, max: 2000, trim: true }).describe('Patient symptom query in English, Hindi, or Kannada'),
      pincode: s.string({ regex: /^\d{6}$/, trim: true }).optional().describe('6-digit regional pincode'),
      sessionId: s.string({ max: 128, trim: true }).optional(),
      language: s.string({ max: 40, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'POST',
        path: '/api/chat/message',
        body: {
          message: args.message,
          pincode: args.pincode,
          sessionId: args.sessionId,
          language: args.language,
        },
        token: ctx.token,
        toolName: 'triage_patient_symptoms',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        timeoutMs: 35000, // chat runs an LLM call that can take 7-25s
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      const d = res.data || {};
      return {
        ok: true,
        status: res.status,
        result: {
          intent: d.intent,
          isEmergency: Boolean(d.isEmergency),
          emergencyNumbers: d.emergencyNumbers || null,
          redFlagsPresent: Boolean(d.redFlagsPresent),
          condition: d.condition,
          conditionTitle: d.condition_title,
          pincode: d.pincode,
          detectedLanguage: d.detected_language,
          answer: d.answer,
          sections: d.sections,
          otcMedicines: d.otcMedicines || [],
          followUps: d.followUps || [],
          surgeAlertCreated: Boolean(d.surgeAlertCreated),
          untrustedUserQuery: wrapUntrustedData(redactPiiText(args.message), 'patient_chat_query'),
        },
      };
    },
  },
  {
    name: 'find_nearby_pharmacies',
    title: 'Find Nearby Pharmacies',
    description: 'List pharmacies closest to a 6-digit pincode or to lat/lng coordinates the user shared (closest first), optionally with stock status for named medicines.',
    category: 'patient',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'admin', 'pharmacist', 'anon'],
    requiresIdempotency: false,
    inputSchema: s.object({
      pincode: s.string({ min: 6, max: 6, trim: true }).optional(),
      lat: s.number({ min: -90, max: 90 }).optional(),
      lng: s.number({ min: -180, max: 180 }).optional(),
      medicines: s.string({ max: 200, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const hasCoords = typeof args.lat === 'number' && typeof args.lng === 'number';
      const hasPin = /^\d{6}$/.test(String(args.pincode || ''));
      if (!hasPin && !hasCoords) {
        return { ok: false, status: 400, error: 'Give a 6-digit pincode or a shared location (lat and lng).' };
      }
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: '/api/pharmacy/nearby',
        query: hasCoords
          ? { lat: args.lat, lng: args.lng, medicines: args.medicines || undefined }
          : { pincode: args.pincode, medicines: args.medicines || undefined },
        token: ctx.token,
        toolName: 'find_nearby_pharmacies',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });
      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      return { ok: true, status: res.status, result: res.data };
    },
  },
  {
    name: 'list_available_doctors',
    title: 'List Available Doctors',
    description: 'List registered doctors and whether each is available for a video consultation right now.',
    category: 'patient',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'admin', 'pharmacist', 'anon'],
    requiresIdempotency: false,
    inputSchema: s.object({
      specialty: s.string({ max: 120, trim: true }).optional(),
      availableOnly: s.boolean().optional(),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: '/api/consultation/doctors',
        token: ctx.token,
        toolName: 'list_available_doctors',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });
      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      let doctors = Array.isArray(res.data?.doctors) ? res.data.doctors : [];
      if (args.specialty) {
        const needle = args.specialty.toLowerCase();
        doctors = doctors.filter((doc) => String(doc.specialty || '').toLowerCase().includes(needle));
      }
      if (args.availableOnly) {
        doctors = doctors.filter((doc) => Boolean(doc.isAvailable));
      }

      return {
        ok: true,
        status: res.status,
        result: {
          count: doctors.length,
          doctors: doctors.map((doc) => ({
            name: doc.name,
            email: doc.email,
            specialty: doc.specialty || 'General Medicine',
            clinicName: doc.clinicName || 'Smart Telehealth Virtual Clinic',
            isAvailable: Boolean(doc.isAvailable),
          })),
        },
      };
    },
  },
  {
    name: 'create_consultation_room',
    title: 'Create Consultation Room',
    description: 'Create a WebRTC Jitsi consultation room and send a STOMP call invite to the doctor. Write operation requiring idempotencyKey.',
    category: 'patient',
    risk: 'write',
    allowedRoles: ['patient', 'doctor', 'admin'],
    requiresIdempotency: true,
    inputSchema: s.object({
      doctorEmail: s.string({ min: 3, max: 160, trim: true }),
      patientPhone: s.string({ min: 6, max: 20, trim: true }),
      patientName: s.string({ max: 120, trim: true }).optional(),
      complaint: s.string({ max: 1000, trim: true }).optional(),
      allergies: s.string({ max: 500, trim: true }).optional(),
      idempotencyKey: s.string({ min: 4, max: 128, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const idempotencyKey = buildWriteIdempotencyKey(args, 'create_consultation_room');
      const cacheKey = `create_consultation_room:${ctx.auth?.subject || 'anon'}:${idempotencyKey}`;
      if (toolIdempotencyCache.has(cacheKey)) {
        const cached = toolIdempotencyCache.get(cacheKey);
        return {
          ok: true,
          status: 200,
          result: { ...cached, idempotentReplay: true },
        };
      }

      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'POST',
        path: '/api/consultation/room/create',
        body: {
          doctorEmail: args.doctorEmail,
          patientPhone: args.patientPhone,
          patientName: args.patientName,
          allergies: args.allergies,
          scenario: args.complaint,
          idempotencyKey,
        },
        token: ctx.token,
        toolName: 'create_consultation_room',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        idempotencyKey,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      const payload = {
        idempotencyKey,
        room: res.data?.room,
        ...(args.complaint
          ? { untrustedComplaint: wrapUntrustedData(redactPiiText(args.complaint), 'patient_complaint') }
          : {}),
      };
      rememberIdempotentResult(cacheKey, payload);
      return { ok: true, status: res.status, result: payload };
    },
  },
  {
    name: 'get_patient_ehr',
    title: 'Get Patient EHR',
    description: 'Retrieve longitudinal EHR records, allergies, consultations, and documents with prompt-injection XML delimiters and PII-minimized summary.',
    category: 'patient',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      patientPhone: s.string({ min: 6, max: 20, trim: true }),
      includePiiMinimizedSummary: s.boolean().default(true),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: `/api/consultation/records/${encodeURIComponent(args.patientPhone)}`,
        token: ctx.token,
        toolName: 'get_patient_ehr',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      const data = res.data || {};
      const patient = data.patient || {};
      const history = Array.isArray(data.history) ? data.history : [];
      const documents = Array.isArray(data.documents) ? data.documents : [];

      const safeHistory = history.slice(0, 10).map((item) => ({
        consultationId: item._id || item.id,
        meetingUuid: item.meetingUuid,
        datetime: item.datetime,
        isSigned: Boolean(item.isSigned),
        allergyCheckStatus: item.allergyCheckStatus,
        triage: item.triage,
        doctorName: item.doctorName,
        doctorSpecialty: item.doctorSpecialty,
        diagnosis: item.summary_data?.diagnosis
          ? wrapUntrustedData(redactPiiText(item.summary_data.diagnosis), 'ehr_diagnosis')
          : null,
        symptoms: Array.isArray(item.summary_data?.symptoms)
          ? item.summary_data.symptoms.map((sym) => wrapUntrustedData(redactPiiText(sym), 'ehr_symptom'))
          : [],
        vitals: item.summary_data?.vitals || null,
        prescription: item.summary_data?.prescription || [],
        untrustedTranscript: item.context
          ? wrapUntrustedData(redactPiiText(item.context), 'ehr_transcript')
          : null,
      }));

      const safeDocuments = documents.map((doc) => ({
        uuid: doc.uuid,
        fileType: doc.fileType,
        fileSize: doc.fileSize,
        uploadedAt: doc.uploadedAt,
        untrustedFileName: wrapUntrustedData(redactPiiText(doc.fileName || ''), 'ehr_document_name'),
      }));

      const piiMinimizedSummary = args.includePiiMinimizedSummary !== false
        ? {
            patientRef: pseudonymizePatientRef(args.patientPhone),
            maskedPhone: maskPhone(args.patientPhone),
            age: patient.age || 'N/A',
            gender: patient.gender || 'N/A',
            bloodType: patient.bloodType || 'N/A',
            pincode: patient.pincode || 'N/A',
            untrustedAllergies: wrapUntrustedData(redactPiiText(patient.allergies || 'None recorded'), 'patient_allergies'),
            visitsCount: Number(data.visitsCount || history.length),
            documentsCount: documents.length,
          }
        : undefined;

      return {
        ok: true,
        status: res.status,
        result: {
          ...(piiMinimizedSummary ? { piiMinimizedSummary } : {}),
          visitsCount: Number(data.visitsCount || history.length),
          history: safeHistory,
          documents: safeDocuments,
        },
      };
    },
  },

  // ── Group 2: Clinical Scribe & Prescription Safety (Doctor Copilot) ─────────
  {
    name: 'extract_clinical_scribe',
    title: 'Extract Clinical Scribe',
    description: 'Extract symptoms, vitals, diagnosis, prescription items, and 4-tier triage severity from a consultation transcript.',
    category: 'doctor',
    risk: 'read',
    allowedRoles: ['doctor', 'patient', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      transcript: s.string({ min: 1, max: 20000, trim: true }),
      patientPhone: s.string({ max: 20, trim: true }).optional(),
      patientAllergies: s.string({ max: 500, trim: true }).optional(),
      vitals: s.record(s.any()).optional(),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'POST',
        path: '/api/consultation/scribe/simulate',
        body: {
          transcript: args.transcript,
          patientPhone: args.patientPhone,
          patientAllergies: args.patientAllergies,
          vitals: args.vitals,
        },
        token: ctx.token,
        toolName: 'extract_clinical_scribe',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        timeoutMs: 120000, // the scribe may try several models, each up to a minute
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      const d = res.data || {};
      const clinicalData = d.clinicalData ? { ...d.clinicalData } : {};
      if (clinicalData.diagnosis) {
        clinicalData.diagnosis = wrapUntrustedData(redactPiiText(clinicalData.diagnosis), 'scribe_diagnosis');
      }
      if (Array.isArray(clinicalData.symptoms)) {
        clinicalData.symptoms = clinicalData.symptoms.map((sym) =>
          wrapUntrustedData(redactPiiText(sym), 'scribe_symptom')
        );
      }

      return {
        ok: true,
        status: res.status,
        result: {
          clinicalData,
          triage: d.triage,
          allergyAnalysis: d.allergyAnalysis,
          excludedDrugs: d.excludedDrugs || [],
          untrustedTranscript: wrapUntrustedData(redactPiiText(d.transcript || args.transcript), 'consultation_transcript'),
        },
      };
    },
  },
  {
    name: 'validate_prescription_safety',
    title: 'Validate Prescription Safety',
    description: 'Run canonical backend Schedule X, dosage/duration regex, Paracetamol >4000mg/day hepatotoxicity, and drug-allergy cross-reactivity checks.',
    category: 'doctor',
    risk: 'read',
    allowedRoles: ['doctor', 'patient', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      patientPhone: s.string({ max: 20, trim: true }).optional(),
      patientAllergies: s.string({ max: 500, trim: true }).optional(),
      allergyOverride: s.boolean().optional(),
      prescription: s.array(RxItemSchema, { min: 1, max: 30 }),
    }),
    async handler(args, ctx) {
      const normalizedItems = args.prescription.map((item) => ({
        medicine: item.medicine || item.medicineName || '',
        dosage: item.dosage || '',
        frequency: item.frequency || '',
        duration: item.duration || '',
        ...(item.notes ? { notes: item.notes } : {}),
      }));

      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'POST',
        path: '/api/consultation/validate-prescription',
        body: {
          patientPhone: args.patientPhone,
          patientAllergies: args.patientAllergies,
          allergyOverride: Boolean(args.allergyOverride),
          items: normalizedItems,
        },
        token: ctx.token,
        toolName: 'validate_prescription_safety',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      return { ok: true, status: res.status, result: res.data };
    },
  },
  {
    name: 'save_unsigned_consultation_draft',
    title: 'Save Unsigned Consultation Draft',
    description: 'Persist an unsigned consultation draft via /api/consultation/save-draft. Always forces isSigned: false; never signs prescriptions.',
    category: 'doctor',
    risk: 'write',
    allowedRoles: ['doctor', 'patient', 'admin'],
    requiresIdempotency: true,
    inputSchema: s.object({
      patientPhone: s.string({ min: 6, max: 20, trim: true }),
      doctorEmail: s.string({ max: 160, trim: true }).optional(),
      meetingUuid: s.string({ max: 128, trim: true }).optional(),
      consultationId: s.string({ max: 128, trim: true }).optional(),
      clinicalData: s.record(s.any()),
      triage: s.record(s.any()).optional(),
      transcript: s.string({ max: 20000 }).optional(),
      pincode: s.string({ max: 16, trim: true }).optional(),
      patientAllergies: s.string({ max: 500, trim: true }).optional(),
      idempotencyKey: s.string({ min: 4, max: 128, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const idempotencyKey = buildWriteIdempotencyKey(args, 'save_unsigned_consultation_draft');
      const cacheKey = `save_unsigned_consultation_draft:${ctx.auth?.subject || 'anon'}:${idempotencyKey}`;
      if (toolIdempotencyCache.has(cacheKey)) {
        const cached = toolIdempotencyCache.get(cacheKey);
        return { ok: true, status: 200, result: { ...cached, idempotentReplay: true } };
      }

      // Hard safety invariant: NEVER call /save-note or /:id/sign, and force isSigned: false
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'POST',
        path: '/api/consultation/save-draft',
        body: {
          patientPhone: args.patientPhone,
          doctorEmail: args.doctorEmail,
          meetingUuid: args.meetingUuid,
          consultationId: args.consultationId,
          clinicalData: args.clinicalData,
          triage: args.triage,
          transcript: args.transcript,
          pincode: args.pincode,
          patientAllergies: args.patientAllergies,
          isSigned: false,
          idempotencyKey,
        },
        token: ctx.token,
        toolName: 'save_unsigned_consultation_draft',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        idempotencyKey,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      const payload = {
        idempotencyKey,
        consultationId: res.data?.consultationId,
        isSigned: false,
        allergyAnalysis: res.data?.allergyAnalysis,
        excludedDrugs: res.data?.excludedDrugs || [],
        consultation: res.data?.consultation,
      };
      rememberIdempotentResult(cacheKey, payload);
      return { ok: true, status: res.status, result: payload };
    },
  },

  // ── Group 3: Pharmacy Surveillance, Inventory & Shortage ────────────────────
  {
    name: 'get_regional_surge_alerts',
    title: 'Get Regional Surge Alerts',
    description: 'Query regional communicable disease surge alerts filtered by pincode and status.',
    category: 'pharmacy',
    risk: 'read',
    allowedRoles: ['pharmacist', 'admin', 'doctor'],
    requiresIdempotency: false,
    inputSchema: s.object({
      pincode: s.string({ max: 16, trim: true }).optional(),
      status: s.enum(['ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'ALL']).optional(),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: '/api/pharmacy/alerts',
        query: {
          pincode: args.pincode,
          status: args.status,
        },
        token: ctx.token,
        toolName: 'get_regional_surge_alerts',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      const alerts = Array.isArray(res.data?.alerts) ? res.data.alerts : [];
      return {
        ok: true,
        status: res.status,
        result: {
          count: alerts.length,
          alerts,
        },
      };
    },
  },
  {
    name: 'get_chat_epidemiology_summary',
    title: 'Get Chat Epidemiology Summary',
    description: 'Return anonymized symptom query counts grouped by (pincode, detectedCondition, detectedLanguage) with zero raw PII.',
    category: 'pharmacy',
    risk: 'read',
    allowedRoles: ['pharmacist', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      pincode: s.string({ max: 16, trim: true }).optional(),
      windowHours: s.number({ min: 1, max: 720, int: true }).optional(),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: '/api/chat/history',
        token: ctx.token,
        toolName: 'get_chat_epidemiology_summary',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };

      let aggregates = Array.isArray(res.data?.aggregates) ? res.data.aggregates : [];
      if (args.pincode) {
        aggregates = aggregates.filter((row) => String(row.pincode || '').trim() === args.pincode);
      }
      if (args.windowHours) {
        const cutoff = Date.now() - args.windowHours * 60 * 60 * 1000;
        aggregates = aggregates.filter((row) => !row.lastSeenAt || new Date(row.lastSeenAt).getTime() >= cutoff);
      }

      const totalQueries = aggregates.reduce((acc, row) => acc + Number(row.count || 0), 0);
      return {
        ok: true,
        status: res.status,
        result: {
          count: aggregates.length,
          totalQueries,
          aggregates,
        },
      };
    },
  },
  {
    name: 'evaluate_regional_surges',
    title: 'Evaluate Regional Surges',
    description: 'Run communicable disease surge detection across non-synthetic chat telemetry and dispatch 6h-deduplicated pharmacy alerts.',
    category: 'pharmacy',
    risk: 'read',
    allowedRoles: ['pharmacist', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      threshold: s.number({ min: 1, max: 500, int: true }).optional(),
      windowHours: s.number({ min: 1, max: 720, int: true }).optional(),
    }),
    async handler(args, ctx) {
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'POST',
        path: '/api/pharmacy/evaluate-surges',
        body: {
          threshold: args.threshold,
          windowHours: args.windowHours,
        },
        token: ctx.token,
        toolName: 'evaluate_regional_surges',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      return { ok: true, status: res.status, result: res.data };
    },
  },
  {
    name: 'analyze_pharmacy_deficit',
    title: 'Analyze Pharmacy Deficit',
    description: 'Compare pharmacy store inventory (excluding expired batches) against active regional surge alerts and return CRITICAL/MODERATE deficits.',
    category: 'pharmacy',
    risk: 'read',
    allowedRoles: ['pharmacist', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      pharmacyEmail: s.string({ max: 160, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const email = args.pharmacyEmail || ctx.auth?.email;
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: '/api/pharmacy/inventory/deficit-check',
        query: email ? { email } : undefined,
        token: ctx.token,
        toolName: 'analyze_pharmacy_deficit',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      return { ok: true, status: res.status, result: res.data };
    },
  },
  {
    name: 'update_pharmacy_inventory',
    title: 'Update Pharmacy Inventory',
    description: 'Add, patch (delta/quantity), or delete a medicine SKU in pharmacy inventory. Write operation requiring idempotencyKey.',
    category: 'pharmacy',
    risk: 'write',
    allowedRoles: ['pharmacist', 'admin'],
    requiresIdempotency: true,
    inputSchema: s.object({
      pharmacyEmail: s.string({ max: 160, trim: true }).optional(),
      medicineName: s.string({ min: 1, max: 200, trim: true }),
      delta: s.number({ min: -100000, max: 100000 }).optional(),
      quantity: s.number({ min: 0, max: 1000000 }).optional(),
      minimumRequired: s.number({ min: 0, max: 1000000 }).optional(),
      batchNumber: s.string({ max: 80, trim: true }).optional(),
      expiryDate: s.string({ max: 64, trim: true }).optional(),
      mode: s.enum(['patch', 'upsert', 'delete']).optional(),
      idempotencyKey: s.string({ min: 4, max: 128, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const idempotencyKey = buildWriteIdempotencyKey(args, 'update_pharmacy_inventory');
      const email = args.pharmacyEmail || ctx.auth?.email;
      const encodedMed = encodeURIComponent(args.medicineName);

      let method = 'POST';
      let path = '/api/pharmacy/inventory/items';
      let query = null;
      let body = {
        email,
        medicineName: args.medicineName,
        quantity: args.quantity ?? 0,
        minimumRequired: args.minimumRequired ?? 20,
        batchNumber: args.batchNumber || '',
        expiryDate: args.expiryDate || null,
        idempotencyKey,
      };

      if (args.mode === 'delete') {
        method = 'DELETE';
        path = `/api/pharmacy/inventory/items/${encodedMed}`;
        query = email ? { email } : null;
        body = { email, idempotencyKey };
      } else if (args.mode === 'patch' || args.delta !== undefined) {
        method = 'PATCH';
        path = `/api/pharmacy/inventory/items/${encodedMed}`;
        body = {
          email,
          ...(args.delta !== undefined ? { delta: args.delta } : {}),
          ...(args.quantity !== undefined ? { quantity: args.quantity } : {}),
          ...(args.minimumRequired !== undefined ? { minimumRequired: args.minimumRequired } : {}),
          ...(args.batchNumber !== undefined ? { batchNumber: args.batchNumber } : {}),
          ...(args.expiryDate !== undefined ? { expiryDate: args.expiryDate } : {}),
          idempotencyKey,
        };
      }

      let res = await callBackend({
        baseUrl: ctx.backendUrl,
        method,
        path,
        query,
        body,
        token: ctx.token,
        toolName: 'update_pharmacy_inventory',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        idempotencyKey,
      });

      // If patching with positive delta on a non-existent SKU, gracefully fall back to upsert when mode wasn't forced to patch
      if (!res.ok && res.status === 404 && method === 'PATCH' && args.mode !== 'patch' && Number(args.delta || 0) > 0) {
        res = await callBackend({
          baseUrl: ctx.backendUrl,
          method: 'POST',
          path: '/api/pharmacy/inventory/items',
          body: {
            email,
            medicineName: args.medicineName,
            quantity: Number(args.delta),
            minimumRequired: args.minimumRequired ?? 20,
            batchNumber: args.batchNumber || '',
            expiryDate: args.expiryDate || null,
            idempotencyKey,
          },
          token: ctx.token,
          toolName: 'update_pharmacy_inventory',
          delegatedBy: ctx.auth?.subject || 'anonymous',
          requestId: ctx.requestId,
          idempotencyKey,
        });
      }

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      return {
        ok: true,
        status: res.status,
        result: {
          idempotencyKey,
          ...res.data,
        },
      };
    },
  },
  {
    name: 'update_surge_alert_status',
    title: 'Update Surge Alert Status',
    description: 'Acknowledge or resolve a regional pharmacy surge alert with optional outcomeReason. Write operation requiring idempotencyKey.',
    category: 'pharmacy',
    risk: 'write',
    allowedRoles: ['pharmacist', 'admin'],
    requiresIdempotency: true,
    inputSchema: s.object({
      alertId: s.string({ min: 1, max: 128, trim: true }),
      status: s.enum(['ACKNOWLEDGED', 'RESOLVED']),
      outcomeReason: s.enum(['CONFIRMED_SHORTAGE', 'RESTOCKED', 'ALREADY_SUFFICIENT', 'FALSE_ALARM']).optional(),
      idempotencyKey: s.string({ min: 4, max: 128, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const idempotencyKey = buildWriteIdempotencyKey(args, 'update_surge_alert_status');
      const res = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'PATCH',
        path: `/api/pharmacy/alerts/${encodeURIComponent(args.alertId)}/status`,
        body: {
          status: args.status,
          ...(args.outcomeReason ? { outcomeReason: args.outcomeReason } : {}),
          idempotencyKey,
        },
        token: ctx.token,
        toolName: 'update_surge_alert_status',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        idempotencyKey,
      });

      if (!res.ok) return { ok: false, status: res.status, error: res.error, result: res.data };
      return {
        ok: true,
        status: res.status,
        result: {
          idempotencyKey,
          ...res.data,
        },
      };
    },
  },

  // ── Group 4: Static VACP Protocol Tools (5 Core Tools) ──────────────────────
  {
    name: 'vacp_capabilities',
    title: 'VACP Capabilities',
    description: 'Fetch current portal Capability Graph (nodes, edges) and enabled semantic Action Catalog.',
    category: 'vacp',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'pharmacist', 'admin', 'anon'],
    requiresIdempotency: false,
    inputSchema: s.object({
      sessionId: s.string({ max: 128, trim: true }).optional(),
      includeDisabled: s.boolean().optional(),
      route: s.string({ max: 160, trim: true }).optional(),
      role: s.string({ max: 40, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const data = await handleVacpCapabilities(args, ctx);
      return { ok: Boolean(data.ok), status: 200, result: data };
    },
  },
  {
    name: 'vacp_state',
    title: 'VACP State Snapshot',
    description: 'Read current semantic UI selections, filter parameters, and summary metrics (or incremental diff since sinceSnapshotId).',
    category: 'vacp',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'pharmacist', 'admin', 'anon'],
    requiresIdempotency: false,
    inputSchema: s.object({
      sessionId: s.string({ max: 128, trim: true }).optional(),
      refs: s.array(s.string({ max: 120 })).optional(),
      sinceSnapshotId: s.string({ max: 128, trim: true }).optional(),
      route: s.string({ max: 160, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const data = await handleVacpState(args, ctx);
      return { ok: Boolean(data.ok), status: 200, result: data };
    },
  },
  {
    name: 'vacp_execute',
    title: 'VACP Execute Interaction',
    description: 'Validate and execute a semantic VACP actionId with stale-snapshot detection, confirmation gating on writes, and hard clinical-sign blocking.',
    category: 'vacp',
    risk: 'write',
    allowedRoles: ['patient', 'doctor', 'pharmacist', 'admin', 'anon'],
    requiresIdempotency: true,
    inputSchema: s.object({
      sessionId: s.string({ max: 128, trim: true }).optional(),
      actionId: s.string({ min: 1, max: 160, trim: true }),
      expectedSnapshotId: s.string({ max: 128, trim: true }).optional(),
      params: s.record(s.any()).optional(),
      idempotencyKey: s.string({ min: 4, max: 128, trim: true }).optional(),
    }),
    async handler(args, ctx) {
      const data = await handleVacpExecute(args, ctx, executeDomainTool);
      const status = data.status === 'blocked_clinical_sign'
        ? 403
        : data.error?.code === 'FORBIDDEN_ROLE'
          ? 403
          : data.ok
            ? 200
            : 400;
      return { ok: Boolean(data.ok), status, result: data, error: data.error?.message };
    },
  },
  {
    name: 'vacp_schema',
    title: 'VACP Dataset Schema',
    description: 'Inspect available telehealth dataset schemas, filterable/groupable fields, allowed aggregations, and PII policies.',
    category: 'vacp',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'pharmacist', 'admin', 'anon'],
    requiresIdempotency: false,
    inputSchema: s.object({
      dataHandleId: s.string({ min: 1, max: 120, trim: true }),
    }),
    async handler(args, ctx) {
      const data = await handleVacpSchema(args, ctx);
      return { ok: Boolean(data.ok), status: data.ok ? 200 : 404, result: data, error: data.error };
    },
  },
  {
    name: 'vacp_inspect_data',
    title: 'VACP Inspect Data',
    description: 'Run bounded, RBAC-scoped structured queries and aggregations on a telehealth dataset handle (limit <= 50).',
    category: 'vacp',
    risk: 'read',
    allowedRoles: ['patient', 'doctor', 'pharmacist', 'admin'],
    requiresIdempotency: false,
    inputSchema: s.object({
      dataHandleId: s.string({ min: 1, max: 120, trim: true }),
      filters: s.record(s.any()).optional(),
      groupBy: s.array(s.string({ max: 80 })).optional(),
      aggregations: s.array(s.record(s.any())).optional(),
      sort: s.any().optional(),
      limit: s.number({ min: 1, max: 50, int: true }).optional(),
    }),
    async handler(args, ctx) {
      const data = await handleVacpInspectData(args, ctx);
      return { ok: Boolean(data.ok), status: data.status || (data.ok ? 200 : 400), result: data, error: data.error };
    },
  },
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));

/**
 * Lists tools. With a signed-in role, only the tools that role may call are returned;
 * without one the full catalog is returned (calls are still checked per role).
 */
function listTools(role = '') {
  const r = String(role || '').toLowerCase().trim();
  const visible = r ? TOOL_DEFINITIONS.filter((t) => (t.allowedRoles || []).includes(r)) : TOOL_DEFINITIONS;
  return visible.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema.toJsonSchema(),
    annotations: {
      title: t.title,
      category: t.category,
      readOnlyHint: t.risk === 'read',
      idempotentHint: t.risk === 'read' || Boolean(t.requiresIdempotency),
      allowedRoles: t.allowedRoles,
    },
  }));
}

async function executeDomainTool(toolName, rawArgs = {}, ctx = {}) {
  const tool = TOOL_MAP.get(toolName);
  if (!tool) {
    return {
      ok: false,
      status: 404,
      code: 'TOOL_NOT_FOUND',
      error: `Unknown MCP tool "${toolName}"`,
    };
  }

  // Reject malformed or unknown inputs via strict schema
  const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      code: parsed.error.code,
      error: parsed.error.message,
      issues: parsed.error.issues,
    };
  }

  // Enforce RBAC pre-check if tool requires authentication
  const allowsAnon = tool.allowedRoles.includes('anon');
  if (!allowsAnon && !ctx.auth) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: `Authentication required to invoke "${toolName}"`,
    };
  }
  if (ctx.auth && !allowsAnon && !tool.allowedRoles.includes(ctx.auth.role)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: `Role "${ctx.auth.role}" is not permitted to invoke "${toolName}"`,
    };
  }

  return tool.handler(parsed.data, ctx);
}

module.exports = {
  TOOL_DEFINITIONS,
  TOOL_MAP,
  listTools,
  executeDomainTool,
  formatToolResult,
};
