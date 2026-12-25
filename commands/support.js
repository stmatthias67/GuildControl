'use strict';

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const SupportCase = require('../models/SupportCase');
const VoiceConfig = require('../models/VoiceConfig');
const { isSupporter } = require('../utils/duty');
const { roomsOf } = require('../utils/voiceRooms');
const { addNote, caseNotes } = require('../interactions/supportCaseHandler');
const { COLORS } = require('../utils/uiTheme');
const { logCatch } = require('../utils/errorLogger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('support')
    .setDescription('Befehle für das Support-Team')
    .addSubcommand((s) => s.setName('invite').setDescription('Bittet ein Mitglied in den Warteraum')
      .addUserOption((o) => o.setName('user').setDescription('Wer soll kommen?').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Worum geht es?').setMaxLength(500)))
    .addSubcommand((s) => s.setName('note').setDescription('Schreibt eine Notiz zu einem Mitglied an sein letztes Gespräch')
      .addUserOption((o) => o.setName('user').setDescription('Zu wem?').setRequired(true))
      .addStringOption((o) => o.setName('text').setDescription('Nur das Team sieht die Notiz').setRequired(true).setMaxLength(1000)))
    .addSubcommand((s) => s.setName('notes').setDescription('Zeigt die Gesprächsnotizen zu einem Mitglied')
      .addUserOption((o) => o.setName('user').setDescription('Zu wem?').setRequired(true))),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const { guild } = interaction;
    const cfg = await VoiceConfig.findOne({ guildId: guild.id });
    if (!cfg || !await isSupporter(interaction.member, cfg)) return interaction.editReply({ content: '❌ Dafür fehlt dir die Berechtigung.' });
    const user = interaction.options.getUser('user');

    switch (interaction.options.getSubcommand()) {
      case 'invite': {
        const room = guild.channels.cache.get(roomsOf(cfg)[0]?.channelId);
        if (!room) return interaction.editReply({ content: '❌ Es ist kein Warteraum eingerichtet.' });
        const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle('🎧 Bitte komm in den Support')
          .setDescription(`Das Team von **${guild.name}** möchte mit dir sprechen. Bitte komm in den Warteraum: ${room}`);
        const reason = interaction.options.getString('grund');
        if (reason) embed.addFields({ name: 'Grund', value: reason });
        const sent = await user.send({ embeds: [embed] }).catch(logCatch('support.invite'));
        return interaction.editReply({ content: sent ? `✅ ${user} hat eine Einladung bekommen.` : `❌ ${user} nimmt keine Direktnachrichten an.` });
      }
      case 'note': {
        const last = await SupportCase.findOne({ guildId: guild.id, userId: user.id }).sort({ createdAt: -1 });
        if (!last) return interaction.editReply({ content: '❌ Mit dieser Person gab es noch kein Gespräch.' });
        return interaction.editReply({ content: await addNote(last._id, interaction.user.id, interaction.options.getString('text')) });
      }
      default:
        return interaction.editReply({ embeds: [await caseNotes(guild.id, user.id)] });
    }
  },
};
