'use strict';

/**
 * verifyHandler.js
 * Verify-Button "✅ Verifizieren" (customId "securitysetup-verify-button").
 * Die customId bleibt so, weil bestehende Panels in Discord sie schon tragen.
 * Gibt die Verified-Rolle und entfernt ggf. die Unverified-Rolle, auf Wunsch erst nach einem Captcha.
 */

const {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const SecurityConfig = require('../models/SecurityConfig');
const { newCode, drawCode } = require('../utils/captcha');
const { quarantine } = require('../utils/quarantine');
const { logSecurityEvent } = require('../utils/securityManager');
const { logCatch } = require('../utils/errorLogger');

// Offene Captchas, nur im Speicher: Nach einem Neustart klickt man einfach noch einmal
const captchas = new Map(); // `${guildId}:${userId}` → { code, until, fails }
const CAPTCHA_MS = 10 * 60_000;
const MAX_FAILS = 3;

async function loadVerification(interaction) {
  const cfg = await SecurityConfig.findOne({ guildId: interaction.guild.id });
  if (!cfg?.verification?.enabled || !cfg.verification.verifiedRoleId) return { problem: '❌ Verification ist nicht konfiguriert.' };
  if (interaction.member.roles.cache.has(cfg.verification.verifiedRoleId)) return { problem: '✅ Du bist bereits verifiziert!' };
  return { cfg };
}

/** Gibt die Rolle und liefert den Antworttext. */
async function verify(member, { verifiedRoleId, unverifiedRoleId }) {
  const added = await member.roles.add(verifiedRoleId, 'Verification').catch(logCatch('verifyHandler.add'));
  if (!added) return '❌ Verifikation fehlgeschlagen. Bitte melde dich beim Team.';
  if (unverifiedRoleId) await member.roles.remove(unverifiedRoleId, 'Verification').catch(logCatch('verifyHandler.remove'));
  return '✅ Du wurdest erfolgreich verifiziert! Willkommen auf dem Server.';
}

function captchaMessage(key, fails = 0) {
  const code = newCode();
  captchas.set(key, { code, until: Date.now() + CAPTCHA_MS, fails });
  return {
    content: fails ? `❌ Das war falsch. Versuch ${fails + 1} von ${MAX_FAILS}: Welche fünf Ziffern siehst du?` : '🔎 Welche fünf Ziffern siehst du im Bild?',
    files: [new AttachmentBuilder(drawCode(code), { name: 'captcha.png', description: 'Fünf Ziffern' })],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('verify_code').setLabel('Ziffern eingeben').setStyle(ButtonStyle.Primary))],
  };
}

/** Knopf im Panel. */
async function handleVerifyButton(interaction) {
  await interaction.deferReply({ ephemeral: true });
  try {
    const { cfg, problem } = await loadVerification(interaction);
    if (problem) return interaction.editReply({ content: problem });
    if (cfg.verification.type !== 'captcha') return interaction.editReply({ content: await verify(interaction.member, cfg.verification) });
    const key = `${interaction.guildId}:${interaction.user.id}`;
    // Ein neuer Klick setzt die Fehlversuche nicht zurück
    const open = captchas.get(key);
    return interaction.editReply(captchaMessage(key, open?.until > Date.now() ? open.fails : 0));
  } catch (err) {
    logCatch('verifyHandler')(err);
    return interaction.editReply({ content: '❌ Fehler bei der Verifikation.' }).catch(logCatch('verifyHandler.editReply'));
  }
}

async function punishFailure(interaction, cfg) {
  const action = cfg.verification.captchaFail;
  const { member } = interaction;
  const reason = 'Captcha dreimal falsch';
  if (action === 'quarantine') await quarantine(member, cfg.roles.quarantineRoleId, { by: interaction.client.user.id, reason });
  if (action === 'kick') await member.kick(reason);
  if (action === 'ban') await member.ban({ reason });
  await logSecurityEvent(interaction.guild, cfg, { title: '🔎 Captcha nicht bestanden', description: `${member} (\`${member.id}\`)`, color: 0xfee75c });
}

/** "verify_code" öffnet die Eingabe, "verify_modal" prüft sie. */
async function handleCaptcha(interaction) {
  if (!interaction.isModalSubmit()) {
    return interaction.showModal(new ModalBuilder().setCustomId('verify_modal').setTitle('Verifizierung').addLabelComponents(
      new LabelBuilder().setLabel('Die fünf Ziffern aus dem Bild').setTextInputComponent(new TextInputBuilder().setCustomId('code').setStyle(TextInputStyle.Short).setMinLength(5).setMaxLength(10))));
  }
  await interaction.deferUpdate();
  const { cfg, problem } = await loadVerification(interaction);
  const key = `${interaction.guildId}:${interaction.user.id}`;
  const open = captchas.get(key);
  const answer = (content) => interaction.editReply({ content, files: [], attachments: [], components: [] });
  if (problem) return answer(problem);
  if (!open || open.until < Date.now()) return interaction.editReply({ ...captchaMessage(key), attachments: [] });
  if (interaction.fields.getTextInputValue('code').replace(/\s/g, '') === open.code) {
    captchas.delete(key);
    return answer(await verify(interaction.member, cfg.verification));
  }
  const fails = open.fails + 1;
  if (fails < MAX_FAILS) return interaction.editReply({ ...captchaMessage(key, fails), attachments: [] });
  captchas.delete(key);
  await answer('❌ Dreimal falsch. Bitte melde dich beim Team.');
  return punishFailure(interaction, cfg).catch(logCatch('verifyHandler.fail'));
}

module.exports = { handleVerifyButton, handleCaptcha };
