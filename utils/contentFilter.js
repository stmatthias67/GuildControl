'use strict';

/**
 * contentFilter.js
 * AutoMod für Nachrichten-Inhalte: Wort-Filter und Schutz vor Betrugs-Links.
 */

const {
  getConfig, hasBypass, applyPunishment, logSecurityEvent, autoModCatch,
} = require('./securityManager');
const { every } = require('./scheduler');

// Öffentliche Liste bekannter Discord-Betrugsseiten, gepflegt auf GitHub (Discord-AntiScam/scam-links).
const SCAM_LIST_URL = 'https://raw.githubusercontent.com/Discord-AntiScam/scam-links/main/list.json';
const REFRESH_MS = 6 * 60 * 60_000;
// Schutz gegen einen Fehler in der fremden Liste: Diese Seiten gelten nie als Betrug.
const NEVER_SCAM = ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'youtube.com', 'youtu.be', 'google.com', 'github.com', 'twitch.tv'];

let scamDomains = new Set();

async function refreshScamList() {
  const res = await fetch(SCAM_LIST_URL, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Phishing-Liste: HTTP ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list) || list.length < 1000) throw new Error('Phishing-Liste hat ein unerwartetes Format');
  scamDomains = new Set(list.filter((d) => typeof d === 'string').map((d) => d.toLowerCase()));
  console.log(`[contentFilter] ${scamDomains.size} Betrugs-Domains geladen`);
}

/** Bei einem Fehler bleibt die letzte Liste gültig. */
const initScamList = () => every(REFRESH_MS, 'contentFilter.scamList', refreshScamList);

const DOMAIN_REGEX = /(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}/g;

/** Erste gesperrte Domain im Text, auch wenn nur eine Unterseite davon verlinkt ist. */
function findScamDomain(content, ownDomains = [], publicDomains = scamDomains) {
  for (const host of content.toLowerCase().match(DOMAIN_REGEX) ?? []) {
    const labels = host.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
      const domain = labels.slice(i).join('.');
      if (ownDomains.includes(domain)) return domain;
      if (publicDomains.has(domain) && !NEVER_SCAM.includes(domain)) return domain;
    }
  }
  return null;
}

/** Erstes verbotenes Wort im Text. "wort" trifft nur das ganze Wort, "wort*" auch Wörter, die so anfangen. */
function findBlockedWord(content, list) {
  const words = content.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
  const text = ` ${words.join(' ')} `;
  return list.find((entry) => {
    const open = entry.endsWith('*');
    const needle = (entry.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
    return needle && text.includes(open ? ` ${needle}` : ` ${needle} `);
  }) ?? null;
}

async function block(message, cfg, punishment, reason, log) {
  await message.delete().catch(autoModCatch('contentFilter.delete', message.guild.id));
  await applyPunishment(message.member, punishment, `AutoMod: ${reason}`, cfg);
  await logSecurityEvent(message.guild, cfg, {
    ...log,
    fields: [
      { name: 'User', value: `${message.author} (\`${message.author.id}\`)`, inline: true },
      { name: 'Kanal', value: `<#${message.channel.id}>`, inline: true },
      { name: 'Bestrafung', value: punishment?.type ?? 'keine', inline: true },
    ],
  });
  return true;
}

/** @returns {Promise<boolean>} true, wenn die Nachricht gelöscht wurde */
async function checkContent(message) {
  const cfg = await getConfig(message.guild.id);
  if (!cfg.enabled || !message.member || hasBypass(message.member, cfg)) return false;

  const domain = cfg.phishing?.enabled && findScamDomain(message.content, cfg.phishing.blockedDomains);
  if (domain) {
    return block(message, cfg, cfg.phishing.punishment, 'Betrugs-Link', {
      title: '🎣 Betrugs-Link gelöscht',
      description: `Die Nachricht enthielt eine gesperrte Seite: \`${domain}\``,
    });
  }
  const word = cfg.words?.enabled && findBlockedWord(message.content, cfg.words.list);
  if (word) {
    return block(message, cfg, cfg.words.punishment, 'Verbotenes Wort', {
      title: '🤬 Verbotenes Wort gelöscht',
      description: `Treffer: ||${word}||`,
      color: 0xfee75c,
    });
  }
  return false;
}

module.exports = { initScamList, findScamDomain, findBlockedWord, checkContent };
