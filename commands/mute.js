const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { runCommand, suggestReasons, MAX_DURATION_MS } = require('../utils/moderation');
const { parseDuration } = require('../utils/duration');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Mutet einen Benutzer für eine bestimmte Zeit (Timeout)')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Der Benutzer, der gemutet werden soll')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('time')
        .setDescription('Dauer des Mutes (z. B. 10m, 2h, 60d)')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Grund des Mutes')
        .setMaxLength(1000)
        .setAutocomplete(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  autocomplete: suggestReasons,
  async execute(interaction) {
    const durationMs = parseDuration(interaction.options.getString('time'));
    if (!durationMs || durationMs > MAX_DURATION_MS) {
      return interaction.reply({ content: '❌ Ungültige Dauer. Verwende z. B. `5m`, `2h` oder `60d`, höchstens `365d`.', ephemeral: true });
    }
    return runCommand(interaction, 'mute', { durationMs });
  },
};
