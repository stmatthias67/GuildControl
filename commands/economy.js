'use strict';

const { SlashCommandBuilder, EmbedBuilder, InteractionContextType } = require('discord.js');
const EconomyAccount = require('../models/EconomyAccount');
const { getEconomy, getAccount, randomAmount, claim } = require('../utils/economy');
const { COLORS } = require('../utils/uiTheme');

// Je Verdienstart: Zeitfeld im Konto und Texte
const INCOME = {
  daily: { field: 'lastDaily', title: '🎁 Tägliche Belohnung' },
  work: { field: 'lastWork', title: '💼 Arbeit' },
  crime: { field: 'lastCrime', title: '🦹 Verbrechen' },
};

function rollIncome(kind, cfg) {
  if (kind === 'daily') return cfg.amount;
  // Zufall in ganzen Prozent, passend zur Eingabe im Dashboard
  if (kind === 'crime' && randomAmount(1, 100) <= cfg.failChance * 100) return -cfg.fineAmount;
  return randomAmount(cfg.minAmount, cfg.maxAmount);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('economy')
    .setDescription('Server-Währung: Konto, verdienen und Rangliste.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('konto').setDescription('Zeigt einen Kontostand.')
      .addUserOption((o) => o.setName('mitglied').setDescription('Wessen Konto? (Standard: deins)')))
    .addSubcommand((s) => s.setName('daily').setDescription('Holt die tägliche Belohnung ab.'))
    .addSubcommand((s) => s.setName('work').setDescription('Arbeiten und verdienen.'))
    .addSubcommand((s) => s.setName('crime').setDescription('Riskant: hoher Gewinn oder Strafe.'))
    .addSubcommand((s) => s.setName('rangliste').setDescription('Die reichsten Mitglieder.')),

  async execute(interaction) {
    await interaction.deferReply();
    const guildId = interaction.guild.id;
    const cfg = await getEconomy(guildId);
    if (!cfg?.enabled) return interaction.editReply('❌ Economy ist auf diesem Server nicht aktiviert.');

    const money = (n) => `${cfg.currency.emoji} **${n.toLocaleString('de-DE')}** ${cfg.currency.name}`;
    const embed = new EmbedBuilder().setColor(COLORS.primary);
    const sub = interaction.options.getSubcommand();

    if (sub === 'konto') {
      const user = interaction.options.getUser('mitglied') ?? interaction.user;
      const account = await getAccount(guildId, user.id);
      embed.setTitle(`Konto von ${user.username}`).setDescription(money(account.balance));
      if (account.inventory.length) {
        embed.addFields({ name: 'Inventar', value: account.inventory.slice(-15).map((i) => `• ${i.name}`).join('\n').slice(0, 1024) });
      }
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'rangliste') {
      if (!cfg.leaderboard?.enabled) return interaction.editReply('❌ Die Rangliste ist deaktiviert.');
      const size = Math.min(Math.max(cfg.leaderboard.pageSize || 10, 1), 25);
      const top = await EconomyAccount.find({ guildId, balance: { $gt: 0 } }).sort({ balance: -1 }).limit(size).lean();
      embed.setTitle('💰 Rangliste')
        .setDescription(top.map((a, i) => `**${i + 1}.** <@${a.userId}>: ${money(a.balance)}`).join('\n') || 'Noch hat niemand etwas verdient.');
      return interaction.editReply({ embeds: [embed] });
    }

    if (!cfg[sub]?.enabled) return interaction.editReply('❌ Das ist auf diesem Server deaktiviert.');
    const { field, title } = INCOME[sub];
    const delta = rollIncome(sub, cfg[sub]);
    const result = await claim(guildId, interaction.user.id, field, cfg[sub].cooldown, delta);
    if (result.readyAt) {
      return interaction.editReply(`⏳ Das geht wieder <t:${Math.ceil(result.readyAt / 1000)}:R>.`);
    }
    embed.setTitle(title)
      .setColor(delta < 0 ? COLORS.danger : COLORS.success)
      .setDescription((delta < 0 ? `Erwischt! Strafe: ${money(-delta)}` : `Du bekommst ${money(delta)}`) + `\nKontostand: ${money(result.balance)}`);
    return interaction.editReply({ embeds: [embed] });
  },
};
