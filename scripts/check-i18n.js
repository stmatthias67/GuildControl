'use strict';

/**
 * check-i18n.js
 * Listet deutsche Bot-Texte auf, die in locales/en.js noch fehlen, und Übersetzungen, die niemand mehr braucht.
 *
 * Ausführen mit: node scripts/check-i18n.js
 */

const fs = require('fs');
const path = require('path');
const dictionary = require('../locales/en');

const ROOT = path.join(__dirname, '..');
const DIRS = ['commands', 'events', 'interactions', 'utils'];
const SKIP = ['webhookServer.js', 'teamRoles.js', 'rolePermissions.js', 'heartbeat.js', 'i18n.js']; // gehen nicht an Server-Mitglieder
const GERMAN = /[äöüß]|\b(der|die|das|den|dem|ein|eine|einen|kein|keine|nicht|ist|sind|hat|und|oder|für|von|auf|mit|wurde|bitte|du|dein|deine|dich|dir|wähle|alle|aus|bis|noch|beim|zum|zur|im|am|an|ab|Grund|Benutzer|Mitglied|Mitglieder|Kanal|Rolle|Nachricht|Fehler|Gesamt|Schließen|Ablehnen|Annehmen|Abbrechen|Einsatz|Gewinn|Stufe|Anzahl|Dauer|Titel|Farbe|Beschreibung|Seite|Weiter|Antworten|Stimmen|Offen|Bearbeitung|Erledigt|Notiz|Gemeldet|Einladungen|Beitritte|Austritte|Aktion|Bestrafung|Reaktion|Menschen|Nutzer|Termin|Entscheidung|Bewerbung|Meldung|dir|geht|gekauft|Geld|Preis|Kontostand|wieder|Sonntag|Montag|erreicht|Uhr|aktiv|geschlossen|Strafe|bekommst)\b/i;
// Texte, die nur in Logs, Discord-Audit-Gründen oder Fehlern für Entwickler landen
const INTERNAL = /console\.|throw new|new Error|logCatch|logCriticalError|catch\(|require\(|_REGEX/;

/** Findet String- und Template-Literale. ${…} wird zu {}, Strings darin kommen einzeln dazu. */
function literals(code) {
  const found = [];
  const lineOf = (i) => code.slice(code.lastIndexOf('\n', i) + 1, code.indexOf('\n', i));
  const unescape = (s) => s.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');

  function readTemplate(i) {
    let text = '';
    const start = i;
    for (i++; code[i] !== '`'; i++) {
      if (code[i] === '\\') text += code[i] + code[++i];
      else if (code[i] === '$' && code[i + 1] === '{') { text += '{}'; i = scan(i + 2, true); }
      else text += code[i];
    }
    found.push({ text: unescape(text), line: lineOf(start) });
    return i;
  }

  function scan(i, inTemplate) {
    for (let depth = 0; i < code.length; i++) {
      const c = code[i];
      if (c === '/' && code[i + 1] === '/') i = code.indexOf('\n', i) - 1 < i ? code.length : code.indexOf('\n', i);
      else if (c === '/' && code[i + 1] === '*') i = code.indexOf('*/', i) + 1;
      else if (c === '/' && /[(,=:[!&|?{};\n]\s*$/.test(code.slice(Math.max(0, i - 5), i))) { // Regex-Literal
        for (let inClass = false, j = i + 1; code[j] !== '\n'; j++) {
          if (code[j] === '\\') j++;
          else if (code[j] === '[') inClass = true;
          else if (code[j] === ']') inClass = false;
          else if (code[j] === '/' && !inClass) { i = j; break; }
        }
      } else if (c === "'" || c === '"') {
        const start = i;
        for (i++; code[i] !== c; i++) if (code[i] === '\\') i++;
        found.push({ text: unescape(code.slice(start + 1, i)), line: lineOf(start) });
      } else if (c === '`') i = readTemplate(i);
      else if (inTemplate && c === '{') depth++;
      else if (inTemplate && c === '}' && depth-- === 0) return i;
    }
    return i;
  }

  scan(0, false);
  return found;
}

const used = new Set();
const missing = new Map();
for (const dir of DIRS) {
  for (const file of fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js') && !SKIP.includes(f))) {
    for (const { text, line } of literals(fs.readFileSync(path.join(ROOT, dir, file), 'utf8').replace(/\r\n/g, '\n'))) {
      used.add(text);
      if (text in dictionary || INTERNAL.test(line) || !GERMAN.test(text)) continue;
      if (/^[a-z]+$/.test(text)) continue; // Namen von Optionen und Feldern
      if (!missing.has(text)) missing.set(text, `${dir}/${file}`);
    }
  }
}

const open = [...missing];
for (const [text, file] of open) console.log(`fehlt  ${file}: ${JSON.stringify(text)}`);
const unused = Object.keys(dictionary).filter((text) => !used.has(text));
for (const text of unused) console.log(`unbenutzt: ${JSON.stringify(text)}`);
if (open.length || unused.length) process.exit(1);
console.log(`✅ Alle Bot-Texte sind übersetzt (${Object.keys(dictionary).length})`);
