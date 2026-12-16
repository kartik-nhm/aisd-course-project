/**
 * VACP Tailored Data Access Routes (/api/vacp/*)
 * Implements Step 4.2 of VACP Implementation Plan:
 * - GET  /schema
 * - GET  /schema/:dataHandleId
 * - POST /schema
 * - POST /inspect-data
 *
 * Enforces strict authentication, RBAC scoping, PII minimization/redaction,
 * bounded result caps (limit <= 50), and immutable AuditLog recording.
 */

const express = require('express');
const Pharmacy = require('../models/Pharmacy');
const PharmacyAlert = require('../models/PharmacyAlert');
const ChatQueryLog = require('../models/ChatQueryLog');
const ConsultationSummary = require('../models/ConsultationSummary');
const Patient = require('../models/Patient');
const { attachAuth, requireAuth, recordAuditLog } = require('../middleware/auth');
const {
  VACP_ERROR_CODES,
  MAX_INSPECT_DATA_LIMIT,
  createVacpError,
  validateInspectDataQuery,
  validateInspectDataResult,
} = require('../../../../modules/vacp-contract');

const router = express.Router();
router.use(attachAuth);
router.use(requireAuth());

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const EXPIRING_SOON_DAYS = 30;

// ---------------------------------------------------------------------------
// PII Minimization & Domain Computation Helpers
// ---------------------------------------------------------------------------

function maskPhone(rawPhone) {
  const s = String(rawPhone || '').trim();
  if (!s) return 'unknown';
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
}

function computeInventoryMetrics(item, now = new Date()) {
  const quantity = Math.max(0, Number(item?.quantity ?? 0));
  const minimumRequired = Math.max(0, Number(item?.minimumRequired ?? 20));
  const expiryDate = item?.expiryDate ? new Date(item.expiryDate) : null;
  const hasValidExpiry = Boolean(expiryDate && !Number.isNaN(expiryDate.getTime()));
  const isExpired = hasValidExpiry ? expiryDate < now : false;
  const daysToExpiry = hasValidExpiry ? Math.ceil((expiryDate.getTime() - now.getTime()) / MS_PER_DAY) : null;
  const deficitAmount = Math.max(0, minimumRequired - quantity);

  let deficitUrgency = 'ADEQUATE';
  if (isExpired || quantity === 0 || (minimumRequired > 0 && quantity < minimumRequired * 0.5)) {
    deficitUrgency = 'CRITICAL';
  } else if (quantity < minimumRequired) {
    deficitUrgency = 'MODERATE';
  } else if (daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= EXPIRING_SOON_DAYS) {
    deficitUrgency = 'EXPIRING_SOON';
  }

  return {
    quantity,
    minimumRequired,
    expiryDate: hasValidExpiry ? expiryDate.toISOString() : null,
    isExpired,
    deficitAmount,
    deficitUrgency,
  };
}

// ---------------------------------------------------------------------------
// VACP Data Handle Registry (Schemas + RBAC Policies)
// ---------------------------------------------------------------------------

const VACP_DATA_HANDLES = Object.freeze({
  pharmacy_alerts_ds: {
    dataHandleId: 'pharmacy_alerts_ds',
    title: 'Regional Pharmacy Surge Alerts',
    description:
      'Active, acknowledged, and resolved regional medicine demand surge alerts (excludes synthetic simulation records unless includeSynthetic=true).',
    roles: ['pharmacist', 'admin', 'doctor'],
    alwaysAggregated: false,
    piiPolicy: 'Non-PII regional surveillance alerts only.',
    fields: {
      alertId: 'string',
      pincode: 'string',
      condition: 'string',
      queryCount: 'number',
      threshold: 'number',
      severity: 'string',
      recommendedMedicines: 'string[]',
      status: 'string',
      outcomeReason: 'string',
      resolvedAt: 'datetime|null',
      isSynthetic: 'boolean',
      dispatchedToCount: 'number',
      createdAt: 'datetime',
    },
    filterableFields: ['pincode', 'condition', 'severity', 'status', 'outcomeReason', 'includeSynthetic'],
    groupableFields: ['pincode', 'condition', 'severity', 'status'],
    numericFields: ['queryCount', 'threshold', 'dispatchedToCount'],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    async fetchRows({ filters, auth }) {
      const includeSynthetic = filters.includeSynthetic === true;
      const mongoFilter = includeSynthetic ? {} : { isSynthetic: { $ne: true } };
      if (typeof filters.pincode === 'string') mongoFilter.pincode = filters.pincode.trim();
      if (typeof filters.status === 'string') mongoFilter.status = filters.status.trim();

      const docs = await PharmacyAlert.find(mongoFilter).sort({ createdAt: -1 }).lean();
      return docs.map((d) => ({
        alertId: d.alertId || String(d._id || ''),
        pincode: d.pincode || '',
        condition: d.condition || '',
        queryCount: Number(d.queryCount ?? 0),
        threshold: Number(d.threshold ?? 5),
        severity: d.severity || 'ELEVATED_SURGE',
        recommendedMedicines: Array.isArray(d.recommendedMedicines) ? d.recommendedMedicines : [],
        status: d.status || 'ACTIVE',
        outcomeReason: d.outcomeReason || '',
        resolvedAt: d.resolvedAt ? new Date(d.resolvedAt).toISOString() : null,
        isSynthetic: Boolean(d.isSynthetic),
        dispatchedToCount: Number(d.dispatchedToCount ?? 0),
        createdAt: d.createdAt ? new Date(d.createdAt).toISOString() : null,
      }));
    },
  },

  epidemiology_agg_ds: {
    dataHandleId: 'epidemiology_agg_ds',
    title: 'Anonymized Regional Epidemiology Aggregates',
    description:
      'Strictly aggregated symptom surveillance counts grouped by pincode, detectedCondition, and detectedLanguage. Raw queryText and userId are never exposed.',
    roles: ['pharmacist', 'admin', 'doctor'],
    alwaysAggregated: true,
    defaultGroupBy: ['pincode', 'detectedCondition', 'detectedLanguage'],
    piiPolicy: 'STRICT_ANONYMIZED_AGGREGATE: queryText and userId are permanently redacted and cannot be queried or returned.',
    forbiddenFields: ['queryText', 'userId'],
    fields: {
      pincode: 'string',
      detectedCondition: 'string',
      detectedLanguage: 'string',
      isVernacular: 'boolean',
      queryCount: 'number',
      vernacularCount: 'number',
    },
    filterableFields: ['pincode', 'detectedCondition', 'detectedLanguage', 'isVernacular'],
    groupableFields: ['pincode', 'detectedCondition', 'detectedLanguage'],
    numericFields: ['queryCount', 'vernacularCount'],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    async fetchRows({ filters }) {
      const mongoFilter = { isSynthetic: { $ne: true } };
      if (typeof filters.pincode === 'string') mongoFilter.pincode = filters.pincode.trim();

      const docs = await ChatQueryLog.find(mongoFilter).lean();
      // Immediately project away queryText & userId so raw PII never enters downstream processing
      return docs.map((d) => ({
        pincode: d.pincode || '',
        detectedCondition: d.detectedCondition || 'general',
        detectedLanguage: d.detectedLanguage || 'English',
        isVernacular: Boolean(d.isVernacular),
        queryCount: 1,
        vernacularCount: d.isVernacular ? 1 : 0,
      }));
    },
  },

  pharmacy_inventory_ds: {
    dataHandleId: 'pharmacy_inventory_ds',
    title: 'Pharmacy Inventory & Deficit Status',
    description:
      'Inventory levels with computed expiry and deficit urgency flags. Pharmacists are strictly scoped to their own store email.',
    roles: ['pharmacist', 'admin'],
    alwaysAggregated: false,
    piiPolicy: 'Pharmacists are strictly scoped to req.auth.email; store phone numbers are omitted.',
    fields: {
      pharmacyName: 'string',
      pharmacyEmail: 'string',
      pincode: 'string',
      medicineName: 'string',
      quantity: 'number',
      minimumRequired: 'number',
      deficitAmount: 'number',
      batchNumber: 'string',
      expiryDate: 'datetime|null',
      isExpired: 'boolean',
      deficitUrgency: 'string',
    },
    filterableFields: ['medicineName', 'isExpired', 'deficitUrgency', 'pincode', 'batchNumber', 'pharmacyEmail'],
    groupableFields: ['deficitUrgency', 'isExpired', 'medicineName', 'pincode'],
    numericFields: ['quantity', 'minimumRequired', 'deficitAmount'],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    checkScope({ filters, auth }) {
      if (auth.role === 'pharmacist') {
        const ownEmail = String(auth.email || '').toLowerCase().trim();
        if (!ownEmail) {
          return createVacpError(
            VACP_ERROR_CODES.FORBIDDEN_ROLE,
            'Pharmacist token missing email claim required for store-scoped inventory access.'
          );
        }
        if (filters.pharmacyEmail !== undefined) {
          const requested =
            typeof filters.pharmacyEmail === 'string'
              ? filters.pharmacyEmail.toLowerCase().trim()
              : String(filters.pharmacyEmail?.eq || '').toLowerCase().trim();
          if (requested && requested !== ownEmail) {
            return createVacpError(
              VACP_ERROR_CODES.FORBIDDEN_ROLE,
              'Pharmacists cannot query another pharmacy store inventory.',
              { scopedEmail: ownEmail }
            );
          }
        }
      }
      return null;
    },
    async fetchRows({ auth }) {
      const query = {};
      if (auth.role === 'pharmacist') {
        query.email = String(auth.email || '').toLowerCase().trim();
      }
      const pharmacies = await Pharmacy.find(query).lean();
      const now = new Date();
      const rows = [];

      for (const store of pharmacies) {
        const items = Array.isArray(store.inventory) ? store.inventory : [];
        for (const item of items) {
          const metrics = computeInventoryMetrics(item, now);
          rows.push({
            pharmacyName: store.name || '',
            pharmacyEmail: String(store.email || '').toLowerCase(),
            pincode: store.pincode || '',
            medicineName: item.medicineName || '',
            batchNumber: item.batchNumber || '',
            ...metrics,
          });
        }
      }
      return rows;
    },
  },

  doctor_queue_ds: {
    dataHandleId: 'doctor_queue_ds',
    title: 'Doctor Consultation Queue',
    description:
      'Active and signed consultations with triage severity, allergy status, and pseudonymized patient reference.',
    roles: ['doctor', 'admin'],
    alwaysAggregated: false,
    piiPolicy: 'Raw patient phone numbers and raw transcript context are redacted; patientRef is masked.',
    fields: {
      consultationId: 'string',
      meetingUuid: 'string',
      patientRef: 'string',
      doctorEmail: 'string',
      pincode: 'string',
      triageSeverity: 'string',
      recommendedUrgencyHours: 'number',
      isSigned: 'boolean',
      allergyCheckStatus: 'string',
      rxCount: 'number',
      diagnosis: 'string[]',
      waitMinutes: 'number',
      datetime: 'datetime',
    },
    filterableFields: ['triageSeverity', 'isSigned', 'allergyCheckStatus', 'pincode', 'meetingUuid', 'doctorEmail'],
    groupableFields: ['triageSeverity', 'isSigned', 'allergyCheckStatus', 'pincode'],
    numericFields: ['recommendedUrgencyHours', 'rxCount', 'waitMinutes'],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    checkScope({ filters, auth }) {
      if (auth.role === 'doctor') {
        const ownEmail = String(auth.email || '').toLowerCase().trim();
        if (!ownEmail) {
          return createVacpError(
            VACP_ERROR_CODES.FORBIDDEN_ROLE,
            'Doctor token missing email claim required for queue scoping.'
          );
        }
        if (filters.doctorEmail !== undefined) {
          const requested =
            typeof filters.doctorEmail === 'string'
              ? filters.doctorEmail.toLowerCase().trim()
              : String(filters.doctorEmail?.eq || '').toLowerCase().trim();
          if (requested && requested !== ownEmail) {
            return createVacpError(
              VACP_ERROR_CODES.FORBIDDEN_ROLE,
              'Doctors cannot query another physician queue.',
              { scopedEmail: ownEmail }
            );
          }
        }
      }
      return null;
    },
    async fetchRows({ auth }) {
      const query = {};
      if (auth.role === 'doctor') {
        query.doctor_email_id = String(auth.email || '').toLowerCase().trim();
      }
      const docs = await ConsultationSummary.find(query).sort({ datetime: -1 }).lean();
      const nowMs = Date.now();
      return docs.map((d) => {
        const dt = d.datetime ? new Date(d.datetime) : null;
        const dtValid = Boolean(dt && !Number.isNaN(dt.getTime()));
        const waitMinutes =
          !d.isSigned && dtValid ? Math.max(0, Math.round((nowMs - dt.getTime()) / 60000)) : 0;
        return {
          consultationId: String(d._id || ''),
          meetingUuid: d.meetingUuid || '',
          patientRef: maskPhone(d.patient_phonenumber),
          doctorEmail: String(d.doctor_email_id || '').toLowerCase(),
          pincode: d.pincode || '',
          triageSeverity: d.triage?.severity || 'Medium',
          recommendedUrgencyHours: Number(d.triage?.recommendedUrgencyHours ?? 24),
          isSigned: Boolean(d.isSigned),
          allergyCheckStatus: d.allergyCheckStatus || 'UNCHECKED',
          rxCount: Array.isArray(d.summary_data?.prescription) ? d.summary_data.prescription.length : 0,
          diagnosis: Array.isArray(d.summary_data?.diagnosis) ? d.summary_data.diagnosis : [],
          waitMinutes,
          datetime: dtValid ? dt.toISOString() : null,
        };
      });
    },
  },

  patient_ehr_ds: {
    dataHandleId: 'patient_ehr_ds',
    title: 'Patient EHR Summary',
    description:
      'Patient demographics, allergies, and summarized clinical history. Patients are scoped to own phone; raw phone is masked unless explicitly authorized.',
    roles: ['patient', 'doctor', 'admin'],
    alwaysAggregated: false,
    piiPolicy: 'Patients see only their own records; raw phone is masked unless non-delegated admin or self.',
    fields: {
      patientRef: 'string',
      phone: 'string',
      name: 'string',
      age: 'string',
      ageNumber: 'number|null',
      gender: 'string',
      bloodType: 'string',
      allergies: 'string',
      pincode: 'string',
      visitCount: 'number',
      recentDiagnoses: 'string[]',
      lastVisitAt: 'datetime|null',
    },
    filterableFields: ['patientPhone', 'pincode', 'bloodType', 'gender', 'allergies'],
    groupableFields: ['pincode', 'bloodType', 'gender'],
    numericFields: ['visitCount', 'ageNumber'],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    checkScope({ filters, auth }) {
      if (auth.role === 'patient') {
        const ownPhone = String(auth.phone || auth.subject || '').trim();
        if (!ownPhone) {
          return createVacpError(
            VACP_ERROR_CODES.FORBIDDEN_ROLE,
            'Patient token missing phone identity claim.'
          );
        }
        if (filters.patientPhone !== undefined) {
          const requested =
            typeof filters.patientPhone === 'string'
              ? filters.patientPhone.trim()
              : String(filters.patientPhone?.eq || '').trim();
          if (requested && requested !== ownPhone) {
            return createVacpError(
              VACP_ERROR_CODES.FORBIDDEN_ROLE,
              'Patients can only inspect their own EHR records.'
            );
          }
        }
      }
      return null;
    },
    async fetchRows({ auth, agentActor }) {
      const ownPhone = String(auth.phone || auth.subject || '').trim();
      const patientQuery = auth.role === 'patient' ? { phone: ownPhone } : {};
      const consultQuery = auth.role === 'patient' ? { patient_phonenumber: ownPhone } : {};

      const [patients, consultations] = await Promise.all([
        Patient.find(patientQuery).lean(),
        ConsultationSummary.find(consultQuery).sort({ datetime: -1 }).lean(),
      ]);

      const consultsByPhone = new Map();
      for (const c of consultations) {
        const key = String(c.patient_phonenumber || '').trim();
        if (!key) continue;
        if (!consultsByPhone.has(key)) consultsByPhone.set(key, []);
        consultsByPhone.get(key).push(c);
      }

      const isDelegated = Boolean(agentActor?.delegated);
      return patients.map((p) => {
        const rawPhone = String(p.phone || '').trim();
        const isAuthorizedUnmasked =
          !isDelegated && (auth.role === 'admin' || (auth.role === 'patient' && rawPhone === ownPhone));
        const visits = consultsByPhone.get(rawPhone) || [];
        const recentDiagnoses = Array.from(
          new Set(
            visits.flatMap((v) => (Array.isArray(v.summary_data?.diagnosis) ? v.summary_data.diagnosis : []))
          )
        ).slice(0, 10);
        const parsedAge = Number(p.age);

        return {
          patientRef: maskPhone(rawPhone),
          phone: isAuthorizedUnmasked ? rawPhone : maskPhone(rawPhone),
          _rawPhoneForFilter: rawPhone,
          name: p.name || 'Patient',
          age: p.age || '',
          ageNumber: Number.isFinite(parsedAge) && p.age !== '' ? parsedAge : null,
          gender: p.gender || '',
          bloodType: p.bloodType || '',
          allergies: p.allergies || '',
          pincode: p.pincode || '',
          visitCount: visits.length,
          recentDiagnoses,
          lastVisitAt: visits[0]?.datetime ? new Date(visits[0].datetime).toISOString() : null,
        };
      });
    },
  },
});

function publicSchemaForHandle(handle) {
  return {
    dataHandleId: handle.dataHandleId,
    title: handle.title,
    description: handle.description,
    roles: [...handle.roles],
    alwaysAggregated: Boolean(handle.alwaysAggregated),
    piiPolicy: handle.piiPolicy,
    fields: { ...handle.fields },
    filterableFields: [...handle.filterableFields],
    groupableFields: [...handle.groupableFields],
    numericFields: [...handle.numericFields],
    allowedAggregations: [...handle.allowedAggregations],
    maxLimit: MAX_INSPECT_DATA_LIMIT,
  };
}

// ---------------------------------------------------------------------------
// Safe In-JS Filtering, Grouping, Aggregation & Sorting Engine
// ---------------------------------------------------------------------------

function normalizeScalar(v) {
  if (typeof v === 'string') return v.toLowerCase().trim();
  return v;
}

function toComparableNumberOrDate(v) {
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string') {
    const num = Number(v);
    if (v.trim() !== '' && Number.isFinite(num)) return num;
    const ts = Date.parse(v);
    if (!Number.isNaN(ts)) return ts;
  }
  return null;
}

function valuesEqual(a, b) {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.toLowerCase().trim() === b.toLowerCase().trim();
  }
  return a === b;
}

function matchesSingleFilter(rowVal, spec) {
  if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    for (const [op, target] of Object.entries(spec)) {
      if (op === 'eq') {
        if (Array.isArray(rowVal)) {
          if (!rowVal.some((el) => valuesEqual(el, target))) return false;
        } else if (!valuesEqual(rowVal, target)) {
          return false;
        }
      } else if (op === 'ne') {
        if (valuesEqual(rowVal, target)) return false;
      } else if (op === 'in') {
        const list = Array.isArray(target) ? target : [target];
        if (Array.isArray(rowVal)) {
          if (!rowVal.some((el) => list.some((t) => valuesEqual(el, t)))) return false;
        } else if (!list.some((t) => valuesEqual(rowVal, t))) {
          return false;
        }
      } else if (op === 'contains') {
        const needle = String(target || '').toLowerCase().trim();
        if (Array.isArray(rowVal)) {
          if (!rowVal.some((el) => String(el || '').toLowerCase().includes(needle))) return false;
        } else if (!String(rowVal || '').toLowerCase().includes(needle)) {
          return false;
        }
      } else if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
        const lhs = toComparableNumberOrDate(rowVal);
        const rhs = toComparableNumberOrDate(target);
        if (lhs === null || rhs === null) return false;
        if (op === 'gt' && !(lhs > rhs)) return false;
        if (op === 'gte' && !(lhs >= rhs)) return false;
        if (op === 'lt' && !(lhs < rhs)) return false;
        if (op === 'lte' && !(lhs <= rhs)) return false;
      }
    }
    return true;
  }

  if (Array.isArray(spec)) {
    return spec.some((t) => valuesEqual(rowVal, t));
  }

  if (Array.isArray(rowVal)) {
    return rowVal.some((el) => valuesEqual(el, spec));
  }
  return valuesEqual(rowVal, spec);
}

function applyRowFilters(rows, filters, handle) {
  const activeEntries = Object.entries(filters || {}).filter(([k]) => k !== 'includeSynthetic');
  if (activeEntries.length === 0) return rows;

  return rows.filter((row) =>
    activeEntries.every(([field, spec]) => {
      const lookupField =
        handle.dataHandleId === 'patient_ehr_ds' && field === 'patientPhone'
          ? '_rawPhoneForFilter'
          : field;
      return matchesSingleFilter(row[lookupField], spec);
    })
  );
}

function stripInternalFields(row) {
  if (!row || typeof row !== 'object') return row;
  if (!Object.prototype.hasOwnProperty.call(row, '_rawPhoneForFilter')) return row;
  const { _rawPhoneForFilter: _ignored, ...clean } = row;
  return clean;
}

function computeAggregationsOverRows(rows, aggregations, isAlreadyAggregatedRows = false) {
  const result = {};
  for (const agg of aggregations) {
    if (agg.op === 'count') {
      if (isAlreadyAggregatedRows) {
        result[agg.as] = rows.reduce((sum, r) => sum + Number(r.queryCount ?? 1), 0);
      } else {
        result[agg.as] = rows.length;
      }
      continue;
    }

    const nums = rows
      .map((r) => Number(r[agg.field]))
      .filter((n) => Number.isFinite(n));

    if (nums.length === 0) {
      result[agg.as] = null;
      continue;
    }
    if (agg.op === 'sum') {
      result[agg.as] = nums.reduce((acc, n) => acc + n, 0);
    } else if (agg.op === 'avg') {
      result[agg.as] = Number((nums.reduce((acc, n) => acc + n, 0) / nums.length).toFixed(4));
    } else if (agg.op === 'min') {
      result[agg.as] = Math.min(...nums);
    } else if (agg.op === 'max') {
      result[agg.as] = Math.max(...nums);
    }
  }
  return result;
}

function groupAndAggregateRows(rows, groupByFields, aggregations, handle) {
  const effectiveAggs =
    aggregations.length > 0
      ? aggregations
      : [{ op: 'count', as: handle.dataHandleId === 'epidemiology_agg_ds' ? 'queryCount' : 'count' }];

  const groups = new Map();
  for (const row of rows) {
    const keyParts = groupByFields.map((f) => normalizeScalar(row[f] ?? null));
    const keyStr = JSON.stringify(keyParts);
    if (!groups.has(keyStr)) {
      const seed = {};
      for (const f of groupByFields) {
        seed[f] = row[f] ?? null;
      }
      groups.set(keyStr, { dimensions: seed, items: [] });
    }
    groups.get(keyStr).items.push(row);
  }

  const groupedRows = [];
  for (const { dimensions, items } of groups.values()) {
    const computed = computeAggregationsOverRows(
      items,
      effectiveAggs,
      handle.dataHandleId === 'epidemiology_agg_ds'
    );
    const extra =
      handle.dataHandleId === 'epidemiology_agg_ds'
        ? {
            queryCount: items.reduce((sum, r) => sum + Number(r.queryCount ?? 1), 0),
            vernacularCount: items.reduce((sum, r) => sum + Number(r.vernacularCount ?? 0), 0),
          }
        : {};
    groupedRows.push({
      ...dimensions,
      ...extra,
      ...computed,
    });
  }

  return groupedRows;
}

function sortRows(rows, sortSpecs) {
  if (!Array.isArray(sortSpecs) || sortSpecs.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const { field, direction } of sortSpecs) {
      const mult = direction === 'desc' ? -1 : 1;
      const va = a?.[field];
      const vb = b?.[field];
      if (va === vb) continue;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * mult;
      }
      const sa = String(va).toLowerCase();
      const sb = String(vb).toLowerCase();
      if (sa < sb) return -1 * mult;
      if (sa > sb) return 1 * mult;
    }
    return 0;
  });
}

function validateHandleQueryFields(query, handle) {
  const forbiddenSet = new Set(handle.forbiddenFields || []);
  const filterKeys = Object.keys(query.filters || {});
  for (const fk of filterKeys) {
    if (forbiddenSet.has(fk) || !handle.filterableFields.includes(fk)) {
      return createVacpError(
        VACP_ERROR_CODES.INVALID_PARAMS,
        `Filter field "${fk}" is not allowed on dataHandleId "${handle.dataHandleId}".`,
        { allowedFilterFields: handle.filterableFields }
      );
    }
  }

  for (const gf of query.groupBy || []) {
    if (forbiddenSet.has(gf) || !handle.groupableFields.includes(gf)) {
      return createVacpError(
        VACP_ERROR_CODES.INVALID_PARAMS,
        `groupBy field "${gf}" is not allowed on dataHandleId "${handle.dataHandleId}".`,
        { allowedGroupByFields: handle.groupableFields }
      );
    }
  }

  for (const agg of query.aggregations || []) {
    if (!handle.allowedAggregations.includes(agg.op)) {
      return createVacpError(
        VACP_ERROR_CODES.INVALID_PARAMS,
        `Aggregation op "${agg.op}" is not allowed on "${handle.dataHandleId}".`,
        { allowedAggregations: handle.allowedAggregations }
      );
    }
    if (agg.field) {
      if (forbiddenSet.has(agg.field)) {
        return createVacpError(
          VACP_ERROR_CODES.INVALID_PARAMS,
          `Aggregation field "${agg.field}" is forbidden on "${handle.dataHandleId}".`
        );
      }
      if (agg.op !== 'count' && !handle.numericFields.includes(agg.field)) {
        return createVacpError(
          VACP_ERROR_CODES.INVALID_PARAMS,
          `Numeric aggregation "${agg.op}" requires one of numericFields: ${handle.numericFields.join(', ')}.`,
          { numericFields: handle.numericFields }
        );
      }
    }
  }

  for (const s of query.sort || []) {
    if (forbiddenSet.has(s.field)) {
      return createVacpError(
        VACP_ERROR_CODES.INVALID_PARAMS,
        `Sort field "${s.field}" is forbidden on "${handle.dataHandleId}".`
      );
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Schema Discovery Endpoints
// ---------------------------------------------------------------------------

function listHandlesForRole(role) {
  return Object.values(VACP_DATA_HANDLES)
    .filter((h) => h.roles.includes(role))
    .map(publicSchemaForHandle);
}

router.get('/schema', (req, res) => {
  const handles = listHandlesForRole(req.auth.role);
  return res.json({
    ok: true,
    role: req.auth.role,
    handles,
  });
});

router.get('/schema/:dataHandleId', (req, res) => {
  const dataHandleId = String(req.params.dataHandleId || '').trim();
  const handle = VACP_DATA_HANDLES[dataHandleId];
  if (!handle) {
    return res.status(404).json({
      ok: false,
      error: createVacpError(
        VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE,
        `Unknown VACP dataHandleId "${dataHandleId}".`,
        { availableHandles: listHandlesForRole(req.auth.role).map((h) => h.dataHandleId) }
      ),
    });
  }
  if (!handle.roles.includes(req.auth.role)) {
    return res.status(403).json({
      ok: false,
      error: createVacpError(
        VACP_ERROR_CODES.FORBIDDEN_ROLE,
        `Role "${req.auth.role}" is not authorized to inspect schema for "${dataHandleId}".`,
        { requiredRoles: handle.roles }
      ),
    });
  }
  return res.json({
    ok: true,
    dataHandleId,
    schema: publicSchemaForHandle(handle),
  });
});

router.post('/schema', (req, res) => {
  const rawId = req.body?.dataHandleId;
  if (!rawId) {
    const handles = listHandlesForRole(req.auth.role);
    return res.json({
      ok: true,
      role: req.auth.role,
      handles,
    });
  }

  const dataHandleId = String(rawId).trim();
  const handle = VACP_DATA_HANDLES[dataHandleId];
  if (!handle) {
    return res.status(404).json({
      ok: false,
      error: createVacpError(
        VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE,
        `Unknown VACP dataHandleId "${dataHandleId}".`,
        { availableHandles: listHandlesForRole(req.auth.role).map((h) => h.dataHandleId) }
      ),
    });
  }
  if (!handle.roles.includes(req.auth.role)) {
    return res.status(403).json({
      ok: false,
      error: createVacpError(
        VACP_ERROR_CODES.FORBIDDEN_ROLE,
        `Role "${req.auth.role}" is not authorized to inspect schema for "${dataHandleId}".`,
        { requiredRoles: handle.roles }
      ),
    });
  }

  return res.json({
    ok: true,
    dataHandleId,
    schema: publicSchemaForHandle(handle),
  });
});

// ---------------------------------------------------------------------------
// POST /inspect-data
// ---------------------------------------------------------------------------

router.post('/inspect-data', async (req, res) => {
  try {
    const parsed = validateInspectDataQuery(req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({
        ok: false,
        error: createVacpError(
          VACP_ERROR_CODES.INVALID_PARAMS,
          'Invalid InspectDataQuery payload.',
          { validationErrors: parsed.errors }
        ),
      });
    }

    const query = parsed.value;
    const handle = VACP_DATA_HANDLES[query.dataHandleId];
    if (!handle) {
      return res.status(404).json({
        ok: false,
        error: createVacpError(
          VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE,
          `Unknown VACP dataHandleId "${query.dataHandleId}".`,
          { availableHandles: listHandlesForRole(req.auth.role).map((h) => h.dataHandleId) }
        ),
      });
    }

    if (!handle.roles.includes(req.auth.role)) {
      return res.status(403).json({
        ok: false,
        error: createVacpError(
          VACP_ERROR_CODES.FORBIDDEN_ROLE,
          `Role "${req.auth.role}" is not authorized to query "${query.dataHandleId}".`,
          { requiredRoles: handle.roles }
        ),
      });
    }

    const fieldError = validateHandleQueryFields(query, handle);
    if (fieldError) {
      return res.status(400).json({ ok: false, error: fieldError });
    }

    if (typeof handle.checkScope === 'function') {
      const scopeError = handle.checkScope({ filters: query.filters, auth: req.auth });
      if (scopeError) {
        return res.status(403).json({ ok: false, error: scopeError });
      }
    }

    const rawRows = await handle.fetchRows({
      filters: query.filters,
      auth: req.auth,
      agentActor: req.agentActor,
    });
    const filteredRows = applyRowFilters(rawRows, query.filters, handle).map(stripInternalFields);

    const effectiveGroupBy =
      query.groupBy.length > 0
        ? query.groupBy
        : handle.alwaysAggregated
        ? handle.defaultGroupBy
        : [];

    let outputRows;
    let totalMatched;
    let globalAggregates;

    if (effectiveGroupBy.length > 0) {
      const grouped = groupAndAggregateRows(filteredRows, effectiveGroupBy, query.aggregations, handle);
      const sorted = sortRows(
        grouped,
        query.sort.length > 0
          ? query.sort
          : handle.alwaysAggregated
          ? [{ field: 'queryCount', direction: 'desc' }]
          : []
      );
      totalMatched = sorted.length;
      outputRows = sorted.slice(0, query.limit);
      globalAggregates = {
        totalRecords: filteredRows.length,
        groupCount: sorted.length,
        ...(query.aggregations.length > 0
          ? computeAggregationsOverRows(
              filteredRows,
              query.aggregations,
              handle.dataHandleId === 'epidemiology_agg_ds'
            )
          : {}),
      };
    } else {
      const sorted = sortRows(filteredRows, query.sort);
      totalMatched = sorted.length;
      outputRows = sorted.slice(0, query.limit);
      globalAggregates = {
        totalCount: filteredRows.length,
        ...(query.aggregations.length > 0
          ? computeAggregationsOverRows(filteredRows, query.aggregations, false)
          : {}),
      };
    }

    await recordAuditLog({
      userId: req.auth.subject,
      userRole: req.auth.role,
      action: 'VACP_INSPECT_DATA',
      resourceType: 'VacpDataHandle',
      resourceId: query.dataHandleId,
      agentActor: req.agentActor,
      details: {
        filterKeys: Object.keys(query.filters || {}),
        groupBy: effectiveGroupBy,
        limit: query.limit,
        totalMatched,
        returnedRows: outputRows.length,
      },
    });

    const resultPayload = {
      ok: true,
      dataHandleId: query.dataHandleId,
      totalMatched,
      rows: outputRows,
      aggregates: globalAggregates,
      schema: publicSchemaForHandle(handle),
      truncated: totalMatched > outputRows.length,
    };

    const resultValidation = validateInspectDataResult(resultPayload);
    if (!resultValidation.ok) {
      return res.status(500).json({
        ok: false,
        error: createVacpError(VACP_ERROR_CODES.INVALID_PARAMS, 'Internal InspectDataResult contract mismatch.', {
          validationErrors: resultValidation.errors,
        }),
      });
    }

    return res.json(resultPayload);
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: createVacpError(VACP_ERROR_CODES.INVALID_PARAMS, err.message || 'VACP inspect-data failed'),
    });
  }
});

module.exports = router;
module.exports.VACP_DATA_HANDLES = VACP_DATA_HANDLES;
module.exports.computeInventoryMetrics = computeInventoryMetrics;
module.exports.maskPhone = maskPhone;
