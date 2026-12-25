'use strict';

const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { getConfig } = require('../utils/securityManager');
const { quarantine, release } = require('../utils/quarantine');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('quarantaene')
    .setDescription('Sperrt ein Mitglied aus allen Channels aus, bis du es wieder freigibst')
    .addSubcommand((s) => s.setName('an').setDescription('Nimmt alle Rollen weg und merkt sie sich')
      .addUserOption((o) => o.setName('user').setDescription('Wer soll in Quarantäne?').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Warum?').setMaxLength(300)))
    .addSubcommand((s) => s.setName('aus').setDescription('Gibt die gemerkten Rollen zurück')
      .addUserOption((o) => o.setName('user').setDescription('Wer darf wieder raus?').setRequired(true)))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const { guild, member: actor, options } = interaction;
    const roleId = (await getConfig(guild.id)).roles.quarantineRoleId;
    if (!guild.roles.cache.has(roleId)) return interaction.editReply({ content: '❌ Es ist keine Quarantäne-Rolle eingestellt (Dashboard, Security).' });
    const user = options.getUser('user');
    if (options.getSubcommand() === 'aus') {
      const released = await release(guild, user.id, roleId, interaction.user.id);
      return interaction.editReply({ content: released ? `✅ ${user} ist wieder frei und hat die alten Rollen zurück.` : '❌ Diese Person ist nicht in Quarantäne.' });
    }

    const target = options.getMember('user');
    if (!target) return interaction.editReply({ content: '❌ Dieser Benutzer ist nicht auf dem Server.' });
    const outranked = guild.ownerId === actor.id || actor.roles.highest.comparePositionTo(target.roles.highest) > 0;
    if (target.id === guild.ownerId || target.id === actor.id || !outranked || !target.manageable) {
      return interaction.editReply({ content: '❌ Das geht bei dieser Person nicht, ihre Rolle steht zu hoch.' });
    }
    await quarantine(target, roleId, { by: interaction.user.id, reason: options.getString('reason') ?? 'Kein Grund angegeben' });
    return interaction.editReply({ content: `🔒 ${user} ist in Quarantäne. Mit \`/quarantaene aus\` gibst du die Rollen zurück.` });
  },
};
