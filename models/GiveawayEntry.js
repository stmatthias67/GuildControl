'use strict';
const { Schema, model } = require('mongoose');

// Eine Teilnahme. Identisch zu lib/models/GiveawayEntry.ts im Web-Repo.
const GiveawayEntrySchema = new Schema({
  giveawayId: { type: String, required: true },
  guildId: { type: String, required: true }, // Server, auf dem geklickt wurde
  userId: { type: String, required: true },
  answers: { type: [{ _id: false, label: String, value: String }], default: [] },
}, { timestamps: true });

GiveawayEntrySchema.index({ giveawayId: 1, userId: 1 }, { unique: true });

module.exports = model('GiveawayEntry', GiveawayEntrySchema, 'giveawayEntries');
