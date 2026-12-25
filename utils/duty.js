'use strict';

/**
 * duty.js
 * Dienst-Modus im Support: Teammitglieder melden sich an und ab (/dienst oder Panel), bekommen dafür eine Rolle
 * und werden auf Wunsch als Einzige gerufen, wenn jemand im Warteraum sitzt.
 */

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits: P } = require('discord.js');
const DutyShift = require('../models/DutyShift');
const GuildConfig = require('../models/GuildConfig');
const VoiceConfig = require('../models/VoiceConfig');
const { COLORS } = require('./uiTheme');
const { UNITS, formatDuration } = require('./duration');
const { every } = require('./scheduler');
const { ignoreCode } = require('./moderation');
const { logCatch } = require('./errorLogger');

const CHECK_MS = 10 * UNITS.m;

/** Alle Rollen, die im Dashboard als Support-Team gelten. */
async function teamRoleIds(guildId, voiceConfig) {
  if (voiceConfig.teamRoleIds.length) return voiceConfig.teamRoleIds;
  const roles = (await GuildConfig.findOne({ guildId }))?.roles ?? {};
  return [...voiceConfig.notifyRoleKeys.map((key) => roles[key]).filter(Boolean), ...voiceConfig.notifyRoleIds];
}

async function isSupporter(member, voiceConfig) {
  if (member.permissions.has(P.ManageGuild)) return true;
  return (await teamRoleIds(member.guild.id, voiceConfig)).some((id) => member.roles.cache.has(id));
}

const onDuty = (guildId) => DutyShift.find({ guildId, endedAt: null }).sort({ startedAt: 1 });

async function setDutyRole(guild, userId, on, roleId) {
  if (!roleId) return;
  const member = await guild.members.fetch(userId).catch(ignoreCode(10007));
  await member?.roles[on ? 'add' : 'remove'](roleId, 'Dienst').catch(logCatch('duty.role'));
}

/** @returns Antworttext */
async function setDuty(guild, member, on) {
  const cfg = await VoiceConfig.findOne({ guildId: guild.id });
  if (!cfg?.duty.enabled) return '❌ Der Dienst-Modus ist auf diesem Server ausgeschaltet.';
  if (on) {
    if (!await isSupporter(member, cfg)) return '❌ Der Dienst ist nur fürs Support-Team.';
    try {
      await DutyShift.create({ guildId: guild.id, userId: member.id, startedAt: new Date() });
    } catch (err) {
      if (err.code !== 11000) throw err;
      return 'ℹ️ Du bist schon im Dienst.';
    }
    await setDutyRole(guild, member.id, true, cfg.duty.roleId);
    return '✅ Du bist jetzt im Dienst.';
  }
  const shift = await endShift(guild, member.id, cfg.duty.roleId);
  return shift ? `✅ Dienst beendet nach **${formatDuration(shift.endedAt - shift.startedAt)}**.` : 'ℹ️ Du bist gerade nicht im Dienst.';
}

async function endShift(guild, userId, roleId) {
  const shift = await DutyShift.findOneAndUpdate({ guildId: guild.id, userId, endedAt: null }, { $set: { endedAt: new Date() } }, { returnDocument: 'after' });
  if (shift) await setDutyRole(guild, userId, false, roleId);
  return shift;
}

async function buildDutyList(guildId) {
  const shifts = await onDuty(guildId);
  return new EmbedBuilder().setColor(COLORS.primary).setTitle('🎧 Im Dienst')
    .setDescription(shifts.map((s) => `<@${s.userId}> seit <t:${Math.floor(s.startedAt / 1000)}:R>`).join('\n').slice(0, 4000) || 'Gerade ist niemand im Dienst.');
}

const button = (action, label, style) => new ButtonBuilder().setCustomId(`duty_${action}`).setLabel(label).setStyle(style);
const buildDutyPanel = () => ({
  embeds: [new EmbedBuilder().setColor(COLORS.primary).setTitle('🎧 Support-Dienst').setDescription('Melde dich hier an, wenn du Support machst, und wieder ab, wenn du fertig bist.')],
  components: [new ActionRowBuilder().addComponents(
    button('on', 'Dienst beginnen', ButtonStyle.Success), button('off', 'Dienst beenden', ButtonStyle.Danger), button('list', 'Wer ist da?', ButtonStyle.Secondary),
  )],
});

async function handleDutyInteraction(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const action = interaction.customId.split('_')[1];
  if (action === 'list') return interaction.editReply({ embeds: [await buildDutyList(interaction.guildId)] });
  return interaction.editReply({ content: await setDuty(interaction.guild, interaction.member, action === 'on') });
}

/** Wer vergisst, sich abzumelden, wird nach der eingestellten Zeit abgemeldet. */
async function endForgotten(client) {
  for (const cfg of await VoiceConfig.find({ 'duty.maxHours': { $gt: 0 } })) {
    const guild = client.guilds.cache.get(cfg.guildId);
    if (!guild) continue;
    const before = new Date(Date.now() - cfg.duty.maxHours * UNITS.h);
    for (const shift of await DutyShift.find({ guildId: guild.id, endedAt: null, startedAt: { $lte: before } })) {
      await endShift(guild, shift.userId, cfg.duty.roleId).catch(logCatch('duty.forgotten'));
    }
  }
}

const initDuty = (client) => every(CHECK_MS, 'duty.forgotten', () => endForgotten(client));

module.exports = { teamRoleIds, isSupporter, onDuty, setDuty, endShift, buildDutyList, buildDutyPanel, handleDutyInteraction, initDuty };
