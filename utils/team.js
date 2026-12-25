'use strict';

/**
 * team.js
 * Beiträge, Team-Verwarnungen und Beförderungen entstehen im Dashboard. Hier sagt der Bot nur Bescheid:
 * im Team-Channel und bei Verwarnungen und Beförderungen auch per DM.
 */

const { EmbedBuilder } = require('discord.js');
const TeamEntry = require('../models/TeamEntry');
const { getCommunity } = require('./communityConfig');
const { COLORS } = require('./uiTheme');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const SYNC_MS = 20_000;

const activeWarnings = (guildId, userId) => TeamEntry.countDocuments({
  guildId, userId, kind: 'warning', revokedAt: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
});

function describeRank({ fromRoleId, toRoleId }, ranks) {
  if (!toRoleId) return { title: '👋 Nicht mehr im Team', color: COLORS.neutral };
  if (!fromRoleId) return { title: '🎉 Neu im Team', color: COLORS.success };
  const place = (roleId) => ranks.findIndex((r) => r.roleId === roleId); // die höchste Stufe steht oben
  return place(toRoleId) < place(fromRoleId) ? { title: '⬆️ Beförderung', color: COLORS.success } : { title: '⬇️ Neue Stufe', color: COLORS.warning };
}

async function announce(client, entry) {
  const guild = client.guilds.cache.get(entry.guildId);
  if (!guild) return;
  const { team } = await getCommunity(guild.id);
  const embed = new EmbedBuilder().setTimestamp(entry.createdAt);
  let content = '';
  let mentions = [];

  if (entry.kind === 'post') {
    embed.setColor(COLORS.primary).setTitle(entry.title.slice(0, 256)).setDescription(entry.text.slice(0, 4000)).addFields({ name: 'Von', value: `<@${entry.actorId}>` });
    if (entry.ping) {
      mentions = team.ranks.map((r) => r.roleId);
      content = mentions.map((id) => `<@&${id}>`).join(' ').slice(0, 2000);
    }
  } else if (entry.kind === 'rank') {
    const { title, color } = describeRank(entry, team.ranks);
    embed.setColor(color).setTitle(title).setDescription(`<@${entry.userId}>`);
    if (entry.fromRoleId) embed.addFields({ name: 'Vorher', value: `<@&${entry.fromRoleId}>`, inline: true });
    if (entry.toRoleId) embed.addFields({ name: 'Jetzt', value: `<@&${entry.toRoleId}>`, inline: true });
    if (entry.text) embed.addFields({ name: 'Grund', value: entry.text.slice(0, 1024) });
  } else {
    const count = await activeWarnings(guild.id, entry.userId);
    embed.setColor(COLORS.danger).setTitle('⚠️ Team-Verwarnung').setDescription(`<@${entry.userId}>`).addFields(
      { name: 'Grund', value: entry.text.slice(0, 1024) || '–' },
      { name: 'Aktive Verwarnungen', value: team.maxWarnings ? `${count} / ${team.maxWarnings}` : String(count), inline: true },
    );
    if (entry.expiresAt) embed.addFields({ name: 'Gilt bis', value: `<t:${Math.floor(entry.expiresAt.getTime() / 1000)}:D>`, inline: true });
    if (team.maxWarnings && count >= team.maxWarnings) embed.setFooter({ text: 'Die Höchstzahl ist erreicht. Bitte entscheidet, wie es weitergeht.' });
  }

  // Verwarnungen gehen in den eigenen Channel der Leitung, nie in den allgemeinen Team-Channel
  const channel = guild.channels.cache.get(entry.kind === 'warning' ? team.leadChannelId : team.channelId);
  await channel?.send({ content, embeds: [embed], allowedMentions: { roles: mentions } }).catch(logCatch('team.send'));
  if (entry.userId) {
    const user = await client.users.fetch(entry.userId).catch(logCatch('team.fetchUser'));
    // In einer DM sind Rollen vom Server nicht lesbar, deshalb mit Namen
    const role = entry.toRoleId && guild.roles.cache.get(entry.toRoleId)?.name;
    const dm = new EmbedBuilder(embed.data).setDescription(guild.name).setFields(
      ...(role ? [{ name: 'Jetzt', value: role }] : []), ...(entry.text ? [{ name: 'Grund', value: entry.text.slice(0, 1024) }] : []),
    ).setFooter(null);
    await user?.send({ embeds: [dm] }).catch(logCatch('team.dm'));
  }
}

async function syncTeam(client) {
  for (const entry of await TeamEntry.find({ syncPending: true }).sort({ _id: 1 }).limit(50)) {
    await TeamEntry.updateOne({ _id: entry._id }, { $set: { syncPending: false } });
    await runInGuild(entry.guildId, () => announce(client, entry)).catch(logCatch('team.sync'));
  }
}

const initTeam = (client) => every(SYNC_MS, 'team.sync', () => syncTeam(client));

module.exports = { describeRank, initTeam };
