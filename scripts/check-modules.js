'use strict';

/**
 * check-modules.js
 * Prüft ohne Discord und ohne Datenbank die Logik von Casino, Custom Commands und Giveaways.
 *
 * Ausführen mit: node scripts/check-modules.js
 */

const assert = require('assert');
const eco = require('../utils/economy');
const { matchesTrigger, findCommand, buildResponse } = require('../utils/customCommands');
const { createHash } = require('node:crypto');
const { draw, missingCondition, newSeed, nextRun, ticketsOf } = require('../utils/giveawayRules');

const hand = (...ranks) => ranks.map((rank) => ({ rank, suit: '♠' }));

async function main() {
  assert.strictEqual(eco.newDeck().length, 52);
  assert.strictEqual(eco.handValue(hand('A', 'K')), 21);
  assert.strictEqual(eco.handValue(hand('A', 'A', '9')), 21);
  assert.strictEqual(eco.blackjackPayout(hand('A', 'K'), hand('9', '9'), 10), 25);
  assert.strictEqual(eco.blackjackPayout(hand('K', 'Q', '5'), hand('K', '6', '9'), 10), 0); // selbst überkauft verliert immer
  assert.strictEqual(eco.blackjackPayout(hand('10', '9'), hand('K', '9'), 10), 10);
  assert.strictEqual(eco.roulettePayout('gerade', 0, 10), 0);
  assert.strictEqual(eco.roulettePayout('17', 17, 10), 360);
  assert.strictEqual(eco.roulettePayout('rot', 1, 10), 20);
  assert.strictEqual(eco.slotsPayout(['a', 'a', 'a'], 10), 100);
  assert.strictEqual(eco.slotsPayout(['a', 'b', 'c'], 10), 0);

  assert.strictEqual(matchesTrigger('na Moin zusammen', 'moin'), true);
  assert.strictEqual(matchesTrigger('Moinsen', 'moin'), false); // nur ganze Wörter
  const commands = [
    { name: 'regeln', type: 'prefix', triggers: [] },
    { name: 'gruss', type: 'auto', triggers: ['moin'] },
  ];
  assert.strictEqual(findCommand(commands, '!regeln bitte').name, 'regeln');
  assert.strictEqual(findCommand(commands, 'moin!').name, 'gruss');
  assert.strictEqual(findCommand(commands, '!gibtsnicht'), undefined);
  const member = { id: '1', toString: () => '<@1>', user: { username: 'Alice' }, guild: { name: 'Test', memberCount: 3 } };
  const reply = buildResponse({ response: { type: 'text', text: '{user} {username} {server} {membercount}' } }, member);
  assert.strictEqual(reply.content, '<@1> Alice Test 3');

  // Giveaways: nachrechenbar, keine Doppelten, Lose zählen
  const pool = ['c', 'a', 'b'].map((userId) => ({ userId, tickets: 1 }));
  assert.deepStrictEqual(draw(pool, 9, 'schluessel', 1).sort(), ['a', 'b', 'c']);
  assert.deepStrictEqual(draw(pool, 2, 'schluessel', 1), draw([...pool].reverse(), 2, 'schluessel', 1)); // Reihenfolge der Teilnahme ist egal
  assert.deepStrictEqual(draw([], 2, 'schluessel', 1), []);
  const heavy = Array.from({ length: 2000 }, (_, round) => draw([{ userId: 'a', tickets: 3 }, { userId: 'b', tickets: 1 }], 1, 's', round)[0]).filter((id) => id === 'a').length;
  assert.ok(heavy > 1400 && heavy < 1600, `3 von 4 Losen gewinnen etwa 1500 von 2000 Mal, nicht ${heavy}`);
  const { seed, seedHash } = newSeed();
  assert.strictEqual(createHash('sha256').update(seed).digest('hex'), seedHash);
  assert.strictEqual(ticketsOf(['x', 'y'], [{ roleId: 'x', tickets: 2 }, { roleId: 'z', tickets: 5 }]), 3);

  const day = 86_400_000;
  const rules = { roleIds: ['vip'], blockedRoleIds: ['bann'], level: 5, memberDays: 7, accountDays: 0 };
  const person = { roleIds: ['vip'], joinedAt: new Date(0), createdAt: new Date(0), level: 5 };
  const missing = (change) => missingCondition({ ...person, ...change }, rules, 10 * day);
  assert.deepStrictEqual(
    [{}, { roleIds: ['vip', 'bann'] }, { roleIds: [] }, { level: 4 }, { joinedAt: new Date(4 * day) }, { joinedAt: null }].map(missing),
    [null, 'blockedRole', 'role', 'level', 'memberDays', 'memberDays'],
  );

  // Wiederholung: gleiche Ortszeit über die Zeitumstellung, nie in der Vergangenheit, Monatsende
  const iso = (from, repeat, now = from) => nextRun(new Date(from), repeat, 'Europe/Berlin', new Date(now)).toISOString();
  assert.strictEqual(iso('2027-03-27T18:00:00Z', 'daily'), '2027-03-28T17:00:00.000Z');
  assert.strictEqual(iso('2027-01-01T18:00:00Z', 'weekly', '2027-01-20T00:00:00Z'), '2027-01-22T18:00:00.000Z');
  assert.strictEqual(iso('2027-01-31T18:00:00Z', 'monthly'), '2027-02-28T18:00:00.000Z');

  console.log('✅ Casino, Custom Commands und Giveaways rechnen richtig');
}

main().then(() => process.exit(0), (err) => { console.error('❌', err); process.exit(1); });
