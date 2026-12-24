'use strict';

// Begrüßung und Abschied. Schema identisch in WEB lib/models/WelcomeConfig.ts (Web schreibt, Bot liest).
const { Schema, model } = require('mongoose');

const WelcomeConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  welcome: {
    enabled: { type: Boolean, default: true },
    channelId: { type: String },
    message: { type: String, default: 'Willkommen auf {server}, {user}!' },
    embed: {
      enabled: { type: Boolean, default: false },
      color: { type: String, default: '#57F287' },
      title: { type: String, default: 'Willkommen!' },
      description: { type: String },
      thumbnail: { type: Boolean, default: true }, // Avatar des Mitglieds
      image: { type: String }, // Banner-URL
      footer: { type: String },
    },
    autoRoles: [{
      roleId: { type: String, required: true },
      delay: { type: Number, default: 0 }, // Sekunden
    }],
    dm: {
      enabled: { type: Boolean, default: false },
      message: { type: String },
    },
  },
  farewell: {
    enabled: { type: Boolean, default: true },
    channelId: { type: String },
    message: { type: String, default: '{user} hat den Server verlassen.' },
    embed: {
      enabled: { type: Boolean, default: false },
      color: { type: String, default: '#ED4245' },
      title: { type: String, default: 'Auf Wiedersehen!' },
      description: { type: String },
    },
  },
  setupDone: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = model('WelcomeConfig', WelcomeConfigSchema, 'welcomeConfig');
