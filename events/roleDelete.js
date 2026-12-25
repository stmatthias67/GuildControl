'use strict';

const { rememberRole } = require('../utils/restore');

module.exports = { name: 'roleDelete', execute: async (role) => rememberRole(role) };
