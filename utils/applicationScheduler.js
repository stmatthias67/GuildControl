'use strict';

/**
 * applicationScheduler.js
 * Periodischer Check (alle 30 Sekunden):
 * - Erstellt zum Terminzeitpunkt den Interview-Voice-Channel.
 * - Fragt nach Ablauf einer Probezeit nach dem Ergebnis.
 * - Zieht Bewerbungen und Entscheidungen von der Website in Discord nach.
 * Start via initApplicationScheduler(client) einmalig in index.js.
 */

const Application = require('../models/Application');
const { askTrialResult, createInterviewChannel, syncFromWeb } = require('../interactions/applicationHandler');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { logCatch, logCriticalError } = require('./errorLogger');

const CHECK_INTERVAL_MS = 30 * 1000;
const LATE_MS = 15 * 60 * 1000; // so spät wird ein Termin nach einem Ausfall noch nachgeholt

async function checkDueInterviews(client) {
  const now = new Date();
  const dueApplications = await Application.find({
    status: 'scheduled',
    interviewAt: { $lte: now, $gte: new Date(now.getTime() - LATE_MS) },
    interviewChannelId: null,
  });

  for (const application of dueApplications) {
    try {
      const guild = await client.guilds.fetch(application.guildId);
      await runInGuild(guild.id, () => createInterviewChannel(client, application, guild));
    } catch (err) {
      console.error('[applicationScheduler] Fehler beim Erstellen des Interview-Channels:', err);
    }
  }
}

async function checkTrials(client) {
  for (const application of await Application.find({ status: 'hired', trialAsked: false, trialResult: null, trialEndsAt: { $ne: null, $lte: new Date() } }).limit(50)) {
    if (!client.guilds.cache.has(application.guildId)) continue;
    await runInGuild(application.guildId, () => askTrialResult(client, application)).catch(logCatch('applicationScheduler.trial'));
  }
}

async function syncWebApplications(client) {
  for (const application of await Application.find({ syncPending: true }).limit(50)) {
    try {
      if (client.guilds.cache.has(application.guildId)) {
        await runInGuild(application.guildId, () => syncFromWeb(client, application));
      }
      // Nur abhaken, wenn seit dem Lesen nichts Neues dazukam
      await Application.updateOne({ _id: application._id, updatedAt: application.updatedAt }, { $set: { syncPending: false } });
    } catch (err) {
      logCriticalError('applicationScheduler.syncWeb', err, { guildId: application.guildId, id: String(application._id) });
    }
  }
}

function initApplicationScheduler(client) {
  every(CHECK_INTERVAL_MS, 'applicationScheduler', async () => {
    await checkDueInterviews(client);
    await checkTrials(client);
    await syncWebApplications(client);
  });
}

module.exports = { initApplicationScheduler, syncWebApplications };
