'use strict';
const { Schema, model } = require('mongoose');

// Verlauf eines geschlossenen Tickets, getrennt vom Ticket, damit Listen klein bleiben.
// Identisch zu lib/models/TicketTranscript.ts im Web-Repo.
const ticketTranscriptSchema = new Schema({
  ticketId: { type: String, required: true, unique: true },
  guildId: { type: String, required: true },
  messages: {
    type: [{
      _id: false,
      authorId: String,
      name: String,
      bot: Boolean,
      at: Date,
      text: String,
      files: [{ _id: false, name: String, url: String, image: Boolean }],
    }],
    default: [],
  },
  createdAt: { type: Date, default: Date.now },
});

module.exports = model('TicketTranscript', ticketTranscriptSchema, 'tickettranscripts');
