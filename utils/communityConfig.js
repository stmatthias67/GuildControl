'use strict';

const CommunityConfig = require('../models/CommunityConfig');

// Ausnahme von „kein Cache“ wie in guildContext.js: Das Server-Protokoll fragt bei jeder Nachricht und jedem Sprachwechsel.
const TTL_MS = 15_000;
const cache = new Map();

/** Einstellungen der kleineren Bereiche, fehlende Felder mit ihrem Standardwert. */
async function getCommunity(guildId) {
  const hit = cache.get(guildId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.config;
  const doc = (await CommunityConfig.findOne({ guildId })) ?? new CommunityConfig({ guildId });
  const config = doc.toObject();
  cache.set(guildId, { at: Date.now(), config });
  return config;
}

const forgetCommunity = (guildId) => cache.delete(guildId);

module.exports = { getCommunity, forgetCommunity };
