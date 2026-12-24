'use strict';

const { onInviteDelete } = require('../utils/invites');

module.exports = { name: 'inviteDelete', execute: (invite) => onInviteDelete(invite) };
