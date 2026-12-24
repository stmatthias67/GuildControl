'use strict';

/**
 * i18n.js
 * Übersetzt fertige deutsche Bot-Texte. Der Code bleibt deutsch, die Übersetzungen stehen in locales/<Sprache>.js
 * als "deutscher Text": "Übersetzung". {} steht für eingesetzte Werte, in derselben Reihenfolge wie im Original;
 * {1}, {2} … erlauben in der Übersetzung eine andere Reihenfolge.
 * Texte ohne Eintrag bleiben deutsch, scripts/check-i18n.js zeigt, welche fehlen.
 */

const DICTIONARIES = { en: require('../locales/en') };

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const PLACEHOLDER = /\{(\w*)\}/g; // {}, {1} oder mit Namen wie {user}
const letters = (s) => s.replace(PLACEHOLDER, '').match(/\p{L}/gu)?.length ?? 0;

function compile(dictionary) {
  const exact = new Map();
  const patterns = [];
  const fragments = []; // Anhängsel mit Leerzeichen davor wie " · noch 3", die mitten in einer Zeile stehen

  const add = (source, target) => {
    if (!source.match(PLACEHOLDER)) { exact.set(source, target); return; }
    if (letters(source) < 3) return; // nur Platzhalter: würde auf jeden Text passen
    const parts = source.split(PLACEHOLDER).filter((_, i) => i % 2 === 0);
    // Einzeiler dürfen nicht über Zeilen hinweg passen, sonst schlucken sie den Rest des Textes
    const body = parts.map(escapeRegex).join(source.includes('\n') ? '([\\s\\S]*?)' : '([^\\n]*?)');
    if (source.startsWith(' ') && source.includes('{}')) fragments.push({ regex: new RegExp(parts.map(escapeRegex).join('(\\S+)'), 'g'), target });
    patterns.push({ regex: new RegExp(`^${body}$`), target, weight: letters(source) });
  };

  for (const [key, value] of Object.entries(dictionary)) {
    const source = key.replace(/^\n+|\n+$/g, '');
    const target = value.replace(/^\n+|\n+$/g, '');
    add(source, target);
    // Mehrzeiliges zusätzlich Zeile für Zeile, falls der Bot davor oder danach noch etwas anhängt
    const [from, to] = [source.split('\n'), target.split('\n')];
    if (from.length > 1 && from.length === to.length) from.forEach((line, i) => line && add(line, to[i]));
  }
  // Der genaueste Text zuerst, sonst gewinnt z. B. "{} Stimmen" vor "Umfrage beendet: {} Stimmen".
  patterns.sort((a, b) => b.weight - a.weight);
  return { exact, patterns, fragments };
}

const compiled = Object.fromEntries(Object.entries(DICTIONARIES).map(([lang, d]) => [lang, compile(d)]));

function lookup(text, dictionary) {
  if (dictionary.exact.has(text)) return dictionary.exact.get(text);
  for (const { regex, target } of dictionary.patterns) {
    const match = regex.exec(text);
    if (!match) continue;
    let i = 0;
    return target.replace(PLACEHOLDER, (_, n) => {
      const value = match[/^\d+$/.test(n) ? Number(n) : ++i] ?? '';
      return lookup(value, dictionary) ?? value; // auch der eingesetzte Teil kann ein Bot-Text sein
    });
  }
  return null;
}

/** Ganzer Text zuerst, sonst Zeile für Zeile (viele Embeds sind aus Zeilen zusammengesetzt). */
function translate(text, lang) {
  const dictionary = compiled[lang];
  if (!dictionary || typeof text !== 'string' || !text) return text;
  const whole = lookup(text, dictionary);
  if (whole !== null) return whole;
  return text.split('\n').map((line) => (line && lookup(line, dictionary))
    || dictionary.fragments.reduce((out, { regex, target }) => out.replace(regex, (_, value) => target.replace(PLACEHOLDER, value)), line)).join('\n');
}

/** Ergänzt die englischen Beschreibungen eines Slash-Commands. Discord zeigt sie nach der Sprache des Nutzers an. */
function localizeCommand(json) {
  const walk = (node) => {
    const out = { ...node };
    const text = node.description && translate(node.description, 'en');
    if (text && text !== node.description) out.description_localizations = { 'en-US': text, 'en-GB': text };
    if (node.options) out.options = node.options.map(walk);
    if (node.choices) {
      out.choices = node.choices.map((c) => {
        const name = translate(c.name, 'en');
        return name === c.name ? c : { ...c, name_localizations: { 'en-US': name, 'en-GB': name } };
      });
    }
    return out;
  };
  return walk(json);
}

module.exports = { localizeCommand, translate, LANGUAGES: Object.keys(DICTIONARIES) };
