'use strict';

const { onInviteCreate } = require('../utils/invites');

module.exports = { name: 'inviteCreate', execute: (invite) => onInviteCreate(invite) };
