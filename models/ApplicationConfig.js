'use strict';

/**
 * ApplicationConfig.js
 * Guild-weite Konfiguration für das Bewerbungs-/Interview-System.
 * Analog zu RankConfig.js / TicketConfig.js.
 */

const { Schema, model, models } = require('mongoose');

// Neu: Schema für anpassbare Nachrichtenvorlagen
const MessageTemplateSchema = new Schema({
  text:     { type: String, default: null },
  imageUrl: { type: String, default: null },
}, { _id: false });

const QuestionSchema = new Schema({
  id:        { type: String, required: true },   // z.B. "q1", "q2" – stabil, wird in Modal-CustomId genutzt
  label:     { type: String, required: true },    // Frage-Text (Modal-Feldlabel)
  labelEn:   { type: String, default: '' },        // für Bewerber, die Discord oder die Seite auf Englisch nutzen
  style:     { type: String, enum: ['short', 'paragraph', 'select', 'number', 'email', 'url'], default: 'short' },
  options:   { type: [String], default: [] },      // Antworten bei 'select'
  required:  { type: Boolean, default: true },
  maxLength: { type: Number, default: 200, min: 1, max: 4000 },
  page:      { type: Number, required: true },     // welches Modal (1, 2, 3, ...) – max 5 Fragen pro Seite
}, { _id: false });

const FormSchema = new Schema({
  formId:      { type: String, required: true },  // z.B. "supporter-bewerbung"
  label:       { type: String, required: true },  // Anzeigename
  description: { type: String, default: '' },
  labelEn:       { type: String, default: '' },
  descriptionEn: { type: String, default: '' },
  emoji:       { type: String, default: '📋' },

  // Interne Ausschreibung: nur diese Rollen sehen sie und dürfen sich bewerben, leer = alle
  internalRoleIds: { type: [String], default: [] },

  // Probezeit nach der Annahme, 0 = keine. Danach fragt der Bot im Review-Channel nach dem Ergebnis.
  trialDays: { type: Number, default: 0, min: 0, max: 365 },
  trialPassedRoleId: { type: String, default: null }, // ersetzt nach bestandener Probezeit die Rolle von der Annahme

  // Wo der "Bewerben"-Button gepostet wird
  buttonChannelId: { type: String, default: null },
  buttonMessageId: { type: String, default: null }, // damit der Button bei Änderungen aktualisiert werden kann

  // Rollen-Key aus GuildConfig.roles – wird NACH erfolgreichem Gespräch + Admin-Bestätigung vergeben
  targetTestRoleKey: { type: String, default: null },
  targetRoleId: { type: String, default: null }, // beliebige Discord-Rolle, geht vor targetTestRoleKey

  questions: { type: [QuestionSchema], default: [] },

  // Neu: Anpassbare Benachrichtigungstexte für die verschiedenen Phasen
  messages: {
    accepted:        { type: MessageTemplateSchema, default: () => ({}) }, // DM an Bewerber bei Annahme (vor Terminwahl)
    denied:          { type: MessageTemplateSchema, default: () => ({}) }, // DM an Bewerber bei direkter Ablehnung
    hired:           { type: MessageTemplateSchema, default: () => ({}) }, // DM an Bewerber bei finaler Einstellung
    rejectedAfter:   { type: MessageTemplateSchema, default: () => ({}) }, // DM an Bewerber bei finaler Ablehnung nach Gespräch
    reviewChannel:   { type: MessageTemplateSchema, default: () => ({}) }, // Zusatztext über dem Review-Embed im Review-Channel
  },

  active: { type: Boolean, default: false },

  //close-Reason
  closed: { type: Boolean, default: false },
  closedReason: { type: String, default: null },

}, { _id: false });

const ApplicationConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true },

  // Channel, in dem neue Bewerbungen zur Prüfung erscheinen
  reviewChannelId: { type: String, default: null },

  // Rollen-Keys aus GuildConfig.roles (NICHT native Discord-Rollen!) – dürfen Accept/Deny
  reviewerRoleKeys: { type: [String], default: [] },
  reviewerRoleIds: { type: [String], default: [] }, // beliebige Discord-Rollen
  webEnabled: { type: Boolean, default: true }, // true: nur über /apply/<Server-ID>, false: nur über den Button in Discord

  // Sperrfenster vor Termin-Start, in dem nicht mehr abgesagt werden kann (Minuten)
  cancelLockMinutes: { type: Number, default: 25, min: 0 },

  tags: { type: [String], default: [] }, // Schlagworte zum Sortieren der Bewerbungen

  forms: { type: [FormSchema], default: [] },

  setupDone: { type: Boolean, default: false },
}, { timestamps: true });

const ApplicationConfig =
  models.ApplicationConfig || model('ApplicationConfig', ApplicationConfigSchema, 'applicationConfig');

module.exports = ApplicationConfig;
