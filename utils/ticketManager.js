'use strict';

/**
 * ticketManager.js
 * Alles, was mit einem Ticket passiert: erstellen, übernehmen, weiterleiten, schließen, erinnern, bewerten.
 * Eingestellt wird im Dashboard, Knöpfe stehen in interactions/ticketHandler.js, Befehle in commands/ticket.js.
 */

const {
  PermissionFlagsBits: P, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, AttachmentBuilder,
} = require('discord.js');
const TicketConfig = require('../models/TicketConfig');
const Ticket = require('../models/Ticket');
const TicketTranscript = require('../models/TicketTranscript');
const TeamRequest = require('../models/TeamRequest');
const { COLORS } = require('./uiTheme');
const { UNITS } = require('./duration');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const JOB_MS = 60_000;
const DELETE_DELAY_MS = 5_000;
const MAX_MESSAGES = 1_000; // im Protokoll
const MAX_FILES = 50;
const MAX_FILE_BYTES = 10 * 1024 * 1024; // Upload-Grenze für Bots

const USER_ALLOW = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles];
const TEAM_ALLOW = [...USER_ALLOW, P.ManageMessages];
const asOptions = (bits) => Object.fromEntries(Object.keys(P).filter((k) => bits.includes(P[k])).map((k) => [k, true]));

const pad = (number) => String(number).padStart(4, '0');
const note = (color, text) => ({ embeds: [new EmbedBuilder().setColor(color).setDescription(text)] });
const mentions = (roleIds) => roleIds.map((id) => `<@&${id}>`).join(' ');
const stamp = (date) => (date ? `<t:${Math.floor(date.getTime() / 1000)}:f>` : '–');
const categoryOf = (cfg, id) => cfg?.categories.find((c) => c.id === id);
const findOpen = (channelId) => Ticket.findOne({ channelId, status: 'open' });

/** Darf dieses Mitglied Tickets dieser Kategorie bearbeiten? */
function isTeam(member, category, ticket = null) {
  if (member.permissions.has(P.ManageGuild) || ticket?.claimedBy === member.id) return true;
  const roleIds = category?.notifyRoleIds ?? [];
  return roleIds.length ? roleIds.some((id) => member.roles.cache.has(id)) : member.permissions.has(P.ManageMessages);
}

// ── Erstellen ────────────────────────────────────────────────────────────────

/** Warum kann dieser Nutzer gerade kein Ticket öffnen? null = er kann. */
async function findObstacle(cfg, userId, categoryId) {
  if (!cfg?.categories.length) return { error: 'setup_missing' };
  if (!categoryOf(cfg, categoryId)) return { error: 'invalid_category' };
  if (cfg.maxTicketsPerUser > 0) {
    const open = await Ticket.find({ guildId: cfg.guildId, userId, status: 'open' }, { channelId: 1 }).lean();
    if (open.length >= cfg.maxTicketsPerUser) return { error: 'already_open', channelId: open[0].channelId, count: open.length, max: cfg.maxTicketsPerUser };
  }
  return null;
}

const answerFields = (answers) => answers.map(({ label, value }) => ({ name: label.slice(0, 256), value: value.slice(0, 1024) || '–' }));

/** Von mehreren Teammitgliedern das mit den wenigsten offenen Tickets, wer am Limit ist, fällt weg. */
function pickAssignee(memberIds, openCounts, limit) {
  return memberIds
    .filter((id) => limit === 0 || (openCounts[id] ?? 0) < limit)
    .sort((a, b) => (openCounts[a] ?? 0) - (openCounts[b] ?? 0))[0] ?? null;
}

async function findAssignee(guild, cfg, category, userId) {
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch();
  const now = new Date();
  const [open, absent] = await Promise.all([
    Ticket.aggregate([{ $match: { guildId: guild.id, status: 'open', claimedBy: { $ne: null } } }, { $group: { _id: '$claimedBy', count: { $sum: 1 } } }]),
    TeamRequest.distinct('userId', { guildId: guild.id, kind: 'absence', status: 'accepted', from: { $lte: now }, to: { $gt: now } }),
  ]);
  const members = guild.members.cache.filter((m) => !m.user.bot && m.id !== userId && !absent.includes(m.id) && category.notifyRoleIds.some((id) => m.roles.cache.has(id)));
  const id = pickAssignee([...members.keys()], Object.fromEntries(open.map((o) => [o._id, o.count])), cfg.claimLimit);
  return id && members.get(id);
}

function ticketButtons(channelId) {
  const button = (action, label, emoji, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`ticket-${action}-${channelId}`).setLabel(label).setEmoji(emoji).setStyle(style);
  return new ActionRowBuilder().addComponents(
    button('close', 'Ticket schließen', '🔒', ButtonStyle.Danger),
    button('adduser', 'User hinzufügen', '👥'),
    button('escalate', 'Higher Staff', '🚨'),
  );
}

/** Meldet ein freies Ticket im Claim-Channel. */
async function announceTicket(guild, cfg, ticket, category) {
  const channel = guild.channels.cache.get(cfg.claimChannelId);
  if (!channel) return;
  await channel.send({
    content: mentions(category.notifyRoleIds) || undefined,
    embeds: [new EmbedBuilder()
      .setTitle(`📋 Neues Ticket – #${pad(ticket.ticketNumber)}`)
      .setDescription('Ein neues Ticket wurde erstellt und wartet auf einen Bearbeiter.')
      .addFields(
        { name: 'Kategorie', value: `${category.emoji} ${category.label}`, inline: true },
        { name: 'Erstellt von', value: `<@${ticket.userId}>`, inline: true },
        { name: 'Kanal', value: `<#${ticket.channelId}>`, inline: true },
        ...answerFields(ticket.answers),
      )
      .setColor(COLORS.primary)
      .setTimestamp()],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket-claim-${ticket.channelId}`).setLabel('Ticket übernehmen').setEmoji('📌').setStyle(ButtonStyle.Primary))],
  }).catch(logCatch('ticketManager.announce'));
}

/** @param {{ answers?: {label: string, value: string}[], files?: object[], openedBy?: string }} [extra] */
async function createTicket(guild, user, categoryId, { answers = [], files = [], openedBy = null } = {}) {
  const cfg = await TicketConfig.findOne({ guildId: guild.id });
  // Öffnet das Team ein Ticket für jemanden, gilt dessen Grenze nicht
  const obstacle = await findObstacle(cfg, openedBy ? null : user.id, categoryId);
  if (obstacle) return obstacle;
  const category = categoryOf(cfg, categoryId);

  const { ticketCounter } = await TicketConfig.findOneAndUpdate({ guildId: guild.id }, { $inc: { ticketCounter: 1 } }, { returnDocument: 'after' });
  const padded = pad(ticketCounter);
  const channel = await guild.channels.create({
    name: `ticket-${user.username}-${padded}`,
    type: ChannelType.GuildText,
    parent: guild.channels.cache.has(category.parentId) ? category.parentId : undefined,
    topic: `${category.emoji} ${category.label} | ${user.tag} | Ticket #${padded}`,
    permissionOverwrites: [
      { id: guild.id, deny: [P.ViewChannel] },
      { id: user.id, allow: USER_ALLOW },
      { id: guild.members.me.id, allow: [...TEAM_ALLOW, P.ManageChannels] },
      // Eine gelöschte Rolle würde das ganze Ticket verhindern
      ...category.notifyRoleIds.filter((id) => guild.roles.cache.has(id)).map((id) => ({ id, allow: TEAM_ALLOW })),
    ],
  });
  const ticket = await Ticket.create({
    guildId: guild.id, channelId: channel.id, userId: user.id, openedBy, ticketNumber: ticketCounter,
    category: categoryId, categoryLabel: category.label, answers,
  });
  openChannels.add(channel.id);

  const welcome = new EmbedBuilder()
    .setTitle(`${category.emoji} ${category.label} – Ticket #${padded}`)
    .setDescription(
      `Hey ${user}! Willkommen in deinem Ticket.\n` +
      `Beschreibe dein Anliegen so genau wie möglich.\n` +
      `Ein Teammitglied wird sich so bald wie möglich um dich kümmern.`
    )
    .addFields(
      { name: 'Erstellt von', value: `<@${openedBy ?? user.id}>`, inline: true },
      { name: 'Kategorie', value: `${category.emoji} ${category.label}`, inline: true },
      { name: 'Ticket Nr.', value: `#${padded}`, inline: true },
    )
    .setColor(COLORS.primary)
    .setTimestamp();
  const embeds = answers.length ? [welcome, new EmbedBuilder().setTitle('📝 Angaben').setColor(COLORS.primary).addFields(answerFields(answers))] : [welcome];
  await channel.send({ content: `${user}`, embeds, components: [ticketButtons(channel.id)], files });

  const logChannel = guild.channels.cache.get(cfg.logChannelId);
  const logMessage = await logChannel?.send({ embeds: [openLogEmbed(ticket, category)] }).catch(logCatch('ticketManager.log'));
  if (logMessage) await Ticket.updateOne({ _id: ticket._id }, { $set: { logMessageId: logMessage.id } });

  const assignee = cfg.auto.assign && await findAssignee(guild, cfg, category, user.id).catch(logCatch('ticketManager.assign'));
  if (assignee) await claimTicket(guild, channel, assignee.user);
  else await announceTicket(guild, cfg, ticket, category);
  return { ticket, channel };
}

// ── Übernehmen, freigeben, weiterleiten ──────────────────────────────────────

/** „Nur der Bearbeiter antwortet“: nimmt den Team-Rollen das Schreiben oder gibt es ihnen zurück. */
async function setTeamWriting(channel, category, allowed) {
  for (const id of category?.notifyRoleIds ?? []) {
    if (channel.permissionOverwrites.cache.has(id)) await channel.permissionOverwrites.edit(id, { SendMessages: allowed }).catch(logCatch('ticketManager.permissions'));
  }
}

async function claimTicket(guild, channel, staffer, { force = false } = {}) {
  const cfg = await TicketConfig.findOne({ guildId: guild.id });
  if (cfg.claimLimit > 0 && await Ticket.countDocuments({ guildId: guild.id, claimedBy: staffer.id, status: 'open' }) >= cfg.claimLimit) {
    return { error: 'limit', limit: cfg.claimLimit };
  }
  // In einem Schritt, damit nicht zwei gleichzeitig übernehmen. Zuweisen (force) darf ein übernommenes Ticket umhängen.
  const before = await Ticket.findOneAndUpdate(
    { channelId: channel.id, status: 'open', ...(!force && { claimedBy: null }) },
    { $set: { claimedBy: staffer.id, claimedAt: new Date() } },
    { returnDocument: 'before' }
  );
  if (!before) {
    const ticket = await findOpen(channel.id);
    return ticket ? { error: 'already_claimed', claimedBy: ticket.claimedBy } : { error: 'not_found' };
  }
  if (before.claimedBy && before.claimedBy !== staffer.id) await channel.permissionOverwrites.delete(before.claimedBy).catch(logCatch('ticketManager.permissions'));
  await channel.permissionOverwrites.edit(staffer, asOptions(TEAM_ALLOW));
  if (cfg.onlyClaimerReplies) await setTeamWriting(channel, categoryOf(cfg, before.category), false);
  await channel.send(note(COLORS.warning, `📌 ${staffer} hat dieses Ticket übernommen.`));
  await disableClaimMessage(guild, cfg.claimChannelId, channel.id, staffer);
  return { success: true };
}

async function unclaimTicket(guild, channel) {
  const before = await Ticket.findOneAndUpdate(
    { channelId: channel.id, status: 'open', claimedBy: { $ne: null } },
    { $set: { claimedBy: null, claimedAt: null } },
    { returnDocument: 'before' }
  );
  if (!before) return { error: 'not_claimed' };
  const cfg = await TicketConfig.findOne({ guildId: guild.id });
  const category = categoryOf(cfg, before.category);
  await channel.permissionOverwrites.delete(before.claimedBy).catch(logCatch('ticketManager.permissions'));
  if (cfg.onlyClaimerReplies) await setTeamWriting(channel, category, true);
  await channel.send(note(COLORS.warning, '📌 Das Ticket ist wieder frei.'));
  if (category) await announceTicket(guild, cfg, before, category);
  return { success: true };
}

async function forwardTicket(guild, channel, categoryId, by) {
  const [cfg, ticket] = await Promise.all([TicketConfig.findOne({ guildId: guild.id }), findOpen(channel.id)]);
  if (!ticket) return { error: 'not_found' };
  const category = categoryOf(cfg, categoryId);
  if (!category || categoryId === ticket.category) return { error: 'invalid_category' };

  const oldRoles = categoryOf(cfg, ticket.category)?.notifyRoleIds ?? [];
  const gone = [ticket.claimedBy, ...oldRoles.filter((id) => !category.notifyRoleIds.includes(id))].filter(Boolean);
  for (const id of gone) await channel.permissionOverwrites.delete(id).catch(logCatch('ticketManager.permissions'));
  for (const id of category.notifyRoleIds) await channel.permissionOverwrites.edit(id, asOptions(TEAM_ALLOW)).catch(logCatch('ticketManager.permissions'));
  if (guild.channels.cache.has(category.parentId)) await channel.setParent(category.parentId, { lockPermissions: false }).catch(logCatch('ticketManager.parent'));

  Object.assign(ticket, { category: categoryId, categoryLabel: category.label, claimedBy: null, claimedAt: null, alertedAt: null });
  await ticket.save();
  await disableClaimMessage(guild, cfg.claimChannelId, channel.id);
  await channel.send(note(COLORS.warning, `➡️ ${by} hat das Ticket an **${category.emoji} ${category.label}** weitergeleitet.`));
  await announceTicket(guild, cfg, ticket, category);
  return { success: true };
}

async function disableClaimMessage(guild, claimChannelId, ticketChannelId, claimer = null) {
  const claimChannel = guild.channels.cache.get(claimChannelId);
  if (!claimChannel) return;
  try {
    const messages = await claimChannel.messages.fetch({ limit: 50 });
    const claimMessage = messages.find((m) => m.components.some((row) => row.components?.some((b) => b.customId === `ticket-claim-${ticketChannelId}` && !b.disabled)));
    await claimMessage?.edit({ components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket-claim-${ticketChannelId}`)
        .setLabel(claimer ? `Übernommen von ${claimer.username}` : 'Erledigt')
        .setEmoji(claimer ? '✅' : '🔒')
        .setStyle(claimer ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(true))] });
  } catch (err) {
    logCatch('ticketManager.claimMessage')(err);
  }
}

// ── Mitglieder ───────────────────────────────────────────────────────────────

async function addUserToTicket(channel, user) {
  const added = await Ticket.updateOne({ channelId: channel.id, status: 'open', userId: { $ne: user.id }, addedUsers: { $ne: user.id } }, { $push: { addedUsers: user.id } });
  if (!added.modifiedCount) return { error: await findOpen(channel.id) ? 'already_added' : 'not_found' };
  await channel.permissionOverwrites.edit(user, asOptions(USER_ALLOW));
  return { success: true };
}

async function removeUserFromTicket(channel, user) {
  const removed = await Ticket.updateOne({ channelId: channel.id, status: 'open', addedUsers: user.id }, { $pull: { addedUsers: user.id } });
  if (!removed.modifiedCount) return { error: 'not_added' };
  await channel.permissionOverwrites.delete(user.id);
  return { success: true };
}

// ── Schließen ────────────────────────────────────────────────────────────────

async function fetchHistory(channel) {
  const all = [];
  // shortcut: höchstens 1000 Nachrichten je Ticket, bei längeren Tickets fehlen die ältesten im Protokoll
  while (all.length < MAX_MESSAGES) {
    const batch = await channel.messages.fetch({ limit: 100, before: all.at(-1)?.id });
    all.push(...batch.values());
    if (batch.size < 100) break;
  }
  return all.reverse();
}

const describe = (message) => message.content
  || message.embeds.map((e) => [e.title, e.description, ...e.fields.map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join('\n')).join('\n\n');

/**
 * Kopiert Bilder und Dateien in den Log-Channel, denn mit dem Ticket-Channel verschwinden die Originale.
 * Gibt die neuen Adressen zurück: alte Adresse → neue.
 */
async function rescueFiles(messages, logChannel, padded) {
  const files = messages.flatMap((m) => [...m.attachments.values()]).filter((a) => a.size <= MAX_FILE_BYTES).slice(0, MAX_FILES);
  const moved = new Map();
  for (let i = 0; i < files.length; i += 10) {
    const part = files.slice(i, i + 10);
    const sent = await logChannel.send({
      content: `📎 Dateien aus Ticket #${padded}`,
      files: part.map((a) => ({ attachment: a.url, name: a.name })),
    }).catch(logCatch('ticketManager.files'));
    [...(sent?.attachments.values() ?? [])].forEach((a, j) => moved.set(part[j].url, a.url));
  }
  return moved;
}

const asText = (messages) => messages
  .map((m) => `[${m.at.toISOString().replace('T', ' ').slice(0, 19)}] ${m.name}: ${[m.text, ...m.files.map((f) => `[${f.name}]`)].filter(Boolean).join(' ')}`)
  .join('\n');

async function closeTicket(guild, channel, closedBy, answers = []) {
  // In einem Schritt, damit zwei Klicks nicht zwei Protokolle erzeugen
  const ticket = await Ticket.findOneAndUpdate(
    { channelId: channel.id, status: 'open' },
    { $set: { status: 'closing', closedAt: new Date(), closedBy, closeAnswers: answers } },
    { returnDocument: 'after' }
  );
  if (!ticket) return { error: 'not_found' };
  openChannels.delete(channel.id);
  const cfg = await TicketConfig.findOne({ guildId: guild.id });
  const padded = pad(ticket.ticketNumber);
  const logChannel = guild.channels.cache.get(cfg?.logChannelId);

  const history = await fetchHistory(channel).catch(logCatch('ticketManager.history')) ?? [];
  const moved = logChannel && cfg.keepFiles ? await rescueFiles(history, logChannel, padded) : new Map();
  const messages = history.map((m) => ({
    authorId: m.author.id, name: m.author.tag, bot: m.author.bot, at: m.createdAt, text: describe(m).slice(0, 4000),
    files: [...m.attachments.values()].map((a) => ({ name: a.name, url: moved.get(a.url) ?? a.url, image: Boolean(a.contentType?.startsWith('image/')) })),
  }));
  await TicketTranscript.updateOne({ ticketId: String(ticket._id) }, { $set: { guildId: guild.id, messages } }, { upsert: true }).catch(logCatch('ticketManager.transcript'));
  await Ticket.updateOne({ _id: ticket._id }, { $set: { status: 'closed' } });

  if (logChannel) {
    const embed = closedLogEmbed(ticket);
    const edited = ticket.logMessageId && await logChannel.messages.edit(ticket.logMessageId, { embeds: [embed] }).catch(logCatch('ticketManager.log'));
    await logChannel.send({
      ...(edited ? { reply: { messageReference: ticket.logMessageId, failIfNotExists: false } } : { embeds: [embed] }),
      files: [new AttachmentBuilder(Buffer.from(asText(messages), 'utf-8'), { name: `transcript-${padded}.txt` })],
    }).catch(logCatch('ticketManager.log'));
  }
  await disableClaimMessage(guild, cfg?.claimChannelId, channel.id);
  if (cfg?.rating.enabled) await askForRating(guild, ticket);

  await channel.send(note(COLORS.success, '✅ Ticket wird in 5 Sekunden gelöscht. Das Protokoll ist gespeichert.')).catch(logCatch('ticketManager.send'));
  setTimeout(() => channel.delete('Ticket geschlossen').catch(logCatch('ticketManager.delete')), DELETE_DELAY_MS);
  return { success: true };
}

function openLogEmbed(ticket, category) {
  return new EmbedBuilder()
    .setTitle(`🎫 Ticket #${pad(ticket.ticketNumber)} – ${category.emoji} ${category.label}`)
    .setDescription('📂 Ticket ist geöffnet.')
    .addFields(
      { name: 'Erstellt von', value: `<@${ticket.userId}>`, inline: true },
      { name: 'Kategorie', value: `${category.emoji} ${category.label}`, inline: true },
      { name: 'Status', value: '🟢 Offen', inline: true },
    )
    .setColor(COLORS.primary)
    .setTimestamp()
    .setFooter({ text: `Ticket #${pad(ticket.ticketNumber)}` });
}

function closedLogEmbed(ticket) {
  const helpers = [...new Set([ticket.claimedBy, ...ticket.addedUsers])].filter((id) => id && id !== ticket.userId);
  return new EmbedBuilder()
    .setTitle(`🔒 Ticket #${pad(ticket.ticketNumber)} – ${ticket.categoryLabel}`)
    .setDescription('📁 Ticket wurde geschlossen.')
    .addFields(
      { name: 'Ersteller', value: `<@${ticket.userId}>`, inline: true },
      { name: 'Geschlossen von', value: `<@${ticket.closedBy}>`, inline: true },
      { name: 'Helfer / Team', value: helpers.map((id) => `<@${id}>`).join(', ').slice(0, 1024) || '*Niemand hat das Ticket übernommen*' },
      { name: 'Erstellt', value: stamp(ticket.createdAt), inline: true },
      { name: 'Geschlossen', value: stamp(ticket.closedAt), inline: true },
      ...answerFields(ticket.closeAnswers),
    )
    .setColor(COLORS.danger)
    .setTimestamp()
    .setFooter({ text: `Ticket #${pad(ticket.ticketNumber)}` });
}

// ── Bewertung ────────────────────────────────────────────────────────────────

async function askForRating(guild, ticket) {
  const user = await guild.client.users.fetch(ticket.userId).catch(logCatch('ticketManager.fetchUser'));
  const stars = new ActionRowBuilder().addComponents([1, 2, 3, 4, 5].map((n) =>
    new ButtonBuilder().setCustomId(`ticket-rate-${ticket._id}-${n}`).setLabel(String(n)).setEmoji('⭐').setStyle(ButtonStyle.Secondary)));
  await user?.send({
    embeds: [new EmbedBuilder().setColor(COLORS.primary).setTitle('⭐ Wie war die Hilfe?').setDescription(`Dein Ticket #${pad(ticket.ticketNumber)} auf **${guild.name}** ist geschlossen. Wie zufrieden bist du?`)],
    components: [stars],
  }).catch(logCatch('ticketManager.ratingDm'));
}

async function saveRating(guild, ticket, stars, comment) {
  const saved = await Ticket.updateOne({ _id: ticket._id, 'rating.stars': null }, { $set: { rating: { stars, comment, at: new Date() } } });
  if (!saved.modifiedCount) return false;
  const cfg = await TicketConfig.findOne({ guildId: guild.id });
  await guild.channels.cache.get(cfg?.rating.channelId)?.send({
    embeds: [new EmbedBuilder()
      .setColor(COLORS.warning)
      .setTitle(`${'⭐'.repeat(stars)} ${ticket.categoryLabel}`)
      .setDescription(comment || 'Ohne Kommentar')
      .addFields({ name: 'Bearbeitet von', value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : '–', inline: true })
      .setTimestamp()],
    allowedMentions: { parse: [] },
  }).catch(logCatch('ticketManager.ratingPost'));
  return true;
}

// ── Erinnern und automatisch schließen ───────────────────────────────────────

const openChannels = new Set(); // offene Ticket-Channels, damit nicht jede Nachricht eine Abfrage kostet

/** Merkt sich, wer im Ticket zuletzt geschrieben hat. */
async function trackMessage(message) {
  if (!openChannels.has(message.channelId)) return;
  const ticket = await findOpen(message.channelId);
  if (!ticket) return;
  const now = new Date();
  const byUser = message.author.id === ticket.userId || ticket.addedUsers.includes(message.author.id);
  await Ticket.updateOne({ _id: ticket._id }, { $set: byUser
    ? { lastUserMessageAt: now, remindedAt: null }
    : { lastStaffMessageAt: now, alertedAt: null, ...(!ticket.firstResponseAt && { firstResponseAt: now }) } });
}

/** Was ist bei diesem Ticket fällig? "alert" = Team, "remind" = Ersteller, "close" = schließen, null = nichts. */
function nextTicketStep(ticket, auto, now = Date.now()) {
  if (ticket.autoDisabled) return null;
  const user = (ticket.lastUserMessageAt ?? ticket.createdAt).getTime();
  const staff = ticket.lastStaffMessageAt?.getTime() ?? 0;
  if (staff < user) return auto.alertMinutes > 0 && !ticket.alertedAt && now - user >= auto.alertMinutes * UNITS.m ? 'alert' : null;
  if (auto.closeHours > 0 && now - staff >= auto.closeHours * UNITS.h) return 'close';
  return auto.remindHours > 0 && !ticket.remindedAt && now - staff >= auto.remindHours * UNITS.h ? 'remind' : null;
}

/** Ruft das Team zu einem Ticket. */
async function alertTeam(guild, cfg, ticket) {
  const roles = cfg.auto.alertRoleId ? [cfg.auto.alertRoleId] : categoryOf(cfg, ticket.category)?.notifyRoleIds ?? [];
  const target = guild.channels.cache.get(cfg.claimChannelId) ?? guild.channels.cache.get(ticket.channelId);
  await target?.send({ content: mentions(roles) || undefined, ...note(COLORS.danger, `⏰ Ticket <#${ticket.channelId}> wartet auf eine Antwort.`) });
}

async function runTicketJobs(client) {
  const configs = await TicketConfig.find({ $or: ['alertMinutes', 'remindHours', 'closeHours'].map((k) => ({ [`auto.${k}`]: { $gt: 0 } })) });
  for (const cfg of configs) {
    const guild = client.guilds.cache.get(cfg.guildId);
    if (!guild) continue;
    for (const ticket of await Ticket.find({ guildId: guild.id, status: 'open' })) {
      const step = nextTicketStep(ticket, cfg.auto);
      const channel = step && guild.channels.cache.get(ticket.channelId);
      if (!channel) continue;
      await runInGuild(guild.id, async () => {
        if (step === 'close') return closeTicket(guild, channel, client.user.id, [{ label: 'Grund', value: 'Keine Antwort' }]);
        await Ticket.updateOne({ _id: ticket._id }, { $set: { [step === 'alert' ? 'alertedAt' : 'remindedAt']: new Date() } });
        if (step === 'alert') return alertTeam(guild, cfg, ticket);
        return channel.send({ content: `<@${ticket.userId}>`, ...note(COLORS.warning, '👋 Brauchst du noch Hilfe? Bitte antworte, sonst wird das Ticket bald geschlossen.') });
      }).catch(logCatch('ticketManager.jobs'));
    }
  }
}

async function initTickets(client) {
  (await Ticket.distinct('channelId', { status: 'open' })).forEach((id) => openChannels.add(id));
  every(JOB_MS, 'tickets.jobs', () => runTicketJobs(client));
}

/** Ein von Hand gelöschter Ticket-Channel zählt als geschlossen, sonst bliebe das Ticket für immer offen. */
async function handleChannelDelete(channel) {
  if (!openChannels.delete(channel.id)) return;
  await Ticket.updateOne({ channelId: channel.id, status: 'open' }, { $set: { status: 'closed', closedAt: new Date() } });
}

module.exports = {
  isTeam, categoryOf, findOpen, findObstacle, createTicket, claimTicket, unclaimTicket, forwardTicket, addUserToTicket, removeUserFromTicket,
  closeTicket, saveRating, alertTeam, trackMessage, handleChannelDelete, initTickets, nextTicketStep, pickAssignee, pad, note, stamp,
};
