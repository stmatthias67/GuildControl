'use strict';
const { Schema, model } = require('mongoose');

// Meldungen, Einladungs-Tracking und Wochen-Report. Identisch zu lib/models/CommunityConfig.ts im Web-Repo.
const CommunityConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true },
  reports: {
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null },
    pingRoleId: { type: String, default: null },
  },
  invites: {
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null }, // leer = nur zählen, keine Nachricht
  },
  weeklyReport: {
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null },
    weekday: { type: Number, default: 1, min: 0, max: 6 }, // 0 = Sonntag
    hour: { type: Number, default: 9, min: 0, max: 23 },
    lastSentAt: { type: Date, default: null }, // schreibt nur der Bot
  },
}, { timestamps: true });

module.exports = model('CommunityConfig', CommunityConfigSchema, 'communityConfig');
