'use strict';
const { Schema, model } = require('mongoose');

// Hochgeladene Sounds für den Warteraum. Der Browser wandelt sie in Opus um, der Bot braucht dafür kein ffmpeg. Identisch zu lib/models/VoiceSound.ts im Web-Repo.
const VoiceSoundSchema = new Schema({
  guildId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  seconds: { type: Number, required: true },
  packets: { type: Buffer, required: true }, // je Opus-Paket (20 ms) zwei Bytes Länge (little endian) und die Daten
  createdBy: { type: String, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

module.exports = model('VoiceSound', VoiceSoundSchema, 'voiceSounds');
