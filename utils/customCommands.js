'use strict';

/**
 * customCommands.js
 * Eigene Commands aus dem Dashboard: !name (prefix), Auto-Antworten (auto) und Slash-Commands (slash).
 */

const { randomInt } = require('crypto');
const CustomCommand = require('../models/CustomCommand');
const User = require('../models/User');
const { fillPlaceholders, buildEmbed } = require('./messageTemplate');
const { logCatch, logCriticalError } = require('./errorLogger');

const PREFIX = '!';
const SLASH_NAME = /^[-_\p{Ll}\p{Lo}\p{N}]{1,32}$/u;
const MAX_GUILD_COMMANDS = 100; // Discord-Limit

const cooldowns = new Map(); // `${commandId}-${userId}` → Ablaufzeit

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Kommt der Trigger als ganzes Wort (oder ganze Wortfolge) vor? „hi“ soll nicht auf „Schiff“ reagieren. */
function matchesTrigger(content, trigger) {
  if (!trigger.trim()) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(trigger.trim())}(?![\\p{L}\\p{N}])`, 'iu').test(content);
}

/** Findet den passenden Command: erst !name, dann Auto-Antworten. */
function findCommand(commands, content) {
  if (content.startsWith(PREFIX)) {
    const name = content.slice(PREFIX.length).split(/\s+/)[0].toLowerCase();
    const hit = name && commands.find((c) => c.type === 'prefix' && c.name.toLowerCase() === name);
    if (hit) return hit;
  }
  return commands.find((c) => c.type === 'auto' && c.triggers.some((t) => matchesTrigger(content, t)));
}

function buildResponse(command, member) {
  const vars = {
    user: member.toString(),
    username: member.user.username,
    server: member.guild.name,
    membercount: String(member.guild.memberCount),
  };
  const { type, text, embed, randomResponses } = command.response;
  const payload = { allowedMentions: { users: [member.id] } }; // nie @everyone oder Rollen anpingen
  if (type === 'embed') {
    const built = buildEmbed(embed ?? {}, vars);
    return built && { ...payload, embeds: [built] };
  }
  const raw = type === 'random' ? randomResponses?.length && randomResponses[randomInt(randomResponses.length)] : text;
  const content = fillPlaceholders(raw || '', vars).trim();
  return content ? { ...payload, content } : null;
}

/** @returns {Promise<string|null>} Ablehnungsgrund oder null */
async function denyReason(command, member) {
  if (command.requiredRoleIds?.length && !command.requiredRoleIds.some((id) => member.roles.cache.has(id))) {
    return '❌ Dir fehlt die nötige Rolle dafür.';
  }
  if (command.requiredLevel > 0) {
    const user = await User.findOne({ guildId: member.guild.id, userId: member.id }).lean();
    if ((user?.level ?? 0) < command.requiredLevel) return `❌ Dafür brauchst du Level ${command.requiredLevel}.`;
  }
  const key = `${command._id}-${member.id}`;
  const now = Date.now();
  if ((cooldowns.get(key) ?? 0) > now) return '⏳ Bitte warte kurz, bevor du das wieder benutzt.';
  if (cooldowns.size > 5000) for (const [k, until] of cooldowns) if (until <= now) cooldowns.delete(k);
  cooldowns.set(key, now + command.cooldown * 1000);
  return null;
}

async function countUse(command, member) {
  if (!command.logUsage) return;
  console.log(`[custom-command] ${command.name} von ${member.user.tag} (${member.guild.id})`);
  await CustomCommand.updateOne({ _id: command._id }, { $inc: { uses: 1 } }).catch(logCatch('customCommands.count'));
}

async function handleMessage(message) {
  if (!message.content || !message.member) return;
  const commands = await CustomCommand.find({ guildId: message.guild.id, enabled: true, type: { $in: ['prefix', 'auto'] } }).lean();
  const command = findCommand(commands, message.content);
  if (!command) return;

  const denied = await denyReason(command, message.member);
  if (denied) {
    if (command.type === 'prefix') await message.reply({ content: denied, allowedMentions: { repliedUser: false } }).catch(logCatch('customCommands.deny'));
    return;
  }
  const response = buildResponse(command, message.member);
  if (!response) return;
  await message.channel.send(response).catch(logCatch('customCommands.send'));
  if (command.deleteTrigger) await message.delete().catch(logCatch('customCommands.deleteTrigger'));
  await countUse(command, message.member);
}

async function handleSlash(interaction) {
  const command = interaction.guild
    && await CustomCommand.findOne({ guildId: interaction.guild.id, name: interaction.commandName, type: 'slash', enabled: true }).lean();
  if (!command) return interaction.reply({ content: '❌ Diesen Command gibt es nicht mehr.', ephemeral: true });

  const denied = await denyReason(command, interaction.member);
  if (denied) return interaction.reply({ content: denied, ephemeral: true });
  const response = buildResponse(command, interaction.member);
  if (!response) return interaction.reply({ content: '❌ Für diesen Command ist keine Antwort hinterlegt.', ephemeral: true });
  await interaction.reply(response);
  return countUse(command, interaction.member);
}

/** Meldet die Slash-Commands eines Servers bei Discord an und ersetzt dabei die alten. */
async function syncGuildCommands(client, guildId) {
  const guild = await client.guilds.fetch(guildId);
  const commands = await CustomCommand.find({ guildId, type: 'slash', enabled: true }).sort({ name: 1 }).lean();
  const valid = commands.filter((c) => SLASH_NAME.test(c.name) && !client.commands.has(c.name)).slice(0, MAX_GUILD_COMMANDS);
  await guild.commands.set(valid.map((c) => ({ name: c.name, description: 'Eigener Command dieses Servers' })));
  return { registered: valid.length, skipped: commands.filter((c) => !valid.includes(c)).map((c) => c.name) };
}

/** Beim Start: Server mit Slash-Commands abgleichen, falls ein Webhook während der Auszeit verloren ging. */
async function syncAllGuildCommands(client) {
  for (const guildId of await CustomCommand.distinct('guildId', { type: 'slash' })) {
    if (!client.guilds.cache.has(guildId)) continue;
    await syncGuildCommands(client, guildId).catch((err) => logCriticalError('customCommands.sync', err, { guildId }));
  }
}

module.exports = { handleMessage, handleSlash, syncGuildCommands, syncAllGuildCommands, matchesTrigger, findCommand, buildResponse };
