'use strict';

/**
 * tempVoice.js
 * „Create Channel“: Wer dem Create-Channel beitritt, bekommt einen eigenen Voice-Channel.
 * Leere Channels werden gelöscht, nach einem Neustart räumt cleanupTempChannels() nach.
 */

const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const TempVoiceChannel = require('../models/TempVoiceChannel');
const { logCatch, logCriticalError } = require('./errorLogger');

/** @returns {Promise<boolean>} true, wenn der Beitritt dem Create-Channel galt */
async function handleCreatorJoin(newState, voiceConfig) {
  if (!voiceConfig?.creatorChannelId || newState.channelId !== voiceConfig.creatorChannelId) return false;
  const { guild, member } = newState;

  // Wer schon einen eigenen Channel hat, landet wieder dort statt einen zweiten zu bekommen.
  const existing = await TempVoiceChannel.findOne({ guildId: guild.id, ownerId: member.id });
  const own = existing && guild.channels.cache.get(existing.channelId);
  if (own) {
    await member.voice.setChannel(own).catch(logCatch('tempVoice.moveBack'));
    return true;
  }
  if (existing) await existing.deleteOne();

  const parent = guild.channels.cache.get(voiceConfig.creatorCategoryId) ?? newState.channel.parent;
  let channel;
  try {
    channel = await guild.channels.create({
      name: `🔊 ${member.displayName}`.slice(0, 100),
      type: ChannelType.GuildVoice,
      parent: parent?.id,
      // Eigene Overwrites ersetzen die der Kategorie, deshalb deren Regeln mitnehmen.
      permissionOverwrites: [
        ...(parent?.permissionOverwrites.cache.filter((o) => o.id !== member.id).values() ?? []),
        { id: member.id, allow: [P.ViewChannel, P.Connect, P.ManageChannels, P.MoveMembers] },
      ],
      reason: `Create Channel: ${member.user.tag}`,
    });
    await TempVoiceChannel.create({ guildId: guild.id, channelId: channel.id, ownerId: member.id });
    await member.voice.setChannel(channel);
  } catch (err) {
    // Häufigster Fall: Mitglied ist schon wieder weg. Den leeren Channel nicht stehen lassen.
    logCriticalError('tempVoice.create', err, { guildId: guild.id, userId: member.id });
    if (channel) await removeChannel(channel);
  }
  return true;
}

async function removeChannel(channel) {
  // Nur bei Erfolg (oder schon gelöscht) vergessen, sonst versucht es der nächste Start erneut.
  try {
    await channel.delete('Create Channel: leer');
  } catch (err) {
    if (err.code !== 10003) return void logCriticalError('tempVoice.delete', err, { channelId: channel.id });
  }
  await TempVoiceChannel.deleteOne({ channelId: channel.id });
}

/** Nach dem Verlassen: eigenen Channel löschen, wenn niemand mehr da ist. */
async function handleTempLeave(oldState) {
  const { channel } = oldState;
  if (!channel || channel.members.size > 0) return;
  if (await TempVoiceChannel.exists({ channelId: channel.id })) await removeChannel(channel);
}

async function cleanupTempChannels(client) {
  for (const doc of await TempVoiceChannel.find({})) {
    const guild = client.guilds.cache.get(doc.guildId);
    if (guild && !guild.available) continue; // Discord-Ausfall: nichts voreilig vergessen
    const channel = guild?.channels.cache.get(doc.channelId);
    if (!channel) await doc.deleteOne();
    else if (channel.members.size === 0) await removeChannel(channel);
  }
}

module.exports = { handleCreatorJoin, handleTempLeave, cleanupTempChannels };
