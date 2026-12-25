'use strict';
const { Schema, model } = require('mongoose');

// Dienstzeiten im Support, endedAt leer = gerade im Dienst. Identisch zu lib/models/DutyShift.ts im Web-Repo.
const DutyShiftSchema = new Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, default: null },
});
DutyShiftSchema.index({ guildId: 1, startedAt: -1 });
DutyShiftSchema.index({ guildId: 1, userId: 1 }, { unique: true, partialFilterExpression: { endedAt: null } }); // höchstens ein offener Dienst

module.exports = model('DutyShift', DutyShiftSchema, 'dutyShifts');
