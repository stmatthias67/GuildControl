'use strict';

/**
 * restore.js
 * Legt gelöschte Channels und Rollen neu an. Grundlage ist ein Abbild vom Moment des Löschens, zehn Minuten im Speicher.
 * Nachrichten kommen nicht zurück. Einstellungen aus dem Dashboard zeigen danach auf die neuen Channels und Rollen.
 */

const mongoose = require('mongoose');
const { ChannelType } = require('discord.js');
const { logCatch } = require('./errorLogger');

const KEEP_MS = 10 * 60_000;
const WAIT_MS = 1_500; // das Lösch-Event kommt manchmal erst nach dem Audit-Log
const MAX_ROLE_MEMBERS = 250;
// Alle Einstellungen, in denen Channel- oder Rollen-IDs stehen
const CONFIGS = [
  'ApplicationConfig', 'CommunityConfig', 'DonatorConfig', 'EconomyConfig', 'EngagementConfig', 'GuildConfig', 'LevelRole', 'RankConfig',
  'RoleLink', 'SecurityConfig', 'StatsConfig', 'TicketConfig', 'VoiceConfig', 'WelcomeConfig',
];

const snapshots = new Map(); // alte ID → Abbild
const renewed = new Map(); // alte ID → neue ID
const queues = new Map(); // guildId → laufende Wiederherstellung

function keep(map, key, value) {
  map.set(key, value);
  setTimeout(() => map.delete(key), KEEP_MS).unref();
}

const asOptions = (overwrite) => Object.fromEntries([...overwrite.allow.toArray().map((f) => [f, true]), ...overwrite.deny.toArray().map((f) => [f, false])]);

function rememberChannel(channel) {
  if (!channel.guild || !channel.permissionOverwrites) return;
  keep(snapshots, channel.id, {
    kind: channel.type === ChannelType.GuildCategory ? 'category' : 'channel',
    name: channel.name,
    parentId: channel.parentId,
    children: [...channel.guild.channels.cache.filter((c) => c.parentId === channel.id).keys()],
    overwrites: channel.permissionOverwrites.cache.map(({ id, type, allow, deny }) => ({ id, type, allow, deny })),
    options: {
      name: channel.name, type: channel.type, position: channel.rawPosition, topic: channel.topic ?? undefined, nsfw: channel.nsfw,
      bitrate: channel.bitrate, userLimit: channel.userLimit, rateLimitPerUser: channel.rateLimitPerUser ?? undefined,
      availableTags: channel.availableTags?.map(({ name, moderated, emoji }) => ({ name, moderated, emoji })),
    },
  });
}

function rememberRole(role) {
  if (role.managed) return; // gehört einem Bot, die legt Discord selbst an
  keep(snapshots, role.id, {
    kind: 'role',
    name: role.name,
    memberIds: [...role.members.keys()].slice(0, MAX_ROLE_MEMBERS),
    channels: role.guild.channels.cache.filter((c) => c.permissionOverwrites?.cache.has(role.id))
      .map((c) => ({ id: c.id, options: asOptions(c.permissionOverwrites.cache.get(role.id)) })),
    permissions: role.permissions.bitfield,
    options: { name: role.name, colors: { primaryColor: role.color }, hoist: role.hoist, mentionable: role.mentionable, position: role.rawPosition },
  });
}

const current = (id) => renewed.get(id) ?? id;

async function createRole(guild, shot, exceptUserId) {
  const role = await guild.roles.create({ ...shot.options, permissions: shot.permissions & guild.members.me.permissions.bitfield, reason: 'Wiederhergestellt' });
  for (const { id, options } of shot.channels) {
    await guild.channels.cache.get(current(id))?.permissionOverwrites.edit(role.id, options).catch(logCatch('restore.overwrite'));
  }
  for (const id of shot.memberIds.filter((m) => m !== exceptUserId)) {
    await guild.members.cache.get(id)?.roles.add(role, 'Wiederhergestellt').catch(logCatch('restore.member'));
  }
  return role;
}

async function createChannel(guild, shot) {
  const channel = await guild.channels.create({
    ...shot.options,
    parent: guild.channels.cache.has(current(shot.parentId)) ? current(shot.parentId) : undefined,
    permissionOverwrites: shot.overwrites.map((o) => ({ ...o, id: current(o.id) })).filter((o) => o.type === 1 || guild.roles.cache.has(o.id)),
    reason: 'Wiederhergestellt',
  });
  for (const id of shot.children) {
    await guild.channels.cache.get(id)?.setParent?.(channel.id, { lockPermissions: false }).catch(logCatch('restore.child'));
  }
  return channel;
}

/** Alle Stellen in einem Dokument, an denen diese ID steht, als Mongo-Pfade. */
function findPaths(value, id, path = '') {
  if (value === id) return [path];
  if (!value || typeof value !== 'object' || value instanceof Date || value._bsontype) return [];
  return Object.entries(value).flatMap(([key, child]) => findPaths(child, id, path ? `${path}.${key}` : key));
}

async function updateSettings(guildId, oldId, newId) {
  for (const name of CONFIGS) {
    const Model = mongoose.models[name];
    for (const doc of await Model?.find({ guildId }).lean() ?? []) {
      const paths = findPaths(doc, oldId);
      if (paths.length) await Model.updateOne({ _id: doc._id }, { $set: Object.fromEntries(paths.map((p) => [p, newId])) });
    }
  }
}

async function run(guild, ids, exceptUserId) {
  await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
  const done = [];
  const failed = [];
  for (const kind of ['role', 'category', 'channel']) {
    for (const id of ids) {
      const shot = snapshots.get(id);
      if (shot?.kind !== kind || renewed.has(id)) continue;
      try {
        const created = kind === 'role' ? await createRole(guild, shot, exceptUserId) : await createChannel(guild, shot);
        keep(renewed, id, created.id);
        await updateSettings(guild.id, id, created.id);
        done.push(String(created));
      } catch (err) {
        logCatch('restore.create')(err);
        failed.push(shot.name);
      }
    }
  }
  return { done, failed };
}

/** Stellt die gelöschten Channels und Rollen wieder her, je Server eins nach dem anderen. */
function restore(guild, ids, exceptUserId) {
  const next = (queues.get(guild.id) ?? Promise.resolve()).then(() => run(guild, ids, exceptUserId));
  queues.set(guild.id, next.catch(logCatch('restore.queue')));
  return next;
}

module.exports = { rememberChannel, rememberRole, restore, findPaths };
