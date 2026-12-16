const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    userRole: { type: String, default: 'unknown' },
    action: { type: String, required: true, index: true },
    resourceType: { type: String, required: true, index: true },
    resourceId: { type: String, default: '' },
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    agentDelegated: { type: Boolean, default: false, index: true },
    agentTool: { type: String, default: '' },
    agentRequestId: { type: String, default: '' },
    timestamp: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

auditLogSchema.index({ resourceType: 1, timestamp: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
