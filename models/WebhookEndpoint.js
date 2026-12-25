'use strict';
const { Schema, model } = require('mongoose');

// Adresse eines anderen Programms, dem der Bot neue und geänderte Fälle meldet. Identisch zu lib/models/WebhookEndpoint.ts im Web-Repo.
const WebhookEndpointSchema = new Schema({
  guildId: { type: String, required: true },
  name: { type: String, required: true },
  url: { type: String, required: true },
  secret: { type: String, required: true }, // damit unterschreibt der Bot, wird nur beim Anlegen gezeigt
  active: { type: Boolean, default: true },
  cursor: { type: Date, default: Date.now }, // bis hierhin ist alles gemeldet
  testPending: { type: Boolean, default: false },
  failures: { type: Number, default: 0 }, // hintereinander
  nextAt: { type: Date, default: Date.now }, // frühestens dann wieder versuchen
  lastAt: { type: Date, default: null },
  lastResult: { type: String, default: '' },
  createdBy: { type: String, required: true },
}, { timestamps: true });

WebhookEndpointSchema.index({ guildId: 1 });
WebhookEndpointSchema.index({ active: 1, nextAt: 1 });

module.exports = model('WebhookEndpoint', WebhookEndpointSchema, 'webhookEndpoints');
