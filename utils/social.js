'use strict';

/**
 * social.js
 * Meldet Twitch-Streams, YouTube-Videos und Livestreams. Während eines Streams: Live-Rolle, Discord-Event und Info-Kanäle.
 * Eingestellt in CommunityConfig.social, gemerkt in SocialState.
 */

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, PermissionFlagsBits: P,
  GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel, GuildScheduledEventStatus,
} = require('discord.js');
const CommunityConfig = require('../models/CommunityConfig');
const SocialState = require('../models/SocialState');
const source = require('./socialSources');
const { getCommunity } = require('./communityConfig');
const { fillPlaceholders } = require('./messageTemplate');
const { isAutoAssignable } = require('./autoRole');
const { ignoreCode } = require('./moderation');
const { runInGuild } = require('./guildContext');
const { COLORS } = require('./uiTheme');
const { UNITS, formatDuration } = require('./duration');
const { every } = require('./scheduler');
const { logCatch, logCriticalError } = require('./errorLogger');

const TICK_MS = 60_000;
const REFRESH_MS = 5 * UNITS.m;
const RENAME_MS = 10 * UNITS.m; // Discord erlaubt nur zwei neue Namen je Channel in zehn Minuten
const GRACE_MS = 3 * UNITS.m; // kurze Abbrüche beenden den Stream nicht
const LATE_PING_MS = 2 * UNITS.h; // so lange nach dem Start löst ein passendes Spiel noch eine Erwähnung aus
const SCHEDULE_MS = 30 * UNITS.m;
const PARALLEL = 8;

/** Ohne Filter immer, sonst nur bei einem der Spiele oder einem Stichwort im Titel. */
function matchesFilter({ games, keywords }, { game, title }) {
  if (!games.length && !keywords.length) return true;
  const has = (text, parts) => parts.some((part) => text.toLowerCase().includes(part.toLowerCase()));
  return games.some((g) => g.toLowerCase() === game.toLowerCase()) || has(title, keywords);
}

const save = (state, $set) => SocialState.updateOne({ _id: state._id }, { $set });

// ── Nachrichten ──────────────────────────────────────────────────────────────

function buttonsFor(creator, url) {
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Ansehen').setStyle(ButtonStyle.Link).setURL(url));
  if (creator.pingRoleId) row.addComponents(new ButtonBuilder().setCustomId(`social_ping_${creator.id}`).setLabel('Benachrichtigungen an/aus').setStyle(ButtonStyle.Secondary));
  return [row];
}

function buildPost(creator, text, embed, url, ping) {
  return {
    content: [ping && creator.pingRoleId && `<@&${creator.pingRoleId}>`, text].filter(Boolean).join(' ').slice(0, 2000),
    embeds: [embed],
    components: buttonsFor(creator, url),
    allowedMentions: { roles: ping && creator.pingRoleId ? [creator.pingRoleId] : [] },
  };
}

const varsOf = (state, item) => ({ name: state.name, title: item.title, game: item.game ?? '', url: item.url });

function buildStreamPost(creator, state, stream, ping) {
  const embed = new EmbedBuilder().setColor(COLORS.danger).setTitle(stream.title.slice(0, 256) || state.name).setURL(stream.url).setAuthor({ name: `🔴 ${state.name}` })
    .setImage(`${stream.image}?t=${Math.floor(Date.now() / REFRESH_MS)}`) // sonst zeigt Discord ewig das erste Bild
    .addFields({ name: 'Zuschauer', value: stream.viewers.toLocaleString('de-DE'), inline: true }, { name: 'Live seit', value: `<t:${Math.floor(stream.startedAt.getTime() / 1000)}:R>`, inline: true });
  if (stream.game) embed.addFields({ name: 'Spiel', value: stream.game, inline: true });
  return buildPost(creator, creator.text ? fillPlaceholders(creator.text, varsOf(state, stream)) : `🔴 **${state.name}** ist jetzt live!`, embed, stream.url, ping);
}

function buildVideoPost(creator, state, video) {
  const url = `https://www.youtube.com/watch?v=${video.id}`;
  const embed = new EmbedBuilder().setColor(COLORS.danger).setTitle(video.title.slice(0, 256) || state.name).setURL(url).setAuthor({ name: state.name })
    .setImage(`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`).setTimestamp(video.publishedAt);
  return buildPost(creator, creator.videoText ? fillPlaceholders(creator.videoText, varsOf(state, { ...video, url })) : `🎬 Neu von **${state.name}**`, embed, url, true);
}

/** Sendet und merkt sich, ob es ging. Ein falscher Channel wird im Dashboard angezeigt, nicht jede Minute neu versucht. */
async function send(guild, creator, state, message) {
  const sent = await guild.channels.cache.get(creator.channelId)?.send(message).catch(logCatch('social.send'));
  await save(state, { error: sent ? null : 'post' });
  return sent ?? null;
}

// ── Während des Streams ──────────────────────────────────────────────────────

async function setLiveRole(guild, creator, live) {
  const role = guild.roles.cache.get(creator.liveRoleId);
  if (!creator.memberId || !isAutoAssignable(role)) return;
  const member = await guild.members.fetch(creator.memberId).catch(ignoreCode(10007));
  await member?.roles[live ? 'add' : 'remove'](role, 'Live-Rolle').catch(logCatch('social.liveRole'));
}

async function startEvent(guild, state, stream) {
  const start = new Date(Date.now() + 10_000); // Discord verlangt einen Beginn in der Zukunft
  const event = await guild.scheduledEvents.create({
    name: (stream.title || state.name).slice(0, 100),
    scheduledStartTime: start,
    scheduledEndTime: new Date(start.getTime() + UNITS.d),
    privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
    entityType: GuildScheduledEventEntityType.External,
    entityMetadata: { location: stream.url },
  });
  await event.setStatus(GuildScheduledEventStatus.Active);
  return event.id;
}

const infoNames = (stream) => [
  `🔴 ${stream.title}`, `👀 ${stream.viewers.toLocaleString('de-DE')} Zuschauer`, `⏱️ ${formatDuration(Math.max(UNITS.m, Math.floor((Date.now() - stream.startedAt) / UNITS.m) * UNITS.m))}`,
].map((name) => name.slice(0, 100));

async function createInfoChannels(guild, creator, stream) {
  const ids = [];
  for (const name of infoNames(stream)) {
    const channel = await guild.channels.create({
      name, type: ChannelType.GuildVoice, parent: creator.infoCategoryId,
      permissionOverwrites: [{ id: guild.id, deny: [P.Connect] }, { id: guild.client.user.id, allow: [P.Connect, P.ManageChannels, P.ViewChannel] }],
    }).catch(logCatch('social.infoChannel'));
    if (!channel) break;
    ids.push(channel.id);
  }
  return ids;
}

async function startStream(guild, creator, state, stream) {
  const pinged = matchesFilter(creator, stream);
  const sent = await send(guild, creator, state, buildStreamPost(creator, state, stream, pinged));
  const running = { ...stream, channelId: creator.channelId, messageId: sent?.id ?? null, pinged, refreshedAt: Date.now(), renamedAt: Date.now(), infoIds: [], eventId: null, liveRole: { memberId: creator.memberId, liveRoleId: creator.liveRoleId } };
  await save(state, { stream: running }); // sofort merken: Was danach schiefgeht, darf die Meldung nicht wiederholen
  await setLiveRole(guild, creator, true);
  if (creator.event) running.eventId = await startEvent(guild, state, stream).catch(logCatch('social.event')) ?? null;
  if (creator.infoCategoryId) running.infoIds = await createInfoChannels(guild, creator, stream);
  if (running.eventId || running.infoIds.length) await save(state, { stream: running });
}

async function updateStream(guild, creator, state, stream) {
  const now = Date.now();
  const running = { ...state.stream, ...stream, missingAt: null };
  if (!running.pinged && now - stream.startedAt < LATE_PING_MS && matchesFilter(creator, stream)) {
    running.pinged = true;
    const sent = await send(guild, creator, state, buildStreamPost(creator, state, stream, true));
    if (sent) {
      if (running.messageId) await guild.channels.cache.get(running.channelId)?.messages.delete(running.messageId).catch(logCatch('social.replace'));
      Object.assign(running, { messageId: sent.id, channelId: creator.channelId, refreshedAt: now });
    }
  } else if (running.messageId && (now - running.refreshedAt > REFRESH_MS || stream.title !== state.stream.title || stream.game !== state.stream.game)) {
    running.refreshedAt = now;
    // Die Erwähnung bleibt im Text stehen, ein Bearbeiten benachrichtigt niemanden noch einmal
    await guild.channels.cache.get(running.channelId)?.messages.edit(running.messageId, buildStreamPost(creator, state, stream, running.pinged)).catch(logCatch('social.edit'));
  }
  if (running.infoIds.length && now - running.renamedAt > RENAME_MS) {
    running.renamedAt = now;
    const names = infoNames(stream);
    for (const [i, id] of running.infoIds.entries()) await guild.channels.cache.get(id)?.setName(names[i]).catch(logCatch('social.rename'));
  }
  await save(state, { stream: running });
}

async function endStream(guild, creator, state) {
  const { stream } = state;
  await save(state, { stream: null });
  await setLiveRole(guild, stream.liveRole, false);
  for (const id of stream.infoIds) await guild.channels.cache.get(id)?.delete('Stream beendet').catch(logCatch('social.infoDelete'));
  if (stream.eventId) {
    const event = await guild.scheduledEvents.fetch(stream.eventId).catch(logCatch('social.eventFetch'));
    if (event?.isActive()) await event.setStatus(GuildScheduledEventStatus.Completed).catch(logCatch('social.eventEnd'));
  }
  const channel = stream.messageId && guild.channels.cache.get(stream.channelId);
  if (!channel) return;
  const video = creator?.platform === 'twitch' && creator.vod && await source.twitchVideo(state.accountId).catch(logCatch('social.vod'));
  const lasted = formatDuration(Math.max(UNITS.m, Math.floor((Date.now() - new Date(stream.startedAt)) / UNITS.m) * UNITS.m));
  const embed = new EmbedBuilder().setColor(COLORS.neutral).setTitle((stream.title || state.name).slice(0, 256)).setURL(video ? video.url : stream.url).setAuthor({ name: state.name })
    .setDescription('⚫ Der Stream ist vorbei.').addFields({ name: 'Dauer', value: lasted, inline: true });
  if (stream.game) embed.addFields({ name: 'Spiel', value: stream.game, inline: true });
  const url = video ? video.url : stream.url;
  await channel.messages.edit(stream.messageId, { embeds: [embed], components: creator ? buttonsFor(creator, url) : [] }).catch(logCatch('social.endEdit'));
  if (video) {
    const message = await channel.messages.fetch(stream.messageId).catch(logCatch('social.vodFetch'));
    const thread = await message?.startThread({ name: `📼 ${stream.title || state.name}`.slice(0, 100) }).catch(logCatch('social.vodThread'));
    await thread?.send(`📼 Aufzeichnung: ${video.url}`).catch(logCatch('social.vodPost'));
  }
}

async function syncStream(guild, creator, state, stream) {
  if (stream && state.stream?.id === stream.id) return updateStream(guild, creator, state, stream);
  if (!state.stream) return stream && startStream(guild, creator, state, stream);
  if (!stream) {
    if (!state.stream.missingAt) return save(state, { 'stream.missingAt': Date.now() });
    if (Date.now() - state.stream.missingAt < GRACE_MS) return null;
  }
  await endStream(guild, creator, state);
  return stream && startStream(guild, creator, { ...state, stream: null }, stream);
}

// ── Videos und Streamplan ────────────────────────────────────────────────────

async function postVideos(guild, creator, state, feeds) {
  for (const kind of ['videos', 'shorts', 'streams']) {
    // Mit API-Schlüssel melden sich Livestreams über syncStream, sobald sie wirklich laufen.
    // shortcut: ohne Schlüssel erscheint ein Livestream, sobald YouTube ihn auflistet, auch schon als Ankündigung
    if (!creator[kind] || (kind === 'streams' && process.env.YOUTUBE_API_KEY)) continue;
    const videos = feeds.get(`${state.accountId}:${kind}`)?.videos ?? [];
    for (const video of [...videos].reverse()) {
      if (video.publishedAt <= state.since || state.seen.includes(video.id)) continue;
      state.seen.push(video.id);
      await SocialState.updateOne({ _id: state._id }, { $push: { seen: { $each: [video.id], $slice: -60 } } });
      await send(guild, creator, state, buildVideoPost(creator, state, video));
    }
  }
}

async function postSchedule(guild, creator, state) {
  if (creator.platform !== 'twitch' || !creator.scheduleChannelId || (state.scheduleAt && Date.now() - state.scheduleAt < SCHEDULE_MS)) return;
  await save(state, { scheduleAt: new Date() });
  const segments = (await source.twitchSchedule(state.accountId)).filter((s) => !s.canceled_until);
  const lines = segments.map((s) => `<t:${Math.floor(Date.parse(s.start_time) / 1000)}:F>\n**${s.title || state.name}**${s.category ? ` · ${s.category.name}` : ''}`);
  const message = { embeds: [new EmbedBuilder().setColor(COLORS.primary).setTitle(`📅 Streamplan von ${state.name}`).setDescription(lines.join('\n\n').slice(0, 4000) || 'Gerade ist nichts geplant.').setURL(`https://www.twitch.tv/${source.parseAccount('twitch', creator.account)}/schedule`)] };
  const channel = guild.channels.cache.get(creator.scheduleChannelId);
  const edited = state.scheduleMessageId && await channel?.messages.edit(state.scheduleMessageId, message).catch(ignoreCode(10008));
  if (edited) return;
  const sent = await channel?.send(message).catch(logCatch('social.schedule'));
  if (sent) await save(state, { scheduleMessageId: sent.id });
}

// ── Durchgang ────────────────────────────────────────────────────────────────

/** Führt fn für alle Einträge aus, höchstens PARALLEL gleichzeitig. */
async function inParallel(list, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

/** Sucht das Konto zu einem neuen oder geänderten Eintrag. */
async function connect({ guild, creator, state }) {
  const account = source.parseAccount(creator.platform, creator.account);
  if (creator.platform === 'twitch' && !source.hasTwitch()) return save(state, { error: 'twitchKeys' });
  const found = account && await (creator.platform === 'twitch' ? source.findTwitch(account) : source.findYoutube(account));
  if (state.stream) await endStream(guild, creator, state);
  // Auch ein Fehlschlag wird gemerkt: Neu gesucht wird erst, wenn jemand den Eintrag ändert
  const $set = { account: `${creator.platform}:${creator.account}`, accountId: found?.id ?? null, name: found?.name ?? '', error: found ? null : 'notFound', since: new Date(), seen: [], scheduleMessageId: null, scheduleAt: null, stream: null };
  await save(state, $set);
  return Object.assign(state, $set);
}

async function loadJobs(client) {
  const configs = await CommunityConfig.find({ 'social.enabled': true }, { guildId: 1, social: 1 }).lean();
  const wanted = configs.flatMap(({ guildId, social }) => social.creators.map((creator) => ({ guildId, creator })));
  const states = await SocialState.find({}).lean();
  const jobs = [];
  for (const { guildId, creator } of wanted) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || !creator.account) continue;
    const state = states.find((s) => s.guildId === guildId && s.creatorId === creator.id) ?? (await SocialState.create({ guildId, creatorId: creator.id })).toObject();
    jobs.push({ guild, creator, state });
  }
  // Entfernt oder ausgeschaltet: laufende Streams sauber beenden
  for (const state of states) {
    if (wanted.some((w) => w.guildId === state.guildId && w.creator.id === state.creatorId)) continue;
    const guild = client.guilds.cache.get(state.guildId);
    if (guild && state.stream) await runInGuild(guild.id, () => endStream(guild, null, state)).catch(logCatch('social.cleanup'));
    if (guild) await SocialState.deleteOne({ _id: state._id });
  }
  return jobs;
}

async function tick(client) {
  const jobs = await loadJobs(client);
  await inParallel(jobs.filter((j) => j.state.account !== `${j.creator.platform}:${j.creator.account}`), (j) => runInGuild(j.guild.id, () => connect(j)).catch(logCatch('social.connect')));
  const ready = jobs.filter((j) => j.state.accountId);
  const on = (platform) => ready.filter((j) => j.creator.platform === platform);
  const unique = (list) => [...new Set(list)];

  // shortcut: ein Abruf je Kanal und Minute, ab ein paar tausend Kanälen auf Webhooks (EventSub, WebSub) umstellen
  const feeds = new Map();
  await inParallel(unique(on('youtube').flatMap(({ creator, state }) => ['videos', 'shorts', 'streams'].filter((k) => creator[k]).map((k) => `${state.accountId}:${k}`))), async (key) => {
    const [channelId, kind] = key.split(':');
    // Fehlschlag: Eintrag fehlt, dann gilt auch hier niemand als offline
    await source.youtubeFeed(channelId, kind).then((feed) => feeds.set(key, feed)).catch(logCatch('social.feed'));
  });
  // null = Abfrage fehlgeschlagen: Dann gilt niemand als offline
  const twitchLive = source.hasTwitch() ? await source.twitchLive(unique(on('twitch').map((j) => j.state.accountId))).catch(logCatch('social.twitch')) ?? null : null;
  const newest = (job) => feeds.get(`${job.state.accountId}:streams`)?.videos.slice(0, 5).map((v) => v.id) ?? [];
  const youtubeLive = process.env.YOUTUBE_API_KEY ? await source.youtubeLive(unique(on('youtube').flatMap(newest))).catch(logCatch('social.youtube')) ?? null : null;

  await inParallel(ready, ({ guild, creator, state }) => runInGuild(guild.id, async () => {
    if (creator.platform === 'twitch') {
      if (twitchLive) await syncStream(guild, creator, state, twitchLive.get(state.accountId) ?? null);
      if (source.hasTwitch()) await postSchedule(guild, creator, state);
      return;
    }
    if (youtubeLive && creator.streams && feeds.has(`${state.accountId}:streams`)) {
      await syncStream(guild, creator, state, newest({ state }).map((id) => youtubeLive.get(id)).find(Boolean) ?? null);
    }
    await postVideos(guild, creator, state, feeds);
  }).catch((err) => logCriticalError('social.tick', err, { guildId: guild.id, creatorId: creator.id })));
}

const initSocial = (client) => every(TICK_MS, 'social.tick', () => tick(client));

/** Knopf unter jeder Meldung: Rolle für Erwähnungen holen oder abgeben. */
async function handleSocialButton(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const { social } = await getCommunity(interaction.guildId);
  const creator = social.creators.find((c) => c.id === interaction.customId.slice('social_ping_'.length));
  const role = interaction.guild.roles.cache.get(creator?.pingRoleId);
  if (!isAutoAssignable(role)) return interaction.editReply({ content: '❌ Diese Rolle kann ich gerade nicht vergeben.' });
  const has = interaction.member.roles.cache.has(role.id);
  await interaction.member.roles[has ? 'remove' : 'add'](role, 'Benachrichtigungen');
  return interaction.editReply({ content: has ? `🔕 Du bekommst keine Meldungen mehr (${role}).` : `🔔 Ab jetzt bekommst du eine Meldung (${role}).` });
}

module.exports = { handleSocialButton, initSocial, matchesFilter };
