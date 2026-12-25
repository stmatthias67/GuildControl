'use strict';
const { Schema, model } = require('mongoose');

// Neuigkeit aus dem Dashboard: schreiben, planen, in mehrere Channels senden. Identisch zu lib/models/Announcement.ts im Web-Repo.
const AnnouncementSchema = new Schema({
  guildId: { type: String, required: true },
  name: { type: String, required: true },
  content: { type: String, default: '' },
  embed: { type: Object, default: {} },
  targets: { type: [{ _id: false, channelId: String, roleIds: { type: [String], default: [] } }], default: [] }, // Channel und Rollen, die dort erwähnt werden
  publish: { type: Boolean, default: false }, // in Ankündigungs-Channels gleich veröffentlichen
  status: { type: String, enum: ['draft', 'planned', 'sent'], default: 'draft' },
  sendAt: { type: Date, default: null },
  repeat: { type: String, enum: ['none', 'daily', 'weekly', 'monthly'], default: 'none' },
  messages: { type: [{ _id: false, channelId: String, messageId: String }], default: [] }, // zuletzt gesendet
  failed: { type: [String], default: [] }, // Channels, in denen es nicht ging
  sentAt: { type: Date, default: null },
  syncPending: { type: Boolean, default: false }, // Text geändert, der Bot zieht die Nachrichten nach
  createdBy: { type: String, required: true },
}, { timestamps: true });

AnnouncementSchema.index({ guildId: 1, createdAt: -1 });
AnnouncementSchema.index({ status: 1, sendAt: 1 });

module.exports = model('Announcement', AnnouncementSchema, 'announcements');
