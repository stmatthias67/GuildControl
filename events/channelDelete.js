'use strict';

const { handleChannelDelete } = require('../utils/ticketManager');

module.exports = { name: 'channelDelete', execute: (channel) => handleChannelDelete(channel) };
