'use strict';

const VoiceConfig = require('../models/VoiceConfig');
const { handleCreatorJoin, handleTempLeave } = require('../utils/tempVoice');
const { logCriticalError } = require('../utils/errorLogger');

module.exports = {
  name: 'voiceStateUpdate',

  async execute(oldState, newState) {
    if (oldState.channelId === newState.channelId) return; // nur Mute, Kamera usw.
    try {
      if (oldState.channelId) await handleTempLeave(oldState);
      if (newState.channelId && !newState.member?.user.bot) {
        await handleCreatorJoin(newState, await VoiceConfig.findOne({ guildId: newState.guild.id }).lean());
      }
    } catch (err) {
      logCriticalError('createChannel', err, { guildId: newState.guild.id });
    }
  },
};
