'use strict';

/**
 * panelRepost.js
 * Zentrale Funktionen, um öffentliche Panels (Ticket-Erstellen-Nachricht,
 * Bewerbungs-"Bewerben"-Buttons) auf Anforderung NEU zu posten:
 * alte Nachricht löschen (falls vorhanden), neue Nachricht senden, IDs speichern.
 *
 * Bewusst KEIN automatisches Editieren der bestehenden Nachricht bei jeder
 * Config-Änderung — der Admin muss aktiv über die Website/den Bot auf
 * "Panel neu posten" klicken, damit im Kanal sichtbar eine frische Nachricht
 * erscheint (wie bei vielen bekannten Ticket-Bots üblich).
 */

const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');

const TicketConfig = require('../models/TicketConfig');
const ApplicationConfig = require('../models/ApplicationConfig');
const SecurityConfig = require('../models/SecurityConfig');
const VoiceConfig = require('../models/VoiceConfig');
const { buildDutyPanel } = require('./duty');
const { buildClubPanel } = require('./teamRequests');
const { getCommunity, forgetCommunity } = require('./communityConfig');
const { logCatch } = require('./errorLogger');

/** Das Haupt-Panel im Erstell-Channel, mit allen Kategorien. */
const mainPanel = (cfg) => ({
  title: '🎫 Ticket erstellen',
  description: 'Wähle eine Kategorie aus dem Menü um ein Ticket zu erstellen.\nUnser Team hilft dir so schnell wie möglich!',
  channelId: cfg.createChannelId,
  style: 'menu',
  categoryIds: [],
});

function buildTicketPanel(cfg, panel) {
  const categories = cfg.categories.filter((c) => !panel.categoryIds.length || panel.categoryIds.includes(c.id)).slice(0, 25);
  if (!categories.length) throw new Error('Keine Ticket-Kategorien konfiguriert');
  const embed = new EmbedBuilder()
    .setTitle(panel.title || '🎫 Ticket erstellen')
    .setColor(parseInt((panel.color || '#5865f2').slice(1), 16));
  if (panel.description) embed.setDescription(panel.description);
  if (cfg.maxTicketsPerUser > 0) embed.setFooter({ text: `Du kannst nur ${cfg.maxTicketsPerUser} offene(s) Ticket(s) gleichzeitig haben.` });

  if (panel.style === 'buttons') {
    const buttons = categories.map((c) => {
      const button = new ButtonBuilder().setCustomId(`ticket-open-${c.id}`).setLabel(c.label.slice(0, 80)).setStyle(ButtonStyle.Primary);
      return c.emoji ? button.setEmoji(c.emoji) : button;
    });
    const rows = [];
    for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
    return { embeds: [embed], components: rows };
  }
  const options = categories.map((c) =>
    new StringSelectMenuOptionBuilder()
      .setLabel(c.label)
      .setDescription(c.description?.slice(0, 100) || undefined)
      .setValue(c.id)
      .setEmoji(c.emoji || undefined)
  );
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('ticket-create-menu').setPlaceholder('Ticket-Art auswählen…').addOptions(options))] };
}

/**
 * Postet ein Ticket-Panel neu und löscht seine vorherige Nachricht.
 * Ohne panelId das Haupt-Panel im Erstell-Channel.
 */
async function repostTicketPanel(client, guildId, panelId = null) {
  const cfg = await TicketConfig.findOne({ guildId });
  if (!cfg) throw new Error('TicketConfig nicht gefunden');
  const panel = panelId ? cfg.panels.find((p) => p.id === panelId) : mainPanel(cfg);
  if (!panel) throw new Error('Panel nicht gefunden');
  if (!panel.channelId) throw new Error('Kein Channel für das Panel eingestellt');

  const guild = await client.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(panel.channelId).catch(logCatch('panelRepost.fetch'));
  if (!channel) throw new Error('Channel des Panels nicht gefunden');

  const old = panelId ? cfg.panelMessages?.[panelId] : { channelId: cfg.panelChannelId, messageId: cfg.panelMessageId };
  const sent = await channel.send(buildTicketPanel(cfg, panel)); // zuerst senden: schlägt das fehl, bleibt das alte Panel stehen
  if (old?.channelId && old.messageId) {
    await guild.channels.cache.get(old.channelId)?.messages.delete(old.messageId).catch(logCatch('panelRepost.delete'));
  }
  await TicketConfig.updateOne({ guildId }, { $set: panelId
    ? { [`panelMessages.${panelId}`]: { channelId: channel.id, messageId: sent.id } }
    : { panelChannelId: channel.id, panelMessageId: sent.id } });
  return { channelId: channel.id, messageId: sent.id };
}

function buildApplyButtonEmbed(form) {
  return new EmbedBuilder()
    .setTitle(`${form.emoji || '📋'} ${form.label}`)
    .setDescription(form.description || 'Bewirb dich jetzt über den Button unten!')
    .setColor(0x9b59b6);
}

function buildApplyButtonComponents(form) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`application-apply-${form.formId}`)
        .setLabel('Jetzt bewerben')
        .setStyle(ButtonStyle.Success)
        .setEmoji('📝')
        .setDisabled(!form.active || form.closed)
    ),
  ];
}

/**
 * Postet den "Bewerben"-Button für ein einzelnes Formular neu.
 * Löscht die vorherige Nachricht, falls noch vorhanden (statt sie zu editieren).
 */
async function repostApplicationForm(client, guildId, formId) {
  const cfg = await ApplicationConfig.findOne({ guildId });
  if (!cfg) throw new Error('ApplicationConfig nicht gefunden');

  const form = cfg.forms.find((f) => f.formId === formId);
  if (!form) throw new Error(`Formular "${formId}" nicht gefunden`);
  if (!form.buttonChannelId) throw new Error('Kein Button-Kanal für dieses Formular konfiguriert');

  const guild = await client.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(form.buttonChannelId).catch(logCatch('panelRepost.fetch'));
  if (!channel) throw new Error('Button-Kanal nicht gefunden');

  // Alte Nachricht löschen, falls noch vorhanden
  if (form.buttonMessageId) {
    try {
      const oldMessage = await channel.messages.fetch(form.buttonMessageId).catch(logCatch('panelRepost.fetch'));
      if (oldMessage) await oldMessage.delete().catch(logCatch('panelRepost.delete'));
    } catch (err) {
      console.error('[panelRepost] Fehler beim Löschen des alten Bewerbungs-Buttons:', err.message);
    }
  }

  const sent = await channel.send({
    embeds: [buildApplyButtonEmbed(form)],
    components: buildApplyButtonComponents(form),
  });

  form.buttonMessageId = sent.id;
  await cfg.save();

  return { channelId: channel.id, messageId: sent.id };
}

// customId bleibt aus Kompatibilität mit bereits geposteten Panels (Handler: interactions/verifyHandler.js)
const VERIFY_BUTTON_ID = 'securitysetup-verify-button';

/**
 * Postet das Verify-Panel neu in verification.channelId.
 * Die Message-ID wird nicht gespeichert (kein Schema-Feld); das alte Panel wird
 * stattdessen an seinem Button unter den letzten 50 Nachrichten des Bots erkannt.
 */
async function repostVerifyPanel(client, guildId) {
  const cfg = await SecurityConfig.findOne({ guildId });
  if (!cfg) throw new Error('SecurityConfig nicht gefunden');
  const v = cfg.verification || {};
  if (!v.enabled) throw new Error('Verifikation ist nicht aktiviert');
  if (!v.channelId || !v.verifiedRoleId) throw new Error('Kein Verify-Kanal oder keine Verified-Rolle konfiguriert');

  const guild = await client.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(v.channelId).catch(logCatch('panelRepost.fetch'));
  if (!channel) throw new Error('Verify-Kanal nicht gefunden');

  // Altes Verify-Panel des Bots löschen, falls noch vorhanden
  try {
    const recent = await channel.messages.fetch({ limit: 50 }).catch(logCatch('panelRepost.fetch'));
    const old = recent?.filter((m) =>
      m.author.id === client.user.id &&
      m.components.some((row) => row.components.some((c) => c.customId === VERIFY_BUTTON_ID))
    );
    for (const m of old?.values() ?? []) await m.delete().catch(logCatch('panelRepost.delete'));
  } catch (err) {
    console.error('[panelRepost] Fehler beim Löschen des alten Verify-Panels:', err.message);
  }

  const sent = await channel.send({
    embeds: [
      new EmbedBuilder()
        .setTitle('✅ Server Verifikation')
        .setDescription(v.message || 'Klicke auf den Button um dich zu verifizieren und Zugang zum Server zu erhalten.')
        .setColor(0x57f287)
        .setFooter({ text: guild.name })
        .setTimestamp(),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(VERIFY_BUTTON_ID)
          .setLabel('✅ Verifizieren')
          .setStyle(ButtonStyle.Success)
      ),
    ],
  });

  return { channelId: channel.id, messageId: sent.id };
}

/** Postet ein Panel mit einem Knopf, das alte (unter den letzten 50 Nachrichten) verschwindet. */
async function repostButtonPanel(client, guildId, channelId, customId, panel) {
  const channel = await client.channels.fetch(channelId);
  if (channel?.guildId !== guildId) throw new Error('Channel für das Panel nicht gefunden');
  const recent = await channel.messages.fetch({ limit: 50 });
  for (const m of recent.values()) {
    if (m.author.id === client.user.id && m.components.some((row) => row.components?.some((c) => c.customId === customId))) await m.delete().catch(logCatch('panelRepost.delete'));
  }
  const sent = await channel.send(panel);
  return { channelId: channel.id, messageId: sent.id };
}

async function repostDutyPanel(client, guildId) {
  const cfg = await VoiceConfig.findOne({ guildId });
  if (!cfg?.duty.enabled || !cfg.duty.channelId) throw new Error('Dienst-Modus oder Channel ist nicht eingestellt');
  return repostButtonPanel(client, guildId, cfg.duty.channelId, 'duty_on', buildDutyPanel());
}

async function repostClubPanel(client, guildId) {
  forgetCommunity(guildId); // gerade erst gespeichert
  const { club } = await getCommunity(guildId);
  if (!club.enabled || !club.panelChannelId || !club.questions.length) throw new Error('Registrierung, Channel oder Fragen sind nicht eingestellt');
  return repostButtonPanel(client, guildId, club.panelChannelId, 'request_club', buildClubPanel(club));
}

module.exports = {
  repostClubPanel,
  repostDutyPanel,
  repostTicketPanel,
  repostApplicationForm,
  repostVerifyPanel,
};