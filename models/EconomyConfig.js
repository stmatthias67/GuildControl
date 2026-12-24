'use strict';

// Economy-Einstellungen. Schema identisch in WEB lib/models/EconomyConfig.ts (Web schreibt, Bot zählt nur shop.items.bought).
const { Schema, model } = require('mongoose');

const game = (maxBet) => ({ enabled: { type: Boolean, default: true }, maxBet: { type: Number, default: maxBet } });

const EconomyConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  currency: {
    name: { type: String, default: 'Coins' },
    emoji: { type: String, default: '🪙' },
    symbol: { type: String, default: 'C' },
  },
  daily: {
    enabled: { type: Boolean, default: true },
    amount: { type: Number, default: 100 },
    cooldown: { type: Number, default: 86400 }, // Sekunden
  },
  work: {
    enabled: { type: Boolean, default: true },
    minAmount: { type: Number, default: 50 },
    maxAmount: { type: Number, default: 200 },
    cooldown: { type: Number, default: 3600 },
  },
  crime: {
    enabled: { type: Boolean, default: true },
    minAmount: { type: Number, default: 100 },
    maxAmount: { type: Number, default: 500 },
    failChance: { type: Number, default: 0.3 },
    fineAmount: { type: Number, default: 200 },
    cooldown: { type: Number, default: 7200 },
  },
  shop: {
    enabled: { type: Boolean, default: true },
    items: [{
      id: { type: String, required: true },
      name: { type: String, required: true },
      description: { type: String, default: '' },
      price: { type: Number, required: true },
      roleId: { type: String },
      type: { type: String, enum: ['role', 'item', 'custom'], default: 'role' },
      stock: { type: Number, default: -1 }, // Gesamtmenge, -1 = unbegrenzt
      bought: { type: Number, default: 0 },
    }],
  },
  casino: {
    enabled: { type: Boolean, default: true },
    coinflip: game(10000),
    slots: game(5000),
    blackjack: game(10000),
    roulette: game(10000),
  },
  leaderboard: {
    enabled: { type: Boolean, default: true },
    pageSize: { type: Number, default: 10 },
  },
  setupDone: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = model('EconomyConfig', EconomyConfigSchema, 'economyConfig');
