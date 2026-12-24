'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { checkReport, submitReport } = require('../utils/reports');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription('Meldet ein Mitglied beim Team')
    .addUserOption((option) => option.setName('user').setDescription('Wen möchtest du melden?').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Was ist passiert?').setRequired(true).setMaxLength(1000)),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const target = interaction.options.getUser('user');
    const problem = await checkReport(interaction, target);
    if (problem) return interaction.editReply({ content: problem });
    await submitReport(interaction, { targetId: target.id, reason: interaction.options.getString('reason') });
    await interaction.editReply({ content: '✅ Danke, deine Meldung ist beim Team angekommen.' });
  },
};
