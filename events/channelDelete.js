'use strict';

const { handleChannelDelete } = require('../utils/ticketManager');
const { rememberChannel } = require('../utils/restore');

module.exports = {
  name: 'channelDelete',
  execute(channel) {
    rememberChannel(channel);
    return handleChannelDelete(channel);
  },
};
