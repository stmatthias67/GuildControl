'use strict';
const { Schema, model } = require('mongoose');

// Lebenszeichen des Bots, das Web liest es unter /api/status. Identisch zu lib/models/BotStatus.ts im Web-Repo.
const BotStatusSchema = new Schema({
  _id: { type: String, default: 'bot' },
  lastSeen: { type: Date, required: true },
  startedAt: { type: Date, required: true },
  guildCount: { type: Number, default: 0 },
});

module.exports = model('BotStatus', BotStatusSchema, 'botStatus');
