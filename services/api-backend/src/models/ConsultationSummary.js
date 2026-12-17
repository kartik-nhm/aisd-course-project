const mongoose = require('mongoose');

const consultationSummarySchema = new mongoose.Schema(
  {
    context: { type: String, default: '' },
    patient_phonenumber: { type: String, required: true, index: true },
    doctor_email_id: { type: String, required: true, index: true },
    pincode: { type: String, default: '', index: true },
    meetingUuid: { type: String, default: '' },
    triage: {
      severity: { type: String, enum: ['Unassessed', 'Low', 'Medium', 'High', 'Critical'], default: 'Unassessed' },
      rationale: { type: String, default: '' },
      recommendedUrgencyHours: { type: Number, default: null },
    },
    summary_data: {
      symptoms: { type: [String], default: [] },
      diagnosis: { type: [String], default: [] },
      prescription: [
        {
          medicine: { type: String, default: '' },
          dosage: { type: String, default: '' },
          frequency: { type: String, default: '' },
          duration: { type: String, default: '' },
          instructions: { type: String, default: '' },
        },
      ],
      vitals: {
        bloodPressure: { type: String, default: '' },
        pulse: { type: String, default: '' },
        temperature: { type: String, default: '' },
        spo2: { type: String, default: '' },
        respiratoryRate: { type: String, default: '' },
      },
      lifestyle_advice: { type: [String], default: [] },
      tests_recommended: { type: [String], default: [] },
      follow_up_plan: { type: [String], default: [] },
    },
    datetime: { type: Date, default: Date.now, index: true },
    isSigned: { type: Boolean, default: false },
    signedAt: { type: Date, default: null },
    doctorName: { type: String, default: '' },
    doctorRegNumber: { type: String, default: '' },
    clinicName: { type: String, default: '' },
    allergyCheckStatus: {
      type: String,
      enum: ['SAFE', 'CONFLICT', 'OVERRIDDEN', 'UNCHECKED'],
      default: 'UNCHECKED',
    },
  },
  { timestamps: true }
);

consultationSummarySchema.index({ patient_phonenumber: 1, datetime: -1 });
consultationSummarySchema.index({ doctor_email_id: 1, datetime: -1 });
consultationSummarySchema.index({ 'triage.severity': 1 });

module.exports = mongoose.model('ConsultationSummary', consultationSummarySchema);
