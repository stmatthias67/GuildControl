'use strict';

/**
 * messageTemplate.js
 * Texte und Embeds aus dem Dashboard in Discord-Nachrichten umwandeln (Welcome, Custom Commands).
 */

const { EmbedBuilder } = require('discord.js');

const isUrl = (s) => typeof s === 'string' && /^https?:\/\/\S+$/i.test(s) && URL.canParse(s);

/** Ersetzt {user}, {username}, {server} und {membercount}. Unbekannte Platzhalter bleiben stehen. */
function fillPlaceholders(text, vars, max = 2000) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (all, key) => vars[key] ?? all).slice(0, max);
}

/** Baut ein Embed aus den Dashboard-Feldern oder liefert null, wenn es keinen Inhalt hätte. */
function buildEmbed(cfg, vars) {
  const title = fillPlaceholders(cfg.title, vars, 256);
  const description = fillPlaceholders(cfg.description, vars, 4096);
  const footer = fillPlaceholders(cfg.footer, vars, 2048);
  if (!title && !description && !isUrl(cfg.image)) return null;

  const embed = new EmbedBuilder().setColor(/^#[0-9a-f]{6}$/i.test(cfg.color ?? '') ? cfg.color : 0x5865f2);
  if (title) embed.setTitle(title);
  if (description) embed.setDescription(description);
  if (footer) embed.setFooter({ text: footer });
  if (isUrl(cfg.image)) embed.setImage(cfg.image);
  if (isUrl(cfg.thumbnail)) embed.setThumbnail(cfg.thumbnail);
  return embed;
}

module.exports = { fillPlaceholders, buildEmbed };
