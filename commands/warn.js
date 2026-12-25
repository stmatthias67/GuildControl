const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { runCommand, suggestReasons } = require('../utils/moderation');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Verwarnt einen Benutzer')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Der Benutzer, der verwarnt werden soll')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Grund der Verwarnung')
        .setMaxLength(1000)
        .setAutocomplete(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  autocomplete: suggestReasons,
  execute: (interaction) => runCommand(interaction, 'warn'),
};
