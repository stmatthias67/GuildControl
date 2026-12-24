'use strict';

// Eigene Commands und Auto-Antworten. Schema identisch in WEB lib/models/CustomCommand.ts (Web schreibt, Bot zählt uses).
const { Schema, model } = require('mongoose');

const CustomCommandSchema = new Schema({
  guildId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  type: { type: String, enum: ['slash', 'prefix', 'auto'], default: 'prefix' },
  triggers: [{ type: String }],
  response: {
    type: { type: String, enum: ['text', 'embed', 'random'], default: 'text' },
    text: { type: String },
    embed: {
      title: { type: String },
      description: { type: String },
      color: { type: String, default: '#5865F2' },
      footer: { type: String },
      image: { type: String },
      thumbnail: { type: String },
    },
    randomResponses: [{ type: String }],
  },
  cooldown: { type: Number, default: 3 }, // Sekunden
  requiredRoleIds: [{ type: String }],
  requiredLevel: { type: Number, default: 0 },
  deleteTrigger: { type: Boolean, default: false },
  logUsage: { type: Boolean, default: true },
  enabled: { type: Boolean, default: true },
  uses: { type: Number, default: 0 },
  createdBy: { type: String },
}, { timestamps: true });

CustomCommandSchema.index({ guildId: 1, name: 1 }, { unique: true });

module.exports = model('CustomCommand', CustomCommandSchema, 'customCommands');
