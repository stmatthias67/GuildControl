'use strict';

/**
 * guildMemberAdd.js
 * Event: Wird ausgelöst wenn ein neuer User dem Server beitritt.
 *
 * Zuständig für:
 *   1. Anti-Raid Check  → checkRaid()
 *   2. Begrüßung        → handleJoin() (Nachricht, Auto-Rollen, DM)
 *   3. Verification     → Unverified-Rolle vergeben
 */

const { checkRaid, getConfig } = require("../utils/securityManager");
const { checkGate, startDeadline } = require("../utils/gate");
const { keepQuarantined } = require("../utils/quarantine");
const { handleJoin }  = require("../utils/welcome");
const { handleInviteJoin } = require("../utils/invites");
const { countJoin } = require("../utils/dailyStats");
const { logCriticalError } = require("../utils/errorLogger");

module.exports = {
  name: "guildMemberAdd",

  async execute(member) {
    if (!member.guild) return;
    countJoin(member.guild.id);
    // Vor dem Raid-Check: Die Einladungs-Zähler müssen bei jedem Beitritt mitlaufen
    handleInviteJoin(member).catch(err => logCriticalError("invites.join", err, { guildId: member.guild.id }));

    try {
      // ── 1. Anti-Raid Check ─────────────────────────────────────────────────
      const raidDetected = await checkRaid(member);
      if (raidDetected) return; // Weitere Schritte bei Raid irrelevant

      // ── Eingangskontrolle und Quarantäne ───────────────────────────────────
      const cfg = await getConfig(member.guild.id);
      if (await keepQuarantined(member, cfg.roles.quarantineRoleId)) return;
      if (await checkGate(member)) return;

      // ── 2. Begrüßung – ein Fehler hier darf die Verifizierung nicht verhindern ─
      await handleJoin(member).catch(err => logCriticalError("welcome", err, { guildId: member.guild.id }));

      // ── 3. Verification – Unverified-Rolle vergeben ────────────────────────
      if (!cfg.enabled || !cfg.verification.enabled) return;
      await startDeadline(member, cfg);
      if (!cfg.verification.unverifiedRoleId) return;

      // Unverified-Rolle zuweisen damit neue Mitglieder den Server nicht sehen
      await member.roles
        .add(cfg.verification.unverifiedRoleId, "AutoMod: Unverified")
        .catch(err => console.error("[Security] Konnte Unverified-Rolle nicht vergeben:", err));

    } catch (err) {
      console.error("[Security] guildMemberAdd Fehler:", err);
    }
  }
};
