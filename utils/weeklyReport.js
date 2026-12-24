'use strict';

/**
 * weeklyReport.js
 * Schickt einmal pro Woche einen Überblick in den eingestellten Kanal (Dashboard: Statistiken).
 */

const { EmbedBuilder } = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const ModerationEvent = require('../models/ModerationEvent');
const Ticket = require('../models/Ticket');
const Application = require('../models/Application');
const Report = require('../models/Report');
const { sumDays, flush } = require('./dailyStats');
const { getTimeZone } = require('./guildContext');
const { zonedParts } = require('./zonedTime');
const { every } = require('./scheduler');
const { COLORS } = require('./uiTheme');
const { logCriticalError } = require('./errorLogger');

const CHECK_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/** Fällig ab der eingestellten Uhrzeit, damit ein Neustart zur falschen Minute den Report nicht ausfallen lässt. */
function isDue({ weekday, hour, lastSentAt }, timeZone, now = new Date()) {
  const local = zonedParts(now, timeZone);
  return local.weekday === weekday && local.hour >= hour && (!lastSentAt || now - lastSentAt > DAY_MS);
}

async function buildReport(guild) {
  const createdAt = { $gte: new Date(Date.now() - 7 * DAY_MS) };
  const where = { guildId: guild.id, createdAt };
  await flush();
  const [stats, moderation, tickets, applications, reports] = await Promise.all([
    sumDays(guild.id, 7),
    ModerationEvent.countDocuments(where),
    Ticket.countDocuments(where),
    Application.countDocuments(where),
    Report.countDocuments(where),
  ]);
  const field = (name, value) => ({ name, value: String(value), inline: true });
  return new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle('📊 Wochen-Report')
    .setDescription('Das ist in den letzten 7 Tagen passiert:')
    .addFields(
      field('Mitglieder', guild.memberCount),
      field('Beitritte', stats.joins),
      field('Austritte', stats.leaves),
      field('Nachrichten', stats.messages),
      field('Moderationsaktionen', moderation),
      field('Neue Tickets', tickets),
      field('Neue Bewerbungen', applications),
      field('Neue Meldungen', reports),
    )
    .setTimestamp();
}

async function sendDueReports(client) {
  const configs = await CommunityConfig.find({ 'weeklyReport.enabled': true, 'weeklyReport.channelId': { $ne: null } }).lean();
  for (const { guildId, weeklyReport } of configs) {
    try {
      const guild = client.guilds.cache.get(guildId);
      if (!guild?.available || !isDue(weeklyReport, await getTimeZone(guildId))) continue;
      const channel = await guild.channels.fetch(weeklyReport.channelId);
      // Erst vormerken, dann senden: lieber ein Report weniger als derselbe alle fünf Minuten.
      await CommunityConfig.updateOne({ guildId }, { $set: { 'weeklyReport.lastSentAt': new Date() } });
      await channel.send({ embeds: [await buildReport(guild)] });
    } catch (err) {
      logCriticalError('weeklyReport', err, { guildId });
    }
  }
}

const initWeeklyReport = (client) => every(CHECK_MS, 'weeklyReport.check', () => sendDueReports(client));

module.exports = { initWeeklyReport, isDue, buildReport, sendDueReports };
