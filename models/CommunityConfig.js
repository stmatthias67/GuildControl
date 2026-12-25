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
  social: { // Twitch und YouTube
    enabled: { type: Boolean, default: false },
    creators: {
      type: [{
        _id: false,
        id: String,
        platform: { type: String, enum: ['twitch', 'youtube'], default: 'youtube' },
        account: { type: String, default: '' }, // Name oder Link
        channelId: { type: String, default: null },
        pingRoleId: { type: String, default: null },
        text: { type: String, default: '' }, // Stream, leer = Standardtext
        videoText: { type: String, default: '' },
        videos: { type: Boolean, default: true }, // nur YouTube
        shorts: { type: Boolean, default: true },
        streams: { type: Boolean, default: true },
        games: { type: [String], default: [] }, // nur dann erwähnen, leer = immer
        keywords: { type: [String], default: [] },
        memberId: { type: String, default: null }, // bekommt liveRoleId, solange der Stream läuft
        liveRoleId: { type: String, default: null },
        event: { type: Boolean, default: false },
        infoCategoryId: { type: String, default: null }, // hier entstehen Info-Kanäle mit Titel, Zuschauern und Dauer
        vod: { type: Boolean, default: false }, // nur Twitch
        scheduleChannelId: { type: String, default: null }, // nur Twitch
      }],
      default: [],
    },
  },
  rewards: {
    enabled: { type: Boolean, default: false },
    tagRoleId: { type: String, default: null }, // trägt den Server-Tag
    statusRoleId: { type: String, default: null }, // nennt einen der Texte im Status
    statusTexts: { type: [String], default: [] },
    channelId: { type: String, default: null },
  },
  club: { // Mitglieder registrieren: Formular, Entscheidung, Name und Rolle
    enabled: { type: Boolean, default: false },
    panelChannelId: { type: String, default: null },
    title: { type: String, default: 'Registrierung' },
    text: { type: String, default: '' },
    questions: {
      type: [{ _id: false, id: String, label: String, type: { type: String, enum: ['short', 'long', 'select'], default: 'short' }, required: { type: Boolean, default: true }, placeholder: { type: String, default: '' }, options: { type: [String], default: [] } }],
      default: [],
    },
    nickname: { type: String, default: '{1}' }, // {1} = Antwort auf Frage 1, leer = Name bleibt
    roleId: { type: String, default: null },
    channelId: { type: String, default: null }, // hier entscheidet das Team
    autoAccept: { type: Boolean, default: false },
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
