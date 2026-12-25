const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { runCommand, suggestReasons } = require('../utils/moderation');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kickt einen Benutzer vom Server')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Der Benutzer, der gekickt werden soll')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Grund des Kicks')
        .setMaxLength(1000)
        .setAutocomplete(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers),

  autocomplete: suggestReasons,
  execute: (interaction) => runCommand(interaction, 'kick'),
};
