const mongoose = require('mongoose');

// One participant's own-microphone transcript for a consultation.
const consultationTrackSchema = new mongoose.Schema(
  {
    meetingUuid: { type: String, required: true, index: true },
    speakerRole: { type: String, enum: ['doctor', 'patient'], required: true },
    recordingStartedAt: { type: Number, required: true }, // epoch ms
    text: { type: String, default: '' },
    segments: [{ _id: false, text: String, start: Number, end: Number }],
    provider: { type: String, default: '' },
    languageCode: { type: String, default: null },
    patientPhone: { type: String, default: '' },
    doctorEmail: { type: String, default: '' },
  },
  { timestamps: true }
);

consultationTrackSchema.index({ meetingUuid: 1, speakerRole: 1 }, { unique: true });

module.exports = mongoose.model('ConsultationTrack', consultationTrackSchema);
