'use strict';

const { SlashCommandBuilder, EmbedBuilder, InteractionContextType } = require('discord.js');
const { getEconomy, withdraw, deposit, reserveItem, releaseItem, addToInventory } = require('../utils/economy');
const { isAutoAssignable } = require('../utils/autoRole');
const { COLORS } = require('../utils/uiTheme');
const { logCriticalError } = require('../utils/errorLogger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('shop')
    .setDescription('Artikel ansehen und mit der Server-Währung kaufen.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('liste').setDescription('Zeigt alle Artikel.'))
    .addSubcommand((s) => s.setName('kaufen').setDescription('Kauft einen Artikel.')
      .addStringOption((o) => o.setName('artikel').setDescription('Name des Artikels.').setRequired(true))),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const guildId = interaction.guild.id;
    const userId = interaction.user.id;
    const cfg = await getEconomy(guildId);
    if (!cfg?.enabled || !cfg.shop?.enabled) return interaction.editReply('❌ Der Shop ist auf diesem Server nicht aktiviert.');

    const { items } = cfg.shop;
    const money = (n) => `${cfg.currency.emoji} ${n.toLocaleString('de-DE')}`;

    if (interaction.options.getSubcommand() === 'liste') {
      const lines = items.map((i) => {
        const left = i.stock >= 0 ? ` · noch ${Math.max(0, i.stock - i.bought)}` : '';
        return `**${i.name}** · ${money(i.price)}${left}${i.roleId ? ` · <@&${i.roleId}>` : ''}${i.description ? `\n${i.description}` : ''}`;
      });
      const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle('🛒 Shop')
        .setDescription(lines.join('\n\n').slice(0, 4096) || 'Der Shop ist noch leer.')
        .setFooter({ text: 'Kaufen mit /shop kaufen' });
      return interaction.editReply({ embeds: [embed] });
    }

    const wanted = interaction.options.getString('artikel').trim().toLowerCase();
    const item = items.find((i) => i.name.trim().toLowerCase() === wanted);
    if (!item) return interaction.editReply('❌ Diesen Artikel gibt es nicht. Alle Namen stehen in `/shop liste`.');

    let role = null;
    if (item.type === 'role') {
      role = interaction.guild.roles.cache.get(item.roleId);
      if (!isAutoAssignable(role)) {
        return interaction.editReply('❌ Diese Rolle kann ich nicht vergeben. Bitte sag dem Team Bescheid.');
      }
      if (interaction.member.roles.cache.has(role.id)) return interaction.editReply('❌ Diese Rolle hast du schon.');
    }

    // Reihenfolge: abbuchen, Stück reservieren, ausliefern. Scheitert ein Schritt, wird alles davor zurückgenommen.
    const balance = await withdraw(guildId, userId, item.price);
    if (balance === null) return interaction.editReply(`❌ Dir fehlt Geld. Preis: ${money(item.price)}`);
    let reserved = false;
    try {
      reserved = await reserveItem(guildId, item);
      if (!reserved) {
        await deposit(guildId, userId, item.price);
        return interaction.editReply('❌ Dieser Artikel ist ausverkauft.');
      }
      if (role) await interaction.member.roles.add(role, 'GuildControl: Shop-Kauf');
      else await addToInventory(guildId, userId, item);
    } catch (err) {
      logCriticalError('shop.buy', err, { guildId, userId, itemId: item.id });
      if (reserved) await releaseItem(guildId, item);
      await deposit(guildId, userId, item.price);
      return interaction.editReply('❌ Der Kauf hat nicht geklappt, dein Geld ist zurück auf dem Konto.');
    }
    return interaction.editReply(`✅ **${item.name}** gekauft. Kontostand: ${money(balance)}`);
  },
};
