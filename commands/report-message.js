'use strict';

// Rechtsklick auf eine Nachricht → Apps → „Nachricht melden“
const { ContextMenuCommandBuilder, ApplicationCommandType } = require('discord.js');
const { checkReport, buildReasonModal } = require('../utils/reports');

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName('Nachricht melden')
    .setNameLocalizations({ 'en-US': 'Report message', 'en-GB': 'Report message' })
    .setType(ApplicationCommandType.Message),

  async execute(interaction) {
    const problem = await checkReport(interaction, interaction.targetMessage.author);
    if (problem) return interaction.reply({ content: problem, ephemeral: true });
    await interaction.showModal(buildReasonModal(interaction.targetMessage));
  },
};
