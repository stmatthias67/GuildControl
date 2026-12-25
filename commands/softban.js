const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { runCommand, suggestReasons } = require('../utils/moderation');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('softban')
    .setDescription('Kickt einen Benutzer und löscht seine letzten Nachrichten')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Der Benutzer, der gekickt werden soll')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Grund des Kicks')
        .setMaxLength(1000)
        .setAutocomplete(true))
    .addIntegerOption(option =>
      option.setName('delete_days')
        .setDescription('Nachrichten der letzten X Tage löschen (0–7)')
        .setMinValue(1)
        .setMaxValue(7)
        .setRequired(false))
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

  autocomplete: suggestReasons,
  execute: (interaction) => runCommand(interaction, 'softban', { deleteDays: interaction.options.getInteger('delete_days') ?? 1 }),
};
