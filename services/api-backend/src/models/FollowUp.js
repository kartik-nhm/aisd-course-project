const mongoose = require('mongoose');

/**
 * One follow-up plan per signed consultation. The follow-up agent schedules
 * check-ins, collects the patient's replies and flags the treating doctor.
 * It never changes a prescription and never gives treatment advice.
 */
const checkInSchema = new mongoose.Schema(
  {
    dueAt: { type: Date, required: true },
    status: { type: String, enum: ['PENDING', 'SENT', 'ANSWERED', 'MISSED'], default: 'PENDING' },
    question: { type: String, default: '' },
    sentAt: { type: Date, default: null },
    answeredAt: { type: Date, default: null },
    answer: { type: String, default: '' },
    assessment: {
      trend: { type: String, enum: ['better', 'same', 'worse', 'unclear', ''], default: '' },
      adherence: { type: String, enum: ['taking', 'missed', 'stopped', 'unknown', ''], default: '' },
      newSymptoms: { type: [String], default: [] },
      redFlag: { type: String, default: '' },
      summary: { type: String, default: '' },
      source: { type: String, enum: ['llm', 'rule-based', 'red-flag', ''], default: '' },
    },
  },
  { _id: true }
);

const followUpSchema = new mongoose.Schema(
  {
    consultationId: { type: String, required: true, unique: true, index: true },
    patient_phonenumber: { type: String, required: true, index: true },
    doctor_email_id: { type: String, required: true, index: true },
    status: { type: String, enum: ['ACTIVE', 'ESCALATED', 'COMPLETED'], default: 'ACTIVE', index: true },
    diagnosis: { type: [String], default: [] },
    symptoms: { type: [String], default: [] },
    medicines: { type: [String], default: [] },
    checkIns: { type: [checkInSchema], default: [] },
    escalation: {
      level: { type: String, enum: ['none', 'review', 'urgent'], default: 'none' },
      reason: { type: String, default: '' },
      at: { type: Date, default: null },
      acknowledgedBy: { type: String, default: '' },
      acknowledgedAt: { type: Date, default: null },
      doctorNote: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

followUpSchema.index({ doctor_email_id: 1, status: 1 });
followUpSchema.index({ 'checkIns.dueAt': 1, 'checkIns.status': 1 });

module.exports = mongoose.model('FollowUp', followUpSchema);
