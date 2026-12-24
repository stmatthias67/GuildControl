'use strict';

/**
 * engagement.js
 * Laufende Umfragen und Giveaways. Sie liegen in EngagementConfig, damit sie einen Neustart überleben;
 * abgegebene Stimmen und Teilnahmen sind die Reaktionen an der Discord-Nachricht.
 */

const { randomInt } = require('crypto');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const EngagementConfig = require('../models/EngagementConfig');
const User = require('../models/User');
const { COLORS } = require('./uiTheme');
const { logCatch, logCriticalError } = require('./errorLogger');

const GIVEAWAY_EMOJI = '🎉';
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

async function saveGiveaway(guildId, giveaway) {
  await EngagementConfig.updateOne({ guildId }, { $push: { activeGiveaways: giveaway } }, { upsert: true });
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

// ── Giveaways ────────────────────────────────────────────────────────────────

/** Zieht zufällig bis zu `count` Einträge, für die `isEligible` true liefert. */
async function drawWinners(userIds, count, isEligible) {
  const pool = [...userIds];
  const winners = [];
  while (pool.length && winners.length < count) {
    const [id] = pool.splice(randomInt(pool.length), 1);
    if (await isEligible(id)) winners.push(id);
  }
  return winners;
}

async function fetchEntrants(message) {
  const reaction = message.reactions.cache.get(GIVEAWAY_EMOJI);
  const ids = [];
  let after;
  while (reaction) {
    const page = await reaction.users.fetch({ limit: 100, after });
    ids.push(...page.filter((u) => !u.bot).keys());
    if (page.size < 100) break;
    after = page.lastKey();
  }
  return ids;
}

/** @returns {Promise<string[]|null>} Gewinner-IDs oder null, wenn schon beendet */
async function endGiveaway(client, guildId, giveaway) {
  let message = null;
  let winners = [];
  try {
    message = await fetchMessage(client, giveaway);
    const { guild } = message;
    winners = await drawWinners(await fetchEntrants(message), giveaway.winnerCount, async (userId) => {
      const member = await guild.members.fetch(userId).catch(logCatch('engagement.fetchMember'));
      if (!member) return false;
      if (giveaway.requiredRoleIds?.length && !giveaway.requiredRoleIds.some((id) => member.roles.cache.has(id))) return false;
      if (!giveaway.requiredLevel) return true;
      const user = await User.findOne({ guildId, userId }).lean();
      return (user?.level ?? 0) >= giveaway.requiredLevel;
    });
  } catch (err) {
    if (!GONE_CODES.has(err.code)) throw err;
    console.warn(`[engagement] Giveaway ${giveaway.id} nicht mehr erreichbar (${err.code})`);
  }

  // Erst speichern, dann verkünden: So wird nie zweimal gezogen (Timer und /giveaway beenden gleichzeitig).
  const claimed = await EngagementConfig.updateOne(
    { guildId, activeGiveaways: { $elemMatch: { id: giveaway.id, ended: false } } },
    { $set: { 'activeGiveaways.$.ended': true, 'activeGiveaways.$.winnerIds': winners } },
  );
  if (!claimed.modifiedCount) return null;
  if (!message) return winners;

  const mentions = winners.map((id) => `<@${id}>`).join(', ');
  const embed = EmbedBuilder.from(message.embeds[0])
    .setColor(COLORS.neutral)
    .setTitle(`🎉 Beendet: ${giveaway.prize}`.slice(0, 256))
    .addFields({ name: 'Gewinner', value: (mentions || 'Niemand hat die Bedingungen erfüllt.').slice(0, 1024) });
  await message.edit({ embeds: [embed] }).catch(logCatch('engagement.giveawayEdit'));
  await message.reply({
    content: (winners.length ? `🎉 Glückwunsch ${mentions}! Ihr habt **${giveaway.prize}** gewonnen.` : `😔 Kein Gewinner für **${giveaway.prize}**.`).slice(0, 2000),
    allowedMentions: { users: winners, repliedUser: false },
  }).catch(logCatch('engagement.giveawayReply'));
  return winners;
}

// ── Scheduler ────────────────────────────────────────────────────────────────

const isDue = (entry, now) => !entry.ended && entry.endAt && entry.endAt <= now;

async function runTick(client, now = new Date()) {
  const due = { $elemMatch: { ended: false, endAt: { $lte: now } } };
  const configs = await EngagementConfig.find({ $or: [{ activePolls: due }, { activeGiveaways: due }] }).lean();

  for (const cfg of configs) {
    if (!client.guilds.cache.has(cfg.guildId)) continue; // Bot entfernt oder Server gerade nicht erreichbar
    const jobs = [
      ...cfg.activePolls.filter((p) => isDue(p, now)).map((p) => [endPoll, p]),
      ...cfg.activeGiveaways.filter((g) => isDue(g, now)).map((g) => [endGiveaway, g]),
    ];
    for (const [end, entry] of jobs) {
      await end(client, cfg.guildId, entry)
        .catch((err) => logCriticalError('engagement.end', err, { guildId: cfg.guildId, id: entry.id }));
    }
    const old = { ended: true, endAt: { $lt: new Date(now - KEEP_ENDED_MS) } };
    await EngagementConfig.updateOne({ guildId: cfg.guildId }, { $pull: { activePolls: old, activeGiveaways: old } });
  }
}

function initEngagementScheduler(client) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runTick(client);
    } catch (err) {
      logCriticalError('engagement.tick', err);
    } finally {
      running = false;
    }
  };
  tick(); // direkt nach dem Start nachholen, was während der Auszeit abgelaufen ist
  setInterval(tick, TICK_MS);
}

module.exports = {
  GIVEAWAY_EMOJI, getEngagement, isManager, savePoll, saveGiveaway,
  buildPollResult, drawWinners, endGiveaway, runTick, initEngagementScheduler,
};
