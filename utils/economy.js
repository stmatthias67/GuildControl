'use strict';

/**
 * economy.js
 * Kontobewegungen und Spielregeln. Jede Buchung ist ein einzelnes atomares Update,
 * damit doppelte Klicks weder Cooldowns umgehen noch das Konto ins Minus bringen.
 */

const { randomInt } = require('crypto');
const EconomyConfig = require('../models/EconomyConfig');
const EconomyAccount = require('../models/EconomyAccount');

const getEconomy = (guildId) => EconomyConfig.findOne({ guildId }).lean();

function getAccount(guildId, userId) {
  return EconomyAccount.findOneAndUpdate(
    { guildId, userId },
    { $setOnInsert: { guildId, userId } },
    { upsert: true, new: true },
  );
}

/** Zufallsbetrag, auch wenn im Dashboard Min und Max vertauscht sind. */
const randomAmount = (a, b) => randomInt(Math.min(a, b), Math.max(a, b) + 1);

/**
 * Bucht eine Belohnung oder Strafe, wenn der Cooldown abgelaufen ist.
 * @param {'lastDaily'|'lastWork'|'lastCrime'} field
 * @returns {Promise<{balance:number}|{readyAt:Date}>}
 */
async function claim(guildId, userId, field, cooldownSeconds, delta) {
  await getAccount(guildId, userId);
  const now = new Date();
  const account = await EconomyAccount.findOneAndUpdate(
    { guildId, userId, $or: [{ [field]: null }, { [field]: { $lte: new Date(now - cooldownSeconds * 1000) } }] },
    [{ $set: { [field]: now, balance: { $max: [0, { $add: ['$balance', delta] }] } } }], // Strafen nie unter 0
    { new: true, updatePipeline: true },
  );
  if (account) return { balance: account.balance };
  const current = await getAccount(guildId, userId);
  return { readyAt: new Date(current[field].getTime() + cooldownSeconds * 1000) };
}

/** Zieht einen Betrag ab. @returns {Promise<number|null>} neuer Kontostand oder null, wenn das Geld nicht reicht */
async function withdraw(guildId, userId, amount) {
  const account = await EconomyAccount.findOneAndUpdate(
    { guildId, userId, balance: { $gte: amount } },
    { $inc: { balance: -amount } },
    { new: true },
  );
  return account ? account.balance : null;
}

async function deposit(guildId, userId, amount) {
  const account = await EconomyAccount.findOneAndUpdate({ guildId, userId }, { $inc: { balance: amount } }, { new: true, upsert: true });
  return account.balance;
}

/** Reserviert ein Stück eines Shop-Artikels. @returns {Promise<boolean>} false = ausverkauft */
async function reserveItem(guildId, item) {
  const match = { id: item.id };
  if (item.stock >= 0) match.bought = { $lt: item.stock };
  const result = await EconomyConfig.updateOne(
    { guildId, 'shop.items': { $elemMatch: match } },
    { $inc: { 'shop.items.$.bought': 1 } },
  );
  return result.modifiedCount > 0;
}

const releaseItem = (guildId, item) => EconomyConfig.updateOne(
  { guildId, 'shop.items.id': item.id },
  { $inc: { 'shop.items.$.bought': -1 } },
);

const addToInventory = (guildId, userId, item) => EconomyAccount.updateOne(
  { guildId, userId },
  { $push: { inventory: { itemId: item.id, name: item.name, boughtAt: new Date() } } },
);

// ── Spielregeln (reine Funktionen, liefern die Auszahlung inklusive Einsatz) ──────

const SLOT_SYMBOLS = ['🍒', '🍋', '🔔', '⭐', '💎'];

function slotsPayout(reels, bet) {
  const distinct = new Set(reels).size;
  if (distinct === 1) return bet * 10;
  return distinct === 2 ? bet : 0; // Paar: Einsatz zurück
}

const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const rouletteColor = (n) => (n === 0 ? 'gruen' : RED.has(n) ? 'rot' : 'schwarz');

/** @param {string} pick - rot, schwarz, gerade, ungerade oder eine Zahl 0–36 */
function roulettePayout(pick, number, bet) {
  if (/^\d+$/.test(pick)) return Number(pick) === number ? bet * 36 : 0;
  if (number === 0) return 0;
  const wins = pick === rouletteColor(number)
    || (pick === 'gerade' && number % 2 === 0)
    || (pick === 'ungerade' && number % 2 === 1);
  return wins ? bet * 2 : 0;
}

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];

function newDeck() {
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function handValue(cards) {
  let value = cards.reduce((sum, { rank }) => sum + (rank === 'A' ? 11 : Number(rank) || 10), 0);
  let aces = cards.filter((c) => c.rank === 'A').length;
  while (value > 21 && aces > 0) { value -= 10; aces--; }
  return value;
}

function blackjackPayout(player, dealer, bet) {
  const p = handValue(player);
  const d = handValue(dealer);
  if (p > 21) return 0;
  const natural = (cards, value) => value === 21 && cards.length === 2;
  if (natural(player, p) && !natural(dealer, d)) return Math.floor(bet * 2.5);
  if (natural(dealer, d) && !natural(player, p)) return 0;
  if (d > 21 || p > d) return bet * 2;
  return p === d ? bet : 0;
}

module.exports = {
  getEconomy, getAccount, randomAmount, claim, withdraw, deposit, reserveItem, releaseItem, addToInventory,
  SLOT_SYMBOLS, slotsPayout, rouletteColor, roulettePayout, newDeck, handValue, blackjackPayout,
};
