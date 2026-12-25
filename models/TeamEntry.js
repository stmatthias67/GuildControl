'use strict';
const { Schema, model } = require('mongoose');

// Verlauf des Teams: Beiträge, Team-Verwarnungen, Beförderungen. Identisch zu lib/models/TeamEntry.ts im Web-Repo.
const TeamEntrySchema = new Schema({
  guildId: { type: String, required: true },
  kind: { type: String, enum: ['post', 'warning', 'rank'], required: true },
  userId: { type: String, default: null }, // um wen es geht, bei Beiträgen leer
  actorId: { type: String, required: true },
  title: { type: String, default: '' },
  text: { type: String, default: '' },
  ping: { type: Boolean, default: false }, // Beitrag: alle Karriere-Stufen erwähnen
  fromRoleId: { type: String, default: null }, // rank: null = neu im Team
  toRoleId: { type: String, default: null }, // rank: null = nicht mehr im Team
  expiresAt: { type: Date, default: null }, // Verwarnung, leer = nie
  revokedAt: { type: Date, default: null },
  revokedBy: { type: String, default: null },
  syncPending: { type: Boolean, default: true }, // der Bot sagt noch Bescheid
}, { timestamps: true });

TeamEntrySchema.index({ guildId: 1, kind: 1, createdAt: -1 });
TeamEntrySchema.index({ guildId: 1, userId: 1, createdAt: -1 });
TeamEntrySchema.index({ syncPending: 1 }, { partialFilterExpression: { syncPending: true } });

module.exports = model('TeamEntry', TeamEntrySchema, 'teamEntries');
