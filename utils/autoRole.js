'use strict';

const { PermissionFlagsBits: P } = require('discord.js');

// Rollen mit diesen Rechten vergibt der Bot nie automatisch: Sonst könnte sich jemand mit einem
// einzelnen Web-Modulrecht (z. B. Welcome oder Economy) über Auto-Rolle oder Shop zum Admin machen.
const DANGEROUS = [
  P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.ManageWebhooks,
  P.BanMembers, P.KickMembers, P.ModerateMembers, P.ManageMessages, P.MentionEveryone,
];

/** Darf der Bot diese Rolle ohne menschliche Freigabe vergeben? */
function isAutoAssignable(role) {
  return Boolean(role?.editable) && !role.permissions.any(DANGEROUS);
}

module.exports = { DANGEROUS, isAutoAssignable };
