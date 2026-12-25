'use strict';

/**
 * ticketHandler.js
 * Knöpfe, Menüs und Formulare der Tickets (eingestellt wird im Web-Dashboard, die Logik steht in utils/ticketManager.js).
 * Alle customIds beginnen mit "ticket-". Bestehende IDs nicht umbenennen: Sie stehen in schon geposteten Nachrichten.
 */

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  LabelBuilder, StringSelectMenuBuilder, FileUploadBuilder,
} = require('discord.js');
const GuildConfig = require('../models/GuildConfig');
const Ticket = require('../models/Ticket');
const TicketConfig = require('../models/TicketConfig');
const { ROLE_DEFINITIONS } = require('../utils/rolePermissions');
const tickets = require('../utils/ticketManager');
const { COLORS } = require('../utils/uiTheme');
const { enterGuild } = require('../utils/guildContext');
const { logCatch } = require('../utils/errorLogger');

// ── Rollen-Hierarchie (höchste zuerst, aus ROLE_DEFINITIONS) ─────────────────
// Nur Staff-Rollen die für Higher-Staff relevant sind
const STAFF_HIERARCHY = [
  "projektleitung",
  "stv_projektleitung",
  "teamleitung",
  "stv_teamleitung",
  "admin",
  "test_admin",
  "moderator",
  "test_moderator",
  "supporter",
  "test_supporter"
];

/**
 * Gibt den höchsten Rollen-Key zurück den ein Member im Setup hat.
 * setupRoles: [{ key, roleId }]
 * memberRoles: Collection von Discord-Rollen des Members
 */
function getHighestStaffKey(member, setupRoles) {
  for (const key of STAFF_HIERARCHY) {
    const entry = setupRoles.find(r => r.key === key);
    if (entry && member.roles.cache.has(entry.roleId)) {
      return key;
    }
  }
  return null; // kein Staff
}

/**
 * Gibt den nächst höheren Staff-Key zurück, der über currentKey liegt.
 * Überspringt "test_*"-Varianten wenn der User selbst kein Test-Staff ist —
 * also: test_admin eskaliert zu admin, admin eskaliert zu teamleitung, etc.
 * Wenn der Caller selbst ein Test-Staff ist, wird die vollständige Rolle gerufen.
 * Wenn der Caller schon ein vollständiger Staff ist (z.B. admin), wird die nächste
 * Führungsrolle gerufen (teamleitung etc.).
 */
function getNextEscalationKey(currentKey) {
  const idx = STAFF_HIERARCHY.indexOf(currentKey);
  if (idx <= 0) return null; // Projektleitung → niemand höher

  // Suche die nächste HÖHERE Rolle (niedrigerer Index = höher)
  for (let i = idx - 1; i >= 0; i--) {
    const key = STAFF_HIERARCHY[i];
    // Wenn aktueller User ein Test-Staff ist → rufe die vollständige Variante
    if (currentKey.startsWith("test_")) {
      const fullKey = currentKey.replace("test_", "");
      return fullKey;
    }
    // Wenn aktueller User vollständiger Staff ist → rufe nächste Führungsebene
    // Überspringe test_* Zwischenstufen
    if (!key.startsWith("test_")) {
      return key;
    }
  }
  return null;
}

async function getSetupRoles(guildId) {
  const config = await GuildConfig.findOne({ guildId }).lean();
  return Object.entries(config?.roles ?? {}).filter(([, id]) => id).map(([key, roleId]) => ({ key, roleId }));
}

// ── Formulare ────────────────────────────────────────────────────────────────

/** Fragen aus dem Dashboard als Felder eines Discord-Formulars. */
function buildForm(customId, title, questions) {
  return new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45)).addLabelComponents(questions.slice(0, 5).map((q, i) => {
    const label = new LabelBuilder().setLabel(q.label.slice(0, 45) || `Frage ${i + 1}`);
    const id = `q${i}`;
    if (q.type === 'file') return label.setFileUploadComponent(new FileUploadBuilder().setCustomId(id).setMinValues(q.required ? 1 : 0).setMaxValues(5).setRequired(q.required));
    if (q.type === 'select' && q.options.length) {
      const options = [...new Set(q.options.map((o) => o.slice(0, 100)))].slice(0, 25);
      return label.setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId(id).setRequired(q.required).addOptions(options.map((o) => ({ label: o, value: o }))));
    }
    const input = new TextInputBuilder().setCustomId(id).setRequired(q.required).setMaxLength(1000)
      .setStyle(q.type === 'long' ? TextInputStyle.Paragraph : TextInputStyle.Short);
    if (q.placeholder) input.setPlaceholder(q.placeholder.slice(0, 100));
    return label.setTextInputComponent(input);
  }));
}

function readForm(fields, questions) {
  const files = [];
  const answers = questions.slice(0, 5).map((q, i) => {
    const id = `q${i}`;
    let value = '';
    if (!fields.fields.has(id)) return { label: q.label, value }; // Formular wurde zwischendurch geändert
    if (q.type === 'file') {
      const uploads = [...(fields.getUploadedFiles(id)?.values() ?? [])];
      files.push(...uploads.map((f) => ({ attachment: f.url, name: f.name })));
      value = uploads.map((f) => `📎 ${f.name}`).join('\n');
    } else {
      value = q.type === 'select' && q.options.length ? fields.getStringSelectValues(id).join(', ') : fields.getTextInputValue(id);
    }
    return { label: q.label, value };
  });
  return { answers, files };
}

// ── Erstellen ────────────────────────────────────────────────────────────────

function obstacleText({ error, count, max, channelId }) {
  if (error === 'already_open') {
    return max > 1
      ? `❌ Du hast bereits **${count}/${max}** offene Tickets. Schließe ein Ticket bevor du ein neues erstellst.`
      : `❌ Du hast bereits ein offenes Ticket: <#${channelId}>`;
  }
  return error === 'setup_missing' ? '❌ Das Ticket-System wurde noch nicht eingerichtet.' : '❌ Diese Kategorie gibt es nicht mehr.';
}

/** Ein Menü im Panel bleibt sonst auf der Auswahl stehen und lässt sich nicht noch einmal anklicken. */
const resetMenu = (interaction) => interaction.isStringSelectMenu()
  && interaction.message.edit({ components: interaction.message.components }).catch(logCatch('ticketHandler.resetMenu'));

async function startTicket(interaction, categoryId) {
  const cfg = await TicketConfig.findOne({ guildId: interaction.guildId });
  const obstacle = await tickets.findObstacle(cfg, interaction.user.id, categoryId);
  if (obstacle) {
    await interaction.reply({ content: obstacleText(obstacle), ephemeral: true });
    return resetMenu(interaction);
  }
  const category = tickets.categoryOf(cfg, categoryId);
  if (category.questions.length) {
    await interaction.showModal(buildForm(`ticket-form-${categoryId}`, category.label, category.questions));
    return resetMenu(interaction);
  }
  await interaction.deferReply({ ephemeral: true });
  await resetMenu(interaction);
  return openTicket(interaction, categoryId);
}

async function submitForm(interaction, categoryId) {
  await interaction.deferReply({ ephemeral: true });
  const cfg = await TicketConfig.findOne({ guildId: interaction.guildId });
  return openTicket(interaction, categoryId, readForm(interaction.fields, tickets.categoryOf(cfg, categoryId)?.questions ?? []));
}

async function openTicket(interaction, categoryId, form) {
  const result = await tickets.createTicket(interaction.guild, interaction.user, categoryId, form);
  return interaction.editReply({ content: result.error ? obstacleText(result) : `✅ Dein Ticket wurde erstellt: <#${result.channel.id}>` });
}

// ── Schließen ────────────────────────────────────────────────────────────────

/** Ticket samt Channel und Rechten der Person, die geklickt hat. Antwortet selbst, wenn etwas fehlt. */
async function loadTicket(interaction, channelId) {
  const channel = interaction.guild.channels.cache.get(channelId);
  const [cfg, ticket] = await Promise.all([TicketConfig.findOne({ guildId: interaction.guildId }), tickets.findOpen(channelId)]);
  if (!channel || !ticket) {
    await interaction.reply({ content: '❌ Ticket nicht gefunden.', ephemeral: true });
    return null;
  }
  const isTeam = tickets.isTeam(interaction.member, tickets.categoryOf(cfg, ticket.category), ticket);
  return { cfg, ticket, channel, isTeam, mayClose: isTeam || ticket.userId === interaction.user.id };
}

const DENIED = { content: '❌ Dafür fehlt dir die Berechtigung.', ephemeral: true };

async function askClose(interaction, channelId) {
  const found = await loadTicket(interaction, channelId);
  if (!found) return;
  if (!found.mayClose) return interaction.reply(DENIED);
  if (found.isTeam && found.cfg.closeQuestions.length) return interaction.showModal(buildForm(`ticket-closeform-${channelId}`, 'Ticket schließen', found.cfg.closeQuestions));
  return interaction.reply({
    embeds: [new EmbedBuilder().setTitle('🔒 Ticket schließen').setDescription('Bist du sicher, dass du dieses Ticket schließen möchtest?').setColor(COLORS.danger)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket-close-confirm-${channelId}`).setLabel('Ja, schließen').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ticket-close-cancel-${channelId}`).setLabel('Abbrechen').setStyle(ButtonStyle.Secondary),
    )],
    ephemeral: true,
  });
}

async function close(interaction, channelId) {
  const found = await loadTicket(interaction, channelId);
  if (!found) return;
  if (!found.mayClose) return interaction.reply(DENIED);
  await interaction.deferUpdate();
  const answers = interaction.isModalSubmit() ? readForm(interaction.fields, found.cfg.closeQuestions).answers : [];
  return tickets.closeTicket(interaction.guild, found.channel, interaction.user.id, answers);
}

async function keepOpen(interaction, channelId) {
  const found = await loadTicket(interaction, channelId);
  if (!found) return;
  if (!found.mayClose) return interaction.reply(DENIED);
  await Ticket.updateOne({ _id: found.ticket._id }, { $set: { lastUserMessageAt: new Date(), remindedAt: null } });
  return interaction.update({ embeds: tickets.note(COLORS.success, `💬 ${interaction.user} braucht noch Hilfe.`).embeds, components: [] });
}

// ── Übernehmen und Mitglieder ────────────────────────────────────────────────

async function claim(interaction, channelId) {
  await interaction.deferReply({ ephemeral: true });
  const channel = interaction.guild.channels.cache.get(channelId);
  const result = channel ? await tickets.claimTicket(interaction.guild, channel, interaction.user) : { error: 'not_found' };
  return interaction.editReply({ content: claimText(result, channelId) });
}

function claimText({ error, claimedBy, limit }, channelId) {
  if (error === 'already_claimed') return `❌ Bereits geclaimt von <@${claimedBy}>.`;
  if (error === 'limit') return `❌ Mehr als **${limit}** offene Tickets gleichzeitig sind nicht erlaubt.`;
  return error ? '❌ Ticket nicht gefunden.' : `✅ Du hast Ticket <#${channelId}> übernommen.`;
}

const askUser = (interaction, channelId) => interaction.showModal(
  new ModalBuilder().setCustomId(`ticket-adduser-modal-${channelId}`).setTitle('User zum Ticket hinzufügen').addLabelComponents(
    new LabelBuilder().setLabel('User ID').setTextInputComponent(new TextInputBuilder().setCustomId('user-id').setStyle(TextInputStyle.Short).setPlaceholder('123456789012345678').setMaxLength(25))));

async function addUser(interaction, channelId) {
  const found = await loadTicket(interaction, channelId);
  if (!found) return;
  if (!found.mayClose) return interaction.reply(DENIED);
  await interaction.deferReply({ ephemeral: true });
  const member = await interaction.guild.members.fetch(interaction.fields.getTextInputValue('user-id').trim()).catch(logCatch('ticketHandler.fetch'));
  if (!member) return interaction.editReply({ content: '❌ User nicht gefunden.' });
  const result = await tickets.addUserToTicket(found.channel, member.user);
  if (result.error) return interaction.editReply({ content: '❌ Dieser User ist bereits im Ticket.' });
  await found.channel.send(tickets.note(COLORS.success, `👥 ${member} wurde von ${interaction.user} zum Ticket hinzugefügt.`));
  return interaction.editReply({ content: `✅ ${member} wurde hinzugefügt.` });
}

// ── Bewertung (in der Direktnachricht) ───────────────────────────────────────

async function rate(interaction, ticketId, stars) {
  const ticket = await Ticket.findOne({ _id: ticketId, userId: interaction.user.id });
  if (!ticket || ticket.rating.stars) return interaction.reply({ content: '❌ Dieses Ticket hast du schon bewertet.', ephemeral: true });
  enterGuild(ticket.guildId);
  if (!interaction.isModalSubmit()) {
    const cfg = await TicketConfig.findOne({ guildId: ticket.guildId });
    const label = cfg?.rating.channelId ? 'Kommentar (wird ohne Namen gezeigt)' : 'Kommentar (freiwillig)';
    return interaction.showModal(new ModalBuilder().setCustomId(`ticket-ratemodal-${ticketId}-${stars}`).setTitle('Bewertung').addLabelComponents(
      new LabelBuilder().setLabel(label).setTextInputComponent(new TextInputBuilder().setCustomId('comment').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false))));
  }
  await interaction.deferUpdate();
  const guild = interaction.client.guilds.cache.get(ticket.guildId);
  if (guild) await tickets.saveRating(guild, ticket, Number(stars), interaction.fields.getTextInputValue('comment').trim());
  return interaction.editReply({ embeds: tickets.note(COLORS.success, `⭐ Danke für deine Bewertung: **${stars}/5**`).embeds, components: [] });
}

// ── Höheres Team rufen ───────────────────────────────────────────────────────

async function escalate(interaction) {
  const setupRoles = await getSetupRoles(interaction.guild.id);
  const member     = await interaction.guild.members.fetch(interaction.user.id).catch(logCatch('ticketHandler.fetch'));

  if (!member) {
    await interaction.reply({ content: "❌ Dein Member konnte nicht geladen werden.", ephemeral: true });
    return;
  }

  // Prüfen ob der User überhaupt Staff ist
  const callerKey = getHighestStaffKey(member, setupRoles);
  if (!callerKey) {
    await interaction.reply({
      content: "❌ Du bist kein Staff-Mitglied und kannst keinen Higher Staff rufen.",
      ephemeral: true
    });
    return;
  }

  // Nächst höhere Eskalationsstufe bestimmen
  const nextKey = getNextEscalationKey(callerKey);
  if (!nextKey) {
    await interaction.reply({
      content: "❌ Du bist bereits auf der höchsten Staff-Ebene. Es gibt niemanden höheren zu rufen.",
      ephemeral: true
    });
    return;
  }

  const nextRole = setupRoles.find(r => r.key === nextKey);
  if (!nextRole) {
    await interaction.reply({
      content: `❌ Die nächste Eskalationsstufe (**${nextKey}**) ist im Role Setup nicht konfiguriert.`,
      ephemeral: true
    });
    return;
  }

  const callerDef = ROLE_DEFINITIONS.find(r => r.key === callerKey);
  const nextDef   = ROLE_DEFINITIONS.find(r => r.key === nextKey);

  const callerLabel = callerDef?.label ?? callerKey;
  const nextLabel   = nextDef?.label   ?? nextKey;

  await interaction.reply({
    content:
      `🚨 **Higher Staff benötigt!** <@&${nextRole.roleId}>

` +
      `${interaction.user} (${callerLabel}) benötigt Unterstützung in diesem Ticket.
` +
      `Angeforderte Ebene: **${nextLabel}**`
  });
}

// ── Zuordnung customId → Aktion ──────────────────────────────────────────────

const ROUTES = [
  [/^ticket-create-menu$/, (i) => startTicket(i, i.values[0])],
  [/^ticket-open-(.+)$/, startTicket],
  [/^ticket-form-(.+)$/, submitForm],
  [/^ticket-close-(\d+)$/, askClose],
  [/^ticket-close-cancel-\d+$/, (i) => i.update({ content: '❌ Abgebrochen.', embeds: [], components: [] })],
  [/^ticket-(?:close-confirm|closeform)-(\d+)$/, close],
  [/^ticket-keep-(\d+)$/, keepOpen],
  [/^ticket-claim-(\d+)$/, claim],
  [/^ticket-adduser-(\d+)$/, askUser],
  [/^ticket-adduser-modal-(\d+)$/, addUser],
  [/^ticket-escalate-/, escalate],
  [/^ticket-rate(?:modal)?-([a-f0-9]{24})-([1-5])$/, rate],
];

async function execute(interaction) {
  for (const [pattern, handle] of ROUTES) {
    const match = pattern.exec(interaction.customId);
    if (match) return handle(interaction, ...match.slice(1));
  }
}

module.exports = { execute, claimText, obstacleText, readForm };
