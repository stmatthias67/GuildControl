'use strict';

const { reward } = require('../utils/rewards');

module.exports = [
  { name: 'guildMemberAdd', execute: (member) => reward(member) },
  // Kommt nur an, wenn PRESENCE_INTENT gesetzt ist
  { name: 'presenceUpdate', execute: async (_before, presence) => presence.member && reward(presence.member) },
  // Der Server-Tag gehört zum Profil, nicht zu einem Server
  {
    name: 'userUpdate',
    execute: async (before, user) => {
      if (before.primaryGuild?.identityGuildId === user.primaryGuild?.identityGuildId && before.primaryGuild?.identityEnabled === user.primaryGuild?.identityEnabled) return;
      for (const guild of user.client.guilds.cache.values()) {
        const member = guild.members.cache.get(user.id);
        if (member) await reward(member);
      }
    },
  },
];
