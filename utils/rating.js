'use strict';

/**
 * rating.js
 * Fragt nach einem Ticket oder Support-Gespräch per Direktnachricht nach einer Bewertung (1 bis 5 Sterne).
 * customIds: "<art>-rate-<id>-<sterne>" und "<art>-ratemodal-<id>-<sterne>".
 */

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder,
} = require('discord.js');
const Ticket = require('../models/Ticket');
const TicketConfig = require('../models/TicketConfig');
const SupportCase = require('../models/SupportCase');
const VoiceConfig = require('../models/VoiceConfig');
const { COLORS } = require('./uiTheme');
const { enterGuild } = require('./guildContext');
const { logCatch } = require('./errorLogger');

const KINDS = {
  ticket: { Model: Ticket, Config: TicketConfig, title: (doc) => doc.categoryLabel },
  supportcase: { Model: SupportCase, Config: VoiceConfig, title: () => 'Voice-Support' },
};

async function askForRating(client, kind, doc, text) {
  const user = await client.users.fetch(doc.userId).catch(logCatch('rating.fetchUser'));
  const stars = new ActionRowBuilder().addComponents([1, 2, 3, 4, 5].map((n) =>
    new ButtonBuilder().setCustomId(`${kind}-rate-${doc._id}-${n}`).setLabel(String(n)).setEmoji('⭐').setStyle(ButtonStyle.Secondary)));
  await user?.send({
    embeds: [new EmbedBuilder().setColor(COLORS.primary).setTitle('⭐ Wie war die Hilfe?').setDescription(text)],
    components: [stars],
  }).catch(logCatch('rating.dm'));
}

async function saveRating(guild, kind, doc, stars, comment) {
  const { Model, Config, title } = KINDS[kind];
  const saved = await Model.updateOne({ _id: doc._id, 'rating.stars': null }, { $set: { rating: { stars, comment, at: new Date() } } });
  if (!saved.modifiedCount) return;
  const cfg = await Config.findOne({ guildId: guild.id });
  await guild.channels.cache.get(cfg?.rating.channelId)?.send({
    embeds: [new EmbedBuilder()
      .setColor(COLORS.warning)
      .setTitle(`${'⭐'.repeat(stars)} ${title(doc)}`)
      .setDescription(comment || 'Ohne Kommentar')
      .addFields({ name: 'Bearbeitet von', value: doc.claimedBy ? `<@${doc.claimedBy}>` : '–', inline: true })
      .setTimestamp()],
    allowedMentions: { parse: [] },
  }).catch(logCatch('rating.post'));
}

/** Klick auf einen Stern (öffnet das Formular) und das abgeschickte Formular. */
async function rate(interaction, kind, id, stars) {
  const { Model, Config } = KINDS[kind];
  const doc = await Model.findOne({ _id: id, userId: interaction.user.id });
  if (!doc || doc.rating.stars) return interaction.reply({ content: '❌ Das hast du schon bewertet.', ephemeral: true });
  enterGuild(doc.guildId);
  if (!interaction.isModalSubmit()) {
    const cfg = await Config.findOne({ guildId: doc.guildId });
    const label = cfg?.rating.channelId ? 'Kommentar (wird ohne Namen gezeigt)' : 'Kommentar (freiwillig)';
    return interaction.showModal(new ModalBuilder().setCustomId(`${kind}-ratemodal-${id}-${stars}`).setTitle('Bewertung').addLabelComponents(
      new LabelBuilder().setLabel(label).setTextInputComponent(new TextInputBuilder().setCustomId('comment').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false))));
  }
  await interaction.deferUpdate();
  const guild = interaction.client.guilds.cache.get(doc.guildId);
  if (guild) await saveRating(guild, kind, doc, Number(stars), interaction.fields.getTextInputValue('comment').trim());
  return interaction.editReply({
    embeds: [new EmbedBuilder().setColor(COLORS.success).setDescription(`⭐ Danke für deine Bewertung: **${stars}/5**`)], components: [],
  });
}

module.exports = { askForRating, rate };
