'use strict';

/**
 * securityManager.js
 * Kernlogik des Security Systems.
 * Wird von messageCreate.js und guildMemberAdd.js aufgerufen.
 *
 * Features:
 *   - checkSpam()       → Spam-Erkennung mit In-Memory-Tracking
 *   - checkLinks()      → Link + Invite-Filter
 *   - checkMentions()   → Mention-Spam
 *   - checkCaps()       → Caps-Filter
 *   - applyPunishment() → Einheitlicher Punishment-Handler
 *   - checkRaid()       → Raid-Erkennung per Join-Rate
 *   - activateLockdown()/ liftLockdown()
 *   - logSecurityEvent()→ Security Log-Channel
 */

const { ChannelType, EmbedBuilder, GuildFeature, PermissionFlagsBits } = require("discord.js");
const SecurityConfig = require("../models/SecurityConfig");
const { logCatch } = require('./errorLogger');
const { DANGEROUS } = require('./autoRole');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
// 50013 (Bot fehlen Rechte) tritt im AutoMod bei jeder Nachricht erneut auf → nur einmal je guildId+Stelle pro 10 Min. loggen
const MISSING_PERMS_INTERVAL_MS = 10 * 60_000;
const missingPermsLogged = new Map(); // `${guildId}:${context}` → Zeitpunkt des letzten Logs

function autoModCatch(context, guildId, now = Date.now) {
  const log = logCatch(context);
  return (err) => {
    if (err?.code === 50013) {
      const key  = `${guildId}:${context}`;
      const last = missingPermsLogged.get(key);
      if (last && now() - last < MISSING_PERMS_INTERVAL_MS) return null;
      missingPermsLogged.set(key, now());
    }
    return log(err);
  };
}

// ── Config-Cache (30s TTL) ────────────────────────────────────────────────────
const configCache   = new Map(); // guildId → { cfg, timestamp }
const CACHE_TTL_MS  = 30_000;

async function getConfig(guildId) {
  const cached = configCache.get(guildId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) return cached.cfg;

  let cfg = await SecurityConfig.findOne({ guildId });
  if (!cfg) cfg = await SecurityConfig.create({ guildId });
  configCache.set(guildId, { cfg, timestamp: Date.now() });
  return cfg;
}

function clearCache(guildId) {
  configCache.delete(guildId);
}

// ── Spam-Tracking (In-Memory) ─────────────────────────────────────────────────
// Map: guildId:userId → [timestamps]
const spamTracker = new Map();

function trackMessage(guildId, userId) {
  const key  = `${guildId}:${userId}`;
  const now  = Date.now();
  const prev = spamTracker.get(key) || [];
  const next = [...prev, now];
  spamTracker.set(key, next);
  return next;
}

function cleanSpamTracker(guildId, userId, intervalMs) {
  const key  = `${guildId}:${userId}`;
  const now  = Date.now();
  const prev = spamTracker.get(key) || [];
  const next = prev.filter(t => now - t < intervalMs);
  spamTracker.set(key, next);
  return next;
}

// ── Raid-Tracking (In-Memory) ─────────────────────────────────────────────────
const recentJoins = new Map(); // guildId → [{ member, time }]
const raidUntil   = new Map(); // guildId → solange gilt jeder Beitritt als Teil des Raids
const RAID_COOLDOWN_MS = 60_000;

// ── Bypass-Prüfung ────────────────────────────────────────────────────────────

function hasBypass(member, cfg) {
  if (!cfg.roles?.bypassRoleIds?.length) return false;
  return cfg.roles.bypassRoleIds.some(id => member.roles.cache.has(id));
}

// ── Punishment ────────────────────────────────────────────────────────────────

/**
 * Führt die konfigurierte Bestrafung aus.
 * @param {GuildMember} member
 * @param {Object} punishment  { type: "warn"|"mute"|"kick"|"ban", duration: number }
 * @param {string} reason
 * @param {SecurityConfig} cfg
 */
async function applyPunishment(member, punishment, reason, cfg) {
  if (!punishment?.type) return;

  try {
    switch (punishment.type) {

      case "warn":
        // Nur DM – Warnsystem-Integration optional
        await member.send({
          embeds: [
            new EmbedBuilder()
              .setTitle("⚠️ Verwarnung")
              .setDescription(`Du wurdest auf **${member.guild.name}** verwarnt.\n**Grund:** ${reason}`)
              .setColor(0xfee75c)
              .setTimestamp()
          ]
        }).catch(autoModCatch('securityManager.send', member.guild.id));
        break;

      case "mute": {
        const muteRoleId = cfg.roles?.muteRoleId;
        if (!muteRoleId) {
          // Ohne Mute-Rolle der eingebaute Timeout von Discord, höchstens 28 Tage
          const minutes = Math.min(punishment.duration || 10, 28 * 24 * 60);
          await member.timeout(minutes * 60_000, reason).catch(autoModCatch('securityManager.timeout', member.guild.id));
          break;
        }
        await member.roles.add(muteRoleId, reason).catch(autoModCatch('securityManager.add', member.guild.id));

        // Automatisch wieder entmuten nach duration Minuten
        if (punishment.duration > 0) {
          const ms = punishment.duration * 60_000;
          setTimeout(async () => {
            await member.roles.remove(muteRoleId, "AutoMod: Mute abgelaufen").catch(autoModCatch('securityManager.remove', member.guild.id));
          }, ms);
        }
        break;
      }

      case "kick":
        await member.kick(reason).catch(autoModCatch('securityManager.kick', member.guild.id));
        break;

      case "ban":
        await member.ban({ reason, deleteMessageSeconds: 60 }).catch(autoModCatch('securityManager.ban', member.guild.id));
        break;
    }
  } catch (err) {
    console.error("[Security] applyPunishment Fehler:", err);
  }
}

// ── Security Log ──────────────────────────────────────────────────────────────

/**
 * Sendet einen Log-Eintrag in den konfigurierten Security Log-Kanal.
 * @param {Guild} guild
 * @param {SecurityConfig} cfg
 * @param {Object} opts { title, description, color, fields }
 */
async function logSecurityEvent(guild, cfg, { title, description, color = 0xed4245, fields = [], content }) {
  if (!cfg.logChannelId) return;
  const logChannel = guild.channels.cache.get(cfg.logChannelId);
  if (!logChannel) return;

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color)
    .setTimestamp();

  if (fields.length) embed.addFields(fields);

  await logChannel.send({ content, embeds: [embed] }).catch(autoModCatch('securityManager.send', guild.id));
}

// ── SPAM CHECK ────────────────────────────────────────────────────────────────

/**
 * Prüft ob ein User Spam betreibt.
 * Löscht die Nachricht bei Spam-Erkennung und bestraft den User.
 * @param {Message} message
 * @returns {boolean} true wenn Spam erkannt
 */
async function checkSpam(message) {
  const cfg = await getConfig(message.guild.id);
  if (!cfg.enabled || !cfg.spam?.enabled) return false;
  if (hasBypass(message.member, cfg)) return false;

  const intervalMs = (cfg.spam.interval || 5) * 1000;
  const maxMessages = cfg.spam.maxMessages || 5;

  trackMessage(message.guild.id, message.author.id);
  const timestamps = cleanSpamTracker(message.guild.id, message.author.id, intervalMs);

  if (timestamps.length >= maxMessages) {
    // Spam erkannt!
    spamTracker.delete(`${message.guild.id}:${message.author.id}`);

    await message.delete().catch(autoModCatch('securityManager.delete', message.guild.id));

    await applyPunishment(message.member, cfg.spam.punishment, "AutoMod: Spam", cfg);

    await logSecurityEvent(message.guild, cfg, {
      title: "📨 Spam erkannt",
      description: `${message.author} hat in <#${message.channel.id}> Spam betrieben.`,
      color: 0xfee75c,
      fields: [
        { name: "User",      value: `${message.author} (\`${message.author.id}\`)`, inline: true },
        { name: "Kanal",     value: `<#${message.channel.id}>`,                     inline: true },
        { name: "Bestrafung",value: cfg.spam.punishment?.type ?? "keine",            inline: true },
      ]
    });

    return true;
  }
  return false;
}

// ── LINK CHECK ────────────────────────────────────────────────────────────────

// Ohne g-Flag: test() merkt sich sonst die Position und lässt jede zweite Einladung durch.
const INVITE_REGEX = /discord(?:\.gg|\.com\/invite|app\.com\/invite)\/[a-zA-Z0-9-]+/i;
const LINK_REGEX   = /https?:\/\/[^\s]+/gi;

/**
 * Prüft ob eine Nachricht unerlaubte Links enthält.
 * @param {Message} message
 * @returns {boolean} true wenn blockiert
 */
async function checkLinks(message) {
  const cfg = await getConfig(message.guild.id);
  if (!cfg.enabled || !cfg.links?.enabled) return false;
  if (hasBypass(message.member, cfg)) return false;

  const content = message.content;
  let blocked = false;
  let reason  = "";

  // Discord Invite Check
  if (cfg.links.blockInvites && INVITE_REGEX.test(content)) {
    blocked = true;
    reason  = "Discord-Invite Link";
  }

  // Allgemeine Link-Prüfung
  if (!blocked) {
    const links = content.match(LINK_REGEX) || [];
    const allowed = cfg.links.allowedDomains || [];

    if (links.length > 0 && allowed.length > 0) {
      const hasBlocked = links.some(link => {
        try {
          const url    = new URL(link);
          const domain = url.hostname.replace(/^www\./, "");
          return !allowed.some(d => domain === d || domain.endsWith(`.${d}`));
        } catch { return false; }
      });
      if (hasBlocked) { blocked = true; reason = "Nicht erlaubter Link"; }
    } else if (links.length > 0 && allowed.length === 0) {
      // Keine Whitelist → alle Links blockieren
      blocked = true;
      reason  = "Link nicht erlaubt";
    }
  }

  if (!blocked) return false;

  await message.delete().catch(autoModCatch('securityManager.delete', message.guild.id));
  await applyPunishment(message.member, cfg.links.punishment, `AutoMod: ${reason}`, cfg);
  await logSecurityEvent(message.guild, cfg, {
    title: "🔗 Link blockiert",
    description: `${message.author} hat einen unerlaubten Link in <#${message.channel.id}> gesendet.`,
    fields: [
      { name: "User",      value: `${message.author} (\`${message.author.id}\`)`, inline: true },
      { name: "Grund",     value: reason,                                          inline: true },
      { name: "Bestrafung",value: cfg.links.punishment?.type ?? "keine",           inline: true },
    ]
  });

  return true;
}

// ── MENTION CHECK ─────────────────────────────────────────────────────────────

/**
 * Prüft ob eine Nachricht zu viele @-Mentions enthält.
 * @param {Message} message
 * @returns {boolean} true wenn blockiert
 */
async function checkMentions(message) {
  const cfg = await getConfig(message.guild.id);
  if (!cfg.enabled || !cfg.mentions?.enabled) return false;
  if (hasBypass(message.member, cfg)) return false;

  // Zähle User-Mentions (dedupliziert)
  const mentionCount = message.mentions.users.size + message.mentions.roles.size;
  if (mentionCount < (cfg.mentions.maxMentions || 5)) return false;

  await message.delete().catch(autoModCatch('securityManager.delete', message.guild.id));
  await applyPunishment(message.member, cfg.mentions.punishment, "AutoMod: Mention Spam", cfg);
  await logSecurityEvent(message.guild, cfg, {
    title: "📢 Mention Spam erkannt",
    description: `${message.author} hat \`${mentionCount}\` Mentions in einer Nachricht verwendet.`,
    fields: [
      { name: "User",      value: `${message.author} (\`${message.author.id}\`)`,  inline: true },
      { name: "Kanal",     value: `<#${message.channel.id}>`,                      inline: true },
      { name: "Mentions",  value: `${mentionCount}`,                               inline: true },
      { name: "Bestrafung",value: cfg.mentions.punishment?.type ?? "keine",        inline: true },
    ]
  });

  return true;
}

// ── CAPS CHECK ────────────────────────────────────────────────────────────────

/**
 * Prüft ob eine Nachricht zu viele Großbuchstaben enthält.
 * @param {Message} message
 * @returns {boolean} true wenn blockiert
 */
async function checkCaps(message) {
  const cfg = await getConfig(message.guild.id);
  if (!cfg.enabled || !cfg.caps?.enabled) return false;
  if (hasBypass(message.member, cfg)) return false;

  const content   = message.content;
  const minLength = cfg.caps.minLength || 10;
  if (content.length < minLength) return false;

  // Nur Buchstaben zählen
  const letters    = content.replace(/[^a-zA-ZäöüÄÖÜ]/g, "");
  if (letters.length === 0) return false;

  const upperCount = (letters.match(/[A-ZÄÖÜ]/g) || []).length;
  const percentage = Math.round((upperCount / letters.length) * 100);

  if (percentage < (cfg.caps.percentage || 70)) return false;

  await message.delete().catch(autoModCatch('securityManager.delete', message.guild.id));
  await applyPunishment(message.member, cfg.caps.punishment, "AutoMod: Caps Spam", cfg);
  await logSecurityEvent(message.guild, cfg, {
    title: "🔡 Caps Spam erkannt",
    description: `${message.author} hat eine Nachricht mit \`${percentage}%\` Großbuchstaben gesendet.`,
    fields: [
      { name: "User",      value: `${message.author} (\`${message.author.id}\`)`, inline: true },
      { name: "Kanal",     value: `<#${message.channel.id}>`,                     inline: true },
      { name: "Caps %",    value: `${percentage}%`,                               inline: true },
      { name: "Bestrafung",value: cfg.caps.punishment?.type ?? "keine",           inline: true },
    ]
  });

  return true;
}

// ── RAID CHECK ────────────────────────────────────────────────────────────────

/**
 * Wird bei guildMemberAdd aufgerufen.
 * Erkennt Raids anhand der Join-Rate.
 * @param {GuildMember} member
 * @returns {boolean} true wenn eingegriffen wurde (nicht bei „nur melden“)
 */
async function checkRaid(member) {
  const { guild } = member;
  const cfg = await getConfig(guild.id);
  if (!cfg.enabled || !cfg.antiRaid?.enabled) return false;

  const threshold = cfg.antiRaid.joinThreshold || 10;
  const interval  = cfg.antiRaid.joinInterval  || 10; // Sekunden
  const action    = cfg.antiRaid.action || "log";
  const now       = Date.now();

  // Der Raid läuft noch: Nachzügler sofort behandeln, ohne jedes Mal neu zu melden
  if (raidUntil.get(guild.id) > now) {
    raidUntil.set(guild.id, now + RAID_COOLDOWN_MS);
    await removeRaider(member, action);
    return action !== "log";
  }

  const joins = (recentJoins.get(guild.id) || []).filter(j => now - j.time < interval * 1000);
  joins.push({ member, time: now });
  recentJoins.set(guild.id, joins);
  if (joins.length < threshold) return false;

  // Raid erkannt! Auch alle behandeln, die vor dem Auslöser im Zeitfenster beigetreten sind.
  recentJoins.delete(guild.id);
  raidUntil.set(guild.id, now + RAID_COOLDOWN_MS);

  await logSecurityEvent(guild, cfg, {
    title: "🚨 RAID ERKANNT",
    description: `**${joins.length}** Joins innerhalb von **${interval}s** erkannt!`,
    color: 0xed4245,
    fields: [
      { name: "Aktion",    value: action === "log" ? "nur melden" : action, inline: true },
      { name: "Joins",     value: `${joins.length}`,             inline: true },
      { name: "Zeitfenster", value: `${interval}s`,              inline: true },
    ]
  });

  if (action === "lockdown" || (cfg.antiRaid.autoLockdown && action !== "log")) {
    await activateLockdown(guild, guild.client.user.id, "AutoMod: Raid erkannt");
  }
  await Promise.all(joins.map(j => removeRaider(j.member, action)));

  return action !== "log";
}

async function removeRaider(member, action) {
  if (action === "kick") {
    await member.kick("AutoMod: Raid erkannt").catch(autoModCatch('securityManager.kick', member.guild.id));
  } else if (action === "ban") {
    await member.ban({ reason: "AutoMod: Raid erkannt", deleteMessageSeconds: 0 }).catch(autoModCatch('securityManager.ban', member.guild.id));
  }
}

// ── LOCKDOWN ──────────────────────────────────────────────────────────────────

const LOCK_FLAGS = {
  [ChannelType.GuildText]:         ["SendMessages", "SendMessagesInThreads"],
  [ChannelType.GuildAnnouncement]: ["SendMessages", "SendMessagesInThreads"],
  [ChannelType.GuildForum]:        ["SendMessages", "SendMessagesInThreads"],
  [ChannelType.GuildMedia]:        ["SendMessages", "SendMessagesInThreads"],
  [ChannelType.GuildVoice]:        ["Connect", "SendMessages"],
  [ChannelType.GuildStageVoice]:   ["Connect", "SendMessages"],
};
const TEAM_PERMISSIONS = [...DANGEROUS, PermissionFlagsBits.MuteMembers, PermissionFlagsBits.MoveMembers];

/**
 * Welche Rechte muss der Lockdown ändern? Eine Erlaubnis für eine Rolle (z. B. „Verified“) schlägt das
 * Verbot für @everyone, deshalb wird sie mit aufgehoben. Team- und Bot-Rollen behalten ihre Erlaubnis.
 * shortcut: Erlaubnisse für einzelne Personen bleiben bestehen, ändern falls ein Server sie für normale Mitglieder nutzt.
 * @returns {{ channelId: string, roleId: string, before: object, during: object }[]}
 */
function planLockdown(guild, openCategoryIds = []) {
  const everyone    = guild.roles.everyone;
  const isTeam      = (role) => Boolean(role.tags?.botId) || role.permissions.any(TEAM_PERMISSIONS);
  const memberRoles = guild.roles.cache.filter(role => role.id === everyone.id || !isTeam(role));
  const plan = [];

  for (const channel of guild.channels.cache.values()) {
    const flags = LOCK_FLAGS[channel.type];
    if (!flags || openCategoryIds.includes(channel.parentId)) continue;
    const can = (flag) => memberRoles.some(role => channel.permissionsFor(role).has(flag));
    if (!can("ViewChannel") || !can(flags[0])) continue; // für Mitglieder ohnehin zu

    for (const role of memberRoles.values()) {
      const overwrite = channel.permissionOverwrites.cache.get(role.id);
      const before = {}, during = {};
      for (const flag of flags) {
        const value  = overwrite?.allow.has(flag) ? true : overwrite?.deny.has(flag) ? false : null;
        const locked = role.id === everyone.id ? false : value && null; // Erlaubnis weg, Verbot bleibt
        if (value !== locked) { before[flag] = value; during[flag] = locked; }
      }
      if (Object.keys(during).length) plan.push({ channelId: channel.id, roleId: role.id, before, during });
    }
  }
  return plan;
}

/** Setzt die Rechte aller Einträge und gibt die zurück, bei denen es nicht ging. */
async function applyOverwrites(guild, entries, field, context) {
  const failed = [];
  await Promise.all(entries.map(async (entry) => {
    try {
      await guild.channels.cache.get(entry.channelId).permissionOverwrites.edit(entry.roleId, entry[field]);
    } catch (err) { logCatch(context)(err); failed.push(entry); }
  }));
  return failed;
}

/**
 * Aktiviert den Server-Lockdown: Mitglieder können nirgends mehr schreiben oder einem Sprachkanal
 * beitreten, und Einladungen sind pausiert.
 * @param {Guild} guild
 * @param {string} activatedById  User-ID
 * @param {string} reason
 * @param {number} [minutes]  endet danach von selbst, ohne Angabe gilt die Einstellung im Dashboard
 * @returns {Promise<{ lockedChannels: number, invitesPaused: boolean }>}
 */
async function activateLockdown(guild, activatedById, reason = "Kein Grund angegeben", minutes = null) {
  const wasPaused = guild.features.includes(GuildFeature.InvitesDisabled);
  // Schon aktiv: nicht noch einmal sperren, sonst geht der gemerkte Zustand der Channels verloren.
  const current = await SecurityConfig.findOne({ guildId: guild.id }).lean();
  if (current?.lockdown?.active) {
    return { lockedChannels: current.lockdown.lockedChannelIds?.length ?? 0, invitesPaused: wasPaused };
  }

  const cfg  = await getConfig(guild.id);
  const { openCategoryIds, pingRoleIds } = cfg.lockdownOptions;
  const plan = planLockdown(guild, openCategoryIds);
  const limit = minutes ?? cfg.lockdownOptions.minutes;
  const until = limit > 0 ? new Date(Date.now() + limit * 60_000) : null;

  // Erst merken, dann sperren: Nach einem Absturz mittendrin lässt sich alles wieder öffnen.
  await SecurityConfig.updateOne(
    { guildId: guild.id },
    {
      "lockdown.active":           true,
      "lockdown.activatedAt":      new Date(),
      "lockdown.activatedBy":      activatedById,
      "lockdown.reason":           reason,
      "lockdown.lockedChannelIds": [...new Set(plan.map(e => e.channelId))],
      "lockdown.overwrites":       plan.map(({ channelId, roleId, before }) => ({ channelId, roleId, before })),
      "lockdown.pausedInvites":    !wasPaused,
      "lockdown.until":            until,
    },
    { upsert: true }
  );
  clearCache(guild.id);

  const [failed, paused] = await Promise.all([
    applyOverwrites(guild, plan, "during", "securityManager.lockChannel"),
    wasPaused || guild.disableInvites(true).catch(logCatch("securityManager.pauseInvites")),
  ]);
  const open      = new Set(failed.map(e => e.channelId));
  const lockedIds = [...new Set(plan.map(e => e.channelId))].filter(id => !open.has(id));

  await logSecurityEvent(guild, cfg, {
    content: pingRoleIds.map(id => `<@&${id}>`).join(" ") || undefined,
    title: "🔒 SERVER LOCKDOWN AKTIVIERT",
    description: `Der Server wurde in den Lockdown-Modus versetzt.\n**${lockedIds.length}** Channels gesperrt.`,
    color: 0xed4245,
    fields: [
      { name: "Aktiviert von", value: `<@${activatedById}>`, inline: true },
      { name: "Grund",         value: reason,                inline: true },
      { name: "Einladungen",   value: paused ? "pausiert" : "nicht pausiert", inline: true },
      { name: "Endet",         value: until ? `<t:${Math.floor(until.getTime() / 1000)}:R>` : "Erst beim Aufheben", inline: true },
      ...(open.size ? [{ name: "Nicht gesperrt", value: [...open].slice(0, 20).map(id => `<#${id}>`).join(" ") }] : []),
    ]
  });
  return { lockedChannels: lockedIds.length, invitesPaused: Boolean(paused) };
}

/**
 * Hebt den Server-Lockdown auf und stellt die vorherigen Rechte wieder her.
 * Klappt das nicht überall, bleibt der Lockdown für den Rest aktiv und lässt sich noch einmal aufheben.
 * @param {Guild} guild
 * @param {string} liftedById
 */
async function liftLockdown(guild, liftedById) {
  const cfg = await SecurityConfig.findOne({ guildId: guild.id }).lean();
  if (!cfg?.lockdown?.active) return;

  const { lockedChannelIds = [], overwrites = [], pausedInvites } = cfg.lockdown;
  // Lockdowns von vor dem 25.12.2026 haben nur @everyone gesperrt und keinen Zustand gemerkt.
  const saved = overwrites.length ? overwrites
    : lockedChannelIds.map(channelId => ({ channelId, roleId: guild.id, before: { SendMessages: null } }));
  const entries = saved.filter(e => guild.channels.cache.has(e.channelId) && guild.roles.cache.has(e.roleId));

  const [failed, resumed] = await Promise.all([
    applyOverwrites(guild, entries, "before", "securityManager.unlockChannel"),
    !pausedInvites || guild.disableInvites(false).catch(logCatch("securityManager.resumeInvites")),
  ]);

  if (failed.length || !resumed) {
    await SecurityConfig.updateOne({ guildId: guild.id }, {
      "lockdown.lockedChannelIds": [...new Set(failed.map(e => e.channelId))],
      "lockdown.overwrites":       failed,
      "lockdown.pausedInvites":    !resumed,
    });
    clearCache(guild.id);
    throw new Error(`Lockdown nur teilweise aufgehoben: ${failed.length} Rechte offen, Einladungen ${resumed ? "ok" : "noch pausiert"}`);
  }

  await SecurityConfig.updateOne(
    { guildId: guild.id },
    {
      "lockdown.active":           false,
      "lockdown.activatedAt":      null,
      "lockdown.activatedBy":      null,
      "lockdown.reason":           null,
      "lockdown.lockedChannelIds": [],
      "lockdown.overwrites":       [],
      "lockdown.pausedInvites":    false,
      "lockdown.until":            null,
    }
  );
  clearCache(guild.id);

  const unlocked = new Set(entries.map(e => e.channelId)).size;
  await logSecurityEvent(guild, cfg, {
    title: "🔓 Lockdown aufgehoben",
    description: `Der Server-Lockdown wurde aufgehoben.\n**${unlocked}** Channels entsperrt.`,
    color: 0x57f287,
    fields: [
      { name: "Aufgehoben von", value: `<@${liftedById}>`, inline: true },
    ]
  });
}

/** Hebt Lockdowns auf, deren Zeit um ist. */
async function endLockdowns(client) {
  for (const { guildId } of await SecurityConfig.find({ "lockdown.active": true, "lockdown.until": { $ne: null, $lte: new Date() } }, { guildId: 1 }).lean()) {
    const guild = client.guilds.cache.get(guildId);
    if (guild) await runInGuild(guildId, () => liftLockdown(guild, client.user.id)).catch(logCatch("securityManager.endLockdown"));
  }
}

const initLockdownTimer = (client) => every(60_000, "securityManager.lockdownTimer", () => endLockdowns(client));

module.exports = {
  initLockdownTimer,
  autoModCatch,
  hasBypass,
  getConfig,
  clearCache,
  checkSpam,
  checkLinks,
  checkMentions,
  checkCaps,
  checkRaid,
  applyPunishment,
  planLockdown,
  activateLockdown,
  liftLockdown,
  logSecurityEvent,
};
