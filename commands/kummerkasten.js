'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { openFeedbackModal, readFeedbackAnswer } = require('../utils/teamRequests');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('kummerkasten')
    .setDescription('Schreib der Teamleitung, auf Wunsch anonym')
    .addSubcommand((s) => s.setName('schreiben').setDescription('Schickt der Teamleitung eine Nachricht')
      .addBooleanOption((o) => o.setName('anonym').setDescription('Soll dein Name verborgen bleiben?').setRequired(true)))
    .addSubcommand((s) => s.setName('antwort').setDescription('Zeigt die Antwort auf eine anonyme Nachricht')
      .addStringOption((o) => o.setName('code').setDescription('Der Code, den du beim Schreiben bekommen hast').setRequired(true).setMaxLength(20))),

  execute: (interaction) => (interaction.options.getSubcommand() === 'schreiben'
    ? openFeedbackModal(interaction, interaction.options.getBoolean('anonym'))
    : readFeedbackAnswer(interaction, interaction.options.getString('code'))),
};
