'use strict';
const { Schema, model } = require('mongoose');

// Ein Ticket. Identisch zu lib/models/Ticket.ts im Web-Repo.
const answers = { type: [{ _id: false, label: String, value: String }], default: [] };

const ticketSchema = new Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true, unique: true },
  userId: { type: String, required: true },
  openedBy: { type: String, default: null }, // Teammitglied, das es für jemanden geöffnet hat
  ticketNumber: { type: Number, required: true },
  category: { type: String, required: true },
  categoryLabel: { type: String, required: true },
  answers,

  claimedBy: { type: String, default: null },
  claimedAt: { type: Date, default: null },
  addedUsers: { type: [String], default: [] },
  notes: { type: [{ _id: false, by: String, text: String, at: Date }], default: [] }, // sieht nur das Team

  // Wer zuletzt geschrieben hat, für Erinnerungen und Antwortzeiten
  firstResponseAt: { type: Date, default: null },
  lastUserMessageAt: { type: Date, default: null },
  lastStaffMessageAt: { type: Date, default: null },
  alertedAt: { type: Date, default: null },
  remindedAt: { type: Date, default: null },
  autoDisabled: { type: Boolean, default: false },

  status: { type: String, enum: ['open', 'closing', 'closed'], default: 'open' },
  logMessageId: { type: String, default: null },
  transcript: { type: String, default: null }, // nur alte Tickets, neue haben ein TicketTranscript
  closedBy: { type: String, default: null },
  closeAnswers: answers,
  rating: {
    stars: { type: Number, default: null, min: 1, max: 5 },
    comment: { type: String, default: '' },
    at: { type: Date, default: null },
  },

  createdAt: { type: Date, default: Date.now },
  closedAt: { type: Date, default: null },
});

ticketSchema.index({ guildId: 1, status: 1, createdAt: -1 });

module.exports = model('Ticket', ticketSchema, 'tickets');
