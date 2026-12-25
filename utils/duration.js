'use strict';

const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

/** "10m", "2h" oder "1d 12h" → Millisekunden, sonst null. */
function parseDuration(input) {
  const text = String(input ?? '').toLowerCase().replace(/\s+/g, '');
  if (!/^(\d{1,5}[smhdw])+$/.test(text)) return null;
  let ms = 0;
  for (const [, value, unit] of text.matchAll(/(\d+)([smhdw])/g)) ms += Number(value) * UNITS[unit];
  return ms || null;
}

function formatDuration(ms) {
  const parts = [];
  for (const unit of ['d', 'h', 'm', 's']) {
    const value = Math.floor(ms / UNITS[unit]);
    if (value) parts.push(`${value}${unit}`);
    ms %= UNITS[unit];
  }
  return parts.join(' ') || '0s';
}

module.exports = { UNITS, parseDuration, formatDuration };
