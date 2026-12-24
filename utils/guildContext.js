'use strict';

/**
 * guildContext.js
 * Wendet Sprache und Embed-Farbe eines Servers auf alles an, was der Bot sendet.
 * index.js führt jedes Event in runInGuild() aus, dadurch ist der Server auch bei Direktnachrichten bekannt.
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const GuildConfig = require('../models/GuildConfig');
const { translate } = require('./i18n');
const { DEFAULT_TIME_ZONE } = require('./zonedTime');
const { COLORS } = require('./uiTheme');
const { logCatch } = require('./errorLogger');

const storage = new AsyncLocalStorage();
const runInGuild = (guildId, fn) => (guildId ? storage.run(guildId, fn) : fn());
/** Für Abläufe, die in einer Direktnachricht beginnen und den Server erst aus der DB erfahren. */
const enterGuild = (guildId) => storage.enterWith(guildId);

/** Server aus den Argumenten eines discord.js-Events. */
function guildIdOf(args) {
  for (const a of args) {
    const id = a?.guild?.id ?? a?.guildId ?? (a?.members && a?.channels && a?.roles ? a.id : null);
    if (id) return id;
  }
  return null;
}

// Ausnahme von „kein Cache“: Sonst käme zu jeder gesendeten Nachricht eine Datenbank-Abfrage dazu.
const TTL_MS = 30_000;
const cache = new Map();

async function getSettings(guildId) {
  const hit = cache.get(guildId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.settings;
  const doc = await GuildConfig.findOne({ guildId }, { settings: 1 }).lean();
  const settings = { embedColor: null, timezone: DEFAULT_TIME_ZONE, language: 'de', ...doc?.settings };
  cache.set(guildId, { at: Date.now(), settings });
  return settings;
}

const getTimeZone = async (guildId) => (await getSettings(guildId)).timezone;

// ── Ausgehende Nachrichten ───────────────────────────────────────────────────

function applySettings(body, settings) {
  const t = (s) => translate(s, settings.language);
  const color = /^#[0-9a-f]{6}$/i.test(settings.embedColor ?? '') ? parseInt(settings.embedColor.slice(1), 16) : null;

  const embed = (e) => ({
    ...e,
    ...(e.title && { title: t(e.title) }),
    ...(e.description && { description: t(e.description) }),
    ...(e.footer && { footer: { ...e.footer, text: t(e.footer.text) } }),
    ...(e.author && { author: { ...e.author, name: t(e.author.name) } }),
    ...(e.fields && { fields: e.fields.map((f) => ({ ...f, name: t(f.name), value: t(f.value) })) }),
    // Nur das neutrale Blau ersetzen: Rot, Gelb und Grün haben eine feste Bedeutung.
    ...(color !== null && e.color === COLORS.primary && { color }),
  });
  // Bei Auswahl-Optionen und Eingabefeldern bleibt "value" unangetastet, das liest der Bot wieder ein.
  const component = (c) => ({
    ...c,
    ...(c.label && { label: t(c.label) }),
    ...(c.placeholder && { placeholder: t(c.placeholder) }),
    ...(c.options && { options: c.options.map((o) => ({ ...o, label: t(o.label), ...(o.description && { description: t(o.description) }) })) }),
    ...(c.components && { components: c.components.map(component) }),
  });
  const message = (m) => ({
    ...m,
    ...(m.content && { content: t(m.content) }),
    ...(m.title && { title: t(m.title) }), // Modal
    ...(m.embeds && { embeds: m.embeds.map(embed) }),
    ...(m.components && { components: m.components.map(component) }),
  });
  return body.data ? { ...body, data: message(body.data) } : message(body);
}

const MESSAGE_ROUTE = /^\/(?:channels\/(\d+)\/messages(?:\/\d+)?|interactions\/\d+\/[^/]+\/callback|webhooks\/\d+\/[^/]+(?:\/messages\/[^/]+)?)$/;

/** Hängt sich vor jede gesendete Nachricht. Einmal nach dem Erstellen des Clients aufrufen. */
function patchRest(client) {
  const send = client.rest.request.bind(client.rest);
  client.rest.request = async (options) => {
    const route = options.body && MESSAGE_ROUTE.exec(options.fullRoute);
    if (!route) return send(options);
    const guildId = storage.getStore() ?? client.channels.cache.get(route[1])?.guildId;
    const settings = guildId ? await getSettings(guildId).catch(logCatch('guildContext.settings')) : null;
    return send(settings ? { ...options, body: applySettings(options.body, settings) } : options);
  };
}

module.exports = { runInGuild, enterGuild, guildIdOf, getSettings, getTimeZone, applySettings, patchRest };
