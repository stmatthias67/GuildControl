'use strict';

/**
 * applicationHandler.js
 * Live-Logik des Bewerbungssystems: Formular-Submit, Review, Terminwahl,
 * Stornierung, Interview-Voice-Channel, finale Entscheidung.
 */

const {
  PermissionFlagsBits,
  ChannelType,
  OverwriteType,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');

const ApplicationConfig = require('../models/ApplicationConfig');
const Application = require('../models/Application');
const BlockedApplicant = require('../models/BlockedApplicant');
const GuildConfig = require('../models/GuildConfig');
const { getTimeZone, enterGuild } = require('../utils/guildContext');
const { zonedToDate } = require('../utils/zonedTime');
const { UNITS } = require('../utils/duration');
const { ignoreCode, isOwnCase, OWN_CASE } = require('../utils/moderation');
const { logCriticalError } = require('../utils/errorLogger');

const {
  buildApplicationModal,
  getTotalPages,
  isSelect,
  isValidAnswer,
  localized,
  buildTrialMessage,
  buildReviewEmbed,
  buildReviewComponents,
  buildSlotChoiceEmbed,
  buildSlotChoiceComponents,
  buildAppointmentConfirmedEmbed,
  buildAppointmentConfirmedComponents,
  buildInterviewChannelEmbed,
  buildInterviewNoShowComponents,
  buildInterviewDecisionComponents,
  renderTemplatedMessage, // Neu importiert
} = require('../utils/applicationBuilder');

const WEB_URL = process.env.WEB_URL || 'https://guildcontrol.vercel.app';

// In-Memory-Zwischenspeicher für laufende Mehrseiten-Bewerbungsentwürfe
// (Antworten werden erst beim letzten Modal final in die DB geschrieben)
const draftAnswers = new Map(); // draftId -> { formId, userId, guildId, answers: [] }

function makeDraftId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

async function hasReviewerRole(interaction, config) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const roles = interaction.member.roles.cache;
  if (config.reviewerRoleIds?.some((id) => roles.has(id))) return true;
  if (!config.reviewerRoleKeys?.length) return false;
  const guildConfig = await GuildConfig.findOne({ guildId: interaction.guildId });
  return config.reviewerRoleKeys.some((key) => guildConfig?.roles?.[key] && roles.has(guildConfig.roles[key]));
}

async function resolveRoleId(guildId, roleKey) {
  if (!roleKey) return null;
  const guildConfig = await GuildConfig.findOne({ guildId });
  return guildConfig?.roles?.[roleKey] || null;
}

// ---------------------------------------------------------------------------
// 1. Bewerbung starten ("Jetzt bewerben"-Button)
// ---------------------------------------------------------------------------

async function handleApplyButton(interaction, formId) {
  const config = await ApplicationConfig.findOne({ guildId: interaction.guildId });
  const form = config?.forms.find(f => f.formId === formId);

  if (!form || !form.active) {
    return interaction.reply({ content: '❌ Dieses Bewerbungsformular ist nicht mehr verfügbar.', ephemeral: true });
  }

  if (form.closed) {
    return interaction.reply({
      content: `🔒 Dieser Bereich ist aktuell geschlossen.\n**Grund:** ${form.closedReason || 'Kein Grund angegeben.'}`,
      ephemeral: true,
    });
  }

  if (form.internalRoleIds.length && !form.internalRoleIds.some((id) => interaction.member.roles.cache.has(id))) {
    return interaction.reply({ content: '🔒 Diese Stelle ist nur intern ausgeschrieben.', ephemeral: true });
  }

  // Entweder Website oder Discord: Der Button führt dann nur zur Bewerbungsseite
  if (config.webEnabled) {
    return interaction.reply({
      content: '🌐 Auf diesem Server bewirbst du dich über die Website.',
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Zur Bewerbungsseite').setStyle(ButtonStyle.Link).setURL(`${WEB_URL}/apply/${interaction.guildId}`)
      )],
      ephemeral: true,
    });
  }

  const blocked = await BlockedApplicant.findOne({ guildId: interaction.guildId, userId: interaction.user.id });
  if (blocked) {
    return interaction.reply({ content: '🚫 Du bist für Bewerbungen auf diesem Server gesperrt.', ephemeral: true });
  }

  const existing = await Application.findOne({
    guildId: interaction.guildId,
    userId: interaction.user.id,
    formId,
    status: { $in: ['pending', 'scheduling', 'scheduled', 'interview_done'] },
  });
  if (existing) {
    return interaction.reply({ content: '⚠️ Du hast bereits eine laufende Bewerbung für dieses Formular.', ephemeral: true });
  }

  if (!form.questions.length) {
    return interaction.reply({ content: '❌ Dieses Formular hat keine Fragen konfiguriert.', ephemeral: true });
  }

  const draftId = makeDraftId();
  draftAnswers.set(draftId, { formId, userId: interaction.user.id, guildId: interaction.guildId, answers: [] });

  const modal = buildApplicationModal(form, 1, draftId, interaction.locale);
  await interaction.showModal(modal);
}

// ---------------------------------------------------------------------------
// 2. Mehrseitige Modal-Submits sammeln, am Ende Application erstellen
// ---------------------------------------------------------------------------

async function handleApplicationModalSubmit(interaction) {
  // customId-Format: application-modal-apply-{formId}-{page}-{draftId}
  const match = interaction.customId.match(/^application-modal-apply-(.+)-(\d+)-([a-z0-9]+)$/);
  if (!match) return;

  const [, formId, pageStr, draftId] = match;
  const page = parseInt(pageStr, 10);

  await interaction.deferReply({ ephemeral: true });

  const draft = draftAnswers.get(draftId);
  if (!draft) {
    return interaction.editReply({ content: '⚠️ Deine Bewerbungs-Sitzung ist abgelaufen. Bitte starte erneut über den Bewerben-Button.' });
  }

  const config = await ApplicationConfig.findOne({ guildId: interaction.guildId });
  const form = config?.forms.find(f => f.formId === formId);
  if (!form) {
    draftAnswers.delete(draftId);
    return interaction.editReply({ content: '❌ Dieses Formular existiert nicht mehr.' });
  }

  const pageQuestions = form.questions.filter(q => q.page === page);
  const values = pageQuestions.map((q) => ({
    q, value: (isSelect(q) ? interaction.fields.getStringSelectValues(q.id)[0] : interaction.fields.getTextInputValue(q.id))?.trim() ?? '',
  }));
  const wrong = values.find(({ q, value }) => !isValidAnswer(q, value));
  if (wrong) {
    return interaction.editReply({
      content: `❌ Diese Antwort passt nicht: **${localized(wrong.q, 'label', interaction.locale)}**`,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`application-nextpage-${formId}-${page}-${draftId}`).setLabel('Noch einmal ausfüllen').setStyle(ButtonStyle.Primary)
      )],
    });
  }
  draft.answers = draft.answers.filter((a) => !pageQuestions.some((q) => q.id === a.questionId));
  draft.answers.push(...values.map(({ q, value }) => ({ questionId: q.id, label: q.label, value: value || '–' }))); // leer lehnt das Schema ab

  const totalPages = getTotalPages(form);

  if (page < totalPages) {
    // Nächste Seite anbieten
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`application-nextpage-${formId}-${page + 1}-${draftId}`)
        .setLabel(`Weiter zu Seite ${page + 1}/${totalPages}`)
        .setStyle(ButtonStyle.Primary)
        .setEmoji('➡️')
    );
    return interaction.editReply({
      content: `Seite ${page}/${totalPages} gespeichert. Klicke auf "Weiter", um fortzufahren.`,
      components: [row],
    });
  }

  // Letzte Seite -> Bewerbung final erstellen
  draftAnswers.delete(draftId);

  const application = await Application.create({
    guildId: interaction.guildId,
    userId: draft.userId,
    formId: form.formId,
    formLabel: form.label,
    answers: draft.answers,
    status: 'pending',
  }).catch((err) => {
    if (err.code !== 11000) throw err; // inzwischen schon eine abgeschickt, z. B. mit einem zweiten Entwurf
    return null;
  });
  if (!application) return interaction.editReply({ content: '⚠️ Du hast bereits eine laufende Bewerbung für dieses Formular.' });

  await interaction.editReply({ content: '✅ Deine Bewerbung wurde eingereicht! Du wirst benachrichtigt, sobald sie geprüft wurde.' });

  await postReviewMessage(interaction.client, application);
}

// Button "Weiter zu Seite X" -> öffnet nächstes Modal
async function handleNextPageButton(interaction) {
  const match = interaction.customId.match(/^application-nextpage-(.+)-(\d+)-([a-z0-9]+)$/);
  if (!match) return;

  const [, formId, pageStr, draftId] = match;
  const page = parseInt(pageStr, 10);

  const draft = draftAnswers.get(draftId);
  if (!draft) {
    return interaction.reply({ content: '⚠️ Deine Bewerbungs-Sitzung ist abgelaufen.', ephemeral: true });
  }

  const config = await ApplicationConfig.findOne({ guildId: interaction.guildId });
  const form = config?.forms.find(f => f.formId === formId);
  if (!form) return;

  const modal = buildApplicationModal(form, page, draftId, interaction.locale);
  await interaction.showModal(modal);
}

// ---------------------------------------------------------------------------
// 3. Review: Annehmen / Ablehnen
// ---------------------------------------------------------------------------

async function handleReviewDecision(interaction, action, applicationId) {
  const config = await ApplicationConfig.findOne({ guildId: interaction.guildId });
  if (!config || !(await hasReviewerRole(interaction, config))) {
    return interaction.reply({ content: '❌ Du bist nicht berechtigt, Bewerbungen zu bearbeiten.', ephemeral: true });
  }

  const application = await Application.findById(applicationId);
  if (!application || application.status !== 'pending') {
    return interaction.reply({ content: '⚠️ Diese Bewerbung wurde bereits bearbeitet.', ephemeral: true });
  }
  if (isOwnCase(interaction, application.userId)) return interaction.reply({ content: OWN_CASE, ephemeral: true });

  if (action === 'deny') {
    application.status = 'denied';
    application.reviewerId = interaction.user.id;
    application.decidedAt = new Date();
    await application.save();

    await interaction.update({ embeds: [buildReviewEmbed(application)], components: buildReviewComponents(application) });
    await notifyDenied(interaction.client, application);
    return;
  }

  // accept -> Reviewer trägt Zeit-Slots ein
  const { buildProposeSlotsModal } = require('../utils/applicationBuilder');
  await interaction.showModal(buildProposeSlotsModal(application._id));
}

// Modal-Submit: Reviewer trägt Zeit-Slots ein
async function handleProposeSlotsSubmit(interaction, applicationId) {
  await interaction.deferUpdate();

  const application = await Application.findById(applicationId);
  if (!application) return;

  const timeZone = await getTimeZone(application.guildId);
  const raw = interaction.fields.getTextInputValue('slots');
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);

  const slots = [];
  for (let i = 0; i < lines.length; i++) {
    const dt = parseGermanDateTime(lines[i], timeZone);
    if (dt) {
      slots.push({ id: `slot${i + 1}`, datetime: dt });
    }
  }

  if (!slots.length) {
    return interaction.followUp({ content: '⚠️ Keine gültigen Termine erkannt. Format: TT.MM.JJJJ HH:MM (eine Zeile pro Termin).', ephemeral: true });
  }

  application.status = 'scheduling';
  application.reviewerId = interaction.user.id;
  application.decidedAt = new Date();
  application.proposedSlots = slots;
  await application.save();

  await interaction.editReply({ embeds: [buildReviewEmbed(application)], components: [] });

  await offerSlots(interaction.client, application);
}

/** Format: TT.MM.JJJJ HH:MM in der Zeitzone des Servers. null bei falschem Format oder vergangenem Termin. */
function parseGermanDateTime(str, timeZone) {
  const match = str.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const [, day, month, year, hour, minute] = match.map(Number);
  const date = zonedToDate(year, month, day, hour, minute, timeZone);
  return date && date.getTime() > Date.now() ? date : null;
}

// ---------------------------------------------------------------------------
// 4. Terminwahl durch den Bewerber
// ---------------------------------------------------------------------------

async function handleSlotChoice(interaction, applicationId) {
  const application = await Application.findById(applicationId);
  if (application) enterGuild(application.guildId); // Die Auswahl kommt aus einer Direktnachricht
  if (!application || application.status !== 'scheduling') {
    return interaction.reply({ content: '⚠️ Dieser Termin-Vorschlag ist nicht mehr aktiv.', ephemeral: true });
  }
  if (application.userId !== interaction.user.id) {
    return interaction.reply({ content: '❌ Das ist nicht deine Bewerbung.', ephemeral: true });
  }

  const slotId = interaction.values[0];
  const slot = application.proposedSlots.find(s => s.id === slotId);
  if (!slot) {
    return interaction.reply({ content: '❌ Ungültiger Termin.', ephemeral: true });
  }

  application.chosenSlot = slot;
  application.interviewAt = slot.datetime;
  application.status = 'scheduled';
  await application.save();

  const config = await ApplicationConfig.findOne({ guildId: application.guildId });

  await interaction.update({
    embeds: [buildAppointmentConfirmedEmbed(application)],
    components: buildAppointmentConfirmedComponents(application, config?.cancelLockMinutes ?? 25),
  });

  await notifyReviewer(interaction.client, application);

  // Review-Embed im Channel aktualisieren
  await updateReviewMessage(interaction.client, application);
}

// ---------------------------------------------------------------------------
// 5. Termin absagen (Bewerber oder Reviewer)
// ---------------------------------------------------------------------------

async function handleCancelAppointment(interaction, applicationId) {
  const application = await Application.findById(applicationId);
  if (application) enterGuild(application.guildId);
  if (!application || application.status !== 'scheduled') {
    return interaction.reply({ content: '⚠️ Dieser Termin kann nicht mehr abgesagt werden.', ephemeral: true });
  }

  const isApplicant = application.userId === interaction.user.id;
  const isReviewer = application.reviewerId === interaction.user.id;
  if (!isApplicant && !isReviewer) {
    return interaction.reply({ content: '❌ Du bist an diesem Termin nicht beteiligt.', ephemeral: true });
  }

  const config = await ApplicationConfig.findOne({ guildId: application.guildId });
  const lockMinutes = config?.cancelLockMinutes ?? 25;
  const msUntilStart = new Date(application.chosenSlot.datetime).getTime() - Date.now();

  if (msUntilStart < lockMinutes * 60 * 1000) {
    return interaction.reply({
      content: `❌ Eine Absage ist nicht mehr möglich (weniger als ${lockMinutes} Minuten vor Terminstart).`,
      ephemeral: true,
    });
  }

  application.status = 'cancelled';
  await application.save();

  await interaction.update({ content: '⚠️ Der Termin wurde abgesagt.', embeds: [], components: [] });

  // jeweils die andere Person informieren
  const otherUserId = isApplicant ? application.reviewerId : application.userId;
  try {
    const otherUser = await interaction.client.users.fetch(otherUserId);
    await otherUser.send(`⚠️ Der Interview-Termin für die Bewerbung **${application.formLabel}** wurde von <@${interaction.user.id}> abgesagt. Ein neuer Termin muss vereinbart werden.`);
  } catch (err) {
    console.error('[applicationHandler] Konnte andere Partei nicht über Absage informieren:', err);
  }

  await updateReviewMessage(interaction.client, application);
}

// Reviewer kann nach Absage erneut Slots vorschlagen
async function handleReschedule(interaction, applicationId) {
  const config = await ApplicationConfig.findOne({ guildId: interaction.guildId });
  if (!config || !(await hasReviewerRole(interaction, config))) {
    return interaction.reply({ content: '❌ Du bist nicht berechtigt.', ephemeral: true });
  }

  const application = await Application.findById(applicationId);
  if (!application || application.status !== 'cancelled') {
    return interaction.reply({ content: '⚠️ Dieser Vorgang ist nicht im richtigen Status.', ephemeral: true });
  }
  if (isOwnCase(interaction, application.userId)) return interaction.reply({ content: OWN_CASE, ephemeral: true });

  const { buildProposeSlotsModal } = require('../utils/applicationBuilder');
  await interaction.showModal(buildProposeSlotsModal(application._id));
}

// ---------------------------------------------------------------------------
// 6. Interview-Voice-Channel erstellen (vom Scheduler aufgerufen)
// ---------------------------------------------------------------------------

async function createInterviewChannel(client, application, guild) {
  try {
    const everyoneId = guild.roles.everyone.id;

    const channel = await guild.channels.create({
      name: `interview-${application.userId.slice(-4)}`,
      type: ChannelType.GuildVoice,
      permissionOverwrites: [
        { id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.SendMessages] },
        { id: application.userId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
        { id: application.reviewerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
      ],
    });

    application.interviewChannelId = channel.id;
    await application.save();

    // Text-Hinweis im selben Voice-Channel (Discord erlaubt Text-Chat in Voice-Channels)
    await channel.send({
      content: `<@${application.userId}> <@${application.reviewerId}>`,
      embeds: [buildInterviewChannelEmbed(application)],
      components: buildInterviewNoShowComponents(application),
    });
  } catch (err) {
    console.error('[applicationHandler] Fehler beim Erstellen des Interview-Channels:', err);
  }
}

// ---------------------------------------------------------------------------
// 7. Bewerber tritt Voice-Channel bei -> Entscheidungs-Buttons anzeigen
// ---------------------------------------------------------------------------

async function handleApplicantJoinedInterview(client, application) {
  if (application.status !== 'scheduled') return;

  application.status = 'interview_done';
  await application.save();

  try {
    const channel = await client.channels.fetch(application.interviewChannelId);
    await channel.send({
      content: `<@${application.reviewerId}> Der Bewerber ist beigetreten. Bitte triff nach dem Gespräch eine Entscheidung:`,
      components: buildInterviewDecisionComponents(application),
    });
  } catch (err) {
    console.error('[applicationHandler] Fehler beim Anzeigen der Entscheidungs-Buttons:', err);
  }

  await updateReviewMessage(client, application);
}

// ---------------------------------------------------------------------------
// 8. No-Show
// ---------------------------------------------------------------------------

async function handleNoShow(interaction, applicationId) {
  const application = await Application.findById(applicationId);
  if (!application) return;

  if (application.reviewerId !== interaction.user.id) {
    return interaction.reply({ content: '❌ Nur der zuständige Reviewer kann dies markieren.', ephemeral: true });
  }

  application.status = 'no_show';
  await application.save();

  await BlockedApplicant.findOneAndUpdate(
    { guildId: application.guildId, userId: application.userId },
    { reason: 'no_show', blockedAt: new Date() },
    { upsert: true }
  );

  await interaction.update({ content: '🚫 Bewerber wurde als "nicht erschienen" markiert und für weitere Bewerbungen gesperrt.', embeds: [], components: [] });

  await updateReviewMessage(interaction.client, application);
  await cleanupInterviewChannel(interaction.client, application);
}

// ---------------------------------------------------------------------------
// 9. Finale Entscheidung nach Gespräch: Einstellen / Nicht einstellen
// ---------------------------------------------------------------------------

async function handleFinalDecision(interaction, action, applicationId) {
  const application = await Application.findById(applicationId);
  if (!application || application.status !== 'interview_done') {
    return interaction.reply({ content: '⚠️ Dieser Vorgang ist nicht im richtigen Status.', ephemeral: true });
  }

  if (application.reviewerId !== interaction.user.id) {
    return interaction.reply({ content: '❌ Nur der zuständige Reviewer kann diese Entscheidung treffen.', ephemeral: true });
  }

  const config = await ApplicationConfig.findOne({ guildId: application.guildId });
  const form = config?.forms.find(f => f.formId === application.formId);

  if (action === 'hire') {
    application.status = 'hired';
    if (form?.trialDays > 0) application.trialEndsAt = new Date(Date.now() + form.trialDays * UNITS.d);
    await application.save();

    // Beliebige Rolle aus dem Formular, sonst die Test-Rolle des Teams
    const roleId = form?.targetRoleId || await resolveRoleId(application.guildId, form?.targetTestRoleKey);
    let roleGiven = false;
    if (roleId) {
      try {
        const guild = await interaction.client.guilds.fetch(application.guildId);
        const member = await guild.members.fetch(application.userId);
        await member.roles.add(roleId);
        roleGiven = true;
      } catch (err) {
        logCriticalError('applicationHandler.giveRole', err, { guildId: application.guildId, roleId });
      }
    }

    const content = !roleId ? '✅ Bewerber wurde angenommen.'
      : roleGiven ? '✅ Bewerber wurde angenommen und hat die Rolle erhalten.'
        : '⚠️ Bewerber wurde angenommen, aber die Rolle ließ sich nicht vergeben. Bitte von Hand nachholen.';
    await interaction.update({ content, embeds: [], components: [] });
    await notifyApplicant(interaction.client, application, `🎉 Herzlichen Glückwunsch! Du wurdest für **${application.formLabel}** angenommen.`, form, 'hired');
  } else {
    application.status = 'rejected';
    await application.save();

    await interaction.update({ content: '❌ Bewerber wurde nach dem Gespräch abgelehnt.', embeds: [], components: [] });
    await notifyApplicant(interaction.client, application, `Nach dem Gespräch haben wir uns entschieden, deine Bewerbung für **${application.formLabel}** nicht weiter zu verfolgen.`, form, 'rejectedAfter');
  }

  await updateReviewMessage(interaction.client, application);
  await cleanupInterviewChannel(interaction.client, application);
}

// ---------------------------------------------------------------------------
// Helpers: Benachrichtigung, Review-Message-Update, Channel-Cleanup
// ---------------------------------------------------------------------------

async function notifyApplicant(client, application, fallbackText, form = null, slotKey = null) {
  try {
    const user = await client.users.fetch(application.userId);
    if (form && slotKey) {
      const payload = renderTemplatedMessage(form, slotKey, fallbackText);
      await user.send(payload);
    } else {
      await user.send(fallbackText);
    }
  } catch (err) {
    console.error('[applicationHandler] Konnte Bewerber nicht benachrichtigen:', err);
  }
}

// ---------------------------------------------------------------------------
// 10. Probezeit
// ---------------------------------------------------------------------------

/** Fragt nach Ablauf der Probezeit im Review-Channel nach dem Ergebnis. */
async function askTrialResult(client, application) {
  // Erst abhaken: Fehlt der Channel, fragt der Bot nicht alle 30 Sekunden erneut. Entscheiden geht auch im Dashboard.
  await Application.updateOne({ _id: application._id }, { $set: { trialAsked: true } });
  const { config } = await getForm(application);
  const channel = config?.reviewChannelId && await fetchReviewChannel(client, config);
  await channel?.send(buildTrialMessage(application));
}

/** Stellt die Rollen nach dem Ergebnis der Probezeit um. */
async function applyTrialResult(client, application) {
  const { form } = await getForm(application);
  const passed = application.trialResult === 'passed';
  const firstRole = form?.targetRoleId || await resolveRoleId(application.guildId, form?.targetTestRoleKey);
  const guild = await client.guilds.fetch(application.guildId);
  const member = await guild.members.fetch(application.userId).catch(ignoreCode(10007));
  if (member) {
    if (passed && form?.trialPassedRoleId) await member.roles.add(form.trialPassedRoleId, 'Probezeit bestanden');
    if (firstRole && (!passed || form?.trialPassedRoleId)) await member.roles.remove(firstRole, 'Probezeit beendet');
  }
  application.trialApplied = true;
  application.trialAsked = true;
  await application.save();
  await notifyApplicant(client, application, passed
    ? `🎉 Du hast die Probezeit für **${application.formLabel}** bestanden!`
    : `Deine Probezeit für **${application.formLabel}** ist beendet. Wir machen leider nicht zusammen weiter.`);
}

async function handleTrialDecision(interaction, action, applicationId) {
  const config = await ApplicationConfig.findOne({ guildId: interaction.guildId });
  if (!config || !(await hasReviewerRole(interaction, config))) {
    return interaction.reply({ content: '❌ Du bist nicht berechtigt.', ephemeral: true });
  }
  const candidate = await Application.findById(applicationId, { userId: 1 });
  if (candidate && isOwnCase(interaction, candidate.userId)) return interaction.reply({ content: OWN_CASE, ephemeral: true });
  await interaction.deferUpdate();
  const application = await Application.findOneAndUpdate(
    { _id: applicationId, guildId: interaction.guildId, status: 'hired', trialResult: null },
    { $set: { trialResult: action === 'trialpass' ? 'passed' : 'failed' } },
    { returnDocument: 'after' }
  );
  if (!application) return interaction.editReply({ content: '⚠️ Darüber wurde schon entschieden.', embeds: [], components: [] });
  await applyTrialResult(interaction.client, application);
  await updateReviewMessage(interaction.client, application);
  const who = `<@${application.userId}>`;
  return interaction.editReply({ content: application.trialResult === 'passed' ? `✅ ${who} hat die Probezeit bestanden.` : `❌ ${who} hat die Probezeit nicht bestanden.`, embeds: [], components: [] });
}

/** Über den Server geholt: Bei einem Channel eines anderen Servers wirft discord.js einen Fehler. */
const fetchReviewChannel = async (client, config) => (await client.guilds.fetch(config.guildId)).channels.fetch(config.reviewChannelId);

async function getForm(application) {
  const config = await ApplicationConfig.findOne({ guildId: application.guildId });
  return { config, form: config?.forms.find((f) => f.formId === application.formId) };
}

async function notifyDenied(client, application) {
  const { form } = await getForm(application);
  await notifyApplicant(client, application, '❌ Deine Bewerbung wurde leider abgelehnt.', form, 'denied');
}

/** Bietet dem Bewerber die vorgeschlagenen Termine per Direktnachricht an. */
async function offerSlots(client, application) {
  const { form } = await getForm(application);
  try {
    const user = await client.users.fetch(application.userId);
    await user.send(renderTemplatedMessage(form, 'accepted', '✅ Deine Bewerbung wurde angenommen! Bitte wähle einen Termin:'));
    await user.send({
      embeds: [buildSlotChoiceEmbed(application)],
      components: buildSlotChoiceComponents(application, await getTimeZone(application.guildId)),
    });
  } catch (err) {
    console.error('[applicationHandler] Konnte Bewerber keine DM senden (Termine):', err);
  }
}

async function notifyReviewer(client, application) {
  try {
    const reviewer = await client.users.fetch(application.reviewerId);
    await reviewer.send({ embeds: [buildAppointmentConfirmedEmbed(application)] });
  } catch (err) {
    console.error('[applicationHandler] Konnte Reviewer nicht benachrichtigen:', err);
  }
}

/** Der Bewerber hat den Termin auf der Website gewählt: Bestätigung mit Absage-Button per Direktnachricht. */
async function confirmWebAppointment(client, application) {
  const { config } = await getForm(application);
  await notifyApplicant(client, application, {
    embeds: [buildAppointmentConfirmedEmbed(application)],
    components: buildAppointmentConfirmedComponents(application, config?.cancelLockMinutes ?? 25),
  });
  await notifyReviewer(client, application);
}

/** Postet eine neue Bewerbung in den Review-Channel. */
async function postReviewMessage(client, application) {
  const { config, form } = await getForm(application);
  if (!config?.reviewChannelId) return;
  try {
    const channel = await fetchReviewChannel(client, config);
    const extra = form?.messages?.reviewChannel?.text;
    const sent = await channel.send({
      ...(extra && { content: extra }),
      embeds: [buildReviewEmbed(application)],
      components: buildReviewComponents(application),
    });
    application.reviewMessageId = sent.id;
    await application.save();
  } catch (err) {
    logCriticalError('applicationHandler.postReview', err, { guildId: application.guildId });
  }
}

/** Zieht in Discord nach, was auf der Website passiert ist: neue Bewerbung, Ablehnung, Terminvorschläge oder Terminwahl. */
async function syncFromWeb(client, application) {
  if (application.reviewMessageId) await updateReviewMessage(client, application);
  else await postReviewMessage(client, application);
  if (application.status === 'hired' && application.trialResult && !application.trialApplied) await applyTrialResult(client, application);
  if (application.status === 'denied') await notifyDenied(client, application);
  if (application.status === 'scheduling') await offerSlots(client, application);
  if (application.status === 'scheduled') await confirmWebAppointment(client, application);
}

async function updateReviewMessage(client, application) {
  const config = await ApplicationConfig.findOne({ guildId: application.guildId });
  if (!config?.reviewChannelId || !application.reviewMessageId) return;

  try {
    const channel = await fetchReviewChannel(client, config);
    const msg = await channel.messages.fetch(application.reviewMessageId);
    await msg.edit({ embeds: [buildReviewEmbed(application)], components: buildReviewComponents(application) });
  } catch (err) {
    console.error('[applicationHandler] Konnte Review-Nachricht nicht aktualisieren:', err);
  }
}

async function cleanupInterviewChannel(client, application) {
  if (!application.interviewChannelId) return;
  try {
    const channel = await client.channels.fetch(application.interviewChannelId);
    await channel.delete();
  } catch (err) {
    // Channel ggf. schon gelöscht
  }
}

module.exports = {
  askTrialResult,
  handleTrialDecision,
  syncFromWeb,
  parseGermanDateTime,
  handleApplyButton,
  handleApplicationModalSubmit,
  handleNextPageButton,
  handleReviewDecision,
  handleProposeSlotsSubmit,
  handleSlotChoice,
  handleCancelAppointment,
  handleReschedule,
  createInterviewChannel,
  handleApplicantJoinedInterview,
  handleNoShow,
  handleFinalDecision,
  draftAnswers,
};
