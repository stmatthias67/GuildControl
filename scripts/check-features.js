'use strict';

/**
 * check-features.js
 * Prüft ohne Discord und ohne Datenbank Sprache, Zeitzonen, Schutz, Einladungen und Wochen-Report.
 *
 * Ausführen mit: node scripts/check-features.js
 */

const assert = require('assert');
const { translate, localizeCommand } = require('../utils/i18n');
const { applySettings } = require('../utils/guildContext');
const { zonedToDate, zonedParts } = require('../utils/zonedTime');
const { findBlockedWord, findScamDomain } = require('../utils/contentFilter');
const { countActions } = require('../utils/guard');
const { findUsedInvite } = require('../utils/invites');
const { isDue } = require('../utils/weeklyReport');
const { COLORS } = require('../utils/uiTheme');
const { computeValue } = require('../utils/statsUpdater');
const { mayLockdown } = require('../commands/lockdown');
const { planLockdown } = require('../utils/securityManager');
const { Client, PermissionFlagsBits: P } = require('discord.js');
const { countMessage, flush } = require('../utils/dailyStats');
const DailyStat = require('../models/DailyStat');
const User = require('../models/User');

// ── Sprache ──
const en = (text) => translate(text, 'en');
assert.strictEqual(en('✅ Dein Ticket wurde erstellt: <#5>'), '✅ Your ticket was created: <#5>');
assert.strictEqual(translate('✅ Dein Ticket wurde erstellt: <#5>', 'de'), '✅ Dein Ticket wurde erstellt: <#5>');
assert.strictEqual(en('🎉 <@1> hat **Level 5** erreicht!'), '🎉 <@1> reached **level 5**!');
assert.strictEqual(en('⚠️ Du wurdest in **Mein Server** verwarnt'), '⚠️ You were warned in **Mein Server**');
assert.strictEqual(en('**Schwert** · 🪙 5 · noch 3 · <@&7>\nSehr scharf'), '**Schwert** · 🪙 5 · 3 left · <@&7>\nSehr scharf');
assert.strictEqual(en('✅ Umfrage wurde in <#1> gepostet! Sie endet <t:9:R>.'), '✅ Poll posted in <#1>! It ends <t:9:R>.');
assert.strictEqual(en('**Montag**: 10:00 – 12:00 Uhr'), '**Monday**: 10:00 – 12:00');
assert.strictEqual(en('Du bekommst 🪙 **5** Coins\nKontostand: 🪙 **9** Coins'), 'You receive 🪙 **5** Coins\nBalance: 🪙 **9** Coins');
assert.strictEqual(en('Text von einem Mitglied'), 'Text von einem Mitglied');
assert.ok(localizeCommand({ name: 'ban', description: 'Bannt einen Benutzer vom Server' }).description_localizations['en-US']);

const sent = applySettings({
  type: 4,
  data: {
    content: 'Grund',
    embeds: [{ color: COLORS.primary, title: 'Kategorie' }, { color: COLORS.danger }],
    components: [{ type: 1, components: [{ type: 3, options: [{ label: 'Kopf', value: 'Kopf' }] }] }],
  },
}, { language: 'en', embedColor: '#112233' });
assert.strictEqual(sent.data.content, 'Reason');
assert.deepStrictEqual(sent.data.embeds, [{ color: 0x112233, title: 'Category' }, { color: COLORS.danger }]);
assert.deepStrictEqual(sent.data.components[0].components[0].options[0], { label: 'Heads', value: 'Kopf' }); // value liest der Bot wieder ein

// ── Zeitzonen ──
const berlin = (...args) => zonedToDate(...args, 'Europe/Berlin')?.toISOString() ?? null;
assert.strictEqual(berlin(2026, 7, 1, 18, 0), '2026-07-01T16:00:00.000Z');
assert.strictEqual(berlin(2026, 12, 1, 18, 0), '2026-12-01T17:00:00.000Z');
assert.strictEqual(berlin(2026, 3, 29, 12, 0), '2026-03-29T10:00:00.000Z'); // Tag der Umstellung
assert.strictEqual(berlin(2026, 2, 31, 12, 0), null);
assert.strictEqual(zonedParts(new Date('2026-12-31T23:30:00Z'), 'Europe/Berlin').weekday, 5); // schon Freitag, 1. Januar

// ── Schutz ──
assert.strictEqual(findBlockedWord('Das ist BLÖD!', ['blöd']), 'blöd');
assert.strictEqual(findBlockedWord('Klasse Assistent', ['ass']), null); // nur ganze Wörter
assert.strictEqual(findBlockedWord('Assistent', ['ass*']), 'ass*');
assert.strictEqual(findBlockedWord('hau jetzt ab', ['*', 'jetzt ab']), 'jetzt ab'); // "*" allein trifft nichts
const scam = new Set(['free-nitro.gift', 'discord.com']);
assert.strictEqual(findScamDomain('hier https://login.FREE-nitro.gift/x', [], scam), 'free-nitro.gift');
assert.strictEqual(findScamDomain('https://discord.com/channels/1', [], scam), null); // Fehler in der fremden Liste
assert.strictEqual(findScamDomain('schau auf boese.de vorbei', ['boese.de'], scam), 'boese.de');
assert.strictEqual(findScamDomain('nicht-free-nitro.gift', [], scam), null);
const limits = { maxActions: 3, intervalMs: 1000 };
assert.deepStrictEqual([0, 100, 200].map((t) => countActions('k', 1, limits, t)), [false, false, true]);
assert.deepStrictEqual([0, 900, 1800].map((t) => countActions('l', 1, limits, t)), [false, false, false]);

// ── Einladungen und Wochen-Report ──
const invite = (uses, maxUses = 0) => ({ uses, maxUses, inviterId: 'anna' });
assert.deepStrictEqual(
  findUsedInvite(new Map([['a', invite(1)], ['b', invite(4)]]), new Map([['a', invite(1)], ['b', invite(5)]])),
  { code: 'b', inviterId: 'anna' }
);
assert.deepStrictEqual(findUsedInvite(new Map([['a', invite(0, 1)]]), new Map()), { code: 'a', inviterId: 'anna' }); // letzte Nutzung
assert.strictEqual(findUsedInvite(new Map([['a', invite(0, 1)], ['b', invite(0, 1)]]), new Map()), null);
const monday9 = new Date('2026-12-21T08:05:00Z');
const weekly = { weekday: 1, hour: 9, lastSentAt: null };
assert.strictEqual(isDue(weekly, 'Europe/Berlin', monday9), true);
assert.strictEqual(isDue(weekly, 'America/New_York', monday9), false);
assert.strictEqual(isDue({ ...weekly, lastSentAt: new Date(monday9 - 60_000) }, 'Europe/Berlin', monday9), false);

// ── Lockdown-Rollen und Online-Zahl ──
const memberWith = (manage, ...roleIds) => ({ permissions: { has: () => manage }, roles: { cache: new Set(roleIds) } });
assert.strictEqual(mayLockdown(memberWith(false, 'a'), ['b']), false);
assert.strictEqual(mayLockdown(memberWith(false, 'a')), false); // nichts eingestellt
assert.strictEqual(mayLockdown(memberWith(false, 'b'), ['b']), true);
assert.strictEqual(mayLockdown(memberWith(true), []), true);
assert.strictEqual(computeValue('online', { approximatePresenceCount: 12 }), 12);

// ── Lockdown: Rollen mit eigener Erlaubnis, Team-Kanäle, Sprachkanäle ──
const role = (id, ...bits) => ({ id, name: id, position: 1, permissions: String(bits.reduce((a, b) => a | b, 0n)) });
const over = (id, allow, deny = 0n) => ({ id, type: 0, allow: String(allow), deny: String(deny) });
const lockGuild = new Client({ intents: [] }).guilds._add({
  id: '1', name: 'g', emojis: [], features: [],
  roles: [role('1', P.ViewChannel, P.SendMessages, P.Connect), role('2'), role('3', P.ModerateMembers)], // 2 = Verified, 3 = Team
  channels: [
    { id: '10', type: 0, name: 'chat', permission_overwrites: [over('1', 0n, P.ViewChannel | P.SendMessages), over('2', P.ViewChannel | P.SendMessages), over('3', P.SendMessages)] },
    { id: '11', type: 0, name: 'team', permission_overwrites: [over('1', 0n, P.ViewChannel), over('3', P.ViewChannel)] },
    { id: '12', type: 0, name: 'regeln', permission_overwrites: [over('1', 0n, P.SendMessages)] },
    { id: '13', type: 2, name: 'talk', permission_overwrites: [] },
  ],
});
const lockPlan = planLockdown(lockGuild);
assert.deepStrictEqual([...new Set(lockPlan.map((e) => e.channelId))], ['10', '13']); // Team- und Lese-Kanäle bleiben, wie sie sind
assert.deepStrictEqual(lockPlan.find((e) => e.roleId === '2'), { channelId: '10', roleId: '2', before: { SendMessages: true }, during: { SendMessages: null } });
assert.ok(!lockPlan.some((e) => e.roleId === '3'));
assert.strictEqual(lockPlan.find((e) => e.channelId === '13').during.Connect, false);

// ── Nachrichten je Mitglied ──
(async () => {
  const writes = [];
  DailyStat.bulkWrite = async () => {};
  User.bulkWrite = async (ops) => writes.push(...ops.map((op) => op.updateOne));
  countMessage('g', 'anna');
  countMessage('g', 'anna');
  countMessage('g', 'ben');
  await flush();
  await flush(); // nichts doppelt schreiben
  assert.deepStrictEqual(writes.map((w) => [w.filter.userId, w.update.$inc.messages]), [['anna', 2], ['ben', 1]]);

  console.log('✅ Sprache, Zeitzonen, Schutz, Lockdown, Zähler, Einladungen und Wochen-Report rechnen richtig');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
