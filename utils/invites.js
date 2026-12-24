'use strict';

/**
 * invites.js
 * Findet heraus, über welche Einladung jemand beigetreten ist.
 * Discord verrät das nicht direkt: Der Bot vergleicht die Zähler vor und nach dem Beitritt („Server verwalten“ nötig).
 */

const { EmbedBuilder } = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const InviteJoin = require('../models/InviteJoin');
const { COLORS } = require('./uiTheme');
const { logCatch } = require('./errorLogger');

const known = new Map();  // guildId → Map(code → { uses, maxUses, inviterId, deletedAt })
const queues = new Map(); // guildId → Promise, damit zwei Beitritte nicht denselben Stand vergleichen
const DELETED_VALID_MS = 10_000;

const snapshot = (invites) => new Map(invites.map((i) => [i.code, { uses: i.uses ?? 0, maxUses: i.maxUses ?? 0, inviterId: i.inviterId }]));

async function loadInvites(guild) {
  const invites = await guild.invites.fetch().catch(logCatch('invites.fetch'));
  if (invites) known.set(guild.id, snapshot(invites));
}

/** Die Einladung, deren Zähler gestiegen ist, oder die mit diesem Beitritt aufgebraucht und gelöscht wurde. */
function findUsedInvite(before, after, now = Date.now()) {
  for (const [code, invite] of after) {
    if (invite.uses > (before.get(code)?.uses ?? 0)) return { code, inviterId: invite.inviterId };
  }
  const usedUp = [...before].filter(([code, i]) => !after.has(code)
    && i.maxUses > 0 && i.uses + 1 >= i.maxUses
    && (!i.deletedAt || now - i.deletedAt < DELETED_VALID_MS));
  return usedUp.length === 1 ? { code: usedUp[0][0], inviterId: usedUp[0][1].inviterId } : null; // bei mehreren nicht raten
}

async function detect(guild) {
  const before = known.get(guild.id);
  const invites = await guild.invites.fetch().catch(logCatch('invites.fetch'));
  if (!invites) return null;
  const after = snapshot(invites);
  known.set(guild.id, after);
  if (!before) return null; // gerade erst eingeschaltet, es gibt noch keinen Vergleich
  return findUsedInvite(before, after) ?? (guild.vanityURLCode ? { code: guild.vanityURLCode, inviterId: null } : null);
}

const getInviteConfig = async (guildId) => (await CommunityConfig.findOne({ guildId }, { invites: 1 }).lean())?.invites;

async function handleInviteJoin(member) {
  const { guild } = member;
  if (member.user.bot) return;
  const cfg = await getInviteConfig(guild.id);
  if (!cfg?.enabled) return;

  const run = (queues.get(guild.id) ?? Promise.resolve()).then(() => detect(guild)).catch(logCatch('invites.detect'));
  queues.set(guild.id, run);
  const used = await run;

  await InviteJoin.updateOne(
    { guildId: guild.id, userId: member.id },
    { $set: { inviterId: used?.inviterId ?? null, code: used?.code ?? null, joinedAt: new Date(), leftAt: null } },
    { upsert: true }
  );
  if (!cfg.channelId) return;
  const channel = await guild.channels.fetch(cfg.channelId).catch(logCatch('invites.fetchChannel'));
  if (!channel?.isTextBased()) return;
  let text = `📥 ${member} ist beigetreten, die Einladung ließ sich nicht feststellen.`;
  if (used?.inviterId) {
    const { active } = await countInvites(guild.id, used.inviterId);
    text = `📥 ${member} wurde von <@${used.inviterId}> eingeladen (Einladungen: ${active})`;
  } else if (used) {
    text = `📥 ${member} ist über die Einladung \`${used.code}\` beigetreten.`;
  }
  await channel.send({ embeds: [new EmbedBuilder().setColor(COLORS.primary).setDescription(text)] }).catch(logCatch('invites.send'));
}

async function handleInviteLeave(member) {
  await InviteJoin.updateOne({ guildId: member.guild.id, userId: member.id }, { $set: { leftAt: new Date() } });
}

/** active = noch auf dem Server, left = wieder gegangen */
async function countInvites(guildId, inviterId) {
  const [active, left] = await Promise.all([
    InviteJoin.countDocuments({ guildId, inviterId, leftAt: null }),
    InviteJoin.countDocuments({ guildId, inviterId, leftAt: { $ne: null } }),
  ]);
  return { active, left };
}

async function initInvites(client) {
  const configs = await CommunityConfig.find({ 'invites.enabled': true }, { guildId: 1 }).lean();
  for (const { guildId } of configs) {
    const guild = client.guilds.cache.get(guildId);
    if (guild) await loadInvites(guild);
  }
}

module.exports = {
  initInvites, loadInvites, handleInviteJoin, handleInviteLeave, countInvites, findUsedInvite,
  onInviteCreate: (invite) => known.get(invite.guild?.id)?.set(invite.code, { uses: invite.uses ?? 0, maxUses: invite.maxUses ?? 0, inviterId: invite.inviterId }),
  // Nicht sofort vergessen: Bei der letzten Nutzung kommt das Löschen vor dem Beitritt an.
  onInviteDelete: (invite) => {
    const entry = known.get(invite.guild?.id)?.get(invite.code);
    if (entry) entry.deletedAt = Date.now();
  },
};
