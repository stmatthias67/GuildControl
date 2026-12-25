'use strict';
const { Schema, model } = require('mongoose');

// Ein Termin. Serien sind einzelne Termine mit derselben seriesId. Identisch zu lib/models/CalendarEvent.ts im Web-Repo.
const CalendarEventSchema = new Schema({
  guildId: { type: String, required: true },
  seriesId: { type: String, default: null },
  calendarId: { type: String, default: null }, // aus CommunityConfig.calendar.calendars
  title: { type: String, required: true },
  description: { type: String, default: '' },
  place: { type: String, default: '' },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },
  roleIds: { type: [String], default: [] }, // eingeladene Rollen und Personen
  userIds: { type: [String], default: [] },
  required: { type: Boolean, default: false },
  responses: { type: [{ _id: false, userId: String, going: Boolean }], default: [] },
  attendance: { type: [{ _id: false, userId: String, status: { type: String, enum: ['present', 'late', 'absent'] } }], default: [] },
  groups: { type: [{ _id: false, name: String, userIds: [String] }], default: [] },
  cancelled: { type: Boolean, default: false },
  createdBy: { type: String, required: true },

  // Schreibt der Bot
  channelId: { type: String, default: null },
  messageId: { type: String, default: null },
  announcedAt: { type: Date, default: null },
  remindedAt: { type: Date, default: null },
  syncPending: { type: Boolean, default: false }, // im Web geändert, der Bot zieht die Nachricht nach
}, { timestamps: true });

CalendarEventSchema.index({ guildId: 1, startsAt: 1 });
CalendarEventSchema.index({ remindedAt: 1, startsAt: 1 });
CalendarEventSchema.index({ syncPending: 1 }, { partialFilterExpression: { syncPending: true } });

module.exports = model('CalendarEvent', CalendarEventSchema, 'calendarEvents');
