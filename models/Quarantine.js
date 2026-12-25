'use strict';
const { Schema, model } = require('mongoose');

// Bot-intern: wer in Quarantäne ist und welche Rollen die Person vorher hatte.
const QuarantineSchema = new Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  roleIds: { type: [String], default: [] },
  reason: { type: String, default: '' },
  by: { type: String, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });
QuarantineSchema.index({ guildId: 1, userId: 1 }, { unique: true });

module.exports = model('Quarantine', QuarantineSchema, 'quarantines');
