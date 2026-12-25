'use strict';

/** Events fürs Server-Protokoll, die nicht im Audit-Log von Discord stehen. */

const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { logEntry, logAuditEntry, sendFile } = require('../utils/serverLog');
const { trackManual } = require('../utils/moderation');
const { getCommunity } = require('../utils/communityConfig');
const { COLORS } = require('../utils/uiTheme');
const { logCatch } = require('../utils/errorLogger');

const entry = (color, title, description) => new EmbedBuilder().setColor(color).setTitle(title).setDescription(description.slice(0, 1500));
const quote = (text) => (text || '–').slice(0, 1024);
const person = (user) => `<@${user.id}> (\`${user.id}\`)`;
const attachmentsOf = (message) => [...message.attachments.values()].map((a) => a.name).join(', ');
const safe = (name, execute) => ({ name, execute: (...args) => execute(...args).catch(logCatch(`serverLog.${name}`)) });

module.exports = [
  safe('guildAuditLogEntryCreate', async (audit, guild) => {
    await logAuditEntry(audit, guild);
    await trackManual(audit, guild);
  }),

  // shortcut: Nachrichten von vor dem Start des Bots kennt er nicht und kann ihren Inhalt deshalb nicht zeigen
  safe('messageDelete', async (message) => {
    if (!message.guild || !message.author) return;
    await logEntry(message.guild, 'messages', () => {
      const embed = entry(COLORS.danger, '🗑️ Nachricht gelöscht', `${person(message.author)} in <#${message.channelId}>`)
        .addFields({ name: 'Inhalt', value: quote(message.content) });
      const files = attachmentsOf(message);
      return files ? embed.addFields({ name: 'Dateien', value: quote(files) }) : embed;
    }, message);
  }),

  safe('messageUpdate', async (before, message) => {
    if (!message.guild || !message.author || before.partial || before.content === message.content) return;
    await logEntry(message.guild, 'messages', () => entry(COLORS.warning, '✏️ Nachricht bearbeitet', `${person(message.author)} in <#${message.channelId}>\n${message.url}`)
      .addFields({ name: 'Vorher', value: quote(before.content) }, { name: 'Nachher', value: quote(message.content) }), message);
  }),

  safe('messageDeleteBulk', async (messages, channel) => {
    const { serverLog } = await getCommunity(channel.guild.id);
    if (!serverLog.enabled || !serverLog.categories.messages.enabled || serverLog.ignoredChannelIds.includes(channel.id)) return;
    const lines = [...messages.values()].filter((m) => m.author).sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => `[${m.createdAt.toISOString()}] ${m.author.tag} (${m.author.id}): ${m.content} ${attachmentsOf(m)}`.trim());
    await sendFile(channel.guild, 'messages', {
      embeds: [entry(COLORS.danger, '🗑️ Viele Nachrichten gelöscht', `**${messages.size}** Nachrichten in <#${channel.id}>`).setTimestamp()],
      files: lines.length ? [new AttachmentBuilder(Buffer.from(lines.join('\n')), { name: 'nachrichten.txt' })] : [],
    });
  }),

  safe('guildMemberAdd', async (member) => logEntry(member.guild, 'members', () => entry(COLORS.success, '📥 Mitglied beigetreten', person(member.user))
    .addFields({ name: 'Konto erstellt', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true }), { user: member.user })),

  safe('guildMemberRemove', async (member) => logEntry(member.guild, 'members', () => entry(COLORS.danger, '📤 Mitglied gegangen', person(member.user))
    .addFields({ name: 'Rollen', value: quote(member.roles.cache.filter((r) => r.id !== member.guild.id).map((r) => `<@&${r.id}>`).join(' ')) }), member)),

  safe('voiceStateUpdate', async (before, after) => {
    const member = after.member ?? before.member;
    if (!member) return;
    const who = person(member.user);
    const [from, to] = [`<#${before.channelId}>`, `<#${after.channelId}>`];
    const log = (color, title, text) => logEntry(after.guild, 'voice', () => entry(color, title, text), { member, channel: after.channel ?? before.channel });
    if (before.channelId !== after.channelId) {
      if (!before.channelId) return log(COLORS.success, '🔊 Sprachkanal betreten', `${who} → ${to}`);
      if (!after.channelId) return log(COLORS.danger, '🔇 Sprachkanal verlassen', `${who} ← ${from}`);
      return log(COLORS.warning, '↔️ Sprachkanal gewechselt', `${who}: ${from} → ${to}`);
    }
    if (Boolean(before.streaming) !== Boolean(after.streaming)) return log(COLORS.primary, after.streaming ? '🖥️ Stream gestartet' : '🖥️ Stream beendet', `${who} in ${to}`);
    if (Boolean(before.selfVideo) !== Boolean(after.selfVideo)) return log(COLORS.primary, after.selfVideo ? '📷 Kamera an' : '📷 Kamera aus', `${who} in ${to}`);
  }),
];
