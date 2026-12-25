'use strict';

/**
 * moderation.js
 * Alles, was /ban, /softban, /kick, /mute, /warn und /note gemeinsam haben: Prüfung, Fall, DM, Protokoll,
 * Warn-Stufen, Bann auf Zeit und lange Mutes.
 */

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const ModerationEvent = require('../models/ModerationEvent');
const Warn = require('../models/warn');
const CommunityConfig = require('../models/CommunityConfig');
const { getCommunity } = require('./communityConfig');
const { formatDuration, UNITS } = require('./duration');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const MAX_TIMEOUT_MS = 28 * UNITS.d; // mehr erlaubt Discord nicht am Stück
const MAX_DURATION_MS = 365 * UNITS.d;
const RUN_EVERY_MS = 60_000;

const ACTIONS = {
  warn: { title: '⚠️ Verwarnung ausgesprochen', color: 0xffa500, dm: (g) => `⚠️ Du wurdest in **${g}** verwarnt`, verb: 'verwarnen', shield: 'noWarnRoleIds' },
  mute: { title: '🔇 Benutzer gemutet', color: 0xff6600, dm: (g) => `🔇 Du wurdest in **${g}** gemutet`, verb: 'muten', shield: 'noMuteRoleIds' },
  kick: { title: '👢 Benutzer gekickt', color: 0xff4500, dm: (g) => `👢 Du wurdest von **${g}** gekickt`, verb: 'kicken', shield: 'noKickRoleIds' },
  ban: { title: '🔨 Benutzer gebannt', color: 0xff0000, dm: (g) => `🔨 Du wurdest von **${g}** gebannt`, verb: 'bannen', shield: 'noBanRoleIds' },
  softban: { title: '🧹 Benutzer gekickt und Nachrichten gelöscht', color: 0xff4500, dm: (g) => `👢 Du wurdest von **${g}** gekickt`, verb: 'bannen', shield: 'noBanRoleIds' },
  note: { title: '📝 Notiz gespeichert', color: 0x5865f2 },
  unban: { title: '🔓 Bann aufgehoben', color: 0x57f287 },
  unmute: { title: '🔊 Mute aufgehoben', color: 0x57f287 },
  pardon: { title: '🕊️ Verwarnung verziehen', color: 0x57f287 },
};
const UNDO = { ban: 'unban', mute: 'unmute', warn: 'pardon' };
const APPEALABLE = Object.keys(UNDO);

const caseLabel = (event) => (event.caseNumber ? `#${event.caseNumber}` : '–');
const stamp = (date) => `<t:${Math.floor(new Date(date).getTime() / 1000)}:f>`;

// ── Prüfungen ────────────────────────────────────────────────────────────────

const OWN_CASE = '❌ In eigener Sache entscheidet jemand anderes aus dem Team.';
/** Geht es um die Person selbst? Wer den Server verwaltet, darf trotzdem entscheiden, sonst könnte es auf kleinen Servern niemand. */
const isOwnCase = (interaction, userId) => interaction.user.id === userId && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);

/** Schützt eine Rolle dieses Mitglied vor der Aktion? */
function isProtected(config, member, type) {
  const shielded = [...config.protectedRoleIds, ...(config[ACTIONS[type].shield] ?? [])];
  return shielded.some((id) => member.roles.cache.has(id));
}

/** Warum die Aktion nicht geht, oder null. */
function findProblem(guild, config, actor, user, member, type) {
  const { verb } = ACTIONS[type];
  if (user.id === actor.id) return `❌ Du kannst dich nicht selbst ${verb}.`;
  if (user.id === guild.client.user.id) return '❌ Das geht nicht bei mir selbst.';
  if (!member) return null;
  if (user.id === guild.ownerId) return '❌ Der Besitzer des Servers ist geschützt.';
  if (guild.ownerId !== actor.id && member.roles.highest.position >= actor.roles.highest.position) {
    return `❌ Du kannst diesen Benutzer nicht ${verb}, da er eine höhere oder gleiche Rolle hat.`;
  }
  if (isProtected(config, member, type)) return '❌ Eine Rolle schützt dieses Mitglied vor der Aktion.';
  const able = { mute: member.moderatable, kick: member.kickable, ban: member.bannable, softban: member.bannable }[type] ?? true;
  return able ? null : `❌ Ich kann diesen Benutzer nicht ${verb}. Fehlende Berechtigungen oder höhere Rolle.`;
}

// ── Fall ausführen ───────────────────────────────────────────────────────────

function caseEmbed(event, { targetName, guild } = {}) {
  const { title, color } = ACTIONS[event.type];
  const embed = new EmbedBuilder().setColor(color).setTitle(title).setTimestamp(event.createdAt).addFields(
    { name: '🧾 Fall', value: caseLabel(event), inline: true },
    { name: '👤 Benutzer', value: targetName ? `${targetName} (${event.targetId})` : `<@${event.targetId}> (${event.targetId})`, inline: true },
    { name: '🛡️ Moderator', value: `<@${event.actorId}>`, inline: true },
  );
  if (event.meta?.durationMs) embed.addFields({ name: '⏱️ Dauer', value: formatDuration(event.meta.durationMs), inline: true });
  if (event.expiresAt) embed.addFields({ name: '📅 Bis', value: stamp(event.expiresAt), inline: true });
  if (event.meta?.warnCount) embed.addFields({ name: '🔢 Aktive Verwarnungen', value: String(event.meta.warnCount), inline: true });
  embed.addFields({ name: '📋 Grund', value: event.reason?.slice(0, 1024) || '–' });
  if (event.evidence?.length) embed.addFields({ name: '📎 Beweise', value: event.evidence.join('\n').slice(0, 1024) });
  if (guild) embed.setFooter({ text: guild.name, iconURL: guild.iconURL() ?? undefined });
  return embed;
}

async function postModLog(guild, embed) {
  const { moderation } = await getCommunity(guild.id);
  if (!moderation.logChannelId) return;
  const channel = guild.channels.cache.get(moderation.logChannelId);
  await channel?.send({ embeds: [embed] }).catch(logCatch('moderation.log'));
}

async function sendPunishmentDm(guild, config, user, event, extra) {
  const key = event.type === 'softban' ? 'kick' : event.type;
  if (!config.moderation.dm[key]) return;
  const embed = new EmbedBuilder()
    .setColor(ACTIONS[event.type].color)
    .setTitle(ACTIONS[event.type].dm(guild.name))
    .addFields({ name: '📋 Grund', value: event.reason?.slice(0, 1024) || '–' }, { name: '🧾 Fall', value: caseLabel(event), inline: true })
    .setTimestamp();
  if (event.expiresAt) embed.addFields({ name: '📅 Bis', value: stamp(event.expiresAt), inline: true });
  if (config.moderation.dm.showModerator) embed.addFields({ name: '🛡️ Moderator', value: `<@${event.actorId}>`, inline: true });
  if (extra) embed.addFields({ name: '➡️ Folge', value: extra });
  const components = config.appeals.enabled && config.appeals.channelId && APPEALABLE.includes(event.type)
    ? [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`request_appeal_${event._id}`).setLabel('Einspruch einlegen').setStyle(ButtonStyle.Secondary))]
    : [];
  await user.send({ embeds: [embed], components }).catch(logCatch('moderation.dm'));
}

const timeoutUntil = (expiresAt, now = Date.now()) => new Date(Math.min(expiresAt.getTime(), now + MAX_TIMEOUT_MS - UNITS.m));

/** Führt die Aktion in Discord aus. Wirft, wenn Discord ablehnt. */
async function act(guild, event, member, deleteDays) {
  const reason = `${caseLabel(event)} ${event.reason}`.slice(0, 500);
  const deleteMessageSeconds = deleteDays * 86_400;
  switch (event.type) {
    case 'ban': return guild.members.ban(event.targetId, { reason, deleteMessageSeconds });
    case 'softban':
      await guild.members.ban(event.targetId, { reason, deleteMessageSeconds });
      return guild.members.unban(event.targetId, reason);
    case 'kick': return member.kick(reason);
    case 'mute': return member.disableCommunicationUntil(event.mutedUntil, reason);
  }
}

/**
 * Legt den Fall an, führt ihn aus, schickt DM und Protokoll.
 * Erst speichern, dann handeln: ohne Fall keine Strafe. Lehnt Discord ab, verschwindet der Fall wieder.
 */
async function punish(guild, { type, actorId, user, member = null, reason = '', durationMs = null, deleteDays = 0, source = 'bot', meta = {} }) {
  const config = await getCommunity(guild.id);
  const expiresAt = durationMs ? new Date(Date.now() + durationMs) : null;
  const event = new ModerationEvent({
    guildId: guild.id, type, actorId, targetId: user.id, reason, source, expiresAt,
    meta: { ...meta, ...(durationMs && { durationMs }), ...(deleteDays && { deleteDays }) },
    mutedUntil: type === 'mute' ? timeoutUntil(expiresAt) : null,
    pending: Boolean(durationMs) && (type === 'ban' || durationMs > MAX_TIMEOUT_MS - UNITS.m),
  });
  // Ein neuer Bann oder Mute ersetzt den Zeitplan des alten
  if (type in UNDO && type !== 'warn') await closeSchedules(guild.id, user.id, type);
  await event.save();

  const leaves = ['ban', 'softban', 'kick'].includes(type);
  try {
    // Nach dem Rauswurf gibt es oft keinen gemeinsamen Server mehr, dann käme die DM nicht an
    if (leaves && member) await sendPunishmentDm(guild, config, user, event);
    await act(guild, event, member, deleteDays);
  } catch (err) {
    await event.deleteOne().catch(logCatch('moderation.rollback'));
    throw err;
  }

  const consequence = type === 'warn' ? await registerWarn(guild, config, event, member) : null;
  if (type in ACTIONS && ACTIONS[type].dm && !leaves) {
    await sendPunishmentDm(guild, config, user, event, consequence && describeLevel(consequence));
  }
  await postModLog(guild, caseEmbed(event));
  if (consequence) await applyLevel(guild, consequence, user, member);
  return { event, consequence };
}

// ── Warn-Stufen ──────────────────────────────────────────────────────────────

const activeWarnFilter = (guildId, userId, expireDays, now = Date.now()) => ({
  guildId, userId, active: true, ...(expireDays > 0 && { date: { $gt: new Date(now - expireDays * UNITS.d) } }),
});

/** Welche Stufe gilt bei dieser Anzahl? Über der höchsten Stufe gilt sie bei jeder weiteren Verwarnung erneut. */
function findLevel(levels, count) {
  const sorted = [...levels].sort((a, b) => a.count - b.count);
  const top = sorted.at(-1);
  return sorted.find((l) => l.count === count) ?? (top && count > top.count ? top : null);
}

const describeLevel = ({ action, minutes }) => ({
  mute: `Mute für ${formatDuration(minutes * UNITS.m)}`, kick: 'Kick vom Server', ban: 'Bann vom Server',
}[action]);

async function registerWarn(guild, config, event, member) {
  const { warnLevels, warnExpireDays } = config.moderation;
  const warn = event.meta.warnId ?? (await Warn.create({
    guildId: guild.id, userId: event.targetId, moderatorId: event.actorId, reason: event.reason, source: event.source,
  }))._id.toString();
  const warnCount = await Warn.countDocuments(activeWarnFilter(guild.id, event.targetId, warnExpireDays));
  event.meta = { ...event.meta, warnId: warn, warnCount };
  await event.save();
  const level = findLevel(warnLevels, warnCount);
  if (!level || !member || isProtected(config.moderation, member, level.action)) return null;
  return { action: level.action, minutes: level.minutes, warnCount };
}

async function applyLevel(guild, level, user, member) {
  await punish(guild, {
    type: level.action, actorId: guild.client.user.id, user, member, source: 'auto',
    reason: `Warn-Stufe erreicht: ${level.warnCount} Verwarnungen`,
    durationMs: level.action === 'mute' ? level.minutes * UNITS.m : null,
  }).catch(logCatch('moderation.level'));
}

// ── Aufheben und ablaufen ────────────────────────────────────────────────────

const closeSchedules = (guildId, targetId, type) => ModerationEvent.updateMany({ guildId, targetId, type, pending: true }, { $set: { pending: false } });

/** Hebt Bann, Mute oder Verwarnung eines Falls auf und schreibt dafür einen eigenen Fall. */
async function undo(guild, event, { actorId, reason, source = 'bot' }) {
  await closeSchedules(guild.id, event.targetId, event.type);
  if (event.type === 'ban') await guild.members.unban(event.targetId, reason).catch(ignoreCode(10026)); // schon entbannt
  if (event.type === 'mute') {
    const member = await guild.members.fetch(event.targetId).catch(ignoreCode(10007));
    if (member?.isCommunicationDisabled()) await member.timeout(null, reason);
  }
  if (event.type === 'warn') {
    await Warn.updateOne({ _id: event.meta.warnId, guildId: guild.id, active: true }, {
      $set: { active: false, pardonedBy: actorId, pardonedAt: new Date(), pardonReason: reason },
    });
  }
  const lifted = await ModerationEvent.create({ guildId: guild.id, type: UNDO[event.type], actorId, targetId: event.targetId, reason, source, meta: { of: event.caseNumber } });
  await postModLog(guild, caseEmbed(lifted));
  return lifted;
}

const ignoreCode = (code) => (err) => {
  if (err?.code !== code) throw err;
  return null;
};

/** Was mit einem laufenden Fall zu tun ist: null, 'end', 'renew' oder 'lifted' (jemand hat ihn von Hand beendet). */
function nextStep(event, disabledUntil, now = Date.now()) {
  if (event.expiresAt.getTime() <= now) return 'end';
  if (event.type !== 'mute') return null;
  const running = disabledUntil && disabledUntil.getTime() > now;
  if (!running && event.mutedUntil.getTime() > now) return 'lifted';
  return event.mutedUntil.getTime() - now < UNITS.d && event.mutedUntil < event.expiresAt ? 'renew' : null;
}

async function runSchedules(client) {
  const soon = new Date(Date.now() + UNITS.d);
  const due = await ModerationEvent.find({ pending: true, $or: [{ expiresAt: { $lte: new Date() } }, { type: 'mute', mutedUntil: { $lte: soon } }] }).limit(100);
  for (const event of due) {
    const guild = client.guilds.cache.get(event.guildId);
    if (!guild) continue;
    try {
      const member = event.type === 'mute' ? await guild.members.fetch(event.targetId).catch(ignoreCode(10007)) : null;
      if (event.type === 'mute' && !member && event.expiresAt > new Date()) continue; // kommt er zurück, geht es weiter
      const step = nextStep(event, member?.communicationDisabledUntil);
      if (step === 'end' && event.type === 'ban') {
        await runInGuild(guild.id, () => undo(guild, event, { actorId: client.user.id, reason: `Bann auf Zeit abgelaufen (${caseLabel(event)})`, source: 'auto' }));
      } else if (step === 'end' || step === 'lifted') {
        await ModerationEvent.updateOne({ _id: event._id }, { $set: { pending: false } });
      } else if (step === 'renew') {
        const mutedUntil = timeoutUntil(event.expiresAt);
        await member.disableCommunicationUntil(mutedUntil, `${caseLabel(event)} ${event.reason}`.slice(0, 500));
        await ModerationEvent.updateOne({ _id: event._id }, { $set: { mutedUntil } });
      }
    } catch (err) {
      logCatch('moderation.schedule')(err);
    }
  }
}

/** Verwarnungen aus dem Dashboard: DM schicken und Warn-Stufen prüfen. */
async function syncDashboardWarns(client) {
  for (const warn of await Warn.find({ syncPending: true }).limit(50)) {
    // Erst abhaken: Ein Fehler darf niemanden jede Minute erneut bestrafen
    await Warn.updateOne({ _id: warn._id }, { $set: { syncPending: false } });
    const guild = client.guilds.cache.get(warn.guildId);
    if (!guild || !warn.active) continue;
    await runInGuild(guild.id, async () => {
      const event = await ModerationEvent.findOne({ guildId: guild.id, type: 'warn', 'meta.warnId': warn._id.toString() });
      const user = await client.users.fetch(warn.userId);
      if (!event) return;
      const member = await guild.members.fetch(user.id).catch(ignoreCode(10007));
      const config = await getCommunity(guild.id);
      const level = await registerWarn(guild, config, event, member);
      await sendPunishmentDm(guild, config, user, event, level && describeLevel(level));
      await postModLog(guild, caseEmbed(event));
      if (level) await applyLevel(guild, level, user, member);
    }).catch(logCatch('moderation.dashboardWarn'));
  }
}

async function expireWarns() {
  const guilds = await CommunityConfig.find({ 'moderation.warnExpireDays': { $gt: 0 } }, { guildId: 1, 'moderation.warnExpireDays': 1 }).lean();
  for (const { guildId, moderation } of guilds) {
    await Warn.updateMany(
      { guildId, active: true, date: { $lte: new Date(Date.now() - moderation.warnExpireDays * UNITS.d) } },
      { $set: { active: false, pardonedAt: new Date(), pardonReason: 'Abgelaufen' } }
    );
  }
}

function initModeration(client) {
  every(RUN_EVERY_MS, 'moderation.schedules', () => runSchedules(client));
  every(20_000, 'moderation.dashboardWarns', () => syncDashboardWarns(client));
  every(UNITS.h, 'moderation.expireWarns', expireWarns);
}

// ── Von Hand in Discord gemacht ──────────────────────────────────────────────

/** Macht aus einem Audit-Log-Eintrag einen Fall. Aktionen des Bots selbst sind schon einer. */
async function trackManual(entry, guild) {
  const { action, executorId, targetId } = entry;
  if (!targetId || executorId === guild.client.user.id) return;
  let type = { [AuditLogEvent.MemberBanAdd]: 'ban', [AuditLogEvent.MemberBanRemove]: 'unban', [AuditLogEvent.MemberKick]: 'kick' }[action];
  let expiresAt = null;
  if (action === AuditLogEvent.MemberUpdate) {
    const change = entry.changes.find((c) => c.key === 'communication_disabled_until');
    if (!change) return;
    type = change.new ? 'mute' : 'unmute';
    expiresAt = change.new ? new Date(change.new) : null;
  }
  if (action === AuditLogEvent.AutoModerationUserCommunicationDisabled) type = 'mute';
  if (!type) return;

  // Von Hand aufgehoben oder neu gesetzt: Der Zeitplan des Bots endet damit auch
  if (type !== 'kick') await closeSchedules(guild.id, targetId, type.replace(/^un/, ''));
  const { moderation } = await getCommunity(guild.id);
  if (!moderation.trackManual) return;
  const event = await ModerationEvent.create({
    guildId: guild.id, type, actorId: executorId ?? guild.client.user.id, targetId, reason: entry.reason ?? '', expiresAt,
    source: action === AuditLogEvent.AutoModerationUserCommunicationDisabled ? 'auto' : 'bot',
    meta: { manual: true, ...(expiresAt && { durationMs: Math.max(0, Math.round((expiresAt - Date.now()) / 1000) * 1000) }) },
  });
  await postModLog(guild, caseEmbed(event));
}

// ── Befehle ──────────────────────────────────────────────────────────────────

/** Grund-Vorschläge beim Tippen. */
async function suggestReasons(interaction) {
  const typed = interaction.options.getFocused().toLowerCase();
  const { moderation } = await getCommunity(interaction.guildId);
  await interaction.respond(moderation.reasons.filter((r) => r.toLowerCase().includes(typed)).slice(0, 25)
    .map((r) => ({ name: r.slice(0, 100), value: r.slice(0, 100) })));
}

/** Gemeinsamer Ablauf aller Moderations-Befehle. */
async function runCommand(interaction, type, { durationMs = null, deleteDays = 0 } = {}) {
  await interaction.deferReply({ ephemeral: type === 'note' });
  // Fehler sieht nur, wer den Befehl benutzt hat
  const fail = async (content) => {
    await interaction.deleteReply();
    return interaction.followUp({ content, ephemeral: true });
  };
  const user = interaction.options.getUser('user');
  const member = interaction.options.getMember('user');
  const { moderation } = await getCommunity(interaction.guildId);
  const reason = interaction.options.getString('reason')?.trim() || moderation.defaultReason;

  if (!reason) return fail('❌ Bitte gib einen Grund an.');
  if (!member && ['mute', 'kick', 'warn'].includes(type)) return fail('❌ Dieser Benutzer ist nicht auf dem Server.');
  const problem = type === 'note' ? null : findProblem(interaction.guild, moderation, interaction.member, user, member, type);
  if (problem) return fail(problem);

  try {
    const { event, consequence } = await punish(interaction.guild, { type, actorId: interaction.user.id, user, member, reason, durationMs, deleteDays });
    const embed = caseEmbed(event, { targetName: user.tag, guild: interaction.guild });
    if (consequence) embed.addFields({ name: '➡️ Folge', value: describeLevel(consequence) });
    return interaction.editReply({ embeds: [embed] });
  } catch (err) {
    logCatch(`moderation.${type}`)(err);
    return fail('❌ Das hat nicht geklappt. Bitte prüfe die Rechte und die Rollen-Position des Bots.');
  }
}

module.exports = {
  ACTIONS, APPEALABLE, MAX_DURATION_MS, caseLabel, caseEmbed, findProblem, postModLog, punish, undo, findLevel, nextStep, isProtected,
  trackManual, suggestReasons, runCommand, initModeration, ignoreCode, isOwnCase, OWN_CASE,
};
