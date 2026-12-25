'use strict';
const { Schema, model } = require('mongoose');

// Anliegen, über die das Team entscheidet: Einspruch, Kummerkasten, Abwesenheit, Registrierung im Club.
// Identisch zu lib/models/TeamRequest.ts im Web-Repo.
const TeamRequestSchema = new Schema({
  guildId: { type: String, required: true },
  kind: { type: String, enum: ['appeal', 'feedback', 'absence', 'club'], required: true },
  userId: { type: String, default: null }, // null = anonym
  text: { type: String, required: true },
  category: { type: String, default: '' },
  eventId: { type: String, default: null }, // Einspruch: der ModerationEvent
  from: { type: Date, default: null }, // Abwesenheit
  to: { type: Date, default: null },
  active: { type: Boolean, default: false }, // Abwesenheit läuft gerade, die Rolle ist vergeben
  nickname: { type: String, default: '' }, // Registrierung: neuer Name nach der Zusage
  codeHash: { type: String, default: null }, // Kummerkasten: Geheimcode für die Antwort
  status: { type: String, enum: ['open', 'accepted', 'rejected'], default: 'open' },
  handledBy: { type: String, default: null },
  answer: { type: String, default: '' },
  closedAt: { type: Date, default: null },
  channelId: { type: String, default: null },
  messageId: { type: String, default: null },
  syncPending: { type: Boolean, default: false }, // im Web entschieden, der Bot führt es aus
}, { timestamps: true });

TeamRequestSchema.index({ guildId: 1, kind: 1, status: 1, createdAt: -1 });
TeamRequestSchema.index({ eventId: 1 }, { unique: true, partialFilterExpression: { eventId: { $type: 'string' } } });
TeamRequestSchema.index({ codeHash: 1 }, { sparse: true });
TeamRequestSchema.index({ syncPending: 1 }, { partialFilterExpression: { syncPending: true } });

module.exports = model('TeamRequest', TeamRequestSchema, 'teamRequests');
