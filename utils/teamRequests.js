'use strict';

/**
 * teamRequests.js
 * Anliegen, über die das Team entscheidet: Einsprüche gegen Strafen, Kummerkasten, Abwesenheiten und Registrierungen im Club.
 * Entschieden wird im Team-Channel oder im Dashboard (syncPending), ausgeführt immer hier.
 */

const { createHash, randomBytes } = require('node:crypto');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits,
  LabelBuilder, FileUploadBuilder, StringSelectMenuBuilder,
} = require('discord.js');
const TeamRequest = require('../models/TeamRequest');
const ModerationEvent = require('../models/ModerationEvent');
const { getCommunity } = require('./communityConfig');
const { ACTIONS, APPEALABLE, caseLabel, undo, ignoreCode, isOwnCase, OWN_CASE } = require('./moderation');
const { COLORS } = require('./uiTheme');
const { runInGuild, enterGuild, getTimeZone } = require('./guildContext');
const { zonedToDate } = require('./zonedTime');
const { UNITS } = require('./duration');
const { buildForm, readForm } = require('./forms');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');

const SYNC_MS = 20_000;
const COOLDOWN_MS = 60_000;

const KINDS = {
  appeal: { section: 'appeals', title: '⚖️ Einspruch', permission: PermissionFlagsBits.ModerateMembers },
  feedback: { section: 'feedback', title: '📮 Kummerkasten', permission: PermissionFlagsBits.ManageGuild },
  absence: { section: 'absences', title: '🏖️ Abwesenheit', permission: PermissionFlagsBits.ManageGuild },
  club: { section: 'club', title: '📝 Registrierung', permission: PermissionFlagsBits.ManageNicknames },
};
const STATUS = {
  open: { label: '🟡 Offen', color: COLORS.warning },
  accepted: { label: '🟢 Angenommen', color: COLORS.success },
  rejected: { label: '🔴 Abgelehnt', color: COLORS.danger },
};
const DECISIONS = { accept: 'accepted', reject: 'rejected' };

const day = (date) => `<t:${Math.floor(date.getTime() / 1000)}:D>`;
const hashCode = (code) => createHash('sha256').update(code.trim().toUpperCase()).digest('hex');

// ── Nachricht im Team-Channel ────────────────────────────────────────────────

function buildRequestMessage(request, event = null) {
  const { title } = KINDS[request.kind];
  const embed = new EmbedBuilder().setColor(STATUS[request.status].color).setTitle(title).setTimestamp(request.createdAt).addFields(
    { name: 'Von', value: request.userId ? `<@${request.userId}>` : 'Anonym', inline: true },
    { name: 'Status', value: STATUS[request.status].label, inline: true },
  );
  if (request.category) embed.addFields({ name: 'Kategorie', value: request.category.slice(0, 100), inline: true });
  if (request.nickname) embed.addFields({ name: 'Neuer Name', value: request.nickname, inline: true });
  if (request.from) embed.addFields({ name: 'Zeitraum', value: `${day(request.from)} – ${day(request.to)}`, inline: true });
  if (event) embed.addFields({ name: 'Strafe', value: `${ACTIONS[event.type].title} (${caseLabel(event)})\n${event.reason.slice(0, 500) || '–'}` });
  embed.setDescription(request.text.slice(0, 4000));
  if (request.handledBy) embed.addFields({ name: 'Bearbeitet von', value: `<@${request.handledBy}>`, inline: true });
  if (request.answer) embed.addFields({ name: 'Antwort', value: request.answer.slice(0, 1024) });

  const button = (action, label, style) => new ButtonBuilder().setCustomId(`request_${action}_${request._id}`).setLabel(label).setStyle(style);
  const row = new ActionRowBuilder().addComponents(
    request.kind === 'feedback' ? button('accept', 'Beantworten', ButtonStyle.Success) : button('accept', 'Annehmen', ButtonStyle.Success),
    button('reject', 'Ablehnen', ButtonStyle.Danger),
  );
  return { embeds: [embed], components: request.status === 'open' ? [row] : [] };
}

const eventOf = (request) => (request.eventId ? ModerationEvent.findOne({ _id: request.eventId, guildId: request.guildId }) : null);

async function submitRequest(guild, data, files = []) {
  const config = (await getCommunity(guild.id))[KINDS[data.kind].section];
  const request = await TeamRequest.create({ guildId: guild.id, ...data });
  const channel = guild.channels.cache.get(config.channelId);
  const sent = await channel?.send({ ...buildRequestMessage(request, await eventOf(request)), files }).catch(logCatch('requests.send'));
  if (sent) await TeamRequest.updateOne({ _id: request._id }, { $set: { channelId: sent.channelId, messageId: sent.id } });
  return request;
}

// ── Entscheiden ──────────────────────────────────────────────────────────────

/** Führt eine Entscheidung aus: Strafe aufheben, antworten, Nachricht im Team-Channel nachziehen. */
async function carryOut(client, request) {
  const guild = client.guilds.cache.get(request.guildId);
  if (!guild) return;
  const event = await eventOf(request);
  if (request.kind === 'appeal' && request.status === 'accepted' && event) {
    await undo(guild, event, { actorId: request.handledBy, reason: `Einspruch angenommen (${caseLabel(event)})` });
  }
  if (request.kind === 'club' && request.status === 'accepted') await registerMember(guild, request);
  if (request.userId) {
    const user = await client.users.fetch(request.userId).catch(logCatch('requests.fetchUser'));
    const embed = new EmbedBuilder()
      .setColor(STATUS[request.status].color)
      .setTitle(KINDS[request.kind].title)
      .addFields({ name: 'Status', value: STATUS[request.status].label, inline: true }, { name: 'Server', value: guild.name, inline: true })
      .setTimestamp();
    if (request.answer) embed.addFields({ name: 'Antwort', value: request.answer.slice(0, 1024) });
    await user?.send({ embeds: [embed] }).catch(logCatch('requests.dm'));
  }
  const channel = request.messageId && guild.channels.cache.get(request.channelId);
  if (channel) await channel.messages.edit(request.messageId, buildRequestMessage(request, event)).catch(logCatch('requests.edit'));
}

/** Registrierung angenommen: Name setzen und Rolle geben. */
async function registerMember(guild, request) {
  const member = await guild.members.fetch(request.userId).catch(ignoreCode(10007));
  const { roleId } = (await getCommunity(guild.id)).club;
  if (request.nickname) await member?.setNickname(request.nickname, 'Registrierung').catch(logCatch('requests.nickname'));
  if (roleId) await member?.roles.add(roleId, 'Registrierung').catch(logCatch('requests.clubRole'));
}

async function syncRequests(client) {
  for (const request of await TeamRequest.find({ syncPending: true }).limit(50)) {
    await TeamRequest.updateOne({ _id: request._id }, { $set: { syncPending: false } });
    await runInGuild(request.guildId, () => carryOut(client, request)).catch(logCatch('requests.sync'));
  }
}

/** Vergibt die Abwesenheits-Rolle zum Beginn und nimmt sie am Ende zurück. */
async function syncAbsences(client) {
  const now = new Date();
  const due = await TeamRequest.find({
    kind: 'absence', status: 'accepted',
    $or: [{ active: false, from: { $lte: now }, to: { $gt: now } }, { active: true, to: { $lte: now } }],
  }).limit(100);
  for (const request of due) {
    const guild = client.guilds.cache.get(request.guildId);
    if (!guild) continue;
    try {
      const { absentRoleId } = (await getCommunity(guild.id)).absences;
      const member = absentRoleId && await guild.members.fetch(request.userId).catch(ignoreCode(10007));
      if (member) await member.roles[request.active ? 'remove' : 'add'](absentRoleId, 'Abwesenheit');
    } catch (err) {
      logCatch('requests.absenceRole')(err);
    }
    // Auch bei einem Fehler abhaken: Sonst versucht der Bot es alle zehn Minuten vergeblich
    await TeamRequest.updateOne({ _id: request._id }, { $set: { active: !request.active } });
  }
}

function initTeamRequests(client) {
  every(SYNC_MS, 'requests.sync', () => syncRequests(client));
  every(10 * UNITS.m, 'requests.absences', () => syncAbsences(client));
}

// ── Eingaben ─────────────────────────────────────────────────────────────────

const paragraph = (id, label, max = 1500) => new LabelBuilder().setLabel(label).setTextInputComponent(
  new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Paragraph).setMaxLength(max).setRequired(true));

const mayUse = (config, member) => !config.roleIds.length || config.roleIds.some((id) => member.roles.cache.has(id));

async function openFeedbackModal(interaction, anonymous) {
  const { feedback } = await getCommunity(interaction.guildId);
  if (!feedback.enabled || !feedback.channelId) return interaction.reply({ content: '❌ Der Kummerkasten ist auf diesem Server ausgeschaltet.', ephemeral: true });
  if (!mayUse(feedback, interaction.member) || feedback.blockedUserIds.includes(interaction.user.id)) {
    return interaction.reply({ content: '❌ Du darfst den Kummerkasten nicht benutzen.', ephemeral: true });
  }
  const modal = new ModalBuilder().setCustomId(`request_feedbackmodal_${anonymous ? 'anon' : 'name'}`).setTitle('Kummerkasten');
  if (feedback.categories.length) {
    modal.addLabelComponents(new LabelBuilder().setLabel('Worum geht es?').setStringSelectMenuComponent(
      new StringSelectMenuBuilder().setCustomId('category').addOptions(feedback.categories.slice(0, 25).map((c) => ({ label: c.slice(0, 100), value: c.slice(0, 100) })))));
  }
  modal.addLabelComponents(
    paragraph('text', 'Deine Nachricht', 3000),
    new LabelBuilder().setLabel('Bilder (freiwillig)').setFileUploadComponent(new FileUploadBuilder().setCustomId('files').setMinValues(0).setMaxValues(5).setRequired(false)),
  );
  return interaction.showModal(modal);
}

const lastFeedback = new Map(); // nur im Speicher, damit anonyme Nachrichten nirgends einer Person zugeordnet sind

async function submitFeedback(interaction, anonymous) {
  await interaction.deferReply({ ephemeral: true });
  if (Date.now() - (lastFeedback.get(interaction.user.id) ?? 0) < COOLDOWN_MS) return interaction.editReply({ content: '⏳ Bitte warte eine Minute bis zur nächsten Nachricht.' });
  lastFeedback.set(interaction.user.id, Date.now());
  const has = (id) => interaction.fields.fields.has(id);
  const code = anonymous ? randomBytes(5).toString('hex').toUpperCase() : null;
  const files = [...(interaction.fields.getUploadedFiles('files')?.values() ?? [])];
  await submitRequest(interaction.guild, {
    kind: 'feedback',
    userId: anonymous ? null : interaction.user.id,
    codeHash: code && hashCode(code),
    text: interaction.fields.getTextInputValue('text'),
    category: has('category') ? interaction.fields.getStringSelectValues('category')[0] ?? '' : '',
  }, files.map((f) => ({ attachment: f.url, name: f.name })));
  return interaction.editReply({
    content: code
      ? `✅ Deine Nachricht ist anonym angekommen. Mit diesem Code liest du später die Antwort: \`${code}\`\nIch zeige ihn dir nur einmal.`
      : '✅ Deine Nachricht ist beim Team angekommen.',
  });
}

async function readFeedbackAnswer(interaction, code) {
  const request = await TeamRequest.findOne({ guildId: interaction.guildId, codeHash: hashCode(code) });
  if (!request) return interaction.reply({ content: '❌ Zu diesem Code gibt es keine Nachricht.', ephemeral: true });
  const message = buildRequestMessage(request);
  return interaction.reply({ embeds: message.embeds, ephemeral: true });
}

/** "24.12.", "24.12.2026" → Tagesbeginn in der Zeitzone des Servers, sonst null. Ohne Jahr der nächste solche Tag. */
function parseDay(input, timeZone, now = new Date()) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})?$/.exec(input.trim());
  if (!match) return null;
  const [d, m] = [Number(match[1]), Number(match[2])];
  if (match[3]) return zonedToDate(Number(match[3]), m, d, 0, 0, timeZone);
  const thisYear = zonedToDate(now.getFullYear(), m, d, 0, 0, timeZone);
  return thisYear && thisYear.getTime() < now.getTime() - UNITS.d ? zonedToDate(now.getFullYear() + 1, m, d, 0, 0, timeZone) : thisYear;
}

async function requestAbsence(interaction, { from, to, reason }) {
  await interaction.deferReply({ ephemeral: true });
  const { absences } = await getCommunity(interaction.guildId);
  if (!absences.enabled || !absences.channelId) return interaction.editReply({ content: '❌ Abwesenheiten sind auf diesem Server ausgeschaltet.' });
  if (!mayUse(absences, interaction.member)) return interaction.editReply({ content: '❌ Abmelden dürfen sich nur Teammitglieder.' });
  const timeZone = await getTimeZone(interaction.guildId);
  const [start, lastDay] = [parseDay(from, timeZone), parseDay(to, timeZone)];
  if (!start || !lastDay || lastDay < start) return interaction.editReply({ content: '❌ Bitte gib den Zeitraum so an: `24.12.` bis `02.01.2027`.' });
  const end = new Date(lastDay.getTime() + UNITS.d - 1000); // der letzte Tag zählt mit
  if (end < new Date()) return interaction.editReply({ content: '❌ Der Zeitraum liegt in der Vergangenheit.' });
  if (absences.maxDays > 0 && end - start > absences.maxDays * UNITS.d) return interaction.editReply({ content: `❌ Eine Abwesenheit darf höchstens **${absences.maxDays}** Tage dauern.` });
  await submitRequest(interaction.guild, { kind: 'absence', userId: interaction.user.id, text: reason, from: start, to: end });
  return interaction.editReply({ content: '✅ Deine Abwesenheit ist eingetragen. Das Team entscheidet darüber und du bekommst eine DM.' });
}

/** "{1} | {2}" → Antworten eingesetzt, auf die 32 Zeichen von Discord gekürzt. */
const buildNickname = (template, answers) => template.replace(/\{(\d)\}/g, (_, n) => answers[n - 1]?.value.trim() ?? '').replace(/\s+/g, ' ').trim().slice(0, 32);

async function openClubModal(interaction) {
  const { club } = await getCommunity(interaction.guildId);
  if (!club.enabled || !club.questions.length) return interaction.reply({ content: '❌ Die Registrierung ist auf diesem Server ausgeschaltet.', ephemeral: true });
  return interaction.showModal(buildForm('request_clubmodal', club.title || 'Registrierung', club.questions));
}

async function submitClub(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const { club } = await getCommunity(interaction.guildId);
  const userId = interaction.user.id;
  if (await TeamRequest.exists({ guildId: interaction.guildId, kind: 'club', userId, status: 'open' })) return interaction.editReply({ content: '⏳ Deine Registrierung wird noch geprüft.' });
  const { answers } = readForm(interaction.fields, club.questions);
  const request = await submitRequest(interaction.guild, {
    kind: 'club', userId, nickname: buildNickname(club.nickname, answers), text: answers.map((a) => `${a.label}: ${a.value || '–'}`).join('\n'),
    ...(club.autoAccept && { status: 'accepted', closedAt: new Date() }),
  });
  if (!club.autoAccept) return interaction.editReply({ content: '✅ Deine Registrierung ist beim Team angekommen. Du bekommst die Entscheidung per DM.' });
  await registerMember(interaction.guild, request);
  return interaction.editReply({ content: '✅ Du bist registriert.' });
}

function buildClubPanel(club) {
  const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle(club.title || 'Registrierung').setDescription(club.text || 'Klicke auf den Knopf und beantworte ein paar kurze Fragen.');
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('request_club').setLabel('Registrieren').setStyle(ButtonStyle.Success))] };
}

async function openAppealModal(interaction, eventId) {
  const event = await ModerationEvent.findById(eventId).lean();
  if (!event || event.targetId !== interaction.user.id || !APPEALABLE.includes(event.type)) return interaction.reply({ content: '❌ Diese Strafe gibt es nicht mehr.', ephemeral: true });
  enterGuild(event.guildId);
  if (await TeamRequest.exists({ eventId })) return interaction.reply({ content: '❌ Gegen diese Strafe hast du schon Einspruch eingelegt.', ephemeral: true });
  return interaction.showModal(new ModalBuilder().setCustomId(`request_appealmodal_${eventId}`).setTitle('Einspruch einlegen')
    .addLabelComponents(paragraph('text', 'Warum soll die Strafe aufgehoben werden?')));
}

async function submitAppeal(interaction, eventId) {
  await interaction.deferReply({ ephemeral: true });
  const event = await ModerationEvent.findById(eventId).lean();
  const guild = event && interaction.client.guilds.cache.get(event.guildId);
  if (!guild || event.targetId !== interaction.user.id) return interaction.editReply({ content: '❌ Diese Strafe gibt es nicht mehr.' });
  enterGuild(guild.id);
  const { appeals } = await getCommunity(guild.id);
  if (!appeals.enabled || !appeals.channelId) return interaction.editReply({ content: '❌ Einsprüche sind auf diesem Server ausgeschaltet.' });
  try {
    await submitRequest(guild, { kind: 'appeal', userId: interaction.user.id, eventId, text: interaction.fields.getTextInputValue('text') });
  } catch (err) {
    if (err.code !== 11000) throw err; // schon vorhanden: zweimal abgeschickt
    return interaction.editReply({ content: '❌ Gegen diese Strafe hast du schon Einspruch eingelegt.' });
  }
  return interaction.editReply({ content: '✅ Dein Einspruch ist beim Team angekommen. Du bekommst die Entscheidung per DM.' });
}

async function handleRequestInteraction(interaction) {
  const [, action, id] = interaction.customId.split('_');
  if (action === 'appeal') return openAppealModal(interaction, id);
  if (action === 'appealmodal') return submitAppeal(interaction, id);
  if (action === 'club') return openClubModal(interaction);
  if (action === 'clubmodal') return submitClub(interaction);
  if (action === 'feedbackmodal') return submitFeedback(interaction, id === 'anon');

  const [decision, isModal] = [action.replace('modal', ''), action.endsWith('modal')];
  const request = await TeamRequest.findOne({ _id: id, guildId: interaction.guildId });
  if (!request || request.status !== 'open') return interaction.reply({ content: '⚠️ Darüber wurde schon entschieden.', ephemeral: true });
  if (!interaction.memberPermissions?.has(KINDS[request.kind].permission)) return interaction.reply({ content: '❌ Dafür fehlt dir die Berechtigung.', ephemeral: true });
  if (isOwnCase(interaction, request.userId)) return interaction.reply({ content: OWN_CASE, ephemeral: true });
  if (!isModal) {
    return interaction.showModal(new ModalBuilder().setCustomId(`request_${decision}modal_${id}`).setTitle(KINDS[request.kind].title.slice(0, 45)).addLabelComponents(
      new LabelBuilder().setLabel('Antwort (freiwillig)').setTextInputComponent(
        new TextInputBuilder().setCustomId('answer').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false))));
  }
  await interaction.deferUpdate();
  const decided = await TeamRequest.findOneAndUpdate(
    { _id: id, status: 'open' },
    { $set: { status: DECISIONS[decision], handledBy: interaction.user.id, answer: interaction.fields.getTextInputValue('answer'), closedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (decided) await carryOut(interaction.client, decided);
}

module.exports = {
  buildClubPanel, buildNickname, buildRequestMessage, handleRequestInteraction, initTeamRequests, openFeedbackModal, readFeedbackAnswer, requestAbsence, parseDay, hashCode,
};
