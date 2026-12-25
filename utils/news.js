'use strict';

/** Neuigkeiten aus dem Dashboard zur geplanten Zeit senden, wiederholen und nach einer Änderung nachziehen. */

const { ChannelType } = require('discord.js');
const Announcement = require('../models/Announcement');
const { nextRun } = require('./giveawayRules');
const { runInGuild, getTimeZone } = require('./guildContext');
const { every } = require('./scheduler');
const { logCatch, logCriticalError } = require('./errorLogger');

const TICK_MS = 15_000;

/** Gleicher Aufbau wie toDiscordMessage() in WEB lib/embeds.ts, dazu die Rollen, die erwähnt werden. */
function buildNews({ content, embed: e }, roleIds = []) {
  const embed = {
    title: e.title || undefined,
    url: (e.title && e.url) || undefined,
    description: e.description || undefined,
    color: parseInt((e.color ?? '#5865f2').slice(1), 16),
    author: e.author ? { name: e.author } : undefined,
    footer: e.footer ? { text: e.footer } : undefined,
    thumbnail: e.thumbnail ? { url: e.thumbnail } : undefined,
    image: e.image ? { url: e.image } : undefined,
    fields: e.fields ?? [],
  };
  const hasEmbed = embed.title || embed.description || embed.author || embed.footer || embed.thumbnail || embed.image || embed.fields.length;
  const pings = roleIds.map((id) => `<@&${id}>`).join(' ');
  return {
    content: [pings, content].filter(Boolean).join('\n').slice(0, 2000),
    embeds: hasEmbed ? [embed] : [],
    allowedMentions: { roles: roleIds },
  };
}

async function sendNews(client, news) {
  const next = news.repeat === 'none' ? { status: 'sent' } : { sendAt: nextRun(news.sendAt, news.repeat, await getTimeZone(news.guildId)) };
  // Erst abhaken, dann senden: Nach einem Absturz lieber eine Meldung zu wenig als dieselbe zweimal
  const claimed = await Announcement.updateOne({ _id: news._id, status: 'planned', sendAt: news.sendAt }, { $set: { ...next, sentAt: new Date(), syncPending: false } });
  if (!claimed.modifiedCount) return;
  const guild = client.guilds.cache.get(news.guildId);
  const messages = [];
  const failed = [];
  for (const { channelId, roleIds } of news.targets) {
    const channel = guild.channels.cache.get(channelId);
    const sent = await channel?.send(buildNews(news, roleIds)).catch(logCatch('news.send'));
    if (!sent) {
      failed.push(channelId);
      continue;
    }
    messages.push({ channelId, messageId: sent.id });
    if (news.publish && channel.type === ChannelType.GuildAnnouncement) await sent.crosspost().catch(logCatch('news.publish'));
  }
  await Announcement.updateOne({ _id: news._id }, { $set: { messages, failed } });
}

async function updateNews(client, news) {
  await Announcement.updateOne({ _id: news._id }, { $set: { syncPending: false } });
  const guild = client.guilds.cache.get(news.guildId);
  for (const { channelId, messageId } of news.messages) {
    const roleIds = news.targets.find((t) => t.channelId === channelId)?.roleIds;
    await guild.channels.cache.get(channelId)?.messages.edit(messageId, buildNews(news, roleIds)).catch(logCatch('news.edit'));
  }
}

async function tick(client) {
  const jobs = [
    [{ status: 'planned', sendAt: { $lte: new Date() } }, sendNews],
    [{ status: { $ne: 'draft' }, syncPending: true }, updateNews],
  ];
  for (const [filter, run] of jobs) {
    for (const news of await Announcement.find(filter).limit(50)) {
      if (!client.guilds.cache.has(news.guildId)) continue;
      await runInGuild(news.guildId, () => run(client, news)).catch((err) => logCriticalError('news.tick', err, { guildId: news.guildId, id: String(news._id) }));
    }
  }
}

const initNews = (client) => every(TICK_MS, 'news.tick', () => tick(client));

module.exports = { buildNews, initNews };
