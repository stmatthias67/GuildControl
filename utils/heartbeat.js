'use strict';

/**
 * heartbeat.js
 * Schreibt jede Minute ein Lebenszeichen in die DB. Das Web meldet darüber unter /api/status, ob der Bot läuft.
 * Nach einem Ausfall bekommt der Besitzer der Discord-App eine Nachricht, wie lange der Bot weg war.
 */

const BotStatus = require('../models/BotStatus');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const BEAT_MS = 60_000;
const REPORT_AFTER_MS = 5 * 60_000; // kurze Neustarts nicht melden

async function notifyOwner(client, text) {
  const { owner } = await client.application.fetch();
  const userId = owner?.ownerId ?? owner?.id; // Team oder einzelner Nutzer
  if (!userId) return;
  const user = await client.users.fetch(userId);
  await user.send(text);
}

async function initHeartbeat(client) {
  const startedAt = new Date();
  const last = await BotStatus.findById('bot').lean().catch(logCatch('heartbeat.read'));
  every(BEAT_MS, 'heartbeat.beat', () => BotStatus.updateOne(
    { _id: 'bot' },
    { $set: { lastSeen: new Date(), startedAt, guildCount: client.guilds.cache.size } },
    { upsert: true }
  ));
  if (last && startedAt - last.lastSeen > REPORT_AFTER_MS) {
    const from = Math.floor(last.lastSeen / 1000);
    const minutes = Math.round((startedAt - last.lastSeen) / 60_000);
    await notifyOwner(client, `⚠️ Der Bot war **${minutes} Minuten** offline (seit <t:${from}:f>) und läuft jetzt wieder.`)
      .catch(logCatch('heartbeat.notifyOwner'));
  }
}

module.exports = { initHeartbeat };
