'use strict';

/**
 * giveaways.js
 * Giveaways und Drops: posten, teilnehmen, auslosen, Gewinne abholen, Vorlagen wiederholen, Partner-Server.
 * Das Dashboard legt Einträge an und setzt `action`, ausgeführt wird immer hier.
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const Giveaway = require('../models/Giveaway');
const GiveawayDraw = require('../models/GiveawayDraw');
const GiveawayEntry = require('../models/GiveawayEntry');
const User = require('../models/User');
const { draw, missingCondition, newSeed, nextRun, ticketsOf } = require('./giveawayRules');
const { COLORS } = require('./uiTheme');
const { UNITS } = require('./duration');
const { runInGuild, getTimeZone } = require('./guildContext');
const { buildForm, readForm } = require('./forms');
const { getEngagement } = require('./engagement');
const { every } = require('./scheduler');
const { ignoreCode } = require('./moderation');
const { logCatch, logCriticalError } = require('./errorLogger');

const TICK_MS = 15_000;
const GONE = [10003, 10008, 50001, 50013]; // Channel oder Nachricht weg, Zugriff entzogen: noch einmal versuchen bringt nichts

const MISSING = {
  blockedRole: 'Mit einer deiner Rollen darfst du hier nicht mitmachen.',
  role: 'Dir fehlt eine der nötigen Rollen.',
  level: 'Dein Level ist noch zu niedrig.',
  memberDays: 'Du bist noch nicht lange genug auf dem Server.',
  accountDays: 'Dein Discord-Konto ist noch zu neu.',
};

const stamp = (date, style = 'R') => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
const button = (action, id, label, style) => new ButtonBuilder().setCustomId(`giveaway_${action}_${id}`).setLabel(label).setStyle(style);
const places = (g) => [{ guildId: g.guildId, channelId: g.channelId, messageId: g.messageId }, ...g.partners.filter((p) => p.status === 'accepted')];

// ── Nachricht ────────────────────────────────────────────────────────────────

function buildGiveawayMessage(g, entries = 0) {
  const { conditions: c } = g;
  const drop = g.kind === 'drop';
  const winners = g.winners.filter((w) => !w.expiredAt).map((w) => `<@${w.userId}>`).join(', ');
  const rules = [
    c.roleIds.length && `Eine dieser Rollen: ${c.roleIds.map((id) => `<@&${id}>`).join(' ')}`,
    c.blockedRoleIds.length && `Ohne diese Rollen: ${c.blockedRoleIds.map((id) => `<@&${id}>`).join(' ')}`,
    c.level && `Level ab **${c.level}**`,
    c.memberDays && `Seit **${c.memberDays}** Tagen auf dem Server`,
    c.accountDays && `Discord-Konto älter als **${c.accountDays}** Tage`,
  ].filter(Boolean);

  const embed = new EmbedBuilder().setTitle(`${drop ? '⚡' : '🎉'} ${g.prize}`.slice(0, 256)).setColor(g.status === 'running' ? COLORS.primary : COLORS.neutral);
  if (g.description) embed.setDescription(g.description.slice(0, 4000));
  if (g.status === 'running' && g.endAt) embed.addFields({ name: 'Endet', value: stamp(g.endAt), inline: true });
  if (g.status === 'paused') embed.addFields({ name: 'Status', value: '⏸️ Pausiert', inline: true });
  if (g.status === 'cancelled') embed.addFields({ name: 'Status', value: '🚫 Abgebrochen', inline: true });
  embed.addFields({ name: 'Plätze', value: String(g.winnerCount), inline: true }, { name: 'Von', value: `<@${g.hostedBy}>`, inline: true });
  if (rules.length) embed.addFields({ name: 'Bedingungen', value: rules.join('\n').slice(0, 1024) });
  if (g.bonus.length && !drop) embed.addFields({ name: 'Zusätzliche Lose', value: g.bonus.map((b) => `<@&${b.roleId}> +${b.tickets}`).join('\n').slice(0, 1024) });
  if (g.status === 'ended' || (drop && winners)) embed.addFields({ name: 'Gewinner', value: (winners || 'Niemand').slice(0, 1024) });
  if (g.seedHash && !drop) embed.setFooter({ text: `Prüfsumme der Auslosung: ${g.seedHash.slice(0, 16)}` });

  const open = g.status === 'running';
  const join = drop ? button('join', g._id, 'Schnapp ihn dir', ButtonStyle.Success) : button('join', g._id, `Teilnehmen (${entries})`, ButtonStyle.Primary);
  return { embeds: [embed], components: open || g.status === 'paused' ? [new ActionRowBuilder().addComponents(join.setDisabled(!open))] : [] };
}

const channelOf = (client, place) => client.guilds.cache.get(place.guildId)?.channels.cache.get(place.channelId);

async function refresh(client, g) {
  const entries = g.kind === 'drop' ? 0 : await GiveawayEntry.countDocuments({ giveawayId: String(g._id) });
  for (const place of places(g)) {
    if (!place.messageId) continue;
    await runInGuild(place.guildId, () => channelOf(client, place)?.messages.edit(place.messageId, buildGiveawayMessage(g, entries)))
      .catch((err) => { if (!GONE.includes(err.code)) logCatch('giveaways.refresh')(err); });
  }
}

/** Postet überall dort, wo die Nachricht noch fehlt: auf dem eigenen Server und bei Partnern, die zugesagt haben. */
async function post(client, g) {
  for (const place of places(g)) {
    if (place.messageId) continue;
    const own = place.guildId === g.guildId;
    const sent = await runInGuild(place.guildId, () => channelOf(client, place)?.send({
      ...buildGiveawayMessage(g),
      ...(own && g.pingRoleId && { content: `<@&${g.pingRoleId}>`, allowedMentions: { roles: [g.pingRoleId] } }),
    })).catch(logCatch('giveaways.post'));
    if (sent) {
      await Giveaway.updateOne(
        own ? { _id: g._id } : { _id: g._id, 'partners.guildId': place.guildId },
        { $set: { [own ? 'messageId' : 'partners.$.messageId']: sent.id } }
      );
    } else if (own) {
      return false;
    } else { // Partner nicht erreichbar: nicht alle 15 Sekunden neu versuchen
      await Giveaway.updateOne({ _id: g._id, 'partners.guildId': place.guildId }, { $set: { 'partners.$.status': 'declined' } });
    }
  }
  return true;
}

// ── Starten ──────────────────────────────────────────────────────────────────

/** Startet ein geplantes Giveaway. Klappt das Posten nicht, wird es abgebrochen. */
async function start(client, planned) {
  const now = new Date();
  const g = await Giveaway.findOneAndUpdate(
    { _id: planned._id, status: 'planned' },
    { $set: { status: 'running', startAt: now, endAt: new Date(now.getTime() + planned.minutes * UNITS.m), ...newSeed() } },
    { returnDocument: 'after' }
  );
  if (!g) return null;
  if (await post(client, g)) return Giveaway.findById(g._id);
  await Giveaway.updateOne({ _id: g._id }, { $set: { status: 'cancelled' } });
  return null;
}

const SETTINGS = ['kind', 'prize', 'description', 'channelId', 'winnerCount', 'minutes', 'conditions', 'bonus', 'questions', 'claimMinutes', 'winnerRoleId', 'pingRoleId', 'dmWinners'];
const settingsOf = (template) => Object.fromEntries(SETTINGS.map((key) => [key, template.toObject()[key]]));

async function runTemplate(client, template) {
  const nextAt = nextRun(template.nextAt, template.repeat, await getTimeZone(template.guildId));
  const mine = await Giveaway.updateOne({ _id: template._id, nextAt: template.nextAt }, { $set: { nextAt } });
  const off = (await getEngagement(template.guildId))?.giveaways?.enabled === false; // ausgeschaltet: diese Runde auslassen
  if (!mine.modifiedCount || off) return;
  const g = await Giveaway.create({ ...settingsOf(template), guildId: template.guildId, hostedBy: template.hostedBy, startAt: new Date() });
  await start(client, g);
}

// ── Auslosen ─────────────────────────────────────────────────────────────────

async function membersOf(guild, userIds) {
  const found = new Map();
  for (let i = 0; guild && i < userIds.length; i += 100) {
    for (const [id, member] of await guild.members.fetch({ user: userIds.slice(i, i + 100) })) found.set(id, member);
  }
  return found;
}

const levelsOf = async (guildId, userIds) =>
  new Map((await User.find({ guildId, userId: { $in: userIds } }, { userId: 1, level: 1 }).lean()).map((u) => [u.userId, u.level]));

const factsOf = (member, level) => ({ roleIds: [...member.roles.cache.keys()], joinedAt: member.joinedAt, createdAt: member.user.createdAt, level });

/** Rollen und Level gibt es nur auf dem eigenen Server. Wer nur beim Partner ist, muss die Zeit-Bedingungen erfüllen. */
const conditionsFor = (g, isPartner) => (isPartner ? { ...g.toObject().conditions, roleIds: [], blockedRoleIds: [], level: 0 } : g.conditions);

/** Wer liegt mit wie vielen Losen im Topf, und wer warum nicht? */
async function buildPool(client, g) {
  const entries = await GiveawayEntry.find({ giveawayId: String(g._id) }).lean();
  const already = new Set(g.winners.map((w) => w.userId));
  const ids = entries.map((e) => e.userId);
  const [own, levels] = await Promise.all([membersOf(client.guilds.cache.get(g.guildId), ids), levelsOf(g.guildId, ids)]);
  const partners = new Map();
  for (const p of g.partners.filter((x) => x.status === 'accepted')) {
    partners.set(p.guildId, await membersOf(client.guilds.cache.get(p.guildId), entries.filter((e) => e.guildId === p.guildId && !own.has(e.userId)).map((e) => e.userId)));
  }
  const pool = [];
  const excluded = [];
  for (const { userId, guildId } of entries) {
    const member = own.get(userId) ?? partners.get(guildId)?.get(userId);
    const reason = already.has(userId) ? 'alreadyWon'
      : !member ? 'left'
        : missingCondition(factsOf(member, levels.get(userId) ?? 0), conditionsFor(g, !own.has(userId)));
    if (reason) excluded.push({ userId, reason });
    else pool.push({ userId, tickets: own.has(userId) ? ticketsOf([...member.roles.cache.keys()], g.bonus) : 1 });
  }
  return { pool, excluded };
}

const winnersAt = (ids) => ids.map((userId) => ({ userId, at: new Date() }));

/**
 * Zieht Gewinner und verkündet sie. Erst ziehen, dann in einem Schritt speichern: Zwei gleichzeitige Aufrufe
 * (Timer und Command) können so nie doppelt auslosen.
 * @returns {Promise<string[]|null>} Gewinner oder null, wenn jemand anderes schneller war
 */
async function drawRound(client, g, reason, count) {
  const { pool, excluded } = await buildPool(client, g);
  const round = g.rounds + 1;
  const winners = draw(pool, count, g.seed, round);
  const updated = await Giveaway.findOneAndUpdate(
    { _id: g._id, rounds: g.rounds, status: reason === 'draw' ? { $in: ['running', 'paused'] } : 'ended' },
    { $set: { status: 'ended', action: null, ...(reason === 'draw' && { endAt: new Date() }) }, $inc: { rounds: 1 }, $push: { winners: { $each: winnersAt(winners) } } },
    { returnDocument: 'after' }
  );
  if (!updated) return null;
  await GiveawayDraw.create({ giveawayId: String(g._id), round, reason, pool, excluded, winners });
  await refresh(client, updated);
  await announceWinners(client, updated, winners);
  return winners;
}

async function announceWinners(client, g, winners) {
  const claimUntil = g.claimMinutes ? new Date(Date.now() + g.claimMinutes * UNITS.m) : null;
  const mentions = winners.map((id) => `<@${id}>`).join(', ');
  for (const place of places(g)) {
    await runInGuild(place.guildId, () => {
      const lines = winners.length
        ? [`🎉 Glückwunsch ${mentions}! Ihr habt **${g.prize}** gewonnen.`, claimUntil && `Holt den Gewinn bis ${stamp(claimUntil, 'f')} ab, sonst wird neu gezogen.`]
        : [`😔 Kein Gewinner für **${g.prize}**.`];
      return channelOf(client, place)?.send({
        content: lines.filter(Boolean).join('\n').slice(0, 2000),
        components: claimUntil && winners.length ? [new ActionRowBuilder().addComponents(button('claim', g._id, 'Gewinn abholen', ButtonStyle.Success))] : [],
        allowedMentions: { users: winners.slice(0, 100) },
        ...(place.messageId && { reply: { messageReference: place.messageId, failIfNotExists: false } }),
      });
    }).catch(logCatch('giveaways.announce'));
  }
  if (!claimUntil) await rewardWinners(client, g, winners);
  if (!g.dmWinners) return;
  const guild = client.guilds.cache.get(g.guildId);
  await runInGuild(g.guildId, async () => {
    for (const id of winners) {
      const embed = new EmbedBuilder().setColor(COLORS.success).setTitle('🎉 Du hast gewonnen').setDescription(`**${g.prize}**`).addFields({ name: 'Server', value: guild?.name ?? '–' });
      if (claimUntil) embed.addFields({ name: 'Abholen bis', value: stamp(claimUntil, 'f') });
      const user = await client.users.fetch(id).catch(logCatch('giveaways.fetchWinner'));
      await user?.send({ embeds: [embed] }).catch(logCatch('giveaways.dm'));
    }
  });
}

async function rewardWinners(client, g, winners) {
  const guild = client.guilds.cache.get(g.guildId);
  if (!g.winnerRoleId || !guild) return;
  for (const id of winners) {
    const member = await guild.members.fetch(id).catch(ignoreCode(10007));
    await member?.roles.add(g.winnerRoleId, 'Giveaway gewonnen').catch(logCatch('giveaways.role'));
  }
}

/** Wer nicht abholt, verliert den Gewinn, und jemand anderes wird gezogen. */
async function expireClaims(client, g) {
  const deadline = Date.now() - g.claimMinutes * UNITS.m;
  const late = g.winners.filter((w) => !w.claimedAt && !w.expiredAt && w.at.getTime() <= deadline).map((w) => w.userId);
  const gone = [];
  for (const userId of late) {
    // Einzeln und mit Bedingung: Wer in dieser Sekunde abholt, behält den Gewinn
    const res = await Giveaway.updateOne(
      { _id: g._id, winners: { $elemMatch: { userId, claimedAt: null, expiredAt: null } } },
      { $set: { 'winners.$.expiredAt': new Date() } }
    );
    if (res.modifiedCount) gone.push(userId);
  }
  if (gone.length) await drawRound(client, await Giveaway.findById(g._id), 'expired', gone.length);
}

// ── Steuern ──────────────────────────────────────────────────────────────────

const ACTIONS = {
  /** Drops haben keine Auslosung: Sie enden mit den Gewinnern, die schon geklickt haben. */
  async end(client, g) {
    if (g.kind === 'raffle') return drawRound(client, g, 'draw', g.winnerCount);
    const ended = await Giveaway.findOneAndUpdate({ _id: g._id, status: { $in: ['running', 'paused'] } }, { $set: { status: 'ended', endAt: new Date() } }, { returnDocument: 'after' });
    if (ended) await refresh(client, ended);
    return ended && ended.winners.map((w) => w.userId);
  },
  reroll: (client, g) => (g.status === 'ended' && g.kind === 'raffle' ? drawRound(client, g, 'reroll', 1) : null),
  pause: (client, g) => change(client, g, ['running'], { status: 'paused', endAt: null, remainingMs: Math.max(UNITS.m, (g.endAt ?? new Date()) - Date.now()) }),
  resume: (client, g) => change(client, g, ['paused'], { status: 'running', endAt: new Date(Date.now() + g.remainingMs), remainingMs: null }),
  cancel: (client, g) => change(client, g, ['planned', 'running', 'paused'], { status: 'cancelled', endAt: new Date() }),
};

async function change(client, g, from, $set) {
  const updated = await Giveaway.findOneAndUpdate({ _id: g._id, status: { $in: from } }, { $set }, { returnDocument: 'after' });
  if (updated) await refresh(client, updated);
  return updated;
}

/** @returns null, wenn die Aktion im jetzigen Zustand nicht geht */
const control = (client, g, action) => ACTIONS[action](client, g);

// ── Teilnehmen ───────────────────────────────────────────────────────────────

const changed = new Set(); // Giveaways, deren Zähler an der Nachricht veraltet ist

async function reasonAgainst(interaction, g) {
  const { user, client } = interaction;
  const own = client.guilds.cache.get(g.guildId);
  const isPartner = interaction.guildId !== g.guildId;
  // Auch beim Partner zählen die Regeln des eigenen Servers, wenn die Person dort Mitglied ist
  const home = isPartner ? await own?.members.fetch(user.id).catch(ignoreCode(10007)) : interaction.member;
  const level = g.conditions.level ? (await levelsOf(g.guildId, [user.id])).get(user.id) ?? 0 : 0;
  return missingCondition(factsOf(home ?? interaction.member, level), conditionsFor(g, !home));
}

async function winDrop(interaction, g) {
  const { user, client } = interaction;
  const updated = await Giveaway.findOneAndUpdate(
    { _id: g._id, status: 'running', 'winners.userId': { $ne: user.id }, [`winners.${g.winnerCount - 1}`]: { $exists: false } }, // noch ein Platz frei
    { $push: { winners: { userId: user.id, at: new Date(), claimedAt: new Date() } } },
    { returnDocument: 'after' }
  );
  if (!updated) return interaction.editReply({ content: g.winners.some((w) => w.userId === user.id) ? '✅ Du hast hier schon gewonnen.' : '😔 Zu spät, alle Plätze sind weg.' });
  await interaction.editReply({ content: `🎉 Glückwunsch! Du hast **${g.prize}** gewonnen.` });
  await rewardWinners(client, updated, [user.id]);
  if (updated.winners.length >= updated.winnerCount) await ACTIONS.end(client, updated);
  else changed.add(String(g._id));
}

async function enter(interaction, g, answers) {
  const giveawayId = String(g._id);
  try {
    await GiveawayEntry.create({ giveawayId, guildId: interaction.guildId, userId: interaction.user.id, answers });
  } catch (err) {
    if (err.code !== 11000) throw err; // zweimal geklickt
  }
  changed.add(giveawayId);
  return interaction.editReply({ content: '✅ Du bist dabei. Viel Glück!' });
}

async function claim(interaction, g) {
  await interaction.deferReply({ ephemeral: true });
  const userId = interaction.user.id;
  const res = await Giveaway.updateOne(
    { _id: g._id, winners: { $elemMatch: { userId, claimedAt: null, expiredAt: null } } },
    { $set: { 'winners.$.claimedAt': new Date() } }
  );
  if (!res.modifiedCount) {
    const won = g.winners.find((w) => w.userId === userId);
    return interaction.editReply({ content: won?.claimedAt ? '✅ Du hast deinen Gewinn schon abgeholt.' : won ? '❌ Die Frist ist vorbei.' : '❌ Du hast hier nicht gewonnen.' });
  }
  await rewardWinners(interaction.client, g, [userId]);
  await interaction.editReply({ content: `✅ Gewinn abgeholt: **${g.prize}**. <@${g.hostedBy}> meldet sich bei dir.` });
  await interaction.channel?.send({ content: `✅ <@${userId}> hat **${g.prize}** abgeholt. <@${g.hostedBy}>`, allowedMentions: { users: [g.hostedBy] } }).catch(logCatch('giveaways.claimed'));
}

async function handleGiveawayInteraction(interaction) {
  const [, action, id] = interaction.customId.split('_');
  const g = await Giveaway.findById(id);
  const here = g && places(g).some((p) => p.guildId === interaction.guildId);
  if (here && action === 'claim') return claim(interaction, g);
  if (!here || g.status !== 'running') return interaction.reply({ content: '❌ Dieses Giveaway läuft gerade nicht.', ephemeral: true });

  if (action === 'leave') {
    await interaction.deferUpdate();
    await GiveawayEntry.deleteOne({ giveawayId: id, userId: interaction.user.id });
    changed.add(id);
    return interaction.editReply({ content: '✅ Du machst nicht mehr mit.', components: [] });
  }
  if (action === 'form') {
    await interaction.deferReply({ ephemeral: true });
    const reason = await reasonAgainst(interaction, g);
    return reason ? interaction.editReply({ content: `❌ ${MISSING[reason]}` }) : enter(interaction, g, readForm(interaction.fields, g.questions).answers);
  }
  if (g.kind === 'raffle' && await GiveawayEntry.exists({ giveawayId: id, userId: interaction.user.id })) {
    return interaction.reply({
      content: 'Du machst schon mit.', ephemeral: true,
      components: [new ActionRowBuilder().addComponents(button('leave', id, 'Teilnahme zurückziehen', ButtonStyle.Secondary))],
    });
  }
  // Ein Formular muss die erste Antwort sein, deshalb erst danach prüfen
  if (g.kind === 'raffle' && g.questions.length) return interaction.showModal(buildForm(`giveaway_form_${id}`, g.prize, g.questions));
  await interaction.deferReply({ ephemeral: true });
  const reason = await reasonAgainst(interaction, g);
  if (reason) return interaction.editReply({ content: `❌ ${MISSING[reason]}` });
  return g.kind === 'drop' ? winDrop(interaction, g) : enter(interaction, g, []);
}

// ── Zeitplan ─────────────────────────────────────────────────────────────────

async function tick(client) {
  const now = new Date();
  const jobs = [
    [{ status: 'template', repeat: { $ne: 'none' }, nextAt: { $ne: null, $lte: now } }, (g) => runTemplate(client, g)],
    [{ status: 'planned', startAt: { $ne: null, $lte: now } }, (g) => start(client, g)],
    [{ action: { $ne: null } }, async (g) => {
      await Giveaway.updateOne({ _id: g._id }, { $set: { action: null } });
      await control(client, g, g.action);
    }],
    [{ status: 'running', endAt: { $lte: now } }, (g) => ACTIONS.end(client, g)],
    [{ status: 'running', partners: { $elemMatch: { status: 'accepted', messageId: null } } }, (g) => post(client, g)],
    [{ status: 'ended', kind: 'raffle', claimMinutes: { $gt: 0 }, winners: { $elemMatch: { claimedAt: null, expiredAt: null } } }, (g) => expireClaims(client, g)],
  ];
  for (const [filter, run] of jobs) {
    for (const g of await Giveaway.find(filter).limit(50)) {
      if (!client.guilds.cache.has(g.guildId)) continue;
      await runInGuild(g.guildId, () => run(g)).catch((err) => logCriticalError('giveaways.tick', err, { guildId: g.guildId, id: String(g._id) }));
    }
  }
  const ids = [...changed];
  changed.clear();
  for (const g of await Giveaway.find({ _id: { $in: ids }, status: 'running' })) await refresh(client, g);
}

const initGiveaways = (client) => every(TICK_MS, 'giveaways.tick', () => tick(client));

module.exports = { MISSING, buildGiveawayMessage, control, handleGiveawayInteraction, initGiveaways, settingsOf, start };
