'use strict';
const { Schema, model } = require('mongoose');

// Einstellungen des Ticket-Systems. Identisch zu lib/models/TicketConfig.ts im Web-Repo.

// Frage in einem Formular. Discord zeigt höchstens fünf je Formular.
const questionSchema = new Schema({
  id: String,
  label: String,
  type: { type: String, enum: ['short', 'long', 'select', 'file'], default: 'short' },
  required: { type: Boolean, default: true },
  placeholder: { type: String, default: '' },
  options: { type: [String], default: [] }, // nur bei select
}, { _id: false });

const categorySchema = new Schema({
  id: String,
  label: String,
  description: String,
  emoji: String,
  custom: { type: Boolean, default: false },
  notifyRoleIds: { type: [String], default: [] }, // sehen das Ticket und werden erwähnt
  parentId: { type: String, default: null }, // Discord-Kategorie für die Ticket-Channels
  questions: { type: [questionSchema], default: [] },
}, { _id: false });

// Weitere Panels neben dem Haupt-Panel im Erstell-Channel
const panelSchema = new Schema({
  id: String,
  title: { type: String, default: '' },
  description: { type: String, default: '' },
  color: { type: String, default: '#5865f2' },
  channelId: { type: String, default: null },
  style: { type: String, enum: ['menu', 'buttons'], default: 'menu' },
  categoryIds: { type: [String], default: [] }, // leer = alle
}, { _id: false });

const ticketConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true },

  createChannelId: { type: String, default: null },
  logChannelId: { type: String, default: null },
  claimChannelId: { type: String, default: null },

  // Schreibt nur der Bot: wo die Panels gerade stehen, damit er die alten Nachrichten löschen kann
  panelChannelId: { type: String, default: null },
  panelMessageId: { type: String, default: null },
  panelMessages: { type: Object, default: {} }, // Panel-ID → { channelId, messageId }

  maxTicketsPerUser: { type: Number, default: 1, min: 0, max: 50 }, // 0 = unbegrenzt
  categories: { type: [categorySchema], default: [] },
  panels: { type: [panelSchema], default: [] },
  closeQuestions: { type: [questionSchema], default: [] }, // füllt das Team beim Schließen aus

  onlyClaimerReplies: { type: Boolean, default: false },
  claimLimit: { type: Number, default: 0, min: 0, max: 100 }, // offene Tickets je Teammitglied, 0 = unbegrenzt
  keepFiles: { type: Boolean, default: true }, // Bilder und Dateien beim Schließen in den Log-Channel kopieren
  auto: {
    assign: { type: Boolean, default: false }, // neue Tickets dem am wenigsten ausgelasteten Teammitglied geben
    alertMinutes: { type: Number, default: 0, min: 0 }, // Team erinnern, wenn niemand antwortet
    alertRoleId: { type: String, default: null }, // leer = Rollen der Kategorie
    remindHours: { type: Number, default: 0, min: 0 }, // Ersteller erinnern
    closeHours: { type: Number, default: 0, min: 0 }, // schließen, wenn der Ersteller nicht antwortet
  },
  rating: {
    enabled: { type: Boolean, default: false },
    channelId: { type: String, default: null }, // leer = Bewertungen nur im Dashboard
  },

  ticketCounter: { type: Number, default: 0 },
  setupDone: { type: Boolean, default: false },
  updatedAt: { type: Date, default: Date.now },
});

ticketConfigSchema.pre('save', function touch() {
  this.updatedAt = new Date();
});

module.exports = model('TicketConfig', ticketConfigSchema, 'ticketconfigs');
