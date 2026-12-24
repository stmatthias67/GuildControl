'use strict';

const { handleAuditEntry } = require('../utils/guard');
const { logCriticalError } = require('../utils/errorLogger');

module.exports = {
  name: 'guildAuditLogEntryCreate',

  async execute(entry, guild) {
    await handleAuditEntry(entry, guild).catch((err) => logCriticalError('guard', err, { guildId: guild.id }));
  },
};
