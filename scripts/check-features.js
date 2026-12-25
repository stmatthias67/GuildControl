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

  // ── Moderation ──
const { parseDuration, formatDuration, UNITS } = require('../utils/duration');
const { findLevel, nextStep } = require('../utils/moderation');
assert.strictEqual(parseDuration('1d 12h'), 36 * UNITS.h);
assert.strictEqual(parseDuration('10'), null);
assert.strictEqual(formatDuration(36 * UNITS.h), '1d 12h');
const levels = [{ count: 7, action: 'ban' }, { count: 3, action: 'mute' }];
assert.strictEqual(findLevel(levels, 2), null);
assert.strictEqual(findLevel(levels, 3).action, 'mute');
assert.strictEqual(findLevel(levels, 4), null);
assert.strictEqual(findLevel(levels, 8).action, 'ban'); // über der höchsten Stufe gilt sie weiter
assert.strictEqual(findLevel([], 5), null);
const t0 = Date.now();
const at = (days) => new Date(t0 + days * UNITS.d);
assert.strictEqual(nextStep({ type: 'ban', expiresAt: at(-1) }, null, t0), 'end');
assert.strictEqual(nextStep({ type: 'ban', expiresAt: at(1) }, null, t0), null);
assert.strictEqual(nextStep({ type: 'mute', expiresAt: at(60), mutedUntil: at(0.5) }, at(0.5), t0), 'renew');
assert.strictEqual(nextStep({ type: 'mute', expiresAt: at(60), mutedUntil: at(0.5) }, null, t0), 'lifted'); // von Hand aufgehoben
assert.strictEqual(nextStep({ type: 'mute', expiresAt: at(60), mutedUntil: at(20) }, at(20), t0), null);

// ── Abwesenheit ──
const { parseDay } = require('../utils/teamRequests');
const today = new Date('2026-12-25T12:00:00Z');
assert.strictEqual(parseDay('24.12.', 'Europe/Berlin', new Date('2026-12-20T12:00:00Z')).toISOString(), '2026-12-23T23:00:00.000Z');
assert.strictEqual(parseDay('02.01.', 'Europe/Berlin', today).toISOString(), '2027-01-01T23:00:00.000Z'); // schon im nächsten Jahr
assert.strictEqual(parseDay('31.02.2027', 'Europe/Berlin', today), null);

// ── Server-Protokoll ──
const { describeChanges, permissionDiff, isIgnored, bundle } = require('../utils/serverLog');
const { EmbedBuilder } = require('discord.js');
assert.deepStrictEqual(permissionDiff(String(P.KickMembers), String(P.BanMembers)), ['+ Ban Members', '- Kick Members']);
assert.strictEqual(describeChanges([{ key: 'name', old: 'a', new: 'b' }, { key: 'position', old: 1, new: 2 }]), '**Name**: a → b');
const log = { ignoreBots: true, ignoredUserIds: ['1'], ignoredChannelIds: ['kat'], ignoredRoleIds: [] };
assert.ok(isIgnored(log, { user: { id: '2', bot: true } }));
assert.ok(isIgnored(log, { user: { id: '1' } }));
assert.ok(isIgnored(log, { user: { id: '2' }, channel: { id: 'c', parentId: 'kat' } })); // ganze Kategorie ausgenommen
assert.ok(!isIgnored(log, { user: { id: '2' }, channel: { id: 'c', parentId: null } }));
const small = Array.from({ length: 23 }, () => new EmbedBuilder().setTitle('x'));
assert.deepStrictEqual(bundle(small).map((m) => m.length), [10, 10, 3]);
assert.strictEqual(bundle([1, 2, 3].map(() => new EmbedBuilder().setDescription('x'.repeat(3000)))).length, 3); // 6000 Zeichen je Nachricht

// ── Tickets ──
const { nextTicketStep, pickAssignee } = require('../utils/ticketManager');
const auto = { alertMinutes: 30, remindHours: 24, closeHours: 48 };
const ago = (ms) => new Date(t0 - ms);
assert.strictEqual(nextTicketStep({ createdAt: ago(31 * UNITS.m) }, auto, t0), 'alert'); // noch nie beantwortet
assert.strictEqual(nextTicketStep({ createdAt: ago(31 * UNITS.m), alertedAt: ago(UNITS.m) }, auto, t0), null);
assert.strictEqual(nextTicketStep({ createdAt: ago(9 * UNITS.d), lastUserMessageAt: ago(UNITS.m), lastStaffMessageAt: ago(3 * UNITS.d) }, auto, t0), null); // Nutzer wartet, nicht schließen
assert.strictEqual(nextTicketStep({ createdAt: ago(9 * UNITS.d), lastStaffMessageAt: ago(25 * UNITS.h) }, auto, t0), 'remind');
assert.strictEqual(nextTicketStep({ createdAt: ago(9 * UNITS.d), lastStaffMessageAt: ago(49 * UNITS.h), remindedAt: ago(UNITS.d) }, auto, t0), 'close');
assert.strictEqual(nextTicketStep({ createdAt: ago(9 * UNITS.d), lastStaffMessageAt: ago(49 * UNITS.h), autoDisabled: true }, auto, t0), null);
assert.strictEqual(nextTicketStep({ createdAt: ago(9 * UNITS.d) }, { alertMinutes: 0, remindHours: 0, closeHours: 0 }, t0), null);
assert.strictEqual(pickAssignee(['a', 'b', 'c'], { a: 2, b: 1, c: 3 }, 0), 'b');
assert.strictEqual(pickAssignee(['a', 'b'], { a: 2, b: 2 }, 2), null); // alle am Limit

// ── Eingangskontrolle, Rechte-Schutz, Wiederherstellen, Captcha ──
const { gateHits } = require('../utils/gate');
const { findEscalation } = require('../utils/guard');
const { findPaths } = require('../utils/restore');
const { newCode, drawCode } = require('../utils/captcha');
const gate = { newAccounts: 'kick', minAgeDays: 7, noAvatar: 'log', badNames: 'ban', nameWords: ['nitro*'], unverifiedBots: 'kick' };
const DAY = 86_400_000;
const joiner = (user) => ({ user: { username: 'luna', avatar: 'a', createdTimestamp: 0, ...user } });
const hit = (user) => gateHits(joiner(user), gate, 10 * DAY).map((h) => h.action);
assert.deepStrictEqual(hit({}), []);
assert.deepStrictEqual(hit({ createdTimestamp: 5 * DAY, avatar: null }), ['kick', 'log']);
assert.deepStrictEqual(hit({ username: 'nitro-geschenk' }), ['ban']);
assert.deepStrictEqual(hit({ globalName: 'komm auf discord.gg/abc' }), ['ban']);
assert.deepStrictEqual(hit({ bot: true, avatar: null, flags: { has: () => false } }), ['kick']);
assert.deepStrictEqual(hit({ bot: true, flags: { has: () => true } }), []);

const { AuditLogEvent: AL, PermissionFlagsBits: PF } = require('discord.js');
const roleChange = (before, after) => findEscalation({ action: AL.RoleUpdate, targetId: '1', changes: [{ key: 'permissions', old: String(before), new: String(after) }] }, {});
assert.strictEqual(roleChange(0n, PF.SendMessages), null);
assert.strictEqual(roleChange(PF.Administrator, PF.Administrator | PF.SendMessages), null); // war schon da
assert.strictEqual(roleChange(0n, PF.Administrator | PF.SendMessages).added, PF.Administrator);

assert.deepStrictEqual(findPaths({ a: '5', b: [{ c: '5' }, '6'], d: new Date(), e: null }, '5'), ['a', 'b.0.c']);
const captcha = drawCode(newCode());
assert.strictEqual(captcha.subarray(1, 4).toString(), 'PNG');
assert.match(newCode(), /^[2-9]{5}$/);

// ── Bewerbungen: Feldtypen und Sprache ──
const { isValidAnswer, localized } = require('../utils/applicationBuilder');
const valid = (style, value, extra = {}) => isValidAnswer({ style, options: [], ...extra }, value);
assert.deepStrictEqual(['12', '-3,5', 'zwölf'].map((v) => valid('number', v)), [true, true, false]);
assert.deepStrictEqual(['a@b.de', 'a b@c.de', 'ab.de'].map((v) => valid('email', v)), [true, false, false]);
assert.deepStrictEqual(['https://a.de/x', 'javascript:alert(1)', 'a.de'].map((v) => valid('url', v)), [true, false, false]);
assert.deepStrictEqual(['Ja', 'Vielleicht'].map((v) => valid('select', v, { options: ['Ja', 'Nein'] })), [true, false]);
assert.deepStrictEqual([valid('short', ''), valid('short', '', { required: false })], [false, true]);
assert.deepStrictEqual(['de', 'en-US', 'fr'].map((l) => localized({ label: 'Alter', labelEn: 'Age' }, 'label', l)), ['Alter', 'Age', 'Age']);
assert.strictEqual(localized({ label: 'Alter', labelEn: '' }, 'label', 'en-US'), 'Alter');

// ── Team und Kalender ──
const { describeRank } = require('../utils/team');
const { dueStep } = require('../utils/calendar');
const ranks = [{ roleId: 'chef' }, { roleId: 'helfer' }];
assert.match(describeRank({ fromRoleId: 'helfer', toRoleId: 'chef' }, ranks).title, /Beförderung/);
assert.match(describeRank({ fromRoleId: 'chef', toRoleId: 'helfer' }, ranks).title, /Neue Stufe/);
const eventIn = (minutes, extra = {}) => ({ startsAt: new Date(minutes * 60_000), announcedAt: null, remindedAt: null, cancelled: false, ...extra });
const step = (event) => dueStep(event, { noticeHours: 24, remindMinutes: 15 }, 0);
assert.deepStrictEqual([eventIn(2000), eventIn(600), eventIn(600, { announcedAt: new Date() }), eventIn(10), eventIn(-5), eventIn(10, { cancelled: true })].map(step), [null, 'announce', null, 'remind', null, null]);

console.log('✅ Sprache, Zeitzonen, Schutz, Lockdown, Zähler, Einladungen und Wochen-Report, Moderation, Protokoll und Tickets rechnen richtig');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });

// ── Social Media, Belohnungen, Registrierung ──
{
  const { parseAccount, parseFeed } = require('../utils/socialSources');
  const id = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
  assert.deepStrictEqual(
    ['GalaxyBotApp', '@GalaxyBotApp', 'https://www.youtube.com/@GalaxyBotApp/videos', `https://youtube.com/channel/${id}?x=1`, id, 'https://evil.example/@x', 'a b'].map((a) => parseAccount('youtube', a)),
    ['@GalaxyBotApp', '@GalaxyBotApp', '@GalaxyBotApp', id, id, null, null],
  );
  assert.deepStrictEqual(['Phyroks_Live', 'https://www.twitch.tv/Phyroks_Live?a', 'https://evil.example/x', ''].map((a) => parseAccount('twitch', a)), ['phyroks_live', 'phyroks_live', null, null]);
  const feed = parseFeed('<feed><title>Kanal</title><entry><yt:videoId>abc</yt:videoId><title>A &amp; B &quot;C&quot;</title><author><name>Kanal</name></author><published>2026-12-23T20:00:01+00:00</published></entry></feed>');
  assert.deepStrictEqual(feed, { name: 'Kanal', videos: [{ id: 'abc', title: 'A & B "C"', publishedAt: new Date('2026-12-23T20:00:01Z') }] });

  const { matchesFilter } = require('../utils/social');
  const filter = { games: ['Minecraft'], keywords: ['turnier'] };
  assert.deepStrictEqual([{ game: 'minecraft', title: '' }, { game: '', title: 'Großes TURNIER' }, { game: 'Chess', title: 'hi' }].map((s) => matchesFilter(filter, s)), [true, true, false]);
  assert.strictEqual(matchesFilter({ games: [], keywords: [] }, { game: '', title: '' }), true);

  const { dueRoles } = require('../utils/rewards');
  const rewards = { tagRoleId: 't', statusRoleId: 's', statusTexts: ['discord.gg/abc'] };
  assert.deepStrictEqual([...dueRoles(rewards, { hasTag: true, status: 'komm auf Discord.gg/ABC' })], [['t', true], ['s', true]]);
  assert.deepStrictEqual([...dueRoles(rewards, { hasTag: false, status: null })], [['t', false], ['s', null]]); // offline: Rolle bleibt, wie sie ist
  const same = { ...rewards, statusRoleId: 't' };
  assert.deepStrictEqual([{ hasTag: true, status: '' }, { hasTag: false, status: null }, { hasTag: false, status: '' }].map((m) => dueRoles(same, m).get('t')), [true, null, false]);

  const { buildNickname } = require('../utils/teamRequests');
  assert.strictEqual(buildNickname('{1} | {2} {3}', [{ value: ' Lina ' }, { value: 'Nord' }]), 'Lina | Nord');
  assert.strictEqual(buildNickname('{1}', [{ value: 'x'.repeat(50) }]).length, 32);
}

// ── In eigener Sache ──
{
  const { isOwnCase } = require('../utils/moderation');
  const click = (id, manages) => ({ user: { id }, memberPermissions: { has: (p) => p === P.ManageGuild && manages } });
  assert.deepStrictEqual([isOwnCase(click('1', false), '1'), isOwnCase(click('1', true), '1'), isOwnCase(click('2', false), '1')], [true, false, false]);
}

// ── Öffentliche API und Webhooks ──
{
  const { isPublicAddress, postJson, publicLookup } = require('../utils/safeRequest');
  const internal = ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::7f00:1', '2002:7f00:1::', 'x'];
  assert.deepStrictEqual(internal.filter(isPublicAddress), []);
  assert.deepStrictEqual(['1.1.1.1', '172.32.0.1', '2606:4700:4700::1111'].map(isPublicAddress), [true, true, true]);
  const refused = ['http://example.com', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://2130706433/', 'https://localhost/'];
  Promise.all(refused.map((url) => assert.rejects(postJson(url, '{}'), /https-Adressen|nicht öffentlich/))).catch((err) => { console.error(err); process.exit(1); });
  publicLookup('localhost', {}, (err) => assert.match(err.message, /nicht öffentlich/));

  const { deliveriesFor } = require('../utils/publicApi');
  const at = (s) => new Date(s * 1000);
  const events = [
    { _id: 'b', createdAt: at(20), edits: [{ at: at(25) }, { at: at(25) }, { at: at(99) }] },
    { _id: 'a', createdAt: at(5), edits: [{ at: at(12) }] },
  ];
  assert.deepStrictEqual(
    deliveriesFor(events, at(10), at(30)).map((d) => [d.event._id, d.type, d.at.getTime() / 1000]),
    [['a', 'moderation.case_updated', 12], ['b', 'moderation.case_created', 20], ['b', 'moderation.case_updated', 25]],
  );
}
