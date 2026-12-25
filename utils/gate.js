'use strict';

/**
 * gate.js
 * Prüft neue Mitglieder beim Beitritt (Eingangskontrolle), setzt die Frist zum Verifizieren durch
 * und bestraft, wer in den Köder-Channel schreibt.
 */

const { EmbedBuilder, PermissionFlagsBits: P } = require('discord.js');
const VerifyDeadline = require('../models/VerifyDeadline');
const { getConfig, hasBypass, logSecurityEvent } = require('./securityManager');
const { findBlockedWord } = require('./contentFilter');
const { punish, ignoreCode } = require('./moderation');
const { quarantine } = require('./quarantine');
const { runInGuild } = require('./guildContext');
const { UNITS } = require('./duration');
const { every } = require('./scheduler');
const { COLORS } = require('./uiTheme');
const { logCatch } = require('./errorLogger');

const ORDER = ['off', 'log', 'timeout', 'quarantine', 'kick', 'ban'];
const LABELS = { log: 'Nur protokolliert', timeout: 'Timeout', quarantine: 'Quarantäne', kick: 'Kick', ban: 'Bann' };
const LINK_IN_NAME = /(?:https?:\/\/|discord\.gg|\b[\w-]+\.(?:com|net|org|gg|ru|xyz|io|de)\b)/i;

/** Welche Filter treffen auf dieses Mitglied zu? Der strengste steht vorn. */
function gateHits({ user, displayName = user.username }, gate, now = Date.now()) {
  const names = [user.username, user.globalName, displayName].filter(Boolean).join(' ');
  const hits = user.bot
    ? [[gate.unverifiedBots, !user.flags?.has('VerifiedBot'), 'Bot ohne Prüfung durch Discord']]
    : [
      [gate.newAccounts, now - user.createdTimestamp < gate.minAgeDays * UNITS.d, 'Konto zu neu'],
      [gate.noAvatar, !user.avatar, 'Kein Profilbild'],
      [gate.badNames, LINK_IN_NAME.test(names) || Boolean(findBlockedWord(names, gate.nameWords)), 'Auffälliger Name'],
    ];
  return hits.filter(([action, hit]) => action !== 'off' && hit).map(([action, , reason]) => ({ action, reason }))
    .sort((a, b) => ORDER.indexOf(b.action) - ORDER.indexOf(a.action));
}

async function carryOut(member, cfg, { action, reason }) {
  const { guild } = member;
  const why = `Eingangskontrolle: ${reason}`;
  if (action === 'log') return;
  if (action !== 'quarantine' && !member.user.bot) {
    const text = reason === 'Konto zu neu'
      ? `Dein Konto ist noch zu neu für **${guild.name}**. Es muss mindestens **${cfg.gate.minAgeDays}** Tage alt sein.`
      : `Die Eingangskontrolle von **${guild.name}** hat dich gestoppt. Grund: ${reason}`;
    await member.send({ embeds: [new EmbedBuilder().setColor(COLORS.warning).setDescription(text)] }).catch(logCatch('gate.dm'));
  }
  if (action === 'timeout') await member.timeout(cfg.gate.timeoutMinutes * UNITS.m, why);
  if (action === 'quarantine') await quarantine(member, cfg.roles.quarantineRoleId, { by: guild.client.user.id, reason: why });
  if (action === 'kick') await member.kick(why);
  if (action === 'ban') await member.ban({ reason: why });
}

/** @returns {Promise<boolean>} true, wenn das Mitglied draußen oder in Quarantäne ist */
async function checkGate(member) {
  const cfg = await getConfig(member.guild.id);
  if (!cfg.enabled || !cfg.gate.enabled) return false;
  const hits = gateHits(member, cfg.gate);
  if (!hits.length) return false;
  const [strongest] = hits;
  const failed = await carryOut(member, cfg, strongest).then(() => false, (err) => {
    logCatch('gate.act')(err);
    return true;
  });
  await logSecurityEvent(member.guild, cfg, {
    title: '🚪 Eingangskontrolle',
    description: `${member} (\`${member.id}\`)`,
    color: 0xfee75c,
    fields: [
      { name: 'Grund', value: hits.map((h) => h.reason).join(', '), inline: true },
      { name: 'Reaktion', value: failed ? 'Eingriff fehlgeschlagen, bitte die Rechte und die Rollen-Position des Bots prüfen' : LABELS[strongest.action], inline: true },
    ],
  });
  return !failed && ['quarantine', 'kick', 'ban'].includes(strongest.action);
}

// ── Frist zum Verifizieren ───────────────────────────────────────────────────

async function startDeadline(member, cfg) {
  const { kickAfterMinutes, verifiedRoleId } = cfg.verification;
  if (!kickAfterMinutes || !verifiedRoleId || member.user.bot) return;
  await VerifyDeadline.create({ guildId: member.guild.id, userId: member.id, kickAt: new Date(Date.now() + kickAfterMinutes * UNITS.m) });
}

async function runDeadlines(client) {
  for (const due of await VerifyDeadline.find({ kickAt: { $lte: new Date() } }).limit(50)) {
    // Erst abhaken: Lehnt Discord den Kick ab, versucht der Bot es nicht jede Minute wieder
    await due.deleteOne();
    const guild = client.guilds.cache.get(due.guildId);
    if (!guild) continue;
    await runInGuild(guild.id, async () => {
      const cfg = await getConfig(guild.id);
      const { enabled, kickAfterMinutes, verifiedRoleId } = cfg.verification;
      if (!cfg.enabled || !enabled || !kickAfterMinutes || !verifiedRoleId) return;
      const member = await guild.members.fetch(due.userId).catch(ignoreCode(10007));
      if (!member || member.roles.cache.has(verifiedRoleId)) return;
      await member.send({ embeds: [new EmbedBuilder().setColor(COLORS.warning).setDescription(`Du hast dich auf **${guild.name}** nicht rechtzeitig verifiziert. Du kannst jederzeit wieder beitreten.`)] }).catch(logCatch('gate.dm'));
      await member.kick('Nicht rechtzeitig verifiziert');
      await logSecurityEvent(guild, cfg, { title: '⏰ Nicht rechtzeitig verifiziert', description: `${member} (\`${member.id}\`)`, color: 0xfee75c });
    }).catch(logCatch('gate.deadline'));
  }
}

// ── Köder-Channel ────────────────────────────────────────────────────────────

/** Dort schreiben nur Spam-Bots und übernommene Konten: kicken und alle Nachrichten des letzten Tages löschen. */
async function checkHoneypot(message) {
  const cfg = await getConfig(message.guild.id);
  const { mode, channelId } = cfg.honeypot;
  if (!cfg.enabled || mode === 'off' || message.channelId !== channelId || !message.member) return false;
  if (message.member.permissions.has(P.ManageMessages) || hasBypass(message.member, cfg)) return false;
  let result = 'Nur protokolliert';
  if (mode === 'active') {
    result = await punish(message.guild, {
      type: 'softban', actorId: message.client.user.id, user: message.author, member: message.member, reason: 'In den Köder-Channel geschrieben', deleteDays: 1, source: 'auto',
    }).then(() => 'Gekickt, Nachrichten gelöscht', (err) => {
      logCatch('gate.honeypot')(err);
      return 'Eingriff fehlgeschlagen, bitte die Rechte und die Rollen-Position des Bots prüfen';
    });
  }
  await logSecurityEvent(message.guild, cfg, {
    title: '🍯 Köder-Channel', description: `${message.author} (\`${message.author.id}\`)`,
    fields: [{ name: 'Inhalt', value: message.content.slice(0, 1000) || '–' }, { name: 'Reaktion', value: result, inline: true }],
  });
  return mode === 'active';
}

const initGate = (client) => every(UNITS.m, 'gate.deadlines', () => runDeadlines(client));

module.exports = { gateHits, checkGate, startDeadline, checkHoneypot, initGate };
