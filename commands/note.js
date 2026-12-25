const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { runCommand, suggestReasons } = require('../utils/moderation');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('note')
    .setDescription('Hält etwas zu einem Mitglied fest, ohne es zu bestrafen')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Das Mitglied, um das es geht')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Text der Notiz')
        .setMaxLength(1000)
        .setAutocomplete(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  autocomplete: suggestReasons,
  execute: (interaction) => runCommand(interaction, 'note'),
};
