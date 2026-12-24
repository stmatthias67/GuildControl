'use strict';

const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, InteractionContextType,
} = require('discord.js');
const { randomInt } = require('crypto');
const {
  getEconomy, withdraw, deposit, SLOT_SYMBOLS, slotsPayout, rouletteColor, roulettePayout, newDeck, handValue, blackjackPayout,
} = require('../utils/economy');
const { COLORS, BUTTON_STYLE } = require('../utils/uiTheme');
const { logCatch } = require('../utils/errorLogger');

const PICKS = ['rot', 'schwarz', 'gerade', 'ungerade'];
const BLACKJACK_TIMEOUT_MS = 2 * 60 * 1000;

// shortcut: Laufende Blackjack-Runden nur im Speicher, bei einem Neustart verfällt der Einsatz. Bei echten Beschwerden in die DB legen.
const games = new Map(); // `${guildId}-${userId}` → Runde

const bet = (o) => o.setName('einsatz').setDescription('Dein Einsatz.').setRequired(true).setMinValue(1);
const money = (cfg, n) => `${cfg.currency.emoji} **${n.toLocaleString('de-DE')}**`;

function resultEmbed(cfg, title, text, stake, payout, balance) {
  const won = payout - stake;
  const verdict = won > 0 ? `Gewonnen: ${money(cfg, won)}` : won === 0 ? 'Einsatz zurück.' : `Verloren: ${money(cfg, -won)}`;
  return new EmbedBuilder()
    .setTitle(title)
    .setColor(won > 0 ? COLORS.success : won === 0 ? COLORS.neutral : COLORS.danger)
    .setDescription(`${text}\n\n${verdict}\nKontostand: ${money(cfg, balance)}`);
}

// ── Blackjack ────────────────────────────────────────────────────────────────

const showCards = (cards) => cards.map((c) => `\`${c.rank}${c.suit}\``).join(' ');

function blackjackView(game) {
  return {
    embeds: [new EmbedBuilder()
      .setTitle('🃏 Blackjack')
      .setColor(COLORS.primary)
      .setDescription(`Du: ${showCards(game.player)} (${handValue(game.player)})\nDealer: ${showCards(game.dealer.slice(0, 1))} \`?\``)
      .setFooter({ text: 'Nach 2 Minuten ohne Klick wird automatisch gehalten.' })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`casino_hit_${game.userId}`).setLabel('Karte').setStyle(BUTTON_STYLE.primary),
      new ButtonBuilder().setCustomId(`casino_stand_${game.userId}`).setLabel('Halten').setStyle(BUTTON_STYLE.confirm),
    )],
  };
}

async function finishBlackjack(game) {
  // delete() ist zugleich die Sperre: Nur ein Aufruf (Klick oder Timeout) darf auszahlen.
  if (!games.delete(game.key)) return null;
  clearTimeout(game.timer);
  if (handValue(game.player) <= 21) {
    while (handValue(game.dealer) < 17) game.dealer.push(game.deck.pop());
  }
  const payout = blackjackPayout(game.player, game.dealer, game.stake);
  const balance = await deposit(game.guildId, game.userId, payout);
  const text = `Du: ${showCards(game.player)} (${handValue(game.player)})\nDealer: ${showCards(game.dealer)} (${handValue(game.dealer)})`;
  return { embeds: [resultEmbed(game.cfg, '🃏 Blackjack', text, game.stake, payout, balance)], components: [] };
}

async function handleButton(interaction) {
  const [, action, ownerId] = interaction.customId.split('_');
  if (interaction.user.id !== ownerId) {
    return interaction.reply({ content: '❌ Das ist nicht deine Runde.', ephemeral: true });
  }
  await interaction.deferUpdate();
  const game = games.get(`${interaction.guildId}-${ownerId}`);
  if (!game || game.messageId !== interaction.message.id) {
    return interaction.editReply({ content: 'Diese Runde ist abgelaufen.', components: [] });
  }
  if (action === 'hit') game.player.push(game.deck.pop());
  const done = action === 'stand' || handValue(game.player) >= 21;
  const view = done ? await finishBlackjack(game) : blackjackView(game);
  return view && interaction.editReply(view);
}

// ── Command ──────────────────────────────────────────────────────────────────

module.exports = {
  data: new SlashCommandBuilder()
    .setName('casino')
    .setDescription('Spiele um die Server-Währung (kein echtes Geld).')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('coinflip').setDescription('Kopf oder Zahl, doppelter Einsatz.')
      .addIntegerOption(bet)
      .addStringOption((o) => o.setName('seite').setDescription('Deine Wahl.').setRequired(true)
        .addChoices({ name: 'Kopf', value: 'Kopf' }, { name: 'Zahl', value: 'Zahl' })))
    .addSubcommand((s) => s.setName('slots').setDescription('Drei gleiche: 10-facher Einsatz. Paar: Einsatz zurück.').addIntegerOption(bet))
    .addSubcommand((s) => s.setName('roulette').setDescription('Farbe oder gerade/ungerade: 2-fach. Zahl: 36-fach.')
      .addIntegerOption(bet)
      .addStringOption((o) => o.setName('tipp').setDescription('rot, schwarz, gerade, ungerade oder eine Zahl von 0 bis 36.').setRequired(true)))
    .addSubcommand((s) => s.setName('blackjack').setDescription('Näher an 21 als der Dealer.').addIntegerOption(bet)),

  handleButton,

  async execute(interaction) {
    await interaction.deferReply();
    const guildId = interaction.guild.id;
    const userId = interaction.user.id;
    const name = interaction.options.getSubcommand();
    const stake = interaction.options.getInteger('einsatz');
    const cfg = await getEconomy(guildId);

    if (!cfg?.enabled || !cfg.casino?.enabled || !cfg.casino[name]?.enabled) {
      return interaction.editReply('❌ Dieses Spiel ist auf diesem Server nicht aktiviert.');
    }
    if (stake > cfg.casino[name].maxBet) {
      return interaction.editReply(`❌ Der höchste Einsatz ist ${money(cfg, cfg.casino[name].maxBet)}.`);
    }
    const pick = interaction.options.getString('tipp')?.trim().toLowerCase();
    if (name === 'roulette' && !PICKS.includes(pick) && !(/^\d{1,2}$/.test(pick) && Number(pick) <= 36)) {
      return interaction.editReply('❌ Erlaubt sind rot, schwarz, gerade, ungerade oder eine Zahl von 0 bis 36.');
    }
    const key = `${guildId}-${userId}`;
    if (name === 'blackjack' && games.has(key)) {
      return interaction.editReply('❌ Du hast noch eine offene Runde.');
    }

    let game = null;
    if (name === 'blackjack') {
      // Vor dem ersten await eintragen, damit ein zweiter Aufruf keine zweite Runde startet.
      const deck = newDeck();
      game = { key, guildId, userId, cfg, stake, deck, player: [deck.pop(), deck.pop()], dealer: [deck.pop(), deck.pop()] };
      games.set(key, game);
    }
    let paid = null;
    try {
      paid = await withdraw(guildId, userId, stake);
    } finally {
      if (game && paid === null) games.delete(key);
    }
    if (paid === null) return interaction.editReply('❌ So viel hast du nicht auf dem Konto.');

    if (game) {
      if (handValue(game.player) === 21) return interaction.editReply(await finishBlackjack(game));
      game.timer = setTimeout(() => {
        finishBlackjack(game)
          .then((view) => view && interaction.editReply(view))
          .catch(logCatch('casino.blackjackTimeout'));
      }, BLACKJACK_TIMEOUT_MS);
      const message = await interaction.editReply(blackjackView(game));
      game.messageId = message.id;
      return message;
    }

    let payout;
    let text;
    if (name === 'coinflip') {
      const side = randomInt(2) ? 'Kopf' : 'Zahl';
      payout = side === interaction.options.getString('seite') ? stake * 2 : 0;
      text = `🪙 **${side}**`;
    } else if (name === 'slots') {
      const reels = Array.from({ length: 3 }, () => SLOT_SYMBOLS[randomInt(SLOT_SYMBOLS.length)]);
      payout = slotsPayout(reels, stake);
      text = `🎰 ${reels.join(' ')}`;
    } else {
      const number = randomInt(37);
      payout = roulettePayout(pick, number, stake);
      text = `${{ rot: '🔴', schwarz: '⚫', gruen: '🟢' }[rouletteColor(number)]} **${number}** (dein Tipp: ${pick})`;
    }
    const balance = payout ? await deposit(guildId, userId, payout) : paid;
    return interaction.editReply({ embeds: [resultEmbed(cfg, `Casino: ${name}`, text, stake, payout, balance)] });
  },
};
