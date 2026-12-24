'use strict';

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const { countInvites } = require('../utils/invites');
const { COLORS } = require('../utils/uiTheme');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Zeigt, wie viele Mitglieder jemand eingeladen hat')
    .addUserOption((option) => option.setName('user').setDescription('Wessen Einladungen? Leer = deine eigenen')),

  async execute(interaction) {
    if (!interaction.guildId) {
      return interaction.reply({ content: '❌ Dieser Befehl geht nur auf einem Server.', ephemeral: true });
    }
    const config = await CommunityConfig.findOne({ guildId: interaction.guildId }).lean();
    if (!config?.invites?.enabled) {
      return interaction.reply({ content: '❌ Das Einladungs-Tracking ist auf diesem Server ausgeschaltet.', ephemeral: true });
    }
    const user = interaction.options.getUser('user') ?? interaction.user;
    const { active, left } = await countInvites(interaction.guildId, user.id);
    await interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.primary)
        .setTitle('📥 Einladungen')
        .setDescription(`${user}`)
        .addFields(
          { name: 'Noch auf dem Server', value: String(active), inline: true },
          { name: 'Wieder gegangen', value: String(left), inline: true },
        )],
      ephemeral: true,
    });
  },
};
