'use strict';

const { handleLeave } = require('../utils/welcome');
const { logCriticalError } = require('../utils/errorLogger');

module.exports = {
  name: 'guildMemberRemove',

  async execute(member) {
    try {
      await handleLeave(member);
    } catch (err) {
      logCriticalError('guildMemberRemove', err, { guildId: member.guild.id });
    }
  },
};
