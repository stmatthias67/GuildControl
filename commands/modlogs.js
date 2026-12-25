'use strict';

const {
  SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, FileUploadBuilder,
} = require('discord.js');
const ModerationEvent = require('../models/ModerationEvent');
const { ACTIONS, MAX_DURATION_MS, OWN_CASE, caseEmbed, caseLabel, isOwnCase, postModLog } = require('../utils/moderation');
const { getCommunity } = require('../utils/communityConfig');
const { parseDuration, formatDuration, UNITS } = require('../utils/duration');
const { COLORS } = require('../utils/uiTheme');
const { logCatch } = require('../utils/errorLogger');

const MAX_EVIDENCE = 10;
const isRunningMute = (event) => event.type === 'mute' && event.expiresAt > new Date();

function listMessage(user, events) {
  const lines = events.map((e) => `**${caseLabel(e)}** <t:${Math.floor(e.createdAt.getTime() / 1000)}:d> ${ACTIONS[e.type].title}\n${e.reason.slice(0, 120) || '–'}`);
  const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle(`🧾 Fälle von ${user.tag}`).setDescription(lines.join('\n\n').slice(0, 4000) || 'Noch keine Einträge.');
  const menu = new StringSelectMenuBuilder().setCustomId('modlogs_open').setPlaceholder('Fall öffnen').addOptions(
    events.map((e) => ({ label: `${caseLabel(e)} ${ACTIONS[e.type].title}`.slice(0, 100), description: e.reason.slice(0, 100) || '–', value: String(e._id) })));
  return { embeds: [embed], components: events.length ? [new ActionRowBuilder().addComponents(menu)] : [] };
}

function caseMessage(event) {
  const button = (action, label) => new ButtonBuilder().setCustomId(`modlogs_${action}_${event._id}`).setLabel(label).setStyle(ButtonStyle.Secondary);
  const row = new ActionRowBuilder().addComponents(button('reason', 'Grund ändern'), button('evidence', 'Beweis anhängen'));
  if (isRunningMute(event)) row.addComponents(button('duration', 'Dauer ändern'));
  return { embeds: [caseEmbed(event)], components: [row] };
}

function buildModal(action, event) {
  const modal = new ModalBuilder().setCustomId(`modlogs_${action}modal_${event._id}`);
  const text = (style, max) => new TextInputBuilder().setCustomId('value').setStyle(style).setMaxLength(max);
  if (action === 'reason') {
    return modal.setTitle('Grund ändern').addLabelComponents(new LabelBuilder().setLabel('Neuer Grund, leer entfernt ihn')
      .setTextInputComponent(text(TextInputStyle.Paragraph, 1000).setRequired(false).setValue(event.reason.slice(0, 1000))));
  }
  if (action === 'duration') {
    return modal.setTitle('Dauer ändern').addLabelComponents(new LabelBuilder().setLabel('Dauer ab jetzt, z. B. 2h oder 60d')
      .setTextInputComponent(text(TextInputStyle.Short, 20).setRequired(true)));
  }
  return modal.setTitle('Beweis anhängen').addLabelComponents(
    new LabelBuilder().setLabel('Link zu einer Nachricht').setTextInputComponent(text(TextInputStyle.Short, 300).setRequired(false)),
    new LabelBuilder().setLabel('Dateien').setDescription('Sie werden im Mod-Log-Channel aufbewahrt').setFileUploadComponent(
      new FileUploadBuilder().setCustomId('files').setMinValues(0).setMaxValues(5).setRequired(false)));
}

/** Speichert die Änderung samt altem und neuem Wert. Gibt einen Fehlertext zurück oder null. */
async function applyEdit(interaction, action, event) {
  const value = interaction.fields.getTextInputValue('value').trim();
  const edit = (field, before, after) => ({ by: interaction.user.id, at: new Date(), field, before: String(before).slice(0, 1000), after: String(after).slice(0, 1000) });

  if (action === 'reason') {
    event.edits.push(edit('reason', event.reason, value));
    event.reason = value;
  } else if (action === 'duration') {
    const durationMs = parseDuration(value);
    if (!durationMs || durationMs > MAX_DURATION_MS) return '❌ Ungültige Dauer. Verwende z. B. `5m`, `2h` oder `60d`, höchstens `365d`.';
    if (!isRunningMute(event)) return '❌ Dieser Mute ist schon vorbei.';
    const member = await interaction.guild.members.fetch(event.targetId).catch(logCatch('modlogs.member'));
    if (!member?.moderatable) return '❌ Ich kann den Mute dieses Mitglieds nicht ändern.';
    const expiresAt = new Date(Date.now() + durationMs);
    const mutedUntil = new Date(Math.min(expiresAt.getTime(), Date.now() + 28 * UNITS.d - UNITS.m));
    await member.disableCommunicationUntil(mutedUntil, `${caseLabel(event)} ${event.reason}`.slice(0, 500));
    event.edits.push(edit('duration', formatDuration(event.meta?.durationMs ?? 0), formatDuration(durationMs)));
    event.set({ expiresAt, mutedUntil, pending: expiresAt > mutedUntil, meta: { ...event.meta, durationMs } });
  } else {
    const links = [];
    if (value) {
      if (!/^https:\/\/\S+$/.test(value)) return '❌ Bitte gib einen Link an, der mit https:// beginnt.';
      links.push(value);
    }
    const files = [...(interaction.fields.getUploadedFiles('files')?.values() ?? [])];
    if (files.length) {
      // Links zu Discord-Dateien laufen ab, deshalb liegt die Datei im Log-Channel und der Fall verweist auf die Nachricht
      const { moderation } = await getCommunity(interaction.guildId);
      const channel = interaction.guild.channels.cache.get(moderation.logChannelId);
      if (!channel) return '❌ Dateien brauchen einen Mod-Log-Channel. Stelle ihn im Dashboard unter Moderation ein.';
      const sent = await channel.send({ content: `📎 Beweise zu Fall ${caseLabel(event)}`, files: files.map((f) => ({ attachment: f.url, name: f.name })) });
      links.push(sent.url);
    }
    if (!links.length) return '❌ Bitte gib einen Link an oder lade eine Datei hoch.';
    if (event.evidence.length + links.length > MAX_EVIDENCE) return `❌ Ein Fall hat höchstens ${MAX_EVIDENCE} Beweise.`;
    event.evidence.push(...links);
    event.edits.push(edit('evidence', '', links.join(' ')));
  }
  await event.save();
  await postModLog(interaction.guild, caseEmbed(event).setTitle(`✏️ Fall geändert: ${ACTIONS[event.type].title}`)
    .addFields({ name: 'Geändert von', value: `<@${interaction.user.id}>`, inline: true }, { name: 'Vorher', value: event.edits.at(-1).before || '–' }));
  return null;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('modlogs')
    .setDescription('Zeigt die Fälle eines Mitglieds und lässt dich sie bearbeiten')
    .addUserOption((o) => o.setName('user').setDescription('Das Mitglied, um das es geht').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const events = await ModerationEvent.find({ guildId: interaction.guildId, targetId: user.id, type: { $in: Object.keys(ACTIONS) } }).sort({ _id: -1 }).limit(15);
    return interaction.reply({ ...listMessage(user, events), ephemeral: true });
  },

  async handleInteraction(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) return interaction.reply({ content: '❌ Dafür fehlt dir die Berechtigung.', ephemeral: true });
    const [, action, id] = interaction.customId.split('_');
    const event = await ModerationEvent.findOne({ _id: id ?? interaction.values[0], guildId: interaction.guildId });
    if (!event) return interaction.reply({ content: '❌ Diesen Fall gibt es nicht mehr.', ephemeral: true });
    if (action === 'open') return interaction.update(caseMessage(event));
    if (isOwnCase(interaction, event.targetId)) return interaction.reply({ content: OWN_CASE, ephemeral: true });
    if (!action.endsWith('modal')) return interaction.showModal(buildModal(action, event));

    await interaction.deferUpdate();
    const problem = await applyEdit(interaction, action.replace('modal', ''), event);
    if (problem) return interaction.followUp({ content: problem, ephemeral: true });
    return interaction.editReply(caseMessage(event));
  },
};
