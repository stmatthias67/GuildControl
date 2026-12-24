'use strict';

/**
 * welcome.js
 * Begrüßung, Auto-Rollen, Willkommens-DM und Abschied nach WelcomeConfig (Dashboard).
 */

const WelcomeConfig = require('../models/WelcomeConfig');
const { fillPlaceholders, buildEmbed } = require('./messageTemplate');
const { isAutoAssignable } = require('./autoRole');
const PendingRole = require('../models/PendingRole');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const ROLE_CHECK_MS = 15_000;

function buildMessage(section, vars, avatarUrl) {
  const embed = section.embed?.enabled
    ? buildEmbed({ ...section.embed, thumbnail: section.embed.thumbnail ? avatarUrl : null }, vars)
    : null;
  const content = fillPlaceholders(section.message, vars);
  if (!content && !embed) return null;
  return { content: content || undefined, embeds: embed ? [embed] : [] };
}

async function sendTo(guild, channelId, payload, userId) {
  if (!channelId || !payload) return;
  const channel = await guild.channels.fetch(channelId).catch(logCatch('welcome.fetchChannel'));
  if (!channel?.isTextBased()) return;
  await channel.send({ ...payload, allowedMentions: { users: [userId] } }).catch(logCatch('welcome.send'));
}

async function addAutoRole(member, roleId) {
  const role = member.guild.roles.cache.get(roleId);
  if (!isAutoAssignable(role)) {
    console.warn(`[welcome] Auto-Rolle ${roleId} übersprungen: fehlt, zu hoch oder mit Team-Rechten`);
    return;
  }
  await member.roles.add(role, 'GuildControl: Auto-Rolle').catch(logCatch('welcome.autoRole'));
}

async function handleJoin(member) {
  if (member.user.bot) return;
  const cfg = await WelcomeConfig.findOne({ guildId: member.guild.id }).lean();
  if (!cfg?.enabled || !cfg.welcome?.enabled) return;

  const { welcome } = cfg;
  const vars = {
    user: member.toString(),
    username: member.user.username,
    server: member.guild.name,
    membercount: String(member.guild.memberCount),
  };

  for (const { roleId, delay } of welcome.autoRoles ?? []) {
    if (delay > 0) await PendingRole.create({ guildId: member.guild.id, userId: member.id, roleId, runAt: new Date(Date.now() + delay * 1000) });
    else await addAutoRole(member, roleId);
  }

  await sendTo(member.guild, welcome.channelId, buildMessage(welcome, vars, member.displayAvatarURL()), member.id);

  if (welcome.dm?.enabled && welcome.dm.message) {
    await member.send(fillPlaceholders(welcome.dm.message, vars)).catch(logCatch('welcome.dm')); // DMs dürfen gesperrt sein
  }
}

/** Vergibt fällige Auto-Rollen mit Wartezeit, auch die aus der Zeit vor einem Neustart. */
async function assignDueRoles(client) {
  for (const due of await PendingRole.find({ runAt: { $lte: new Date() } }).limit(200).lean()) {
    const guild = client.guilds.cache.get(due.guildId);
    if (guild && !guild.available) continue; // Discord-Störung: später noch einmal
    try {
      if (guild) await addAutoRole(await guild.members.fetch(due.userId), due.roleId);
    } catch (err) {
      logCatch('welcome.pendingRole')(err);
      if (err.code !== 10007) continue; // 10007 = Mitglied ist weg, alles andere später noch einmal
    }
    await PendingRole.deleteOne({ _id: due._id });
  }
}

const initPendingRoles = (client) => every(ROLE_CHECK_MS, 'welcome.pendingRoles', () => assignDueRoles(client));

async function handleLeave(member) {
  if (member.user.bot) return;
  const cfg = await WelcomeConfig.findOne({ guildId: member.guild.id }).lean();
  if (!cfg?.enabled || !cfg.farewell?.enabled) return;

  // Name statt Erwähnung: Wer weg ist, wird in Discord oft nur noch als ID angezeigt.
  const vars = {
    user: `**${member.user.username}**`,
    username: member.user.username,
    server: member.guild.name,
    membercount: String(member.guild.memberCount),
  };
  await sendTo(member.guild, cfg.farewell.channelId, buildMessage(cfg.farewell, vars), member.id);
}

module.exports = { handleJoin, handleLeave, buildMessage, assignDueRoles, initPendingRoles };
