'use strict';
const { Schema, model } = require('mongoose');

// Nutzer-Meldung aus /report oder „Nachricht melden“. Identisch zu lib/models/Report.ts im Web-Repo.
const ReportSchema = new Schema({
  guildId: { type: String, required: true },
  reporterId: { type: String, required: true },
  targetId: { type: String, required: true },
  reason: { type: String, required: true },
  messageUrl: { type: String, default: null },
  messageContent: { type: String, default: '' },
  status: { type: String, enum: ['open', 'in_progress', 'done', 'rejected'], default: 'open' },
  handledBy: { type: String, default: null },
  note: { type: String, default: '' },
  closedAt: { type: Date, default: null },
  channelId: { type: String, default: null },
  messageId: { type: String, default: null },
  syncPending: { type: Boolean, default: false }, // im Web geändert, der Bot zieht Discord nach
}, { timestamps: true });

ReportSchema.index({ guildId: 1, status: 1, createdAt: -1 });
ReportSchema.index({ syncPending: 1 }, { partialFilterExpression: { syncPending: true } });

module.exports = model('Report', ReportSchema, 'reports');
