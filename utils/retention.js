'use strict';

/**
 * retention.js
 * Löscht alte Daten nach den Fristen aus dem Dashboard (Einstellungen → Aufbewahrung). 0 = nie löschen.
 * Offene Vorgänge (Tickets, Meldungen, Bewerbungen, Support-Fälle) bleiben immer erhalten.
 */

const mongoose = require('mongoose');
const GuildConfig = require('../models/GuildConfig');
const ModerationEvent = require('../models/ModerationEvent');
const Warn = require('../models/warn');
const Ticket = require('../models/Ticket');
const TicketTranscript = require('../models/TicketTranscript');
const SupportCase = require('../models/SupportCase');
const DutyShift = require('../models/DutyShift');
const Application = require('../models/Application');
const Report = require('../models/Report');
const TeamRequest = require('../models/TeamRequest');
const InviteJoin = require('../models/InviteJoin');
const { every } = require('./scheduler');
const { logCriticalError } = require('./errorLogger');

const RUN_EVERY_MS = 6 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const CLOSED_APPLICATION = ['denied', 'hired', 'rejected', 'no_show'];

/** Feld in GuildConfig.retention → was gelöscht wird. */
const RULES = {
  moderationDays: (guildId, before) => [
    ModerationEvent.deleteMany({ guildId, createdAt: { $lt: before } }),
    Warn.deleteMany({ guildId, date: { $lt: before } }),
  ],
  ticketDays: (guildId, before) => [
    Ticket.deleteMany({ guildId, status: 'closed', closedAt: { $lt: before } }),
    TicketTranscript.deleteMany({ guildId, createdAt: { $lt: before } }),
    DutyShift.deleteMany({ guildId, endedAt: { $ne: null, $lt: before } }),
    SupportCase.deleteMany({ guildId, status: { $in: ['closed', 'cancelled'] }, createdAt: { $lt: before } }),
  ],
  applicationDays: (guildId, before) => [
    Application.deleteMany({ guildId, status: { $in: CLOSED_APPLICATION }, updatedAt: { $lt: before } }),
  ],
  reportDays: (guildId, before) => [
    Report.deleteMany({ guildId, status: { $in: ['done', 'rejected'] }, closedAt: { $lt: before } }),
    TeamRequest.deleteMany({ guildId, status: { $ne: 'open' }, closedAt: { $lt: before } }),
  ],
  changeLogDays: (guildId, before) => [
    // Collection gehört dem Web, der Bot hat kein Modell dafür
    mongoose.connection.collection('dashboardChanges').deleteMany({ guildId, createdAt: { $lt: before } }),
  ],
  leaverDays: (guildId, before) => [
    InviteJoin.deleteMany({ guildId, leftAt: { $ne: null, $lt: before } }),
  ],
};

async function runRetention(now = Date.now()) {
  const used = Object.keys(RULES).map((key) => ({ [`retention.${key}`]: { $gt: 0 } }));
  const guilds = await GuildConfig.find({ $or: used }, { guildId: 1, retention: 1 }).lean();
  for (const { guildId, retention } of guilds) {
    for (const [key, rule] of Object.entries(RULES)) {
      const days = retention[key];
      if (!Number.isInteger(days) || days < 1) continue;
      try {
        const results = await Promise.all(rule(guildId, new Date(now - days * DAY_MS)));
        const deleted = results.reduce((sum, r) => sum + r.deletedCount, 0);
        if (deleted) console.log(`[retention] ${guildId} ${key}: ${deleted} Einträge älter als ${days} Tage gelöscht`);
      } catch (err) {
        logCriticalError('retention', err, { guildId, key });
      }
    }
  }
}

const initRetention = () => every(RUN_EVERY_MS, 'retention', runRetention);

module.exports = { initRetention, runRetention };
