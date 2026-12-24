'use strict';

const { SlashCommandBuilder, EmbedBuilder, InteractionContextType } = require('discord.js');
const DonatorConfig = require('../models/DonatorConfig');
const { COLORS } = require('../utils/uiTheme');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('donate')
    .setDescription('Zeigt, wie du den Server unterstützen kannst und was du dafür bekommst.')
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    const cfg = await DonatorConfig.findOne({ guildId: interaction.guild.id }).lean();
    if (!cfg?.setupDone || !cfg.paymentMethods.length) {
      return interaction.reply({ content: '❌ Spenden sind auf diesem Server noch nicht eingerichtet.', ephemeral: true });
    }

    const embed = new EmbedBuilder()
      .setColor(COLORS.primary)
      .setTitle(`💎 ${interaction.guild.name} unterstützen`)
      .setDescription(cfg.paymentMethods
        .map((m) => [`**${m.name}**`, m.linkOrDetails, m.note && `*${m.note}*`].filter(Boolean).join('\n'))
        .join('\n\n').slice(0, 2000))
      .addFields(cfg.tiers.slice(0, 25).map((t) => ({
        name: `${t.label}${t.recommendedAmount > 0 ? ` · ab ${t.recommendedAmount.toLocaleString('de-DE')} €` : ''}`.slice(0, 256),
        value: ([t.roleId && `Rolle: <@&${t.roleId}>`, ...t.perks.map((p) => `• ${p}`)].filter(Boolean).join('\n') || 'Danke für deine Unterstützung!').slice(0, 700),
      })))
      .setFooter({ text: 'Die Rolle vergibt das Team, sobald deine Spende angekommen ist.' });
    return interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
