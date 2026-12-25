'use strict';
const { Schema, model } = require('mongoose');

// Giveaway, Drop oder Vorlage. Identisch zu lib/models/Giveaway.ts im Web-Repo.
const GiveawaySchema = new Schema({
  guildId: { type: String, required: true },
  status: { type: String, enum: ['template', 'planned', 'running', 'paused', 'ended', 'cancelled'], default: 'planned' },
  kind: { type: String, enum: ['raffle', 'drop'], default: 'raffle' }, // drop: Wer zuerst klickt, gewinnt
  prize: { type: String, required: true },
  description: { type: String, default: '' },
  channelId: { type: String, default: null },
  winnerCount: { type: Number, default: 1, min: 1, max: 50 },
  minutes: { type: Number, default: 1440, min: 1 }, // Laufzeit
  conditions: {
    roleIds: { type: [String], default: [] }, // eine davon reicht
    blockedRoleIds: { type: [String], default: [] },
    level: { type: Number, default: 0 },
    memberDays: { type: Number, default: 0 },
    accountDays: { type: Number, default: 0 },
  },
  bonus: { type: [{ _id: false, roleId: String, tickets: Number }], default: [] }, // zusätzliche Lose je Rolle
  questions: {
    type: [{ _id: false, id: String, label: String, type: { type: String, enum: ['short', 'long', 'select'], default: 'short' }, required: { type: Boolean, default: true }, placeholder: { type: String, default: '' }, options: { type: [String], default: [] } }],
    default: [],
  },
  claimMinutes: { type: Number, default: 0 }, // Frist zum Abholen, 0 = keine
  winnerRoleId: { type: String, default: null },
  pingRoleId: { type: String, default: null },
  dmWinners: { type: Boolean, default: true },

  // Nur Vorlagen
  name: { type: String, default: '' },
  repeat: { type: String, enum: ['none', 'daily', 'weekly', 'monthly'], default: 'none' },
  nextAt: { type: Date, default: null },

  startAt: { type: Date, default: null },
  endAt: { type: Date, default: null },
  remainingMs: { type: Number, default: null }, // Restzeit während einer Pause
  hostedBy: { type: String, required: true },
  messageId: { type: String, default: null },
  partners: {
    type: [{ _id: false, guildId: String, channelId: { type: String, default: null }, messageId: { type: String, default: null }, status: { type: String, enum: ['invited', 'accepted', 'declined'], default: 'invited' } }],
    default: [],
  },

  // Ziehung: Die Prüfsumme steht von Anfang an in der Nachricht, der Schlüssel erst nach dem Ende im Dashboard
  seed: { type: String, default: null },
  seedHash: { type: String, default: null },
  rounds: { type: Number, default: 0 },
  winners: { type: [{ _id: false, userId: String, at: Date, claimedAt: { type: Date, default: null }, expiredAt: { type: Date, default: null } }], default: [] },

  action: { type: String, enum: [null, 'end', 'pause', 'resume', 'cancel', 'reroll'], default: null }, // Auftrag aus dem Dashboard an den Bot
}, { timestamps: true });

GiveawaySchema.index({ guildId: 1, status: 1, createdAt: -1 });
GiveawaySchema.index({ status: 1, endAt: 1 });
GiveawaySchema.index({ 'partners.guildId': 1 });

module.exports = model('Giveaway', GiveawaySchema, 'giveaways');
