'use strict';

/**
 * reports.js
 * Nutzer-Meldungen: aus /report oder „Nachricht melden“ in den Team-Kanal, bearbeitet dort oder im Dashboard.
 */

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits,
} = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const Report = require('../models/Report');
const { COLORS } = require('./uiTheme');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { isOwnCase, OWN_CASE } = require('./moderation');
const { logCatch } = require('./errorLogger');

const COOLDOWN_MS = 60_000;
const SYNC_MS = 20_000;

const STATUS = {
  open: { label: '🟡 Offen', color: COLORS.warning },
  in_progress: { label: '🔵 In Bearbeitung', color: COLORS.primary },
  done: { label: '🟢 Erledigt', color: COLORS.success },
  rejected: { label: '⚪ Kein Verstoß', color: COLORS.neutral },
};
const ACTIONS = { take: 'in_progress', done: 'done', reject: 'rejected' };
const CLOSED = ['done', 'rejected'];

function buildReportMessage(report) {
  const embed = new EmbedBuilder()
    .setColor(STATUS[report.status].color)
    .setTitle('🚩 Meldung')
    .addFields(
      { name: 'Gemeldet', value: `<@${report.targetId}> (\`${report.targetId}\`)`, inline: true },
      { name: 'Von', value: `<@${report.reporterId}>`, inline: true },
      { name: 'Status', value: STATUS[report.status].label, inline: true },
      { name: 'Grund', value: report.reason.slice(0, 1024) },
    )
    .setTimestamp(report.createdAt);
  if (report.messageUrl) {
    embed.addFields({ name: 'Nachricht', value: `${report.messageContent.slice(0, 900) || '*(ohne Text)*'}\n${report.messageUrl}` });
  }
  if (report.handledBy) embed.addFields({ name: 'Bearbeitet von', value: `<@${report.handledBy}>`, inline: true });
  if (report.note) embed.addFields({ name: 'Notiz', value: report.note.slice(0, 1024) });

  const button = (action, label, style) => new ButtonBuilder().setCustomId(`report_${action}_${report._id}`).setLabel(label).setStyle(style);
  const row = new ActionRowBuilder();
  if (report.status === 'open') row.addComponents(button('take', 'Übernehmen', ButtonStyle.Primary));
  row.addComponents(button('done', 'Erledigt', ButtonStyle.Success), button('reject', 'Kein Verstoß', ButtonStyle.Secondary));
  return { embeds: [embed], components: CLOSED.includes(report.status) ? [] : [row] };
}

/** Prüft, ob gemeldet werden darf. Gibt die Fehlermeldung zurück oder null. */
async function checkReport(interaction, targetUser) {
  if (!interaction.guildId) return '❌ Dieser Befehl geht nur auf einem Server.';
  const config = await CommunityConfig.findOne({ guildId: interaction.guildId }).lean();
  if (!config?.reports?.enabled || !config.reports.channelId) return '❌ Meldungen sind auf diesem Server ausgeschaltet.';
  if (targetUser?.id === interaction.user.id) return '❌ Du kannst dich nicht selbst melden.';
  if (targetUser?.bot) return '❌ Bots lassen sich nicht melden.';
  const recent = await Report.exists({
    guildId: interaction.guildId, reporterId: interaction.user.id, createdAt: { $gt: new Date(Date.now() - COOLDOWN_MS) },
  });
  return recent ? '⏳ Bitte warte eine Minute bis zur nächsten Meldung.' : null;
}

async function submitReport(interaction, { targetId, reason, message = null }) {
  const report = await Report.create({
    guildId: interaction.guildId,
    reporterId: interaction.user.id,
    targetId,
    reason,
    messageUrl: message?.url ?? null,
    messageContent: (message?.content ?? '').slice(0, 2000),
  });
  const { reports } = await CommunityConfig.findOne({ guildId: interaction.guildId }).lean();
  const channel = await interaction.guild.channels.fetch(reports.channelId).catch(logCatch('reports.fetchChannel'));
  const sent = await channel?.send({
    ...(reports.pingRoleId && { content: `<@&${reports.pingRoleId}>`, allowedMentions: { roles: [reports.pingRoleId] } }),
    ...buildReportMessage(report),
  }).catch(logCatch('reports.send'));
  if (sent) await Report.updateOne({ _id: report._id }, { $set: { channelId: sent.channelId, messageId: sent.id } });
}

function buildReasonModal(message) {
  return new ModalBuilder()
    .setCustomId(`report_modal_${message.channelId}_${message.id}`)
    .setTitle('Nachricht melden')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('reason').setLabel('Was ist an der Nachricht nicht in Ordnung?')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)
    ));
}

async function handleReportInteraction(interaction) {
  const [, action, id, messageId] = interaction.customId.split('_');

  if (action === 'modal') {
    await interaction.deferReply({ ephemeral: true });
    const channel = await interaction.guild.channels.fetch(id).catch(logCatch('reports.fetchChannel'));
    const message = await channel?.messages.fetch(messageId).catch(logCatch('reports.fetchMessage'));
    if (!message) return interaction.editReply({ content: '❌ Die Nachricht gibt es nicht mehr.' });
    const problem = await checkReport(interaction, message.author);
    if (problem) return interaction.editReply({ content: problem });
    await submitReport(interaction, { targetId: message.author.id, reason: interaction.fields.getTextInputValue('reason'), message });
    return interaction.editReply({ content: '✅ Danke, deine Meldung ist beim Team angekommen.' });
  }

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
    return interaction.reply({ content: '❌ Meldungen bearbeiten dürfen nur Moderatoren.', ephemeral: true });
  }
  if (isOwnCase(interaction, interaction.user.id) && await Report.exists({ _id: id, targetId: interaction.user.id })) return interaction.reply({ content: OWN_CASE, ephemeral: true });
  const status = ACTIONS[action];
  const report = status && await Report.findOneAndUpdate(
    { _id: id, guildId: interaction.guildId, status: { $nin: CLOSED } },
    { $set: { status, handledBy: interaction.user.id, closedAt: CLOSED.includes(status) ? new Date() : null } },
    { returnDocument: 'after' }
  );
  if (!report) return interaction.reply({ content: '⚠️ Diese Meldung ist schon abgeschlossen.', ephemeral: true });
  await interaction.update(buildReportMessage(report));
}

/** Zieht Änderungen aus dem Dashboard in der Discord-Nachricht nach. */
async function syncReports(client) {
  for (const report of await Report.find({ syncPending: true }).limit(50)) {
    const channel = report.messageId && client.guilds.cache.get(report.guildId)?.channels.cache.get(report.channelId);
    if (channel) {
      await runInGuild(report.guildId, () => channel.messages.edit(report.messageId, buildReportMessage(report)).catch(logCatch('reports.sync')));
    }
    // Nur abhaken, wenn seit dem Lesen nichts Neues dazukam
    await Report.updateOne({ _id: report._id, updatedAt: report.updatedAt }, { $set: { syncPending: false } });
  }
}

const initReportSync = (client) => every(SYNC_MS, 'reports.sync', () => syncReports(client));

module.exports = { checkReport, submitReport, buildReasonModal, handleReportInteraction, initReportSync, syncReports };
