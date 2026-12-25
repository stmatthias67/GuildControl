'use strict';

const { ChannelType, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const SupportCase = require('../models/SupportCase');
const VoiceConfig = require('../models/VoiceConfig');
const GuildConfig = require('../models/GuildConfig');
const { ROLE_DEFINITIONS } = require('../utils/rolePermissions');
const { roomsOf, roomOf } = require('../utils/voiceRooms');
const { onDuty, isSupporter } = require('../utils/duty');
const { askForRating, rate } = require('../utils/rating');
const { COLORS } = require('../utils/uiTheme');

const {
  generateCaseId,
  buildNoteModal,
  buildSupportCaseText,
  buildSupportCaseComponents,
  buildSupportPanelEmbed,
  buildSupportPanelComponents,
  buildCloseReasonModal,
  CANCEL_REASON_PRESETS,
  buildCancelReasonSelectRow,
  buildCancelReasonCustomModal,
  buildCallRoleSelectRow,
  ROLE_ESCALATION_ORDER,
} = require('../utils/voiceBuilder');

function resolveRoleId(guildConfig, roleKey) {
  return guildConfig?.roles?.[roleKey] || null;
}

// ---------------------------------------------------------------------------
// Neuer Fall: jemand sitzt im Warteraum
// ---------------------------------------------------------------------------

/** Wen ruft der Bot? Mit „nur Leute im Dienst“ die Dienst-Rolle, ist niemand im Dienst doch das ganze Team. */
async function whoToCall(guildId, voiceConfig, room) {
  if (voiceConfig.duty.enabled && voiceConfig.duty.onlyOnDuty) {
    const shifts = await onDuty(guildId);
    if (shifts.length) return voiceConfig.duty.roleId ? [`<@&${voiceConfig.duty.roleId}>`] : shifts.map(s => `<@${s.userId}>`);
  }
  const guildConfig = await GuildConfig.findOne({ guildId });
  const roleIds = room.notifyRoleIds.length
    ? room.notifyRoleIds
    : [...voiceConfig.notifyRoleKeys.map(key => resolveRoleId(guildConfig, key)).filter(Boolean), ...voiceConfig.notifyRoleIds];
  return roleIds.map(id => `<@&${id}>`);
}

async function openCase(guild, member, voiceConfig, room) {
  const channel = guild.channels.cache.get(room.notifyChannelId);
  const mentions = await whoToCall(guild.id, voiceConfig, room);
  if (!channel || !mentions.length) return void console.warn('[Voice] Kein Channel oder keine Rolle für die Benachrichtigung eingestellt.');
  if (await SupportCase.exists({ guildId: guild.id, userId: member.id, status: 'open' })) return; // Warteraum gewechselt

  const caseId = generateCaseId();
  const sent = await channel.send({
    content: buildSupportCaseText({ mentions, userId: member.id, caseId, roomName: room.name, createdAtUnix: Math.floor(Date.now() / 1000) }),
    components: buildSupportCaseComponents(caseId, false),
  });
  await SupportCase.create({
    guildId: guild.id, userId: member.id, caseId, roomName: room.name, waitingChannelId: room.channelId, notifyMessageId: sent.id, notifyChannelId: channel.id,
  });
}

async function getConfiguredRoleKeys(guildId) {
  const guildConfig = await GuildConfig.findOne({ guildId });
  if (!guildConfig?.roles) return [];
  return ROLE_DEFINITIONS.filter(def => guildConfig.roles[def.key]).map(def => ({ key: def.key, label: def.label, emoji: def.emoji }));
}

// ---------------------------------------------------------------------------
// "Fall übernehmen"-Button
// ---------------------------------------------------------------------------

async function handleClaimCase(interaction, caseId) {
  const voiceConfig = await VoiceConfig.findOne({ guildId: interaction.guildId });
  const waiting = await SupportCase.findOne({ caseId, guildId: interaction.guildId, status: 'open' });
  if (!waiting) {
    return interaction.reply({ content: '⚠️ Dieser Fall ist nicht mehr verfügbar.', ephemeral: true });
  }
  const room = roomOf(voiceConfig, waiting.waitingChannelId) ?? roomsOf(voiceConfig)[0];
  if (!room?.categoryId) {
    return interaction.reply({ content: '⚠️ Es ist keine Kategorie für Support-Voice-Channels im Setup festgelegt.', ephemeral: true });
  }

  await interaction.deferUpdate();
  // In einem Schritt, damit zwei Klicks nicht zwei Channels anlegen
  const supportCase = await SupportCase.findOneAndUpdate(
    { _id: waiting._id, status: 'open' },
    { $set: { status: 'claimed', claimedBy: interaction.user.id, claimedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!supportCase) return;

  try {
    const guild = interaction.guild;
    const everyoneId = guild.roles.everyone.id;

    const channel = await guild.channels.create({
      name: `support-${supportCase.caseId.toLowerCase()}`,
      type: ChannelType.GuildVoice,
      parent: room.categoryId,
      permissionOverwrites: [
        { id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
        { id: supportCase.userId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
      ],
    });

    supportCase.voiceChannelId = channel.id;
    await supportCase.save();

    // Nutzer aus dem Warteraum in den neuen Channel verschieben (falls noch dort)
    try {
      const member = await guild.members.fetch(supportCase.userId);
      if (member.voice.channelId === room.channelId) {
        await member.voice.setChannel(channel.id);
      }
    } catch (err) {
      console.warn('[supportCaseHandler] Konnte Nutzer nicht automatisch verschieben:', err.message);
    }

    // Admin-Panel im neuen Channel posten
    const panelEmbed = buildSupportPanelEmbed(supportCase);
    const panelComponents = buildSupportPanelComponents(supportCase.caseId);
    const panelMsg = await channel.send({
      content: `<@${supportCase.userId}> <@${interaction.user.id}>`,
      embeds: [panelEmbed],
      components: panelComponents,
    });
    supportCase.panelMessageId = panelMsg.id;
    await supportCase.save();
  } catch (err) {
    console.error('[supportCaseHandler] Fehler beim Erstellen des Support-Channels:', err);
  }

  // Notify-Nachricht editieren (NICHT neu posten) — Button deaktivieren, "Übernommen von" ergänzen
  await updateNotifyMessage(interaction.client, supportCase);
}

// ---------------------------------------------------------------------------
// Notify-Nachricht aktualisieren (immer EDIT, nie neue Nachricht)
// ---------------------------------------------------------------------------

async function updateNotifyMessage(client, supportCase) {
  if (!supportCase.notifyChannelId || !supportCase.notifyMessageId) return;

  try {
    const channel = await client.channels.fetch(supportCase.notifyChannelId);
    const msg = await channel.messages.fetch(supportCase.notifyMessageId);

    const voiceConfig = await VoiceConfig.findOne({ guildId: supportCase.guildId });
    const room = roomOf(voiceConfig, supportCase.waitingChannelId) ?? roomsOf(voiceConfig)[0];

    const text = buildSupportCaseText({
      mentions: room ? await whoToCall(supportCase.guildId, voiceConfig, room) : [],
      userId: supportCase.userId,
      caseId: supportCase.caseId,
      roomName: supportCase.roomName,
      createdAtUnix: Math.floor(new Date(supportCase.createdAt).getTime() / 1000),
      claimedBy: supportCase.claimedBy,
      left: supportCase.status === 'cancelled' && !supportCase.claimedBy,
    });

    const components = buildSupportCaseComponents(supportCase.caseId, supportCase.status !== 'open');

    await msg.edit({ content: text, components });
  } catch (err) {
    console.error('[supportCaseHandler] Konnte Notify-Nachricht nicht aktualisieren:', err);
  }
}

// ---------------------------------------------------------------------------
// Admin-Panel: Fall abschließen
// ---------------------------------------------------------------------------

async function handlePanelClose(interaction, caseId) {
  return interaction.showModal(buildCloseReasonModal(caseId));
}

async function handleCloseModalSubmit(interaction, caseId) {
  await interaction.deferUpdate();
  const supportCase = await SupportCase.findOne({ caseId });
  if (!supportCase) return;

  supportCase.status = 'closed';
  supportCase.closeReason = interaction.fields.getTextInputValue('reason').trim();
  supportCase.closedAt = new Date();
  await supportCase.save();

  await interaction.followUp({ content: `✅ Fall abgeschlossen. Grund: ${supportCase.closeReason}`, ephemeral: false });
  const voiceConfig = await VoiceConfig.findOne({ guildId: supportCase.guildId });
  if (voiceConfig?.rating.enabled) {
    await askForRating(interaction.client, 'supportcase', supportCase, `Dein Support-Gespräch auf **${interaction.guild.name}** ist beendet. Wie zufrieden bist du?`);
  }
  await cleanupVoiceChannel(interaction.client, supportCase, 10_000); // 10s Verzögerung, damit alle die Nachricht lesen können
}

// ---------------------------------------------------------------------------
// Admin-Panel: Fall abbrechen
// ---------------------------------------------------------------------------

async function handlePanelCancel(interaction, caseId) {
  return interaction.update({
    content: 'Wähle einen Grund für den Abbruch:',
    embeds: [],
    components: buildCancelReasonSelectRow(caseId),
  });
}

async function handleCancelReasonSelect(interaction, caseId) {
  const presetValue = interaction.values[0];

  if (presetValue === 'other') {
    return interaction.showModal(buildCancelReasonCustomModal(caseId));
  }

  const preset = CANCEL_REASON_PRESETS.find(r => r.value === presetValue);
  await finalizeCancellation(interaction, caseId, preset?.label || 'Unbekannter Grund');
}

async function handleCancelReasonModalSubmit(interaction, caseId) {
  const reason = interaction.fields.getTextInputValue('reason').trim();
  await finalizeCancellation(interaction, caseId, reason);
}

async function finalizeCancellation(interaction, caseId, reason) {
  await interaction.deferUpdate();

  const supportCase = await SupportCase.findOne({ caseId });
  if (!supportCase) return;

  supportCase.status = 'cancelled';
  supportCase.cancelReason = reason;
  supportCase.closedAt = new Date();
  await supportCase.save();

  await interaction.followUp({ content: `🚫 Fall abgebrochen. Grund: ${reason}`, ephemeral: false });
  await cleanupVoiceChannel(interaction.client, supportCase, 8_000);
  await updateNotifyMessage(interaction.client, supportCase);
}

// ---------------------------------------------------------------------------
// Admin-Panel: Rang höher rufen
// ---------------------------------------------------------------------------

async function handleEscalate(interaction, caseId) {
  const supportCase = await SupportCase.findOne({ caseId });
  if (!supportCase) return;

  const guild = interaction.guild;
  const guildConfig = await GuildConfig.findOne({ guildId: interaction.guildId });

  // Höchste anwesende Rolle im Voice-Channel ermitteln
  const channel = await guild.channels.fetch(supportCase.voiceChannelId);
  const membersInChannel = [...channel.members.values()];

  let highestIndex = -1; // Index in ROLE_ESCALATION_ORDER (niedrig->hoch)
  for (const member of membersInChannel) {
    for (let i = 0; i < ROLE_ESCALATION_ORDER.length; i++) {
      const roleKey = ROLE_ESCALATION_ORDER[i];
      const roleId = guildConfig?.roles?.[roleKey];
      if (roleId && member.roles.cache.has(roleId) && i > highestIndex) {
        highestIndex = i;
      }
    }
  }

  const nextIndex = highestIndex + 1;
  if (nextIndex >= ROLE_ESCALATION_ORDER.length) {
    return interaction.reply({ content: '⚠️ Es gibt keinen höheren Rang mehr zum Rufen.', ephemeral: true });
  }

  const nextRoleKey = ROLE_ESCALATION_ORDER[nextIndex];
  const nextRoleId = guildConfig?.roles?.[nextRoleKey];

  if (!nextRoleId) {
    return interaction.reply({ content: `⚠️ Die Rolle "${nextRoleKey}" ist im Rollen-Setup noch nicht konfiguriert.`, ephemeral: true });
  }

  await interaction.deferUpdate();
  await channel.send(`📣 <@&${nextRoleId}> wurde zu diesem Support-Fall gerufen.`);

  supportCase.escalatedToRoleKey = nextRoleKey;
  await supportCase.save();
}

// ---------------------------------------------------------------------------
// Admin-Panel: Bestimmten Rang rufen
// ---------------------------------------------------------------------------

async function handleCallSpecificRole(interaction, caseId) {
  const roleOptions = await getConfiguredRoleKeys(interaction.guildId);
  if (!roleOptions.length) {
    return interaction.reply({ content: '⚠️ Es sind noch keine Rollen im Rollen-Setup konfiguriert.', ephemeral: true });
  }
  return interaction.reply({
    content: 'Wähle die Rolle, die gerufen werden soll:',
    components: buildCallRoleSelectRow(roleOptions, caseId),
    ephemeral: true,
  });
}

async function handleCallRoleSelect(interaction, caseId) {
  const roleKey = interaction.values[0];
  const guildConfig = await GuildConfig.findOne({ guildId: interaction.guildId });
  const roleId = resolveRoleId(guildConfig, roleKey);

  const supportCase = await SupportCase.findOne({ caseId });
  if (!supportCase || !roleId) {
    return interaction.update({ content: '⚠️ Rolle konnte nicht aufgelöst werden.', components: [] });
  }

  const channel = await interaction.guild.channels.fetch(supportCase.voiceChannelId);
  await channel.send(`📣 <@&${roleId}> wurde zu diesem Support-Fall gerufen.`);

  supportCase.escalatedToRoleKey = roleKey;
  await supportCase.save();

  await interaction.update({ content: `✅ <@&${roleId}> wurde benachrichtigt.`, components: [] });
}

// ---------------------------------------------------------------------------
// Voice-Channel nach Abschluss/Abbruch löschen
// ---------------------------------------------------------------------------

async function cleanupVoiceChannel(client, supportCase, delayMs = 0) {
  if (!supportCase.voiceChannelId) return;

  setTimeout(async () => {
    try {
      const channel = await client.channels.fetch(supportCase.voiceChannelId);
      await channel.delete();
    } catch (err) {
      // Channel ggf. schon gelöscht
    }
  }, delayMs);
}

// ---------------------------------------------------------------------------
// Voice-State-Tracking: Nutzer verlässt Warteraum -> Fall abbrechen
// ---------------------------------------------------------------------------

async function handleUserLeftWaitingRoom(client, guildId, userId) {
  const supportCase = await SupportCase.findOneAndUpdate(
    { guildId, userId, status: 'open' },
    { $set: { status: 'cancelled', cancelReason: 'Nutzer hat den Warteraum verlassen', closedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (supportCase) await updateNotifyMessage(client, supportCase);
}

// ---------------------------------------------------------------------------
// Gesprächsnotizen (nur fürs Team)
// ---------------------------------------------------------------------------

/** @returns Antworttext */
async function addNote(id, by, text) {
  const saved = await SupportCase.updateOne({ _id: id, 'notes.49': { $exists: false } }, { $push: { notes: { by, text, at: new Date() } } });
  return saved.modifiedCount ? '✅ Notiz gespeichert. Nur das Team sieht sie.' : '❌ Ein Gespräch hat höchstens 50 Notizen.';
}

async function caseNotes(guildId, userId) {
  const cases = await SupportCase.find({ guildId, userId, 'notes.0': { $exists: true } }).sort({ createdAt: -1 }).limit(10);
  const lines = cases.flatMap(c => c.notes.map(n => `<@${n.by}> <t:${Math.floor(n.at / 1000)}:f>\n${n.text}`));
  return new EmbedBuilder().setColor(COLORS.primary).setTitle('📝 Notizen').setDescription(lines.join('\n\n').slice(0, 4000) || 'Noch keine Einträge.');
}

// Im Support-Channel sitzt auch das Mitglied, dem geholfen wird: Es darf die Knöpfe des Teams nicht benutzen
async function forTeam(interaction, caseId, handle) {
  const supportCase = await SupportCase.findOne({ caseId, guildId: interaction.guildId });
  const ownCase = supportCase?.userId === interaction.user.id;
  if (!supportCase || (ownCase && !await isSupporter(interaction.member, await VoiceConfig.findOne({ guildId: interaction.guildId })))) return interaction.reply({ content: '❌ Dafür fehlt dir die Berechtigung.', ephemeral: true });
  return handle(interaction, caseId);
}

async function handleNoteSubmit(interaction, caseId) {
  await interaction.deferReply({ ephemeral: true });
  const supportCase = await SupportCase.findOne({ caseId });
  return interaction.editReply({ content: await addNote(supportCase._id, interaction.user.id, interaction.fields.getTextInputValue('text')) });
}

// ---------------------------------------------------------------------------
// Zuordnung customId → Aktion. Die Fallnummer steht immer am Ende.
// ---------------------------------------------------------------------------

const ROUTES = {
  'modal-close': handleCloseModalSubmit,
  'modal-cancelreason': handleCancelReasonModalSubmit,
  'modal-note': handleNoteSubmit,
  cancelreasonselect: handleCancelReasonSelect,
  callroleselect: handleCallRoleSelect,
  claim: handleClaimCase,
  close: handlePanelClose,
  cancel: handlePanelCancel,
  escalate: handleEscalate,
  callrole: handleCallSpecificRole,
  note: (interaction, caseId) => interaction.showModal(buildNoteModal(caseId)),
};

async function execute(interaction) {
  const rating = /^supportcase-rate(?:modal)?-([a-f0-9]{24})-([1-5])$/.exec(interaction.customId);
  if (rating) return rate(interaction, 'supportcase', rating[1], rating[2]);
  const match = /^supportcase-(.+)-(S-[A-Z]+)$/.exec(interaction.customId);
  const handle = match && ROUTES[match[1]];
  if (handle) return forTeam(interaction, match[2], handle);
}

module.exports = { execute, openCase, handleUserLeftWaitingRoom, addNote, caseNotes };
