const { callBackend } = require('./httpClient');
const { wrapUntrustedData, pseudonymizePatientRef, maskPhone, redactPiiText } = require('./security');
const { CLINICAL_KNOWLEDGE_BASE } = require('../../../modules/multilingual-chatbot/vectorRAGEngine');

const RESOURCE_TEMPLATES = [
  {
    uriTemplate: 'telehealth://patient/{phone}/summary',
    name: 'Patient EHR Summary',
    description: 'PII-minimized patient summary with allergies and last 5 consultations (untrusted text delimited).',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'telehealth://pharmacy/{email}/inventory',
    name: 'Pharmacy Store Inventory',
    description: 'Current shelf SKUs, quantities, batches, and expiry dates for a pharmacy store.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'telehealth://surveillance/{pincode}/active-alerts',
    name: 'Regional Active Surveillance Alerts',
    description: 'Active communicable disease surge alerts and recommended restock medicines for a pincode.',
    mimeType: 'application/json',
  },
];

const STATIC_RESOURCES = [
  {
    uri: 'telehealth://clinical/protocols',
    name: 'Clinical Triage Protocols',
    description: 'Read-only protocol IDs, categories, surveillance eligibility, OTC rules, and red-flag criteria from CLINICAL_KNOWLEDGE_BASE.',
    mimeType: 'application/json',
  },
];

function listResources() {
  return [...STATIC_RESOURCES];
}

function listResourceTemplates() {
  return [...RESOURCE_TEMPLATES];
}

async function readResource(uri, ctx = {}) {
  const targetUri = String(uri || '').trim();

  if (targetUri === 'telehealth://clinical/protocols') {
    const protocols = (CLINICAL_KNOWLEDGE_BASE || []).map((doc) => ({
      id: doc.id,
      condition: doc.condition,
      title: doc.title,
      category: doc.category,
      surveillanceEligible: doc.surveillanceEligible !== false,
      summary: doc.summary,
      otcMedicines: doc.otcMedicines || [],
      redFlags: doc.redFlags || [],
    }));
    return {
      ok: true,
      contents: [
        {
          uri: targetUri,
          mimeType: 'application/json',
          text: JSON.stringify({ count: protocols.length, protocols }, null, 2),
        },
      ],
    };
  }

  const patientMatch = targetUri.match(/^telehealth:\/\/patient\/([^/]+)\/summary$/);
  if (patientMatch) {
    if (!ctx.auth) {
      return { ok: false, status: 401, error: 'Authentication required to read patient EHR resource' };
    }
    const phone = decodeURIComponent(patientMatch[1]);
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: `/api/consultation/records/${encodeURIComponent(phone)}`,
      token: ctx.token,
      toolName: 'resource_patient_summary',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };

    const patient = res.data?.patient || {};
    const history = Array.isArray(res.data?.history) ? res.data.history.slice(0, 5) : [];
    const documents = Array.isArray(res.data?.documents) ? res.data.documents : [];
    const payload = {
      patientRef: pseudonymizePatientRef(phone),
      maskedPhone: maskPhone(phone),
      age: patient.age || 'N/A',
      bloodType: patient.bloodType || 'N/A',
      pincode: patient.pincode || 'N/A',
      untrustedAllergies: wrapUntrustedData(redactPiiText(patient.allergies || 'None recorded'), 'patient_allergies'),
      recentConsultations: history.map((c) => ({
        consultationId: c._id || c.id,
        datetime: c.datetime,
        isSigned: Boolean(c.isSigned),
        triage: c.triage,
        diagnosis: c.summary_data?.diagnosis
          ? wrapUntrustedData(redactPiiText(c.summary_data.diagnosis), 'ehr_diagnosis')
          : null,
        prescription: c.summary_data?.prescription || [],
        untrustedTranscript: c.context
          ? wrapUntrustedData(redactPiiText(c.context), 'ehr_transcript')
          : null,
      })),
      documents: documents.map((doc) => ({
        uuid: doc.uuid,
        fileType: doc.fileType,
        fileSize: doc.fileSize,
        uploadedAt: doc.uploadedAt,
        untrustedFileName: wrapUntrustedData(redactPiiText(doc.fileName || ''), 'ehr_document_name'),
      })),
    };

    return {
      ok: true,
      contents: [
        {
          uri: targetUri,
          mimeType: 'application/json',
          text: JSON.stringify(payload, null, 2),
        },
      ],
    };
  }

  const pharmacyMatch = targetUri.match(/^telehealth:\/\/pharmacy\/([^/]+)\/inventory$/);
  if (pharmacyMatch) {
    if (!ctx.auth) {
      return { ok: false, status: 401, error: 'Authentication required to read pharmacy inventory resource' };
    }
    const email = decodeURIComponent(pharmacyMatch[1]);
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: '/api/pharmacy/inventory',
      query: { email },
      token: ctx.token,
      toolName: 'resource_pharmacy_inventory',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };

    return {
      ok: true,
      contents: [
        {
          uri: targetUri,
          mimeType: 'application/json',
          text: JSON.stringify(res.data, null, 2),
        },
      ],
    };
  }

  const alertsMatch = targetUri.match(/^telehealth:\/\/surveillance\/([^/]+)\/active-alerts$/);
  if (alertsMatch) {
    if (!ctx.auth) {
      return { ok: false, status: 401, error: 'Authentication required to read surveillance alerts resource' };
    }
    const pincode = decodeURIComponent(alertsMatch[1]);
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: '/api/pharmacy/alerts',
      query: { pincode, status: 'ACTIVE' },
      token: ctx.token,
      toolName: 'resource_surveillance_alerts',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };

    return {
      ok: true,
      contents: [
        {
          uri: targetUri,
          mimeType: 'application/json',
          text: JSON.stringify(res.data, null, 2),
        },
      ],
    };
  }

  return { ok: false, status: 404, error: `Resource not found: ${targetUri}` };
}

module.exports = {
  listResources,
  listResourceTemplates,
  readResource,
};
