'use strict';

const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const SecurityConfig = require('../models/SecurityConfig');
const { activateLockdown, liftLockdown } = require('../utils/securityManager');

/** „Server verwalten“ oder eine der Lockdown-Rollen aus dem Dashboard (Security). */
function mayLockdown(member, roleIds = []) {
  return member.permissions.has(PermissionFlagsBits.ManageGuild) || roleIds.some((id) => member.roles.cache.has(id));
}

module.exports = {
  // Ohne Standard-Berechtigung: Discord würde den Befehl sonst vor den Lockdown-Rollen verstecken.
  data: new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Sperrt den Server für Mitglieder oder öffnet ihn wieder')
    .addSubcommand((sub) => sub.setName('an').setDescription('Niemand kann schreiben, Sprachkanälen oder dem Server beitreten')
      .addStringOption((option) => option.setName('reason').setDescription('Warum wird gesperrt?').setMaxLength(500)))
    .addSubcommand((sub) => sub.setName('aus').setDescription('Stellt alles wieder so her wie vorher')),
  mayLockdown,

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const { guild, member, user, options } = interaction;
    const config = await SecurityConfig.findOne({ guildId: guild.id }).lean();
    if (!mayLockdown(member, config?.roles?.lockdownRoleIds)) {
      return interaction.editReply({ content: '❌ Du hast keine Berechtigung dafür.' });
    }

    const active = Boolean(config?.lockdown?.active);
    if (options.getSubcommand() === 'an') {
      if (active) return interaction.editReply({ content: '❌ Der Lockdown ist schon aktiv.' });
      const { lockedChannels, invitesPaused } = await activateLockdown(guild, user.id, options.getString('reason') ?? undefined);
      return interaction.editReply({
        content: `🔒 Lockdown aktiv, **${lockedChannels}** Kanäle gesperrt.\n${invitesPaused ? 'Einladungen sind pausiert.' : '⚠️ Einladungen konnten nicht pausiert werden. Dem Bot fehlt „Server verwalten“.'}`,
      });
    }

    if (!active) return interaction.editReply({ content: '❌ Es ist kein Lockdown aktiv.' });
    await liftLockdown(guild, user.id);
    await interaction.editReply({ content: '🔓 Lockdown aufgehoben' });
  },
};
