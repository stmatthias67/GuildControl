'use strict';

/**
 * socialSources.js
 * Fragt Twitch und YouTube ab.
 * YouTube: öffentliche Feeds, ohne Schlüssel. Mit YOUTUBE_API_KEY erkennt der Bot auch, ob ein Livestream gerade läuft.
 * Twitch: braucht TWITCH_CLIENT_ID und TWITCH_CLIENT_SECRET.
 */

const TIMEOUT_MS = 10_000;
// Von YouTube angelegte Playlists eines Kanals: UC… wird zu UULF… (Videos), UUSH… (Shorts), UULV… (Livestreams)
const FEEDS = { videos: 'UULF', shorts: 'UUSH', streams: 'UULV' };

const get = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Name oder Link aus dem Dashboard → Name bei der Plattform, sonst null. */
function parseAccount(platform, input) {
  const text = input.trim();
  if (platform === 'twitch') return /^(?:(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/)?@?([a-z0-9_]{3,25})(?:[/?#].*)?$/i.exec(text)?.[1].toLowerCase() ?? null;
  const id = /(?:^|\/channel\/)(UC[\w-]{22})(?:[/?#]|$)/.exec(text)?.[1];
  if (id) return id;
  const handle = /^(?:(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/)?@?([\p{L}\p{N}_.·-]{3,60})(?:[/?#].*)?$/u.exec(text)?.[1];
  return handle ? `@${handle}` : null;
}

// ── YouTube ──────────────────────────────────────────────────────────────────

const unescape = (text) => text.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" })[name]);

function parseFeed(xml) {
  const tag = (part, name) => unescape(new RegExp(`<${name}>([^<]*)</${name}>`).exec(part)?.[1] ?? '');
  const [head, ...entries] = xml.split('<entry>');
  return {
    name: tag(/<author>[\s\S]*?<\/author>/.exec(entries[0] ?? head)?.[0] ?? '', 'name'),
    videos: entries.map((e) => ({ id: tag(e, 'yt:videoId'), title: tag(e, 'title'), publishedAt: new Date(tag(e, 'published')) })).filter((v) => v.id),
  };
}

/** @returns {Promise<{ name: string, videos: { id, title, publishedAt }[] } | null>} null = Kanal ohne solche Videos */
async function youtubeFeed(channelId, kind) {
  const res = await get(`https://www.youtube.com/feeds/videos.xml?${kind ? `playlist_id=${FEEDS[kind]}${channelId.slice(2)}` : `channel_id=${channelId}`}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`YouTube-Feed: Status ${res.status}`);
  return parseFeed(await res.text());
}

/** @returns {Promise<{ id: string, name: string } | null>} */
async function findYoutube(account) {
  let id = account;
  if (account.startsWith('@')) {
    const res = await get(`https://www.youtube.com/${encodeURIComponent(account)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`YouTube-Kanal: Status ${res.status}`);
    id = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(await res.text())?.[1];
    if (!id) return null;
  }
  const feed = await youtubeFeed(id);
  return feed && { id, name: feed.name || account };
}

/** Welche dieser Videos sind gerade live? */
async function youtubeLive(videoIds) {
  const live = new Map();
  for (const ids of chunk(videoIds, 50)) {
    const res = await get(`https://www.googleapis.com/youtube/v3/videos?part=snippet,liveStreamingDetails&id=${ids.join(',')}`, { headers: { 'X-Goog-Api-Key': process.env.YOUTUBE_API_KEY } });
    if (!res.ok) throw new Error(`YouTube-API: Status ${res.status}`);
    for (const { id, snippet, liveStreamingDetails: d } of (await res.json()).items) {
      if (snippet.liveBroadcastContent !== 'live') continue;
      live.set(id, {
        id, title: snippet.title, game: '', viewers: Number(d?.concurrentViewers ?? 0), startedAt: new Date(d?.actualStartTime ?? Date.now()),
        url: `https://www.youtube.com/watch?v=${id}`, image: `https://i.ytimg.com/vi/${id}/hqdefault_live.jpg`,
      });
    }
  }
  return live;
}

// ── Twitch ───────────────────────────────────────────────────────────────────

const hasTwitch = () => Boolean(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET);
let token = null;

async function twitchToken() {
  if (token && token.until > Date.now()) return token.value;
  const res = await get('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: process.env.TWITCH_CLIENT_ID, client_secret: process.env.TWITCH_CLIENT_SECRET, grant_type: 'client_credentials' }),
  });
  if (!res.ok) throw new Error(`Twitch-Anmeldung: Status ${res.status}`);
  const { access_token: value, expires_in: seconds } = await res.json();
  token = { value, until: Date.now() + (seconds - 300) * 1000 };
  return value;
}

/** @param {[string, string][]} query @returns {Promise<any>} data der Antwort, null bei 404 */
async function twitch(path, query) {
  const res = await get(`https://api.twitch.tv/helix/${path}?${new URLSearchParams(query)}`, { headers: { 'Client-Id': process.env.TWITCH_CLIENT_ID, Authorization: `Bearer ${await twitchToken()}` } });
  if (res.status === 401) token = null; // abgelaufen: der nächste Durchgang meldet sich neu an
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Twitch ${path}: Status ${res.status}`);
  return (await res.json()).data;
}

async function findTwitch(login) {
  const [user] = await twitch('users', [['login', login]]) ?? [];
  return user ? { id: user.id, name: user.display_name } : null;
}

/** @returns {Promise<Map<string, object>>} Konto-ID → laufender Stream */
async function twitchLive(userIds) {
  const live = new Map();
  for (const ids of chunk(userIds, 100)) {
    for (const s of await twitch('streams', [['first', '100'], ...ids.map((id) => ['user_id', id])]) ?? []) {
      live.set(s.user_id, {
        id: s.id, title: s.title, game: s.game_name, viewers: s.viewer_count, startedAt: new Date(s.started_at),
        url: `https://www.twitch.tv/${s.user_login}`, image: s.thumbnail_url.replace('{width}x{height}', '1280x720'),
      });
    }
  }
  return live;
}

const twitchVideo = async (userId) => (await twitch('videos', [['user_id', userId], ['type', 'archive'], ['first', '1']]))?.[0] ?? null;
const twitchSchedule = async (userId) => (await twitch('schedule', [['broadcaster_id', userId], ['first', '10']]))?.segments ?? [];

module.exports = { findTwitch, findYoutube, hasTwitch, parseAccount, parseFeed, twitchLive, twitchSchedule, twitchVideo, youtubeFeed, youtubeLive };
