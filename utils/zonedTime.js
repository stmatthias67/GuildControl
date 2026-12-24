'use strict';

const DEFAULT_TIME_ZONE = 'Europe/Berlin';

/** Uhrzeit-Bestandteile in einer Zeitzone. Nicht die Serverzeit nehmen: Hoster laufen meist auf UTC. */
function zonedParts(date, timeZone = DEFAULT_TIME_ZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(date).map((p) => [p.type, Number(p.value)])
  );
  const { year, month, day, hour, minute } = parts;
  return { year, month, day, hour, minute, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** Ortszeit in einer Zeitzone → Date, oder null bei ungültigem Datum (z. B. 31.02.). */
function zonedToDate(year, month, day, hour, minute, timeZone = DEFAULT_TIME_ZONE) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wall);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59) return null;
  let time = wall;
  // Zweiter Durchlauf, weil sich der Abstand zu UTC rund um die Zeitumstellung ändert.
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(time), timeZone);
    time += wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return new Date(time);
}

module.exports = { DEFAULT_TIME_ZONE, zonedParts, zonedToDate };
