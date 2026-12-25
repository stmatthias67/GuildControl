const mongoose = require("mongoose");
const Counter = require("./Counter");

// Protokoll aller Moderationsaktionen, jede ist ein Fall mit Nummer. Schema identisch in WEB lib/models/ModerationEvent.ts.
// Nachträglich ändern lassen sich nur Grund, Dauer und Beweise; jede Änderung steht in edits.
const moderationEventSchema = new mongoose.Schema({
  guildId:    { type: String, required: true },
  caseNumber: { type: Number, default: null }, // null bei Einträgen von vor den Fallnummern
  type:       { type: String, required: true, enum: ["warn", "pardon", "ban", "unban", "softban", "kick", "mute", "unmute", "note", "clear", "protection"] },
  actorId:    { type: String, required: true },
  targetId:   { type: String, default: null },
  reason:     { type: String, default: "" },
  source:     { type: String, enum: ["bot", "dashboard", "auto"], default: "bot" },
  meta:       { type: Object, default: {} },
  evidence:   { type: [String], default: [] }, // Links zu Nachrichten oder Dateien
  edits:      { type: [{ _id: false, by: String, at: Date, field: String, before: String, after: String }], default: [] },
  expiresAt:  { type: Date, default: null },
  pending:    { type: Boolean, default: false }, // der Bot muss den Bann oder Mute noch beenden bzw. verlängern
  mutedUntil: { type: Date, default: null }      // Ende des laufenden Discord-Timeouts, höchstens 28 Tage voraus
}, { timestamps: { createdAt: true, updatedAt: false } });

moderationEventSchema.pre("save", async function assignCaseNumber() {
  if (this.isNew && this.caseNumber === null) this.caseNumber = await Counter.next(`${this.guildId}:case`);
});

moderationEventSchema.index({ guildId: 1, createdAt: -1 });
moderationEventSchema.index({ guildId: 1, targetId: 1, createdAt: -1 });
moderationEventSchema.index({ guildId: 1, caseNumber: -1 });
moderationEventSchema.index({ guildId: 1, "edits.at": -1 });
moderationEventSchema.index({ pending: 1, expiresAt: 1 }, { partialFilterExpression: { pending: true } });

module.exports = mongoose.model("ModerationEvent", moderationEventSchema, "moderationevents");
