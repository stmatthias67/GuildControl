'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { setDuty, buildDutyList } = require('../utils/duty');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('dienst')
    .setDescription('Support-Dienst beginnen, beenden oder ansehen')
    .addSubcommand((s) => s.setName('an').setDescription('Du machst ab jetzt Support'))
    .addSubcommand((s) => s.setName('aus').setDescription('Du hörst mit dem Support auf'))
    .addSubcommand((s) => s.setName('liste').setDescription('Wer ist gerade im Dienst?')),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const action = interaction.options.getSubcommand();
    if (action === 'liste') return interaction.editReply({ embeds: [await buildDutyList(interaction.guildId)] });
    return interaction.editReply({ content: await setDuty(interaction.guild, interaction.member, action === 'an') });
  },
};
