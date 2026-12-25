'use strict';
const { Schema, model } = require('mongoose');

// Auftrag über die öffentliche API: eine Strafe aussprechen oder aufheben. Der Bot führt ihn aus.
// Identisch zu lib/models/ApiAction.ts im Web-Repo.
const ApiActionSchema = new Schema({
  guildId: { type: String, required: true },
  type: { type: String, enum: ['warn', 'note', 'mute', 'kick', 'ban', 'softban', 'undo'], required: true },
  actorId: { type: String, required: true }, // wer den Schlüssel erstellt hat, dessen Rechte gelten
  keyName: { type: String, required: true },
  userId: { type: String, default: null },
  undoCase: { type: Number, default: null }, // undo: Nummer des Falls
  reason: { type: String, default: '' },
  durationMs: { type: Number, default: null },
  status: { type: String, enum: ['pending', 'done', 'failed'], default: 'pending' },
  error: { type: String, default: '' },
  caseNumber: { type: Number, default: null },
  createdAt: { type: Date, default: Date.now, expires: 604800 }, // nach 7 Tagen weg, der Fall selbst bleibt
});

ApiActionSchema.index({ status: 1 }, { partialFilterExpression: { status: 'pending' } });

module.exports = model('ApiAction', ApiActionSchema, 'apiActions');
