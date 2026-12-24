'use strict';

// Bot-intern (kein Gegenstück im WEB): Kontostand, Cooldowns und Inventar je Mitglied und Server.
const { Schema, model } = require('mongoose');

const EconomyAccountSchema = new Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  balance: { type: Number, default: 0 },
  lastDaily: { type: Date, default: null },
  lastWork: { type: Date, default: null },
  lastCrime: { type: Date, default: null },
  inventory: { type: [{ itemId: String, name: String, boughtAt: Date, _id: false }], default: [] },
}, { timestamps: true });

EconomyAccountSchema.index({ guildId: 1, userId: 1 }, { unique: true });
EconomyAccountSchema.index({ guildId: 1, balance: -1 });

module.exports = model('EconomyAccount', EconomyAccountSchema, 'economyAccounts');
