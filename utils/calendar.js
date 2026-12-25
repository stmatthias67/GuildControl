'use strict';

/**
 * calendar.js
 * Termine werden im Dashboard angelegt. Der Bot kündigt sie an, sammelt Zusagen und erinnert kurz vorher.
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const CalendarEvent = require('../models/CalendarEvent');
const { getCommunity } = require('./communityConfig');
const { COLORS } = require('./uiTheme');
const { UNITS } = require('./duration');
const { runInGuild } = require('./guildContext');
const { every } = require('./scheduler');
const { logCatch } = require('./errorLogger');
const { ignoreCode } = require('./moderation');

const MAX_NOTICE_HOURS = 336; // wie im Dashboard
const stamp = (date, style) => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
const mentionsOf = (event) => [...event.roleIds.map((id) => `<@&${id}>`), ...event.userIds.map((id) => `<@${id}>`)].join(' ').slice(0, 2000);
const allowed = (event) => ({ roles: event.roleIds.slice(0, 100), users: event.userIds.slice(0, 100) });

function buildEventMessage(event, calendar) {
  const going = event.responses.filter((r) => r.going).length;
  const embed = new EmbedBuilder()
    .setColor(event.cancelled ? COLORS.neutral : calendar?.color ?? COLORS.primary)
    .setTitle(`${event.cancelled ? '🚫' : '📅'} ${event.title}`.slice(0, 256))
    .addFields({ name: 'Wann', value: `${stamp(event.startsAt, 'F')} – ${stamp(event.endsAt, 't')}\n${stamp(event.startsAt, 'R')}` });
  if (event.description) embed.setDescription(event.description.slice(0, 4000));
  if (event.place) embed.addFields({ name: 'Wo', value: event.place.slice(0, 200), inline: true });
  if (calendar) embed.addFields({ name: 'Kalender', value: calendar.name, inline: true });
  if (event.required) embed.addFields({ name: 'Teilnahme', value: 'Pflicht', inline: true });
  if (event.cancelled) return { embeds: [embed.addFields({ name: 'Status', value: 'Abgesagt' })], components: [] };
  embed.addFields({ name: 'Zusagen', value: String(going), inline: true }, { name: 'Absagen', value: String(event.responses.length - going), inline: true });
  const button = (action, label, style) => new ButtonBuilder().setCustomId(`event_${action}_${event._id}`).setLabel(label).setStyle(style);
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(button('yes', 'Ich bin dabei', ButtonStyle.Success), button('no', 'Ich kann nicht', ButtonStyle.Danger))],
  };
}

/** Channel und Kalender eines Termins, null wenn der Bot nichts schreiben soll. */
async function targetOf(client, event) {
  const guild = client.guilds.cache.get(event.guildId);
  if (!guild) return null;
  const { calendar: config } = await getCommunity(guild.id);
  if (!config.enabled) return null;
  const calendar = config.calendars.find((c) => c.id === event.calendarId);
  const channel = guild.channels.cache.get(calendar?.channelId ?? config.channelId);
  return channel ? { channel, calendar, config } : null;
}

/** Was ist für den Termin jetzt zu tun? Der Hinweis entfällt, wenn der Start schon vorbei ist. */
function dueStep(event, { noticeHours, remindMinutes }, now = Date.now()) {
  const left = event.startsAt.getTime() - now;
  if (event.cancelled || left <= 0) return null;
  if (!event.remindedAt && left <= remindMinutes * UNITS.m) return 'remind';
  return !event.announcedAt && left <= noticeHours * UNITS.h ? 'announce' : null;
}

async function announce(event, { channel, calendar }) {
  const sent = await channel.send({ content: mentionsOf(event), ...buildEventMessage(event, calendar), allowedMentions: allowed(event) });
  await CalendarEvent.updateOne({ _id: event._id }, { $set: { announcedAt: new Date(), channelId: channel.id, messageId: sent.id } });
}

async function runStep(client, event) {
  const target = await targetOf(client, event);
  const step = target && dueStep(event, target.config);
  if (!step) return;
  // Erst abhaken: Scheitert das Senden, kommt keine Flut von Wiederholungen
  await CalendarEvent.updateOne({ _id: event._id }, { $set: { [step === 'remind' ? 'remindedAt' : 'announcedAt']: new Date() } });
  if (step === 'announce' || !event.announcedAt) return announce(event, target);
  await target.channel.send({
    content: `⏰ **${event.title}** beginnt ${stamp(event.startsAt, 'R')}. ${mentionsOf(event)}`.slice(0, 2000),
    allowedMentions: allowed(event),
  });
}

async function refreshMessage(client, event) {
  const channel = event.messageId && client.channels.cache.get(event.channelId);
  if (!channel) return;
  const calendar = (await getCommunity(event.guildId)).calendar.calendars.find((c) => c.id === event.calendarId);
  await channel.messages.edit(event.messageId, buildEventMessage(event, calendar)).catch(ignoreCode(10008));
}

async function checkCalendar(client) {
  const now = new Date();
  const horizon = new Date(now.getTime() + MAX_NOTICE_HOURS * UNITS.h);
  // shortcut: höchstens 200 Termine je Durchlauf, die nächsten zuerst
  for (const event of await CalendarEvent.find({ remindedAt: null, cancelled: false, startsAt: { $gt: now, $lte: horizon } }).sort({ startsAt: 1 }).limit(200)) {
    await runInGuild(event.guildId, () => runStep(client, event)).catch(logCatch('calendar.step'));
  }
  for (const event of await CalendarEvent.find({ syncPending: true }).limit(100)) {
    await CalendarEvent.updateOne({ _id: event._id }, { $set: { syncPending: false } });
    await runInGuild(event.guildId, () => refreshMessage(client, event)).catch(logCatch('calendar.refresh'));
  }
}

async function handleEventButton(interaction) {
  const [, answer, id] = interaction.customId.split('_');
  const event = await CalendarEvent.findOne({ _id: id, guildId: interaction.guildId });
  if (!event || event.cancelled || event.startsAt <= new Date()) return interaction.reply({ content: '❌ Für diesen Termin kannst du nicht mehr antworten.', ephemeral: true });
  const { user, member } = interaction;
  const open = !event.roleIds.length && !event.userIds.length;
  if (!open && !event.userIds.includes(user.id) && !event.roleIds.some((roleId) => member.roles.cache.has(roleId))) {
    return interaction.reply({ content: '❌ Du bist zu diesem Termin nicht eingeladen.', ephemeral: true });
  }
  await interaction.deferUpdate();
  await CalendarEvent.updateOne({ _id: id }, { $pull: { responses: { userId: user.id } } });
  const updated = await CalendarEvent.findOneAndUpdate({ _id: id }, { $push: { responses: { userId: user.id, going: answer === 'yes' } } }, { returnDocument: 'after' });
  const calendar = (await getCommunity(interaction.guildId)).calendar.calendars.find((c) => c.id === event.calendarId);
  return interaction.editReply(buildEventMessage(updated, calendar));
}

const initCalendar = (client) => every(UNITS.m, 'calendar', () => checkCalendar(client));

module.exports = { dueStep, handleEventButton, initCalendar };
