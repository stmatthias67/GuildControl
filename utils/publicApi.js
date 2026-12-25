'use strict';

/**
 * publicApi.js
 * Bot-Seite der öffentlichen API: führt Aufträge aus (ApiAction) und meldet neue und geänderte Fälle an andere Programme (WebhookEndpoint).
 */

const { createHmac } = require('node:crypto');
const { PermissionFlagsBits: P } = require('discord.js');
const ApiAction = require('../models/ApiAction');
const ModerationEvent = require('../models/ModerationEvent');
const WebhookEndpoint = require('../models/WebhookEndpoint');
const { APPEALABLE, caseLabel, findProblem, ignoreCode, punish, undo } = require('./moderation');
const { getCommunity } = require('./communityConfig');
const { runInGuild } = require('./guildContext');
const { postJson } = require('./safeRequest');
const { UNITS } = require('./duration');
const { every, inParallel } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const NEEDS = { warn: P.ModerateMembers, note: P.ModerateMembers, mute: P.ModerateMembers, kick: P.KickMembers, softban: P.BanMembers, ban: P.BanMembers };

// ── Aufträge ─────────────────────────────────────────────────────────────────

/** Führt einen Auftrag aus. @returns {Promise<{ error: string } | { caseNumber: number }>} */
async function runAction(guild, action) {
  const { type, reason, durationMs } = action;
  // Es gelten die Rechte der Person, die den Schlüssel erstellt hat. Verliert sie sie, kann der Schlüssel nichts mehr.
  const actor = await guild.members.fetch(action.actorId).catch(ignoreCode(10007));
  const event = type === 'undo' ? await ModerationEvent.findOne({ guildId: guild.id, caseNumber: action.undoCase }) : null;
  if (type === 'undo' && !APPEALABLE.includes(event?.type)) return { error: 'case_not_reversible' };
  if (!actor?.permissions.has(NEEDS[event?.type ?? type])) return { error: 'key_owner_not_permitted' };

  if (event) {
    if (await ModerationEvent.exists({ guildId: guild.id, 'meta.of': event.caseNumber })) return { error: 'already_reversed' };
    const lifted = await undo(guild, event, { actorId: actor.id, reason });
    return { caseNumber: lifted.caseNumber };
  }
  const user = await guild.client.users.fetch(action.userId).catch(ignoreCode(10013));
  if (!user) return { error: 'unknown_user' };
  const member = await guild.members.fetch(user.id).catch(ignoreCode(10007));
  if (!member && ['mute', 'kick', 'warn'].includes(type)) return { error: 'not_a_member' };
  const { moderation } = await getCommunity(guild.id);
  const problem = type === 'note' ? null : findProblem(guild, moderation, actor, user, member, type);
  if (problem) return { error: `refused: ${problem.replace('❌ ', '')}` };
  const done = await punish(guild, { type, actorId: actor.id, user, member, reason, durationMs, source: 'dashboard', meta: { apiKey: action.keyName } });
  return { caseNumber: done.event.caseNumber };
}

async function runActions(client) {
  for (const action of await ApiAction.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(50)) {
    const guild = client.guilds.cache.get(action.guildId);
    if (!guild) continue;
    // Erst abhaken: Ein Absturz mittendrin darf niemanden zweimal bestrafen
    await ApiAction.updateOne({ _id: action._id }, { $set: { status: 'failed', error: 'interrupted' } });
    const result = await runInGuild(guild.id, () => runAction(guild, action)).catch((err) => {
      logCatch('publicApi.action')(err);
      return { error: 'bot_failed' };
    });
    await ApiAction.updateOne({ _id: action._id }, { $set: { status: result.error ? 'failed' : 'done', error: '', ...result } });
  }
}

// ── Meldungen ────────────────────────────────────────────────────────────────

const SETTLE_MS = 5_000; // Website und Bot haben nicht exakt dieselbe Uhr
const MAX_PER_ROUND = 50;
const GIVE_UP_AFTER = 20;
const retryDelay = (failures) => Math.min(6 * UNITS.h, 30_000 * 2 ** (failures - 1));

/** Gleicher Aufbau wie publicCase() in WEB lib/api/public.ts. */
const publicCase = (e) => ({
  number: e.caseNumber, type: e.type, userId: e.targetId, moderatorId: e.actorId, reason: e.reason, source: e.source,
  evidence: e.evidence ?? [], createdAt: e.createdAt, expiresAt: e.expiresAt ?? null, undoes: e.meta?.of ?? null,
});

/** Alles, was in (from, until] mit diesen Fällen passiert ist, in der richtigen Reihenfolge. */
function deliveriesFor(events, from, until) {
  const within = (date) => date > from && date <= until;
  return events.flatMap((event) => {
    const changedAt = [...new Set((event.edits ?? []).map((e) => new Date(e.at).getTime()))].map((ms) => new Date(ms)).filter(within);
    return [
      ...(within(event.createdAt) ? [{ at: event.createdAt, type: 'moderation.case_created', event }] : []),
      ...changedAt.map((at) => ({ at, type: 'moderation.case_updated', event })),
    ];
  }).sort((a, b) => a.at - b.at);
}

const sign = (secret, timestamp, body) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

async function deliver(endpoint, { id, type, at, data }) {
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ id, type, guildId: endpoint.guildId, at, data });
  const status = await postJson(endpoint.url, body, { 'X-GuildControl-Event': type, 'X-GuildControl-Timestamp': String(timestamp), 'X-GuildControl-Signature': sign(endpoint.secret, timestamp, body) });
  if (status < 200 || status > 299) throw new Error(`Antwort ${status}`);
}

const save = (endpoint, $set) => WebhookEndpoint.updateOne({ _id: endpoint._id }, { $set });

async function sendTest(endpoint) {
  const result = await deliver(endpoint, { id: `test-${Date.now()}`, type: 'test', at: new Date(), data: {} }).then(() => 'Test angekommen', (err) => `Test fehlgeschlagen: ${err.message}`);
  await save(endpoint, { testPending: false, lastAt: new Date(), lastResult: result.slice(0, 200) });
}

async function report(endpoint) {
  if (endpoint.testPending) await sendTest(endpoint);
  if (!endpoint.active || endpoint.nextAt > new Date()) return;
  const from = endpoint.cursor;
  const until = new Date(Math.min(Date.now() - SETTLE_MS, from.getTime() + UNITS.d)); // nach einer langen Pause Tag für Tag
  if (until <= from) return;
  const range = { $gt: from, $lte: until };
  const events = await ModerationEvent.find({ guildId: endpoint.guildId, $or: [{ createdAt: range }, { edits: { $elemMatch: { at: range } } }] }).lean();
  const deliveries = deliveriesFor(events, from, until);
  for (const [i, { at, type, event }] of deliveries.entries()) {
    try {
      if (i === MAX_PER_ROUND) {
        await save(endpoint, { cursor: new Date(at - 1) });
        return;
      }
      await deliver(endpoint, { id: `${event._id}-${at.getTime()}`, type, at, data: publicCase(event) });
    } catch (err) {
      const failures = endpoint.failures + 1;
      // Ab hier später noch einmal. Was in derselben Millisekunde lag, kommt doppelt, deshalb hat jede Meldung eine feste id.
      await save(endpoint, {
        cursor: new Date(at - 1), failures, nextAt: new Date(Date.now() + retryDelay(failures)), active: failures < GIVE_UP_AFTER, lastAt: new Date(), lastResult: err.message.slice(0, 200),
      });
      return;
    }
  }
  if (deliveries.length) await save(endpoint, { cursor: until, failures: 0, lastAt: new Date(), lastResult: 'Angekommen' });
  else if (until - from > UNITS.h) await save(endpoint, { cursor: until });
}

async function reportAll(client) {
  const endpoints = await WebhookEndpoint.find({ $or: [{ active: true, nextAt: { $lte: new Date() } }, { testPending: true }] }).lean();
  await inParallel(endpoints.filter((e) => client.guilds.cache.has(e.guildId)), 8, (e) => report(e).catch(logCatch('publicApi.report')));
}

function initPublicApi(client) {
  every(5_000, 'publicApi.actions', () => runActions(client));
  every(10_000, 'publicApi.webhooks', () => reportAll(client));
}

module.exports = { deliveriesFor, initPublicApi, sign };
