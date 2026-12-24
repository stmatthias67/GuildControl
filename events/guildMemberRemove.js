'use strict';

const { handleLeave } = require('../utils/welcome');
const { handleInviteLeave } = require('../utils/invites');
const { countLeave } = require('../utils/dailyStats');
const { logCriticalError } = require('../utils/errorLogger');

module.exports = {
  name: 'guildMemberRemove',

  async execute(member) {
    countLeave(member.guild.id);
    try {
      await handleInviteLeave(member);
      await handleLeave(member);
    } catch (err) {
      logCriticalError('guildMemberRemove', err, { guildId: member.guild.id });
    }
  },
};
