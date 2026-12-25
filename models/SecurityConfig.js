'use strict';

/**
 * SecurityConfig.js
 * Mongoose Model für alle Security-Einstellungen pro Guild.
 * Wird vom Security Setup befüllt und vom securityManager gelesen.
 */

const { Schema, model, models } = require("mongoose");

// ── Punishment Schema ─────────────────────────────────────────────────────────
const PunishmentSchema = new Schema({
  type:     { type: String, enum: ["warn", "mute", "kick", "ban"], default: "warn" },
  duration: { type: Number, default: 10 }, // Minuten (für mute), 0 = permanent
}, { _id: false });

// ── AutoMod Feature Schema ────────────────────────────────────────────────────
const AutoModFeatureSchema = new Schema({
  enabled:    { type: Boolean, default: false },
  punishment: { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Spam Schutz ───────────────────────────────────────────────────────────────
const SpamSchema = new Schema({
  enabled:        { type: Boolean, default: false },
  maxMessages:    { type: Number, default: 5 },   // max Nachrichten
  interval:       { type: Number, default: 5 },   // in Sekunden
  punishment:     { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Link Schutz ───────────────────────────────────────────────────────────────
const LinkSchema = new Schema({
  enabled:        { type: Boolean, default: false },
  allowedDomains: { type: [String], default: [] }, // z.B. ["discord.gg"]
  blockInvites:   { type: Boolean, default: true },
  punishment:     { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Mention Spam ──────────────────────────────────────────────────────────────
const MentionSchema = new Schema({
  enabled:     { type: Boolean, default: false },
  maxMentions: { type: Number, default: 5 },   // max Mentions pro Nachricht
  punishment:  { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Caps Schutz ───────────────────────────────────────────────────────────────
const CapsSchema = new Schema({
  enabled:    { type: Boolean, default: false },
  percentage: { type: Number, default: 70 },  // % Caps die getriggert werden
  minLength:  { type: Number, default: 10 },  // Mindestlänge der Nachricht
  punishment: { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Wort-Filter ───────────────────────────────────────────────────────────────
const WordsSchema = new Schema({
  enabled:    { type: Boolean, default: false },
  list:       { type: [String], default: [] }, // "wort" = ganzes Wort, "wort*" = auch als Wortanfang
  punishment: { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Anti-Phishing ─────────────────────────────────────────────────────────────
const PhishingSchema = new Schema({
  enabled:        { type: Boolean, default: false },
  blockedDomains: { type: [String], default: [] }, // zusätzlich zur öffentlichen Liste
  punishment:     { type: PunishmentSchema, default: () => ({}) },
}, { _id: false });

// ── Schutz vor fremden Webhooks, Bots und Massen-Aktionen ─────────────────────
// log = nur protokollieren, active = eingreifen
const GUARD_MODES = ["off", "log", "active"];
const GuardSchema = new Schema({
  webhooks:       { type: String, enum: GUARD_MODES, default: "off" },
  bots:           { type: String, enum: GUARD_MODES, default: "off" },
  nuke:           { type: String, enum: GUARD_MODES, default: "off" },
  nukeMaxActions: { type: Number, default: 5 },  // so viele Löschungen/Banns/Kicks ...
  nukeInterval:   { type: Number, default: 60 }, // ... in so vielen Sekunden
  hourMaxActions: { type: Number, default: 0 },  // zweite Grenze je Stunde, 0 = keine
  permissions:    { type: String, enum: GUARD_MODES, default: "off" }, // gefährliche Rechte zurücknehmen
  reaction:       { type: String, enum: ["strip", "quarantine", "kick", "ban"], default: "strip" }, // bei Massen-Aktionen
  restore:        { type: Boolean, default: false }, // gelöschte Channels und Rollen neu anlegen
  lockdown:       { type: Boolean, default: false }, // bei Massen-Aktionen den Server sperren
  ownerOnly:      { type: Boolean, default: false }, // Bypass-Rollen gelten hier nicht
}, { _id: false });

// ── Eingangskontrolle beim Beitritt und Köder-Channel ─────────────────────────
const gateAction = { type: String, enum: ["off", "log", "timeout", "quarantine", "kick", "ban"], default: "off" };
const GateSchema = new Schema({
  enabled:        { type: Boolean, default: false },
  newAccounts:    gateAction,
  minAgeDays:     { type: Number, default: 7 },
  noAvatar:       gateAction,
  badNames:       gateAction, // Links oder Wörter aus nameWords im Namen
  nameWords:      { type: [String], default: [] },
  unverifiedBots: gateAction,
  timeoutMinutes: { type: Number, default: 60 },
}, { _id: false });

const HoneypotSchema = new Schema({
  mode:      { type: String, enum: GUARD_MODES, default: "off" },
  channelId: { type: String, default: null },
}, { _id: false });

// ── Verification System ───────────────────────────────────────────────────────
const VerificationSchema = new Schema({
  enabled:         { type: Boolean, default: false },
  type:            { type: String, enum: ["button", "captcha", "reaction"], default: "button" },
  channelId:       { type: String, default: null },
  verifiedRoleId:  { type: String, default: null },
  unverifiedRoleId:{ type: String, default: null },
  message:         { type: String, default: "Klicke auf den Button um dich zu verifizieren." },
  kickAfterMinutes:{ type: Number, default: 0 }, // Frist nach dem Beitritt, 0 = keine
  captchaFail:     { type: String, enum: ["none", "quarantine", "kick", "ban"], default: "none" }, // nach drei falschen Codes
}, { _id: false });

// ── Anti Raid ─────────────────────────────────────────────────────────────────
const AntiRaidSchema = new Schema({
  enabled:         { type: Boolean, default: false },
  joinThreshold:   { type: Number, default: 10 }, // Joins innerhalb von...
  joinInterval:    { type: Number, default: 10 }, // ...Sekunden
  action:          { type: String, enum: ["log", "kick", "ban", "lockdown"], default: "log" },
  // Automatischer Lockdown
  autoLockdown:    { type: Boolean, default: false },
}, { _id: false });

// ── Lockdown ──────────────────────────────────────────────────────────────────
const LockdownSchema = new Schema({
  active:           { type: Boolean, default: false },
  activatedAt:      { type: Date, default: null },
  activatedBy:      { type: String, default: null }, // User ID
  reason:           { type: String, default: null },
  // Channels, die der Lockdown gesperrt hat
  lockedChannelIds: { type: [String], default: [] },
  // Rechte vor dem Lockdown, zum Wiederherstellen: { channelId, roleId, before: { SendMessages: true|false|null } }
  overwrites:       { type: [Schema.Types.Mixed], default: [] },
  pausedInvites:    { type: Boolean, default: false }, // vom Lockdown pausiert, nicht schon vorher
  until:            { type: Date, default: null },     // endet von selbst
}, { _id: false });

// Einstellungen dazu, getrennt vom Zustand: Den schreibt nur der Bot
const LockdownOptionsSchema = new Schema({
  minutes:         { type: Number, default: 0 },    // danach automatisch aufheben, 0 = nie
  openCategoryIds: { type: [String], default: [] }, // bleiben offen, z. B. Tickets
  pingRoleIds:     { type: [String], default: [] },
}, { _id: false });

// ── Security Rollen ───────────────────────────────────────────────────────────
const SecurityRolesSchema = new Schema({
  // Diese Rollen sind vom AutoMod ausgenommen
  bypassRoleIds:   { type: [String], default: [] },
  // Diese Rollen können den Lockdown aktivieren
  lockdownRoleIds: { type: [String], default: [] },
  // Mute-Rolle (für Bestrafungen)
  muteRoleId:      { type: String, default: null },
  quarantineRoleId:{ type: String, default: null }, // sieht keinen Channel
}, { _id: false });

// ── Haupt-Schema ──────────────────────────────────────────────────────────────
const SecurityConfigSchema = new Schema(
  {
    guildId: { type: String, required: true, unique: true },

    // System-Status
    enabled: { type: Boolean, default: false },

    // Log-Kanal für alle Security-Events
    logChannelId: { type: String, default: null },

    // ── AutoMod Features ─────────────────────────────────────────────────────
    spam:     { type: SpamSchema,   default: () => ({}) },
    links:    { type: LinkSchema,   default: () => ({}) },
    mentions: { type: MentionSchema, default: () => ({}) },
    caps:     { type: CapsSchema,   default: () => ({}) },
    words:    { type: WordsSchema,    default: () => ({}) },
    phishing: { type: PhishingSchema, default: () => ({}) },
    guard:    { type: GuardSchema,    default: () => ({}) },
    gate:     { type: GateSchema,     default: () => ({}) },
    honeypot: { type: HoneypotSchema, default: () => ({}) },

    // ── Systeme ───────────────────────────────────────────────────────────────
    verification: { type: VerificationSchema, default: () => ({}) },
    antiRaid:     { type: AntiRaidSchema,     default: () => ({}) },

    // ── Lockdown Status ───────────────────────────────────────────────────────
    lockdown: { type: LockdownSchema, default: () => ({}) },
    lockdownOptions: { type: LockdownOptionsSchema, default: () => ({}) },

    // Nur der Besitzer des Servers darf diese Einstellungen ändern (prüft das Web)
    ownerLock: { type: Boolean, default: false },

    // ── Security Rollen ───────────────────────────────────────────────────────
    roles: { type: SecurityRolesSchema, default: () => ({}) },

    // ── Setup Status ──────────────────────────────────────────────────────────
    setupDone: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const SecurityConfig = models.SecurityConfig || model("SecurityConfig", SecurityConfigSchema, "securityConfig");

module.exports = SecurityConfig;
