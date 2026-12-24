'use strict';

/**
 * dailyStats.js
 * Zählt Beitritte, Austritte und Nachrichten pro Tag für den Wochen-Report.
 * Nur Zahlen, keine Inhalte. Gesammelt im Speicher, einmal pro Minute in die DB.
 */

const DailyStat = require('../models/DailyStat');
const { every } = require('./scheduler');

const FLUSH_MS = 60_000;
let pending = new Map(); // `${guildId}:${Tag}` → { joins, leaves, messages }

const dayOf = (date) => date.toISOString().slice(0, 10);

function count(guildId, field) {
  const key = `${guildId}:${dayOf(new Date())}`;
  const entry = pending.get(key) ?? { joins: 0, leaves: 0, messages: 0 };
  entry[field]++;
  pending.set(key, entry);
}

async function flush() {
  if (!pending.size) return;
  const batch = pending;
  pending = new Map();
  await DailyStat.bulkWrite([...batch].map(([key, $inc]) => {
    const [guildId, day] = key.split(':');
    return { updateOne: { filter: { guildId, day }, update: { $inc, $setOnInsert: { createdAt: new Date() } }, upsert: true } };
  }));
}

/** Summe der letzten Tage, der heutige zählt mit. */
async function sumDays(guildId, days, now = new Date()) {
  const from = dayOf(new Date(now - (days - 1) * 86_400_000));
  const [sum] = await DailyStat.aggregate([
    { $match: { guildId, day: { $gte: from } } },
    { $group: { _id: null, joins: { $sum: '$joins' }, leaves: { $sum: '$leaves' }, messages: { $sum: '$messages' } } },
  ]);
  return { joins: 0, leaves: 0, messages: 0, ...sum };
}

module.exports = {
  countMessage: (guildId) => count(guildId, 'messages'),
  countJoin: (guildId) => count(guildId, 'joins'),
  countLeave: (guildId) => count(guildId, 'leaves'),
  initDailyStats: () => every(FLUSH_MS, 'dailyStats.flush', flush),
  flush,
  sumDays,
};
