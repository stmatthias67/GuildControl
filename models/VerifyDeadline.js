'use strict';
const { Schema, model } = require('mongoose');

// Bot-intern: bis wann sich ein neues Mitglied verifizieren muss. Nur wer nach dem Einschalten der Frist beitritt, steht hier.
const VerifyDeadlineSchema = new Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  kickAt: { type: Date, required: true, index: true },
});

module.exports = model('VerifyDeadline', VerifyDeadlineSchema, 'verifyDeadlines');
