'use strict';

/** Regeln für Giveaways ohne Discord und Datenbank: Bedingungen, Lose, Ziehung, Wiederholung. */

const { createHash, createHmac, randomBytes } = require('node:crypto');
const { UNITS } = require('./duration');
const { zonedParts, zonedToDate } = require('./zonedTime');

const newSeed = () => {
  const seed = randomBytes(32).toString('hex');
  return { seed, seedHash: createHash('sha256').update(seed).digest('hex') };
};

/** Welche Bedingung fehlt? null = darf teilnehmen. */
function missingCondition({ roleIds, joinedAt, createdAt, level }, conditions, now = Date.now()) {
  const olderThan = (date, days) => !days || (date && now - date.getTime() >= days * UNITS.d);
  if (conditions.blockedRoleIds.some((id) => roleIds.includes(id))) return 'blockedRole';
  if (conditions.roleIds.length && !conditions.roleIds.some((id) => roleIds.includes(id))) return 'role';
  if (level < conditions.level) return 'level';
  if (!olderThan(joinedAt, conditions.memberDays)) return 'memberDays';
  return olderThan(createdAt, conditions.accountDays) ? null : 'accountDays';
}

const ticketsOf = (roleIds, bonus) => 1 + bonus.filter((b) => roleIds.includes(b.roleId)).reduce((sum, b) => sum + b.tickets, 0);

/**
 * Zieht `count` verschiedene Gewinner. Nachrechnen geht so: Topf nach User-ID sortieren, Lose hintereinander legen,
 * HMAC-SHA256(Schlüssel, "Runde:Platz") als Zahl modulo Anzahl der Lose ergibt das Los. Wer gewinnt, verlässt den Topf.
 */
function draw(pool, count, seed, round) {
  const left = [...pool].sort((a, b) => (a.userId < b.userId ? -1 : 1));
  const winners = [];
  while (left.length && winners.length < count) {
    const total = left.reduce((sum, e) => sum + e.tickets, 0);
    const digest = createHmac('sha256', seed).update(`${round}:${winners.length + 1}`).digest('hex');
    let ticket = Number(BigInt(`0x${digest}`) % BigInt(total));
    const index = left.findIndex((e) => (ticket -= e.tickets) < 0);
    winners.push(left.splice(index, 1)[0].userId);
  }
  return winners;
}

/** Nächster Start einer Wiederholung zur gleichen Ortszeit, immer in der Zukunft. Am 31. gilt in kurzen Monaten der letzte Tag. */
function nextRun(from, repeat, timeZone, now = new Date()) {
  const start = zonedParts(from, timeZone);
  for (let i = 1; ; i++) {
    let next;
    if (repeat === 'monthly') {
      const lastDay = new Date(Date.UTC(start.year, start.month - 1 + i + 1, 0)).getUTCDate();
      const month = new Date(Date.UTC(start.year, start.month - 1 + i, 1));
      next = zonedToDate(month.getUTCFullYear(), month.getUTCMonth() + 1, Math.min(start.day, lastDay), start.hour, start.minute, timeZone);
    } else {
      const day = new Date(Date.UTC(start.year, start.month - 1, start.day + i * (repeat === 'weekly' ? 7 : 1)));
      next = zonedToDate(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), start.hour, start.minute, timeZone);
    }
    if (next > now) return next;
  }
}

module.exports = { draw, missingCondition, newSeed, nextRun, ticketsOf };
