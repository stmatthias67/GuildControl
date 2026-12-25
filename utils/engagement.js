'use strict';

/**
 * engagement.js
 * Laufende Umfragen. Sie liegen in EngagementConfig, damit sie einen Neustart überleben;
 * abgegebene Stimmen sind die Reaktionen an der Discord-Nachricht. Giveaways stehen in giveaways.js.
 */

const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const EngagementConfig = require('../models/EngagementConfig');
const { COLORS } = require('./uiTheme');
const { every } = require('./scheduler');
const { logCriticalError } = require('./errorLogger');

const TICK_MS = 30 * 1000;
const KEEP_ENDED_MS = 30 * 24 * 60 * 60 * 1000;
// Kanal/Nachricht weg oder Zugriff entzogen: Ein weiterer Versuch bringt nichts.
const GONE_CODES = new Set([10003, 10008, 50001, 50013]);

const getEngagement = (guildId) => EngagementConfig.findOne({ guildId }).lean();

/** Darf das Mitglied Giveaways bzw. Umfragen anlegen? */
function isManager(member, roleIds = []) {
  return member.permissions.has(PermissionFlagsBits.ManageGuild)
    || roleIds.some((id) => member.roles.cache.has(id));
}

async function savePoll(guildId, poll) {
  await EngagementConfig.updateOne({ guildId }, { $push: { activePolls: poll } }, { upsert: true });
}

// ── Umfragen ─────────────────────────────────────────────────────────────────

function buildPollResult(title, options) {
  const total = options.reduce((sum, o) => sum + o.votes, 0);
  const top = Math.max(...options.map((o) => o.votes));
  const winners = options.filter((o) => o.votes === top).map((o) => `**${o.label}**`);
  const lines = options.map((o) => {
    const pct = total > 0 ? Math.round((o.votes / total) * 100) : 0;
    const bars = Math.round(pct / 5);
    return `${o.emoji} **${o.label}**\n\`${'█'.repeat(bars)}${'░'.repeat(20 - bars)}\` ${pct}% (${o.votes} Stimmen)`;
  });
  const verdict = winners.length === 1
    ? `🏆 Gewinner: ${winners[0]} mit **${top}** Stimme(n)`
    : `🤝 Gleichstand: ${winners.join(', ')} mit je **${top}** Stimme(n)`;

  return new EmbedBuilder()
    .setTitle(`📊 Ergebnis: ${title}`.slice(0, 256))
    .setDescription((total === 0 ? '😔 Niemand hat abgestimmt.' : `${lines.join('\n\n')}\n\n${verdict}`).slice(0, 4096))
    .setColor(COLORS.success)
    .setFooter({ text: `${total} Stimmen gesamt` })
    .setTimestamp();
}

async function fetchMessage(client, entry) {
  const channel = await client.channels.fetch(entry.channelId);
  return channel.messages.fetch({ message: entry.messageId, force: true });
}

async function endPoll(client, guildId, poll) {
  const votes = {};
  try {
    const message = await fetchMessage(client, poll);
    const options = poll.options.map((o) => ({
      ...o,
      votes: Math.max(0, (message.reactions.cache.get(o.emoji)?.count ?? 1) - 1), // eigene Reaktion des Bots abziehen
    }));
    options.forEach((o, i) => { votes[`activePolls.$.options.${i}.votes`] = o.votes; });
    await message.edit({ embeds: [buildPollResult(poll.title, options)] });
  } catch (err) {
    if (!GONE_CODES.has(err.code)) throw err; // nächster Tick versucht es erneut
    console.warn(`[engagement] Umfrage ${poll.id} nicht mehr erreichbar (${err.code})`);
  }
  await EngagementConfig.updateOne(
    { guildId, 'activePolls.id': poll.id },
    { $set: { ...votes, 'activePolls.$.ended': true } },
  );
}

// ── Scheduler ────────────────────────────────────────────────────────────────

const isDue = (entry, now) => !entry.ended && entry.endAt && entry.endAt <= now;

async function runTick(client, now = new Date()) {
  const due = { $elemMatch: { ended: false, endAt: { $lte: now } } };
  const configs = await EngagementConfig.find({ activePolls: due }).lean();

  for (const cfg of configs) {
    if (!client.guilds.cache.has(cfg.guildId)) continue; // Bot entfernt oder Server gerade nicht erreichbar
    for (const poll of cfg.activePolls.filter((p) => isDue(p, now))) {
      await endPoll(client, cfg.guildId, poll)
        .catch((err) => logCriticalError('engagement.end', err, { guildId: cfg.guildId, id: poll.id }));
    }
    const old = { ended: true, endAt: { $lt: new Date(now - KEEP_ENDED_MS) } };
    await EngagementConfig.updateOne({ guildId: cfg.guildId }, { $pull: { activePolls: old } });
  }
}

// Läuft sofort los und holt nach, was während einer Auszeit abgelaufen ist.
const initEngagementScheduler = (client) => every(TICK_MS, 'engagement.tick', () => runTick(client));

module.exports = {
  getEngagement, isManager, savePoll, buildPollResult, runTick, initEngagementScheduler,
};
