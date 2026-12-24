'use strict';
const { Schema, model } = require('mongoose');

// Wer kam über welche Einladung? Identisch zu lib/models/InviteJoin.ts im Web-Repo.
const InviteJoinSchema = new Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  inviterId: { type: String, default: null }, // null = nicht feststellbar
  code: { type: String, default: null },
  joinedAt: { type: Date, default: Date.now },
  leftAt: { type: Date, default: null },
});

InviteJoinSchema.index({ guildId: 1, userId: 1 }, { unique: true });
InviteJoinSchema.index({ guildId: 1, inviterId: 1 });

module.exports = model('InviteJoin', InviteJoinSchema, 'inviteJoins');
