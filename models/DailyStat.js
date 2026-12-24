'use strict';
const { Schema, model } = require('mongoose');

// Bot-intern: Tageszähler für den Wochen-Report.
const DailyStatSchema = new Schema({
  guildId: { type: String, required: true },
  day: { type: String, required: true }, // JJJJ-MM-TT (UTC)
  joins: { type: Number, default: 0 },
  leaves: { type: Number, default: 0 },
  messages: { type: Number, default: 0 },
  createdAt: { type: Date, expires: '90d' }, // ältere Zähler braucht niemand mehr
});

DailyStatSchema.index({ guildId: 1, day: 1 }, { unique: true });

module.exports = model('DailyStat', DailyStatSchema, 'dailyStats');
