'use strict';

/**
 * serverLog.js
 * Server-Protokoll: was auf dem Server passiert, nach Kategorien, in einen Channel oder ein Forum mit einem Post je Kategorie.
 * Fast alles kommt aus dem Audit-Log von Discord (mit Ausführendem und Grund), Nachrichten und Sprachkanäle aus Events.
 * Einträge werden gesammelt und alle paar Sekunden gebündelt gesendet.
 */

const { AuditLogEvent: A, ChannelType, EmbedBuilder, PermissionsBitField } = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const { getCommunity, forgetCommunity } = require('./communityConfig');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { COLORS } = require('./uiTheme');
const { logCatch } = require('./errorLogger');

const FLUSH_MS = 4_000;
const TEST_MS = 20_000;
const MAX_QUEUE = 200;
const MAX_CHARS = 5_500; // Discord erlaubt 6000 Zeichen über alle Embeds einer Nachricht
const CREATE = 'create', UPDATE = 'update', DELETE = 'delete';
const COLOR = { [CREATE]: COLORS.success, [UPDATE]: COLORS.warning, [DELETE]: COLORS.danger };
const TITLE = { [CREATE]: (t) => `${t} erstellt`, [UPDATE]: (t) => `${t} geändert`, [DELETE]: (t) => `${t} gelöscht` };

const CATEGORY_LABELS = {
  server: '⚙️ Server', channels: '📁 Channels', roles: '🏷️ Rollen', members: '👥 Mitglieder',
  moderation: '🔨 Moderation', messages: '💬 Nachrichten', voice: '🔊 Sprachkanäle', invites: '🔗 Einladungen',
};

/** Audit-Log-Aktion → [Kategorie, Ding, Art] oder [Kategorie, fertiger Titel]. */
const crud = (category, thing, create, update, remove) => ({
  [create]: [category, thing, CREATE], [update]: [category, thing, UPDATE], [remove]: [category, thing, DELETE],
});
const AUDIT = {
  [A.GuildUpdate]: ['server', '⚙️ Server', UPDATE],
  ...crud('channels', '📁 Channel', A.ChannelCreate, A.ChannelUpdate, A.ChannelDelete),
  ...crud('channels', '🔐 Channel-Rechte', A.ChannelOverwriteCreate, A.ChannelOverwriteUpdate, A.ChannelOverwriteDelete),
  ...crud('channels', '🧵 Thread', A.ThreadCreate, A.ThreadUpdate, A.ThreadDelete),
  ...crud('roles', '🏷️ Rolle', A.RoleCreate, A.RoleUpdate, A.RoleDelete),
  ...crud('invites', '🔗 Einladung', A.InviteCreate, A.InviteUpdate, A.InviteDelete),
  ...crud('server', '🪝 Webhook', A.WebhookCreate, A.WebhookUpdate, A.WebhookDelete),
  ...crud('server', '😀 Emoji', A.EmojiCreate, A.EmojiUpdate, A.EmojiDelete),
  ...crud('server', '🖼️ Sticker', A.StickerCreate, A.StickerUpdate, A.StickerDelete),
  ...crud('server', '🔌 Integration', A.IntegrationCreate, A.IntegrationUpdate, A.IntegrationDelete),
  ...crud('server', '📅 Event', A.GuildScheduledEventCreate, A.GuildScheduledEventUpdate, A.GuildScheduledEventDelete),
  ...crud('server', '🛡️ AutoMod-Regel', A.AutoModerationRuleCreate, A.AutoModerationRuleUpdate, A.AutoModerationRuleDelete),
  [A.MemberRoleUpdate]: ['members', '🏷️ Rollen eines Mitglieds', UPDATE],
  [A.MemberUpdate]: ['members', '👤 Mitglied', UPDATE],
  [A.BotAdd]: ['members', '🤖 Bot hinzugefügt'],
  [A.MemberKick]: ['moderation', '👢 Mitglied gekickt'],
  [A.MemberBanAdd]: ['moderation', '🔨 Mitglied gebannt'],
  [A.MemberBanRemove]: ['moderation', '🔓 Bann aufgehoben'],
  [A.MemberPrune]: ['moderation', '🧹 Inaktive Mitglieder entfernt'],
  [A.AutoModerationBlockMessage]: ['moderation', '🛡️ AutoMod hat eine Nachricht blockiert'],
  [A.AutoModerationFlagToChannel]: ['moderation', '🛡️ AutoMod hat eine Nachricht gemeldet'],
  [A.AutoModerationUserCommunicationDisabled]: ['moderation', '🛡️ AutoMod hat ein Mitglied gemutet'],
  [A.MemberMove]: ['voice', '↔️ Mitglied verschoben'],
  [A.MemberDisconnect]: ['voice', '⏏️ Mitglied aus dem Sprachkanal getrennt'],
  [A.MessagePin]: ['messages', '📌 Nachricht angepinnt'],
  [A.MessageUnpin]: ['messages', '📌 Nachricht nicht mehr angepinnt'],
};

const KEY_LABELS = {
  name: 'Name', topic: 'Thema', nsfw: 'Altersbeschränkung', rate_limit_per_user: 'Langsamer Modus', parent_id: 'Kategorie',
  position: 'Position', color: 'Farbe', hoist: 'Getrennt anzeigen', mentionable: 'Erwähnbar', nick: 'Nickname',
  communication_disabled_until: 'Timeout bis', permissions: 'Rechte', allow: 'Erlaubt', deny: 'Verboten', max_uses: 'Höchstens benutzt',
  max_age: 'Gültig für Sekunden', code: 'Code', channel_id: 'Channel', bitrate: 'Bitrate', user_limit: 'Nutzer-Grenze',
  verification_level: 'Verifizierungsstufe', owner_id: 'Besitzer', icon_hash: 'Icon', archived: 'Archiviert', locked: 'Gesperrt', type: 'Typ',
};
const PERMISSION_KEYS = ['permissions', 'allow', 'deny'];
const HIDDEN_KEYS = ['position', 'id', 'permission_overwrites', 'available_tags', 'uses', 'temporary', 'colors'];

// ── Darstellung ──────────────────────────────────────────────────────────────

/** "+ Send Messages" / "- Kick Members" für zwei Rechte-Zahlen aus dem Audit-Log. */
function permissionDiff(before, after) {
  const names = (bits) => new PermissionsBitField(BigInt(bits ?? 0)).toArray();
  const [old, now] = [names(before), names(after)];
  const readable = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2');
  return [
    ...now.filter((n) => !old.includes(n)).map((n) => `+ ${readable(n)}`),
    ...old.filter((n) => !now.includes(n)).map((n) => `- ${readable(n)}`),
  ];
}

function showValue(key, value) {
  if (value === undefined || value === null || value === '') return '–';
  if (typeof value === 'boolean') return value ? 'Ja' : 'Nein';
  if (key === 'color') return `#${Number(value).toString(16).padStart(6, '0')}`;
  if (key === 'parent_id' || key === 'channel_id') return `<#${value}>`;
  if (key === 'owner_id') return `<@${value}>`;
  if (key === 'communication_disabled_until') return `<t:${Math.floor(new Date(value).getTime() / 1000)}:f>`;
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Änderungen eines Audit-Log-Eintrags als Zeilen „Feld: vorher → nachher“. */
function describeChanges(changes = []) {
  const lines = [];
  for (const { key, old, new: now } of changes) {
    if (HIDDEN_KEYS.includes(key)) continue;
    if (key === '$add' || key === '$remove') {
      lines.push(`${key === '$add' ? '+' : '-'} ${now.map((r) => `<@&${r.id}>`).join(' ')}`);
    } else if (PERMISSION_KEYS.includes(key)) {
      const diff = permissionDiff(old, now);
      if (diff.length) lines.push(`**${KEY_LABELS[key]}**\n${diff.join('\n')}`);
    } else {
      lines.push(`**${KEY_LABELS[key] ?? key}**: ${showValue(key, old)} → ${showValue(key, now)}`);
    }
  }
  return lines.join('\n').slice(0, 1024);
}

function describeTarget(entry) {
  const { targetId, targetType, target, extra, changes } = entry;
  const named = target?.name ?? changes.find((c) => c.key === 'name')?.old ?? changes.find((c) => c.key === 'name')?.new;
  if (targetType === 'User' && targetId) return `<@${targetId}> (\`${targetId}\`)`;
  if (targetType === 'Channel' || targetType === 'Thread') return `<#${targetId}>${named ? ` (${named})` : ''}`;
  if (targetType === 'Role') return `<@&${targetId}>${named ? ` (${named})` : ''}`;
  if (targetType === 'Invite') return `\`${target?.code ?? changes.find((c) => c.key === 'code')?.old ?? '–'}\``;
  if (extra?.count) return `Anzahl: ${extra.count}`;
  return named ? `**${named}**` : '–';
}

// ── Sammeln und senden ───────────────────────────────────────────────────────

const queue = new Map(); // `${guildId}:${category}` → Embeds

/** Ausnahmen: Channels (auch ihre Kategorie), Rollen, Nutzer und Bots. */
function isIgnored(log, { channel, member, user }) {
  const person = user ?? member?.user;
  if (log.ignoreBots && person?.bot) return true;
  if (person && log.ignoredUserIds.includes(person.id)) return true;
  if (channel && [channel.id, channel.parentId, channel.parent?.parentId].some((id) => id && log.ignoredChannelIds.includes(id))) return true;
  return Boolean(member?.roles?.cache?.some((r) => log.ignoredRoleIds.includes(r.id)));
}

/** Nimmt einen Eintrag auf, wenn Protokoll und Kategorie an sind. context: { channel, member, user } für die Ausnahmen. */
async function logEntry(guild, category, build, context = {}) {
  const { serverLog } = await getCommunity(guild.id);
  if (!serverLog.enabled || !serverLog.categories[category]?.enabled || isIgnored(serverLog, context)) return;
  const embed = build();
  if (!embed) return;
  const key = `${guild.id}:${category}`;
  const waiting = queue.get(key) ?? [];
  // shortcut: bei mehr als 200 Einträgen in vier Sekunden fallen die ältesten weg, bei sehr großen Servern erhöhen
  if (waiting.length >= MAX_QUEUE) waiting.shift();
  waiting.push(embed.setTimestamp());
  queue.set(key, waiting);
}

const sizeOf = ({ data }) => (data.title?.length ?? 0) + (data.description?.length ?? 0) + (data.footer?.text.length ?? 0)
  + (data.fields ?? []).reduce((sum, f) => sum + f.name.length + f.value.length, 0);

/** Teilt Embeds in Nachrichten auf: höchstens 10 Embeds und 6000 Zeichen je Nachricht. */
function bundle(embeds) {
  const messages = [];
  let size = Infinity;
  for (const embed of embeds) {
    const length = sizeOf(embed);
    if (size + length > MAX_CHARS || messages.at(-1).length >= 10) { messages.push([]); size = 0; }
    messages.at(-1).push(embed);
    size += length;
  }
  return messages;
}

async function findDestination(guild, category) {
  const { serverLog } = await getCommunity(guild.id);
  const own = guild.channels.cache.get(serverLog.categories[category].channelId);
  if (own) return own;
  const channel = guild.channels.cache.get(serverLog.channelId);
  if (serverLog.mode !== 'forum' || channel?.type !== ChannelType.GuildForum) return channel;

  const known = serverLog.threads?.[category] && await channel.threads.fetch(serverLog.threads[category]).catch(logCatch('serverLog.thread'));
  if (known?.parentId === channel.id) return known;
  const label = CATEGORY_LABELS[category];
  const thread = await channel.threads.create({ name: label, message: { content: `${label}: Hier steht, was in diesem Bereich passiert.` } });
  await CommunityConfig.updateOne({ guildId: guild.id }, { $set: { [`serverLog.threads.${category}`]: thread.id } });
  forgetCommunity(guild.id);
  return thread;
}

async function flush(client) {
  const batch = [...queue];
  queue.clear();
  for (const [key, embeds] of batch) {
    const [guildId, category] = key.split(':');
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    await runInGuild(guildId, async () => {
      const destination = await findDestination(guild, category);
      for (const part of bundle(embeds)) await destination?.send({ embeds: part, allowedMentions: { parse: [] } });
    }).catch(logCatch('serverLog.send'));
  }
}

/** Verschickt eine Datei sofort, z. B. den Mitschnitt einer Massenlöschung. */
async function sendFile(guild, category, message) {
  const destination = await findDestination(guild, category);
  await destination?.send({ ...message, allowedMentions: { parse: [] } });
}

async function sendTests(client) {
  for (const { guildId } of await CommunityConfig.find({ 'serverLog.testRequested': true }, { guildId: 1 }).lean()) {
    await CommunityConfig.updateOne({ guildId }, { $set: { 'serverLog.testRequested': false } });
    forgetCommunity(guildId);
    const guild = client.guilds.cache.get(guildId);
    if (guild) await logEntry(guild, 'server', () => new EmbedBuilder().setColor(COLORS.primary).setTitle('🧪 Test-Eintrag').setDescription('Das Server-Protokoll funktioniert.'));
  }
}

function initServerLog(client) {
  every(FLUSH_MS, 'serverLog.flush', () => flush(client));
  every(TEST_MS, 'serverLog.test', () => sendTests(client));
}

// ── Audit-Log ────────────────────────────────────────────────────────────────

async function logAuditEntry(entry, guild) {
  const known = AUDIT[entry.action];
  if (!known) return;
  const isTimeout = entry.changes.some((c) => c.key === 'communication_disabled_until');
  const [category, title] = entry.action === A.MemberUpdate && isTimeout
    ? ['moderation', '🔇 Timeout geändert']
    : [known[0], known[2] ? TITLE[known[2]](known[1]) : known[1]];
  const executor = entry.executor ?? (entry.executorId && guild.client.users.cache.get(entry.executorId));
  // Was der Bot selbst tut, soll sichtbar sein, auch wenn Bots sonst ausgenommen sind. Nur seine eigenen Forum-Posts nicht.
  const isSelf = entry.executorId === guild.client.user.id;
  if (isSelf && entry.action === A.ThreadCreate) return;
  await logEntry(guild, category, () => {
    const changes = describeChanges(entry.changes);
    const embed = new EmbedBuilder().setColor(COLOR[known[2]] ?? COLORS.danger).setTitle(title).setDescription(describeTarget(entry));
    if (changes) embed.addFields({ name: 'Änderungen', value: changes });
    if (entry.executorId) embed.addFields({ name: 'Ausgeführt von', value: `<@${entry.executorId}>`, inline: true });
    if (entry.reason) embed.addFields({ name: 'Grund', value: entry.reason.slice(0, 1024), inline: true });
    return embed;
  }, {
    user: isSelf ? undefined : executor,
    channel: ['Channel', 'Thread'].includes(entry.targetType) ? guild.channels.cache.get(entry.targetId) : entry.extra?.channel,
  });
}

module.exports = { logEntry, logAuditEntry, sendFile, initServerLog, describeChanges, permissionDiff, isIgnored, bundle, CATEGORY_LABELS };
