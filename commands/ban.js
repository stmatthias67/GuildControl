const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { runCommand, suggestReasons, MAX_DURATION_MS } = require('../utils/moderation');
const { parseDuration, UNITS } = require('../utils/duration');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Bannt einen Benutzer vom Server')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Der Benutzer, der gebannt werden soll')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Grund des Bans')
        .setMaxLength(1000)
        .setAutocomplete(true))
    .addStringOption(option =>
      option.setName('time')
        .setDescription('Bann auf Zeit, z. B. 12h oder 30d. Leer = dauerhaft'))
    .addIntegerOption(option =>
      option.setName('delete_days')
        .setDescription('Nachrichten der letzten X Tage löschen (0–7)')
        .setMinValue(0)
        .setMaxValue(7)
        .setRequired(false))
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

  autocomplete: suggestReasons,
  async execute(interaction) {
    const input = interaction.options.getString('time');
    const durationMs = input ? parseDuration(input) : null;
    if (input && (!durationMs || durationMs < UNITS.h || durationMs > MAX_DURATION_MS)) {
      return interaction.reply({ content: '❌ Ein Bann auf Zeit geht von `1h` bis `365d`, z. B. `12h` oder `30d`.', ephemeral: true });
    }
    return runCommand(interaction, 'ban', { durationMs, deleteDays: interaction.options.getInteger('delete_days') ?? 0 });
  },
};
