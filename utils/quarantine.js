'use strict';

/**
 * quarantine.js
 * Quarantäne: Die Person verliert ihre Rollen und bekommt eine Rolle, die keinen Channel sieht. Der Bot merkt sich die
 * alten Rollen, hält die Quarantäne auch nach einem neuen Beitritt aufrecht und gibt am Ende alles zurück.
 */

const Quarantine = require('../models/Quarantine');
const ModerationEvent = require('../models/ModerationEvent');
const { ignoreCode } = require('./moderation');
const { logCatch } = require('./errorLogger');

/** Sperrt die Rolle in jedem Channel aus, in dem noch nichts für sie eingestellt ist. */
async function hideChannels(guild, roleId) {
  const open = guild.channels.cache.filter((c) => c.permissionOverwrites && !c.permissionOverwrites.cache.has(roleId));
  for (const channel of open.values()) {
    await channel.permissionOverwrites.edit(roleId, { ViewChannel: false, Connect: false }, { reason: 'Quarantäne' }).catch(logCatch('quarantine.channel'));
  }
}

async function quarantine(member, roleId, { by, reason }) {
  const { guild } = member;
  if (!guild.roles.cache.has(roleId)) throw new Error('Die Quarantäne-Rolle fehlt');
  const mine = member.roles.cache.filter((r) => r.id !== guild.id && r.id !== roleId);
  const keep = mine.filter((r) => !r.editable || r.managed);
  // Schon in Quarantäne: die zuerst gemerkten Rollen behalten
  await Quarantine.updateOne(
    { guildId: guild.id, userId: member.id },
    { $setOnInsert: { roleIds: mine.filter((r) => !keep.has(r.id)).map((r) => r.id), reason, by } },
    { upsert: true }
  );
  await member.roles.set([...keep.keys(), roleId], `Quarantäne: ${reason}`.slice(0, 500));
  if (member.voice?.channelId) await member.voice.disconnect('Quarantäne').catch(logCatch('quarantine.voice'));
  await hideChannels(guild, roleId);
  await ModerationEvent.create({ guildId: guild.id, type: 'protection', actorId: by, targetId: member.id, reason: `Quarantäne: ${reason}`, source: 'auto' }).catch(logCatch('quarantine.event'));
}

/** @returns {Promise<boolean>} false, wenn die Person nicht in Quarantäne war */
async function release(guild, userId, roleId, by) {
  const doc = await Quarantine.findOneAndDelete({ guildId: guild.id, userId });
  const member = await guild.members.fetch(userId).catch(ignoreCode(10007));
  const inRole = Boolean(roleId && member?.roles.cache.has(roleId));
  if (!doc && !inRole) return false;
  if (member) {
    const back = (doc?.roleIds ?? []).filter((id) => guild.roles.cache.get(id)?.editable);
    await member.roles.set([...new Set([...member.roles.cache.filter((r) => r.id !== guild.id && r.id !== roleId).keys(), ...back])], 'Quarantäne beendet');
  }
  await ModerationEvent.create({ guildId: guild.id, type: 'protection', actorId: by, targetId: userId, reason: 'Quarantäne beendet', source: 'bot' }).catch(logCatch('quarantine.event'));
  return true;
}

/** Wer den Server verlässt und wiederkommt, bleibt in Quarantäne. */
async function keepQuarantined(member, roleId) {
  if (!roleId || !await Quarantine.exists({ guildId: member.guild.id, userId: member.id })) return false;
  await member.roles.add(roleId, 'Quarantäne').catch(logCatch('quarantine.rejoin'));
  return true;
}

module.exports = { quarantine, release, keepQuarantined, hideChannels };
