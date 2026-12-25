'use strict';

/**
 * guard.js
 * Schutz vor fremden Webhooks, fremden Bots, gefährlichen Rechten und Massen-Löschungen (Anti-Nuke).
 * Grundlage ist das Audit-Log von Discord, der Bot braucht dafür „Audit-Log anzeigen“.
 * Modus je Schutz: off, log (nur protokollieren) oder active (eingreifen).
 */

const { AuditLogEvent, PermissionsBitField, PermissionFlagsBits: P } = require('discord.js');
const ModerationEvent = require('../models/ModerationEvent');
const { getConfig, hasBypass, logSecurityEvent, activateLockdown } = require('./securityManager');
const { quarantine } = require('./quarantine');
const { restore } = require('./restore');
const { logCatch } = require('./errorLogger');

const DESTRUCTIVE = [
  AuditLogEvent.ChannelDelete, AuditLogEvent.RoleDelete, AuditLogEvent.MemberBanAdd,
  AuditLogEvent.MemberKick, AuditLogEvent.MemberPrune,
];

const DELETIONS = [AuditLogEvent.ChannelDelete, AuditLogEvent.RoleDelete];
const HOUR_MS = 60 * 60_000;
const HOT_MS = 5 * 60_000; // so lange gilt jemand nach dem Alarm als Angreifer

// Wer eines davon bekommt, kann den Server übernehmen oder zerstören
const GRAVE = [
  P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.ManageWebhooks, P.BanMembers, P.KickMembers, P.MentionEveryone,
].reduce((sum, bit) => sum | bit, 0n);

const deletedBy = new Map(); // `${guildId}:${userId}` → [{ id, at }] gelöschte Channels und Rollen
const hotUntil = new Map(); // `${guildId}:${userId}` → Zeitpunkt

const recentActions = new Map(); // `${guildId}:${userId}` → Zeitpunkte

/** Zählt die Aktionen im Zeitfenster. Ist die Grenze erreicht, beginnt die Zählung neu. */
function countActions(key, amount, { maxActions, intervalMs }, now = Date.now()) {
  const times = (recentActions.get(key) ?? []).filter((t) => now - t < intervalMs);
  for (let i = 0; i < Math.min(amount, maxActions); i++) times.push(now);
  const reached = times.length >= maxActions;
  if (reached) recentActions.delete(key);
  else recentActions.set(key, times);
  return reached;
}

/** Nimmt einem Mitglied alle Rollen, die der Bot verwalten darf. Bots werden gekickt, ihre Rolle lässt sich nicht entziehen. */
async function disarm(member, reason) {
  if (!member) return 'Mitglied nicht gefunden';
  if (member.user.bot) {
    await member.kick(reason);
    return 'Bot gekickt';
  }
  const roles = member.roles.cache.filter((r) => r.id !== member.guild.id); // ohne @everyone
  const keep = roles.filter((r) => !r.editable || r.managed);
  const removed = roles.size - keep.size;
  await member.roles.set([...keep.keys()], reason);
  return `${removed} Rollen entzogen`;
}

async function report(guild, cfg, { mode, title, description, executorId, reason, act }) {
  const active = mode === 'active';
  // Erst speichern, dann handeln: Der Eintrag soll auch da sein, wenn Discord den Eingriff ablehnt.
  await ModerationEvent.create({
    guildId: guild.id, type: 'protection', actorId: guild.client.user.id, targetId: executorId,
    reason, source: 'auto', meta: { mode },
  }).catch(logCatch('guard.event'));

  let result = 'Nur protokolliert';
  if (active) {
    result = await act().catch((err) => {
      logCatch('guard.act')(err);
      return 'Eingriff fehlgeschlagen, bitte die Rechte und die Rollen-Position des Bots prüfen';
    });
  }
  await logSecurityEvent(guild, cfg, {
    title,
    description,
    color: active ? 0xed4245 : 0xfee75c,
    fields: [
      { name: 'Ausgelöst von', value: `<@${executorId}> (\`${executorId}\`)`, inline: true },
      { name: 'Reaktion', value: result, inline: true },
    ],
  });
}

/** Reaktion auf Massen-Aktionen, wie im Dashboard eingestellt. */
async function stop(guild, cfg, executorId) {
  const member = await guild.members.fetch(executorId);
  const reason = 'GuildControl: Anti-Nuke';
  const { reaction } = cfg.guard;
  const { quarantineRoleId } = cfg.roles;
  if (!member.user.bot && reaction === 'quarantine' && guild.roles.cache.has(quarantineRoleId)) {
    await quarantine(member, quarantineRoleId, { by: guild.client.user.id, reason: 'Anti-Nuke: Massen-Aktion' });
    return 'In Quarantäne gesetzt';
  }
  if (reaction === 'ban') {
    await member.ban({ reason });
    return 'Gebannt';
  }
  if (reaction === 'kick') {
    await member.kick(reason);
    return 'Gekickt';
  }
  return disarm(member, reason);
}

async function undoDeletions(guild, cfg, key, executorId) {
  const ids = (deletedBy.get(key) ?? []).filter(({ at }) => Date.now() - at < HOUR_MS).map(({ id }) => id);
  deletedBy.delete(key);
  if (!cfg.guard.restore || cfg.guard.nuke !== 'active' || !ids.length) return;
  const { done, failed } = await restore(guild, ids, executorId);
  if (!done.length && !failed.length) return;
  await logSecurityEvent(guild, cfg, {
    title: '♻️ Gelöschtes wiederhergestellt',
    description: done.join(' ').slice(0, 4000) || '–',
    color: 0x57f287,
    fields: failed.length ? [{ name: 'Nicht wiederhergestellt', value: failed.join(', ').slice(0, 1024) }] : [],
  });
}

/** Welche gefährlichen Rechte kamen dazu? null = keine. Liefert auch, wie man es zurücknimmt. */
function findEscalation({ action, changes, targetId }, guild) {
  if (action === AuditLogEvent.RoleUpdate || action === AuditLogEvent.RoleCreate) {
    const change = changes.find((c) => c.key === 'permissions');
    const [before, after] = [BigInt(change?.old ?? 0), BigInt(change?.new ?? 0)];
    const added = after & ~before & GRAVE;
    if (!added) return null;
    return { target: `<@&${targetId}>`, added, revert: () => guild.roles.edit(targetId, { permissions: after & ~added, reason: 'GuildControl: gefährliche Rechte' }) };
  }
  const roles = (changes.find((c) => c.key === '$add')?.new ?? []).map((r) => guild.roles.cache.get(r.id)).filter((r) => r && r.permissions.bitfield & GRAVE);
  if (!roles.length) return null;
  return {
    target: `<@${targetId}>`,
    added: roles.reduce((sum, r) => sum | (r.permissions.bitfield & GRAVE), 0n),
    revert: async () => (await guild.members.fetch(targetId)).roles.remove(roles, 'GuildControl: gefährliche Rechte'),
  };
}

const ESCALATIONS = [AuditLogEvent.RoleUpdate, AuditLogEvent.RoleCreate, AuditLogEvent.MemberRoleUpdate];

async function handleAuditEntry(entry, guild) {
  const { action, executorId, targetId } = entry;
  // Der Besitzer darf alles, und was der Bot selbst tut, wurde vorher schon geprüft.
  if (!executorId || executorId === guild.ownerId || executorId === guild.client.user.id) return;

  const isDestructive = DESTRUCTIVE.includes(action);
  if (!isDestructive && !ESCALATIONS.includes(action) && action !== AuditLogEvent.WebhookCreate && action !== AuditLogEvent.BotAdd) return;

  const cfg = await getConfig(guild.id);
  const guard = cfg.guard;
  if (!cfg.enabled || !guard) return;

  if (isDestructive) {
    if (guard.nuke === 'off') return;
    // Bypass-Rollen zählen hier nicht: Gerade ein übernommenes Team-Konto richtet den Schaden an.
    const key = `${guild.id}:${executorId}`;
    if (DELETIONS.includes(action)) deletedBy.set(key, [...(deletedBy.get(key) ?? []), { id: targetId, at: Date.now() }].slice(-500));
    // Nach dem Alarm noch gelöscht (die Rollen waren noch nicht weg): gleich wiederherstellen
    if (hotUntil.get(key) > Date.now()) return undoDeletions(guild, cfg, key, executorId);

    const amount = entry.extra?.removed ?? 1;
    const fast = countActions(key, amount, { maxActions: guard.nukeMaxActions, intervalMs: guard.nukeInterval * 1000 });
    const slow = guard.hourMaxActions > 0 && countActions(`${key}:h`, amount, { maxActions: guard.hourMaxActions, intervalMs: HOUR_MS });
    if (!fast && !slow) return;
    hotUntil.set(key, Date.now() + HOT_MS);
    await report(guild, cfg, {
      mode: guard.nuke,
      title: '🚨 Massen-Aktion erkannt',
      description: fast
        ? `Mindestens **${guard.nukeMaxActions}** Löschungen, Banns oder Kicks in **${guard.nukeInterval}** Sekunden.`
        : `Mindestens **${guard.hourMaxActions}** Löschungen, Banns oder Kicks in einer Stunde.`,
      executorId,
      reason: 'Anti-Nuke: Massen-Aktion',
      act: () => stop(guild, cfg, executorId),
    });
    // Erst der Angreifer, dann der Rest: Sperren und Wiederherstellen dauern länger
    if (guard.nuke === 'active' && guard.lockdown) await activateLockdown(guild, guild.client.user.id, 'Anti-Nuke: Massen-Aktion').catch(logCatch('guard.lockdown'));
    return undoDeletions(guild, cfg, key, executorId);
  }

  const isEscalation = ESCALATIONS.includes(action);
  const mode = isEscalation ? guard.permissions : action === AuditLogEvent.BotAdd ? guard.bots : guard.webhooks;
  if (mode === 'off') return;
  const executor = await guild.members.fetch(executorId).catch(logCatch('guard.fetchExecutor'));
  if (executor && !guard.ownerOnly && hasBypass(executor, cfg)) return;

  if (isEscalation) {
    const found = findEscalation(entry, guild);
    if (!found) return;
    return report(guild, cfg, {
      mode,
      title: '🔑 Gefährliche Rechte vergeben',
      description: `${found.target}: \`${new PermissionsBitField(found.added).toArray().join(', ')}\``,
      executorId,
      reason: 'Gefährliche Rechte vergeben',
      act: async () => {
        await found.revert();
        return 'Zurückgenommen';
      },
    });
  }

  if (action === AuditLogEvent.BotAdd) {
    return report(guild, cfg, {
      mode,
      title: '🤖 Fremder Bot hinzugefügt',
      description: `Neuer Bot: <@${targetId}> (\`${targetId}\`)`,
      executorId,
      reason: 'Fremder Bot hinzugefügt',
      act: async () => disarm(await guild.members.fetch(targetId), 'GuildControl: fremder Bot'),
    });
  }
  return report(guild, cfg, {
    mode,
    title: '🪝 Fremder Webhook erstellt',
    description: `Name: \`${entry.target?.name ?? 'unbekannt'}\``,
    executorId,
    reason: 'Fremder Webhook erstellt',
    act: async () => {
      const webhook = await guild.client.fetchWebhook(targetId);
      await webhook.delete('GuildControl: fremder Webhook');
      return 'Webhook gelöscht';
    },
  });
}

module.exports = { handleAuditEntry, countActions, findEscalation };
