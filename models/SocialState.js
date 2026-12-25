'use strict';
const { Schema, model } = require('mongoose');

// Was der Bot über einen Twitch- oder YouTube-Kanal eines Servers weiß. Schreibt nur der Bot, das Dashboard zeigt es.
// Identisch zu lib/models/SocialState.ts im Web-Repo.
const SocialStateSchema = new Schema({
  guildId: { type: String, required: true },
  creatorId: { type: String, required: true }, // id in CommunityConfig.social.creators
  account: { type: String, default: '' }, // so stand es in den Einstellungen, ändert es sich, beginnt alles neu
  accountId: { type: String, default: null },
  name: { type: String, default: '' },
  error: { type: String, enum: [null, 'notFound', 'twitchKeys', 'post'], default: null },
  since: { type: Date, default: null }, // ältere Videos werden nicht gemeldet
  seen: { type: [String], default: [] },
  stream: { type: Object, default: null }, // laufender Stream und alles, was der Bot dafür angelegt hat
  scheduleMessageId: { type: String, default: null },
  scheduleAt: { type: Date, default: null },
}, { timestamps: true });

SocialStateSchema.index({ guildId: 1, creatorId: 1 }, { unique: true });

module.exports = model('SocialState', SocialStateSchema, 'socialStates');
