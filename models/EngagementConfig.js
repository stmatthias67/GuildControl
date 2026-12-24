'use strict';

// Giveaways, Umfragen, Vorschläge. Schema identisch in WEB lib/models/EngagementConfig.ts.
// Web schreibt die Einstellungen, der Bot activeGiveaways und activePolls.
const { Schema, model } = require('mongoose');

const GiveawaySchema = new Schema({
  id: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  prize: { type: String, required: true },
  channelId: { type: String, required: true },
  messageId: { type: String },
  winnerCount: { type: Number, default: 1 },
  requiredLevel: { type: Number, default: 0 },
  requiredRoleIds: [{ type: String }],
  startAt: { type: Date },
  endAt: { type: Date, required: true },
  ended: { type: Boolean, default: false },
  winnerIds: [{ type: String }],
  hostedBy: { type: String },
}, { _id: false });

const PollSchema = new Schema({
  id: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  channelId: { type: String, required: true },
  messageId: { type: String },
  options: [{
    label: { type: String, required: true },
    emoji: { type: String },
    votes: { type: Number, default: 0 },
  }],
  allowMultiple: { type: Boolean, default: false },
  endAt: { type: Date },
  ended: { type: Boolean, default: false },
  createdBy: { type: String },
}, { _id: false });

// Im Schema wegen der Gleichheit mit dem WEB; echte Vorschläge liegen in models/Suggestion.js.
const SuggestionSchema = new Schema({
  id: { type: String, required: true },
  content: { type: String, required: true },
  authorId: { type: String, required: true },
  channelId: { type: String, required: true },
  messageId: { type: String },
  status: { type: String, enum: ['pending', 'approved', 'denied', 'implemented'], default: 'pending' },
  upvotes: { type: Number, default: 0 },
  downvotes: { type: Number, default: 0 },
  reviewedBy: { type: String },
  reviewedAt: { type: Date },
  response: { type: String },
}, { _id: false });

const EngagementConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  giveaways: {
    enabled: { type: Boolean, default: true },
    managerRoleIds: [{ type: String }],
    defaultDuration: { type: Number, default: 86400 }, // Sekunden
  },
  polls: {
    enabled: { type: Boolean, default: true },
    managerRoleIds: [{ type: String }],
  },
  suggestionsConfig: {
    enabled: { type: Boolean, default: true },
    channelId: { type: String },
    approvedChannelId: { type: String },
    deniedChannelId: { type: String },
    implementedChannelId: { type: String },
  },
  activeGiveaways: [GiveawaySchema],
  activePolls: [PollSchema],
  suggestions: [SuggestionSchema],
  setupDone: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = model('EngagementConfig', EngagementConfigSchema, 'engagementConfig');
