'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requestAbsence } = require('../utils/teamRequests');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('abwesend')
    .setDescription('Meldet dich für einen Zeitraum vom Team ab')
    .addStringOption((o) => o.setName('von').setDescription('Erster Tag, z. B. 24.12.').setRequired(true).setMaxLength(10))
    .addStringOption((o) => o.setName('bis').setDescription('Letzter Tag, z. B. 02.01.2027').setRequired(true).setMaxLength(10))
    .addStringOption((o) => o.setName('grund').setDescription('Warum bist du nicht da?').setRequired(true).setMaxLength(1000)),

  execute: (interaction) => requestAbsence(interaction, {
    from: interaction.options.getString('von'), to: interaction.options.getString('bis'), reason: interaction.options.getString('grund'),
  }),
};
