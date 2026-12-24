'use strict';

/**
 * guard.js
 * Schutz vor fremden Webhooks, fremden Bots und Massen-Löschungen (Anti-Nuke).
 * Grundlage ist das Audit-Log von Discord, der Bot braucht dafür „Audit-Log anzeigen“.
 * Modus je Schutz: off, log (nur protokollieren) oder active (eingreifen).
 */

const { AuditLogEvent } = require('discord.js');
const ModerationEvent = require('../models/ModerationEvent');
const { getConfig, hasBypass, logSecurityEvent } = require('./securityManager');
const { logCatch } = require('./errorLogger');

const DESTRUCTIVE = [
  AuditLogEvent.ChannelDelete, AuditLogEvent.RoleDelete, AuditLogEvent.MemberBanAdd,
  AuditLogEvent.MemberKick, AuditLogEvent.MemberPrune,
];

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

async function handleAuditEntry(entry, guild) {
  const { action, executorId, targetId } = entry;
  // Der Besitzer darf alles, und was der Bot selbst tut, wurde vorher schon geprüft.
  if (!executorId || executorId === guild.ownerId || executorId === guild.client.user.id) return;

  const isDestructive = DESTRUCTIVE.includes(action);
  if (!isDestructive && action !== AuditLogEvent.WebhookCreate && action !== AuditLogEvent.BotAdd) return;

  const cfg = await getConfig(guild.id);
  const guard = cfg.guard;
  if (!cfg.enabled || !guard) return;

  if (isDestructive) {
    if (guard.nuke === 'off') return;
    // Bypass-Rollen zählen hier nicht: Gerade ein übernommenes Team-Konto richtet den Schaden an.
    const limits = { maxActions: guard.nukeMaxActions, intervalMs: guard.nukeInterval * 1000 };
    if (!countActions(`${guild.id}:${executorId}`, entry.extra?.removed ?? 1, limits)) return;
    return report(guild, cfg, {
      mode: guard.nuke,
      title: '🚨 Massen-Aktion erkannt',
      description: `Mindestens **${guard.nukeMaxActions}** Löschungen, Banns oder Kicks in **${guard.nukeInterval}** Sekunden.`,
      executorId,
      reason: 'Anti-Nuke: Massen-Aktion',
      act: async () => disarm(await guild.members.fetch(executorId), 'GuildControl: Anti-Nuke'),
    });
  }

  const mode = action === AuditLogEvent.BotAdd ? guard.bots : guard.webhooks;
  if (mode === 'off') return;
  const executor = await guild.members.fetch(executorId).catch(logCatch('guard.fetchExecutor'));
  if (executor && hasBypass(executor, cfg)) return;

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

module.exports = { handleAuditEntry, countActions };
