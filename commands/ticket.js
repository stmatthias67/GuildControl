'use strict';

const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const Ticket = require('../models/Ticket');
const TicketConfig = require('../models/TicketConfig');
const tickets = require('../utils/ticketManager');
const { claimText, obstacleText } = require('../interactions/ticketHandler');
const { COLORS } = require('../utils/uiTheme');

const user = (text) => (o) => o.setName('user').setDescription(text).setRequired(true);
const category = (o) => o.setName('kategorie').setDescription('Kategorie des Tickets').setRequired(true).setAutocomplete(true);
const sub = (name, description, ...options) => (s) => {
  s.setName(name).setDescription(description);
  for (const [kind, build] of options) s[`add${kind}Option`](build);
  return s;
};

const OK = (content) => ({ content });
const { success: GREEN, warning: YELLOW } = COLORS;

/** Alle Befehle fürs Team. Jeder bekommt { interaction, cfg, ticket, channel } und gibt die Antwort zurück. */
const ACTIONS = {
  async claim({ interaction, channel }) {
    return { content: claimText(await tickets.claimTicket(interaction.guild, channel, interaction.user), channel.id) };
  },
  async unclaim({ interaction, channel }) {
    const { error } = await tickets.unclaimTicket(interaction.guild, channel);
    return error ? { content: '❌ Dieses Ticket hat niemand übernommen.' } : OK('✅ Das Ticket ist wieder frei.');
  },
  async assign({ interaction, cfg, ticket, channel }) {
    const member = interaction.options.getMember('user');
    if (!member || !tickets.isTeam(member, tickets.categoryOf(cfg, ticket.category))) return { content: '❌ Diese Person gehört nicht zum Team dieser Kategorie.' };
    const result = await tickets.claimTicket(interaction.guild, channel, member.user, { force: true });
    return result.error ? { content: claimText(result, channel.id) } : OK(`✅ ${member} bearbeitet jetzt das Ticket.`);
  },
  async forward({ interaction, channel }) {
    const { error } = await tickets.forwardTicket(interaction.guild, channel, interaction.options.getString('kategorie'), interaction.user);
    return error ? { content: '❌ Bitte wähle eine andere Kategorie aus der Liste.' } : OK('✅ Ticket weitergeleitet.');
  },
  async closerequest({ interaction, ticket, channel }) {
    const button = (action, label, style) => new ButtonBuilder().setCustomId(`ticket-${action}-${channel.id}`).setLabel(label).setStyle(style);
    await channel.send({
      content: `<@${ticket.userId}>`,
      ...tickets.note(YELLOW, `${interaction.user} möchte das Ticket schließen. Ist alles geklärt?`),
      components: [new ActionRowBuilder().addComponents(button('close-confirm', 'Ja, schließen', ButtonStyle.Success), button('keep', 'Ich brauche noch Hilfe', ButtonStyle.Secondary))],
    });
    return OK('✅ Anfrage gesendet.');
  },
  async close({ interaction, channel }) {
    const reason = interaction.options.getString('grund');
    // Vor dem Schließen antworten: Danach ist der Channel weg
    await interaction.editReply({ content: '🔒 Das Ticket wird geschlossen.' });
    await tickets.closeTicket(interaction.guild, channel, interaction.user.id, reason ? [{ label: 'Grund', value: reason }] : []);
    return null;
  },
  async note({ interaction, ticket }) {
    if (ticket.notes.length >= 50) return { content: '❌ Ein Ticket hat höchstens 50 Notizen.' };
    await Ticket.updateOne({ _id: ticket._id }, { $push: { notes: { by: interaction.user.id, text: interaction.options.getString('text'), at: new Date() } } });
    return OK('✅ Notiz gespeichert. Nur das Team sieht sie.');
  },
  async notes({ ticket }) {
    const lines = ticket.notes.map((n) => `<@${n.by}> ${tickets.stamp(n.at)}\n${n.text}`);
    return { embeds: [new EmbedBuilder().setColor(COLORS.primary).setTitle('📝 Notizen').setDescription(lines.join('\n\n').slice(-4000) || 'Noch keine Einträge.')] };
  },
  async add({ interaction, channel }) {
    const target = interaction.options.getUser('user');
    const { error } = await tickets.addUserToTicket(channel, target);
    if (error) return { content: '❌ Dieser User ist bereits im Ticket.' };
    await channel.send(tickets.note(GREEN, `👥 ${target} wurde von ${interaction.user} zum Ticket hinzugefügt.`));
    return OK(`✅ ${target} wurde hinzugefügt.`);
  },
  async remove({ interaction, channel }) {
    const target = interaction.options.getUser('user');
    const { error } = await tickets.removeUserFromTicket(channel, target);
    return error ? { content: '❌ Dieser User wurde nicht zum Ticket hinzugefügt.' } : OK(`✅ ${target} wurde entfernt.`);
  },
  async rename({ interaction, channel }) {
    await channel.setName(interaction.options.getString('name'));
    return OK('✅ Ticket umbenannt.');
  },
  async alert({ interaction, cfg, ticket }) {
    await tickets.alertTeam(interaction.guild, cfg, ticket);
    return OK('✅ Das Team ist informiert.');
  },
  async automatik({ interaction, ticket }) {
    const on = interaction.options.getBoolean('an');
    await Ticket.updateOne({ _id: ticket._id }, { $set: { autoDisabled: !on } });
    return on ? OK('✅ Erinnern und Schließen laufen wieder automatisch.') : OK('✅ Dieses Ticket wird nicht mehr automatisch erinnert oder geschlossen.');
  },
};

async function openForUser(interaction, cfg) {
  const categoryId = interaction.options.getString('kategorie');
  if (!tickets.isTeam(interaction.member, tickets.categoryOf(cfg, categoryId))) return { content: '❌ Dafür fehlt dir die Berechtigung.' };
  const result = await tickets.createTicket(interaction.guild, interaction.options.getUser('user'), categoryId, { openedBy: interaction.user.id });
  return { content: result.error ? obstacleText(result) : `✅ Ticket erstellt: <#${result.channel.id}>` };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Tickets bearbeiten (fürs Team)')
    .setDMPermission(false)
    .addSubcommand(sub('claim', 'Übernimmt das Ticket'))
    .addSubcommand(sub('unclaim', 'Gibt das Ticket wieder frei'))
    .addSubcommand(sub('assign', 'Gibt das Ticket einem Teammitglied', ['User', user('Wer das Ticket bearbeiten soll')]))
    .addSubcommand(sub('forward', 'Leitet das Ticket an eine andere Kategorie weiter', ['String', category]))
    .addSubcommand(sub('closerequest', 'Fragt den Ersteller, ob das Ticket geschlossen werden kann'))
    .addSubcommand(sub('close', 'Schließt das Ticket', ['String', (o) => o.setName('grund').setDescription('Steht im Protokoll').setMaxLength(500)]))
    .addSubcommand(sub('onbehalf', 'Öffnet ein Ticket für ein Mitglied', ['User', user('Für wen das Ticket ist')], ['String', category]))
    .addSubcommand(sub('note', 'Schreibt eine Notiz, die nur das Team sieht', ['String', (o) => o.setName('text').setDescription('Text der Notiz').setMaxLength(1000).setRequired(true)]))
    .addSubcommand(sub('notes', 'Zeigt die Notizen zum Ticket'))
    .addSubcommand(sub('add', 'Fügt ein Mitglied zum Ticket hinzu', ['User', user('Das Mitglied, um das es geht')]))
    .addSubcommand(sub('remove', 'Entfernt ein Mitglied aus dem Ticket', ['User', user('Das Mitglied, um das es geht')]))
    .addSubcommand(sub('rename', 'Benennt das Ticket um', ['String', (o) => o.setName('name').setDescription('Neuer Name des Channels').setMaxLength(90).setRequired(true)]))
    .addSubcommand(sub('alert', 'Ruft das Team zu diesem Ticket'))
    .addSubcommand(sub('automatik', 'Schaltet Erinnern und Schließen für dieses Ticket an oder aus', ['Boolean', (o) => o.setName('an').setDescription('An oder aus').setRequired(true)])),

  async autocomplete(interaction) {
    const cfg = await TicketConfig.findOne({ guildId: interaction.guildId }).lean();
    const typed = interaction.options.getFocused().toLowerCase();
    return interaction.respond((cfg?.categories ?? []).filter((c) => c.label.toLowerCase().includes(typed)).slice(0, 25).map((c) => ({ name: c.label.slice(0, 100), value: c.id })));
  },

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const action = interaction.options.getSubcommand();
    const cfg = await TicketConfig.findOne({ guildId: interaction.guildId });
    if (action === 'onbehalf') return interaction.editReply(await openForUser(interaction, cfg));

    const ticket = await tickets.findOpen(interaction.channelId);
    if (!ticket) return interaction.editReply({ content: '❌ Das geht nur in einem offenen Ticket.' });
    if (!tickets.isTeam(interaction.member, tickets.categoryOf(cfg, ticket.category), ticket)) return interaction.editReply({ content: '❌ Dafür fehlt dir die Berechtigung.' });
    const answer = await ACTIONS[action]({ interaction, cfg, ticket, channel: interaction.channel });
    return answer && interaction.editReply(answer);
  },
};
