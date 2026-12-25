'use strict';
const { Schema, model } = require('mongoose');

// Kleinere Bereiche, ein Dokument je Server, jeder Bereich mit eigenem Web-Recht. Identisch zu lib/models/CommunityConfig.ts im Web-Repo.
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
  moderation: {
    logChannelId: { type: String, default: null },
    warnLevels: {
      type: [{ _id: false, count: Number, action: { type: String, enum: ['mute', 'kick', 'ban'] }, minutes: { type: Number, default: 60 } }],
      default: [],
    },
    warnExpireDays: { type: Number, default: 0 }, // 0 = nie
    reasons: { type: [String], default: [] },
    defaultReason: { type: String, default: '' },
    dm: {
      warn: { type: Boolean, default: true },
      mute: { type: Boolean, default: true },
      kick: { type: Boolean, default: true },
      ban: { type: Boolean, default: true },
      showModerator: { type: Boolean, default: false },
    },
    protectedRoleIds: { type: [String], default: [] }, // vor jeder Aktion geschützt
    noWarnRoleIds: { type: [String], default: [] },
    noMuteRoleIds: { type: [String], default: [] },
    noKickRoleIds: { type: [String], default: [] },
    noBanRoleIds: { type: [String], default: [] },
    trackManual: { type: Boolean, default: true }, // von Hand in Discord gemachte Aktionen werden zum Fall
  },
  appeals: {
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null },
  },
  feedback: { // Kummerkasten
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null },
    roleIds: { type: [String], default: [] }, // wer schreiben darf, leer = alle
    categories: { type: [String], default: [] },
    blockedUserIds: { type: [String], default: [] },
  },
  absences: {
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null },
    roleIds: { type: [String], default: [] }, // wer sich abmelden darf, leer = alle
    absentRoleId: { type: String, default: null }, // Rolle während der Abwesenheit
    maxDays: { type: Number, default: 0 }, // 0 = keine Grenze
  },
  team: {
    channelId: { type: String, default: null }, // Beiträge und Beförderungen
    leadChannelId: { type: String, default: null }, // Team-Verwarnungen, sieht nur die Leitung
    ranks: { type: [{ _id: false, roleId: String }], default: [] }, // Karriere-Stufen, die höchste zuerst
    warnDays: { type: Number, default: 0 }, // 0 = läuft nie ab
    maxWarnings: { type: Number, default: 0 }, // 0 = keine Grenze
    goals: {
      type: [{ _id: false, id: String, metric: String, target: Number, period: { type: String, enum: ['week', 'month'], default: 'week' }, perMember: { type: Boolean, default: false } }],
      default: [],
    },
  },
  calendar: {
    enabled: { type: Boolean, default: false }, // der Bot kündigt an und erinnert
    channelId: { type: String, default: null },
    noticeHours: { type: Number, default: 24 },
    remindMinutes: { type: Number, default: 15 },
    calendars: { type: [{ _id: false, id: String, name: String, color: { type: String, default: '#5865f2' }, channelId: { type: String, default: null } }], default: [] },
  },
  serverLog: {
    enabled: { type: Boolean, default: false },
    mode: { type: String, enum: ['channel', 'forum'], default: 'channel' },
    channelId: { type: String, default: null },
    categories: Object.fromEntries(['server', 'channels', 'roles', 'members', 'moderation', 'messages', 'voice', 'invites'].map((c) => [c, {
      enabled: { type: Boolean, default: true },
      channelId: { type: String, default: null }, // eigenes Ziel, leer = der gemeinsame Channel
    }])),
    ignoredChannelIds: { type: [String], default: [] },
    ignoredRoleIds: { type: [String], default: [] },
    ignoredUserIds: { type: [String], default: [] },
    ignoreBots: { type: Boolean, default: true },
    testRequested: { type: Boolean, default: false }, // Test-Eintrag aus dem Dashboard
    threads: { type: Object, default: {} }, // Forum-Posts je Kategorie, schreibt nur der Bot
  },
}, { timestamps: true });

module.exports = model('CommunityConfig', CommunityConfigSchema, 'communityConfig');
