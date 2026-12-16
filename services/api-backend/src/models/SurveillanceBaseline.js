const mongoose = require('mongoose');

const dailyCountSchema = new mongoose.Schema(
  {
    date: { type: String, required: true }, // YYYY-MM-DD (UTC)
    count: { type: Number, default: 0 }, // Weighted case count
    chatCount: { type: Number, default: 0 },
    consultationCount: { type: Number, default: 0 },
  },
  { _id: false }
);

const surveillanceBaselineSchema = new mongoose.Schema(
  {
    pincode: { type: String, required: true, trim: true, index: true },
    pincodePrefix: { type: String, default: '', trim: true, index: true },
    condition: { type: String, required: true, lowercase: true, trim: true, index: true },
    ewmaMean: { type: Number, default: 0 },
    ewmaVariance: { type: Number, default: 1.0 },
    dailyCounts: { type: [dailyCountSchema], default: [] },
    sampleDays: { type: Number, default: 0 },
    sensitivityMultiplier: { type: Number, default: 1.0 },
    lastUpdatedAt: { type: Date, default: Date.now },
    feedbackStats: {
      confirmed: { type: Number, default: 0 },
      restocked: { type: Number, default: 0 },
      sufficient: { type: Number, default: 0 },
      falseAlarm: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

surveillanceBaselineSchema.index({ pincode: 1, condition: 1 }, { unique: true });
surveillanceBaselineSchema.index({ pincodePrefix: 1, condition: 1 });

module.exports = mongoose.model('SurveillanceBaseline', surveillanceBaselineSchema);
