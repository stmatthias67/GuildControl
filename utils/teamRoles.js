'use strict';

/**
 * teamRoles.js
 * Legt Team-Rollen samt Rechten aus rolePermissions.js an (vom Dashboard per Webhook ausgelöst).
 */

const GuildConfig = require('../models/GuildConfig');
const { ROLE_DEFINITIONS } = require('./rolePermissions');
const { logCriticalError } = require('./errorLogger');

/** Bereits zugewiesene, noch vorhandene Rollen bleiben unberührt. */
async function createTeamRoles(client, guildId, keys) {
  const guild = await client.guilds.fetch(guildId);
  await guild.roles.fetch();
  const config = await GuildConfig.findOne({ guildId });
  const created = {};
  const failed = [];

  // Reihenfolge der Definitionen umdrehen: neue Rollen landen unten, so steht die höchste am Ende oben.
  for (const def of ROLE_DEFINITIONS.filter((d) => keys.includes(d.key)).reverse()) {
    if (guild.roles.cache.has(config?.roles?.[def.key])) continue;
    try {
      const role = await guild.roles.create({
        name: def.label,
        colors: { primaryColor: def.color },
        permissions: def.permissions,
        hoist: def.hoist,
        mentionable: def.mentionable,
        reason: 'GuildControl: Team-Rolle aus dem Dashboard',
      });
      await GuildConfig.updateOne({ guildId }, { $set: { [`roles.${def.key}`]: role.id } }, { upsert: true });
      created[def.key] = role.id;
    } catch (err) {
      logCriticalError('teamRoles.create', err, { guildId, key: def.key });
      failed.push(def.label);
    }
  }
  return { created, failed };
}

module.exports = { createTeamRoles };
