'use strict';

// Sonst ließe sich ein Filter umgehen, indem man das Wort oder den Link erst nachträglich einfügt.
const { checkContent } = require('../utils/contentFilter');
const { logCriticalError } = require('../utils/errorLogger');

module.exports = {
  name: 'messageUpdate',

  async execute(before, message) {
    if (!message.guild || !message.author || message.author.bot || before.content === message.content) return;
    await checkContent(message).catch((err) => logCriticalError('messageUpdate', err, { guildId: message.guild.id }));
  },
};
