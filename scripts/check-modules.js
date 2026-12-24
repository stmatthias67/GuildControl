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
const { drawWinners } = require('../utils/engagement');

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

  const winners = await drawWinners(['a', 'b', 'c', 'd'], 3, async (id) => id !== 'd');
  assert.deepStrictEqual(winners.sort(), ['a', 'b', 'c']); // keine Doppelten, nur Berechtigte
  assert.deepStrictEqual(await drawWinners([], 2, async () => true), []);

  console.log('✅ Casino, Custom Commands und Giveaways rechnen richtig');
}

main().then(() => process.exit(0), (err) => { console.error('❌', err); process.exit(1); });
