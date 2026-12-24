'use strict';

const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits: P, ChannelType, InteractionContextType } = require('discord.js');
const {
  GIVEAWAY_EMOJI, getEngagement, isManager, saveGiveaway, endGiveaway,
} = require('../utils/engagement');
const { COLORS } = require('../utils/uiTheme');
const { logCatch } = require('../utils/errorLogger');

module.exports = {
  // Keine setDefaultMemberPermissions: Die Manager-Rollen aus dem Dashboard sähen den Command sonst nicht. Geprüft wird unten.
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Giveaways starten und beenden.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s
      .setName('start')
      .setDescription('Startet ein Giveaway.')
      .addStringOption((o) => o.setName('preis').setDescription('Was gibt es zu gewinnen?').setRequired(true).setMaxLength(200))
      .addIntegerOption((o) => o.setName('gewinner').setDescription('Anzahl der Gewinner (Standard: 1).').setMinValue(1).setMaxValue(20))
      .addIntegerOption((o) => o.setName('stunden').setDescription('Laufzeit in Stunden (Standard: aus dem Dashboard).').setMinValue(1).setMaxValue(720))
      .addIntegerOption((o) => o.setName('level').setDescription('Mindest-Level zum Gewinnen.').setMinValue(1))
      .addRoleOption((o) => o.setName('rolle').setDescription('Nur Mitglieder mit dieser Rolle können gewinnen.'))
      .addChannelOption((o) => o.setName('kanal').setDescription('Zielkanal (Standard: aktueller Kanal).')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s
      .setName('beenden')
      .setDescription('Beendet ein Giveaway sofort und zieht die Gewinner.')
      .addStringOption((o) => o.setName('nachricht').setDescription('Nachrichten-ID des Giveaways.').setRequired(true))),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const cfg = await getEngagement(interaction.guild.id);
    if (!cfg?.enabled || !cfg.giveaways?.enabled) {
      return interaction.editReply('❌ Giveaways sind auf diesem Server nicht aktiviert.');
    }
    if (!isManager(interaction.member, cfg.giveaways.managerRoleIds)) {
      return interaction.editReply('❌ Du darfst hier keine Giveaways verwalten.');
    }

    if (interaction.options.getSubcommand() === 'beenden') {
      const messageId = interaction.options.getString('nachricht').trim();
      const giveaway = cfg.activeGiveaways.find((g) => g.messageId === messageId && !g.ended);
      if (!giveaway) return interaction.editReply('❌ Kein laufendes Giveaway mit dieser Nachrichten-ID.');
      const winners = await endGiveaway(interaction.client, interaction.guild.id, giveaway);
      return interaction.editReply(winners ? `✅ Beendet, ${winners.length} Gewinner gezogen.` : '❌ Das Giveaway wurde gerade schon beendet.');
    }

    const channel = interaction.options.getChannel('kanal') ?? interaction.channel;
    const needed = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AddReactions, P.ReadMessageHistory];
    if (!channel.permissionsFor(interaction.guild.members.me)?.has(needed)) {
      return interaction.editReply(`❌ Mir fehlen Rechte in ${channel} (Senden, Embeds, Reaktionen, Verlauf lesen).`);
    }

    const prize = interaction.options.getString('preis');
    const winnerCount = interaction.options.getInteger('gewinner') ?? 1;
    const hours = interaction.options.getInteger('stunden');
    const seconds = hours ? hours * 3600 : Math.max(60, cfg.giveaways.defaultDuration ?? 86400);
    const requiredLevel = interaction.options.getInteger('level') ?? 0;
    const role = interaction.options.getRole('rolle');
    const startAt = new Date();
    const endAt = new Date(startAt.getTime() + seconds * 1000);

    const lines = [
      `Reagiere mit ${GIVEAWAY_EMOJI}, um teilzunehmen.`,
      `⏱️ Endet: <t:${Math.floor(endAt / 1000)}:R>`,
      `🏆 Gewinner: **${winnerCount}**`,
      requiredLevel && `📈 Mindest-Level: **${requiredLevel}**`,
      role && `🛂 Benötigte Rolle: ${role}`,
    ].filter(Boolean);

    const message = await channel.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.primary)
        .setTitle(`🎉 Giveaway: ${prize}`)
        .setDescription(lines.join('\n'))
        .setFooter({ text: `Gestartet von ${interaction.user.tag}` })
        .setTimestamp(endAt)],
    });
    try {
      await message.react(GIVEAWAY_EMOJI);
      await saveGiveaway(interaction.guild.id, {
        id: message.id, title: prize, prize, channelId: channel.id, messageId: message.id,
        winnerCount, requiredLevel, requiredRoleIds: role ? [role.id] : [], startAt, endAt, hostedBy: interaction.user.id,
      });
    } catch (err) {
      await message.delete().catch(logCatch('giveaway.rollback')); // ohne DB-Eintrag würde es nie enden
      throw err;
    }
    return interaction.editReply(`✅ Giveaway läuft in ${channel}. Nachrichten-ID zum vorzeitigen Beenden: \`${message.id}\``);
  },
};
