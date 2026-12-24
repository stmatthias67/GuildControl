'use strict';
const { Schema, model } = require('mongoose');

// Bot-intern: Auto-Rollen mit Wartezeit, damit sie einen Neustart überstehen.
const PendingRoleSchema = new Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  roleId: { type: String, required: true },
  runAt: { type: Date, required: true, index: true },
});

module.exports = model('PendingRole', PendingRoleSchema, 'pendingRoles');
