'use strict';

/**
 * rewards.js
 * Belohnungen: eine Rolle für Mitglieder, die den Server-Tag tragen oder den Server in ihrem Status nennen.
 * Der Status kommt nur an, wenn „Presence Intent“ im Developer Portal an ist und PRESENCE_INTENT=1 in der .env steht.
 */

const { ActivityType, EmbedBuilder } = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const { getCommunity } = require('./communityConfig');
const { isAutoAssignable } = require('./autoRole');
const { runInGuild } = require('./guildContext');
const { COLORS } = require('./uiTheme');
const { UNITS } = require('./duration');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

/**
 * Welche Belohnungs-Rollen stehen jemandem zu? true = ja, false = nein, null = gerade nicht erkennbar (offline).
 * Bei derselben Rolle für beides reicht eins davon.
 */
function dueRoles(rewards, { hasTag, status }) {
  const checks = [
    [rewards.tagRoleId, hasTag],
    [rewards.statusRoleId, status === null ? null : rewards.statusTexts.some((text) => status.toLowerCase().includes(text.toLowerCase()))],
  ].filter(([roleId]) => roleId);
  const due = new Map();
  for (const [roleId, ok] of checks) {
    const before = due.has(roleId) ? due.get(roleId) : false;
    due.set(roleId, before || ok ? true : before === null || ok === null ? null : false);
  }
  return due;
}

function statusOf({ presence }) {
  if (!presence || presence.status === 'offline') return null;
  return presence.activities.find((a) => a.type === ActivityType.Custom)?.state ?? '';
}

async function applyRewards(member) {
  if (member.user.bot) return;
  const { rewards } = await getCommunity(member.guild.id);
  if (!rewards.enabled) return;
  const tag = member.user.primaryGuild;
  const due = dueRoles(rewards, { hasTag: tag?.identityEnabled === true && tag.identityGuildId === member.guild.id, status: statusOf(member) });
  for (const [roleId, ok] of due) {
    const role = member.guild.roles.cache.get(roleId);
    if (ok === null || !isAutoAssignable(role) || member.roles.cache.has(roleId) === ok) continue;
    await member.roles[ok ? 'add' : 'remove'](role, 'Belohnung für Werbung');
    const channel = ok && member.guild.channels.cache.get(rewards.channelId);
    if (channel) {
      await channel.send({
        embeds: [new EmbedBuilder().setColor(COLORS.success).setDescription(`💜 ${member} zeigt unseren Server und bekommt dafür die Rolle ${role}. Danke!`)],
        allowedMentions: { users: [member.id] },
      }).catch(logCatch('rewards.thanks'));
    }
  }
}

const reward = (member) => runInGuild(member.guild.id, () => applyRewards(member)).catch(logCatch('rewards.apply'));

/** Holt nach, was während einer Pause des Bots passiert ist. */
async function sweep(client) {
  for (const { guildId } of await CommunityConfig.find({ 'rewards.enabled': true }, { guildId: 1 }).lean()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    const members = await guild.members.fetch({ withPresences: guild.client.options.intents.has('GuildPresences') }).catch(logCatch('rewards.fetch'));
    for (const member of members?.values() ?? []) await reward(member);
  }
}

const initRewards = (client) => every(UNITS.h, 'rewards.sweep', () => sweep(client));

module.exports = { dueRoles, initRewards, reward };
