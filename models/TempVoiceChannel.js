'use strict';

// Bot-intern: per „Create Channel“ erstellte Voice-Channels, damit sie auch nach einem Neustart aufgeräumt werden.
const { Schema, model } = require('mongoose');

const TempVoiceChannelSchema = new Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true, unique: true },
  ownerId: { type: String, required: true },
}, { timestamps: true });

TempVoiceChannelSchema.index({ guildId: 1, ownerId: 1 });

module.exports = model('TempVoiceChannel', TempVoiceChannelSchema, 'tempVoiceChannels');
