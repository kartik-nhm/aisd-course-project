const mongoose = require('mongoose');

const inventoryMovementSchema = new mongoose.Schema(
  {
    pharmacyEmail: { type: String, required: true, lowercase: true, trim: true, index: true },
    pincode: { type: String, default: '', trim: true, index: true },
    medicineName: { type: String, required: true, trim: true },
    canonicalKey: { type: String, default: '', lowercase: true, trim: true, index: true },
    delta: { type: Number, required: true },
    previousQty: { type: Number, required: true, default: 0 },
    newQty: { type: Number, required: true, default: 0 },
    source: {
      type: String,
      enum: ['MANUAL', 'RESTOCK', 'ALERT_ACTION', 'AGENT'],
      default: 'MANUAL',
      index: true,
    },
    batchNumber: { type: String, default: '' },
    expiryDate: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

inventoryMovementSchema.index({ pharmacyEmail: 1, canonicalKey: 1, createdAt: -1 });
inventoryMovementSchema.index({ pincode: 1, createdAt: -1 });

module.exports = mongoose.model('InventoryMovement', inventoryMovementSchema);
