'use strict';
const { Schema, model } = require('mongoose');

// Protokoll einer Auslosung, damit sie sich nachrechnen lässt. Identisch zu lib/models/GiveawayDraw.ts im Web-Repo.
const GiveawayDrawSchema = new Schema({
  giveawayId: { type: String, required: true },
  round: { type: Number, required: true },
  reason: { type: String, enum: ['draw', 'reroll', 'expired'], required: true },
  pool: { type: [{ _id: false, userId: String, tickets: Number }], default: [] }, // nach User-ID sortiert
  excluded: { type: [{ _id: false, userId: String, reason: String }], default: [] },
  winners: { type: [String], default: [] },
}, { timestamps: true });

GiveawayDrawSchema.index({ giveawayId: 1, round: 1 }, { unique: true });

module.exports = model('GiveawayDraw', GiveawayDrawSchema, 'giveawayDraws');
