'use strict';

const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, InteractionContextType } = require('discord.js');
const Giveaway = require('../models/Giveaway');
const { getEngagement, isManager } = require('../utils/engagement');
const { control, settingsOf, start } = require('../utils/giveaways');

const STATUS = { planned: '🗓️ Geplant', running: '🟢 Läuft', paused: '⏸️ Pausiert', ended: '🏁 Beendet' };
// Subcommand → Aktion, Zustände, in denen sie geht, und die Antwort
const CONTROL = {
  beenden: { action: 'end', from: ['running', 'paused'], done: '✅ Beendet, die Gewinner stehen fest.' },
  neuziehen: { action: 'reroll', from: ['ended'], done: '✅ Neu gezogen.' },
  pause: { action: 'pause', from: ['running'], done: '✅ Pausiert, die Restzeit bleibt erhalten.' },
  weiter: { action: 'resume', from: ['paused'], done: '✅ Das Giveaway läuft weiter.' },
  abbrechen: { action: 'cancel', from: ['planned', 'running', 'paused'], done: '✅ Abgebrochen, niemand gewinnt.' },
};
const picker = (name, description) => (s) => s.setName(name).setDescription(description)
  .addStringOption((o) => o.setName('giveaway').setDescription('Welches Giveaway?').setRequired(true).setAutocomplete(true));

module.exports = {
  // Keine setDefaultMemberPermissions: Die Manager-Rollen aus dem Dashboard sähen den Command sonst nicht. Geprüft wird unten.
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Giveaways starten und steuern.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s
      .setName('start')
      .setDescription('Startet ein Giveaway oder einen Drop.')
      .addStringOption((o) => o.setName('preis').setDescription('Was gibt es zu gewinnen? Pflicht ohne Vorlage.').setMaxLength(200))
      .addStringOption((o) => o.setName('vorlage').setDescription('Einstellungen aus einer Vorlage übernehmen.').setAutocomplete(true))
      .addIntegerOption((o) => o.setName('gewinner').setDescription('Anzahl der Gewinner (Standard: 1).').setMinValue(1).setMaxValue(50))
      .addIntegerOption((o) => o.setName('stunden').setDescription('Laufzeit in Stunden (Standard: aus dem Dashboard).').setMinValue(1).setMaxValue(720))
      .addBooleanOption((o) => o.setName('drop').setDescription('Wer zuerst klickt, gewinnt sofort.'))
      .addIntegerOption((o) => o.setName('level').setDescription('Mindest-Level zum Teilnehmen.').setMinValue(1))
      .addRoleOption((o) => o.setName('rolle').setDescription('Nur Mitglieder mit dieser Rolle dürfen teilnehmen.'))
      .addChannelOption((o) => o.setName('kanal').setDescription('Zielkanal (Standard: aktueller Kanal).')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand(picker('beenden', 'Beendet ein Giveaway sofort und zieht die Gewinner.'))
    .addSubcommand(picker('neuziehen', 'Zieht einen weiteren Gewinner für ein beendetes Giveaway.'))
    .addSubcommand(picker('pause', 'Hält ein Giveaway an.'))
    .addSubcommand(picker('weiter', 'Setzt ein pausiertes Giveaway fort.'))
    .addSubcommand(picker('abbrechen', 'Bricht ein Giveaway ohne Gewinner ab.'))
    .addSubcommand((s) => s.setName('liste').setDescription('Zeigt geplante und laufende Giveaways.')),

  async autocomplete(interaction) {
    const { name, value } = interaction.options.getFocused(true);
    const sub = interaction.options.getSubcommand();
    const found = await Giveaway.find({ guildId: interaction.guildId, status: name === 'vorlage' ? 'template' : { $in: CONTROL[sub]?.from ?? [] } })
      .sort({ createdAt: -1 }).limit(100);
    const text = value.toLowerCase();
    return interaction.respond(found
      .map((g) => ({ name: (g.status === 'template' ? g.name || g.prize : `${g.prize} (${g.createdAt.toLocaleDateString('de-DE')})`).slice(0, 100), value: String(g._id) }))
      .filter((o) => o.name.toLowerCase().includes(text)).slice(0, 25));
  },

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const { client, guildId, options } = interaction;
    const cfg = await getEngagement(guildId);
    if (cfg?.giveaways?.enabled === false) return interaction.editReply('❌ Giveaways sind auf diesem Server nicht aktiviert.');
    if (!isManager(interaction.member, cfg?.giveaways?.managerRoleIds)) return interaction.editReply('❌ Du darfst hier keine Giveaways verwalten.');

    const find = (id, status) => (/^[a-f0-9]{24}$/.test(id ?? '') ? Giveaway.findOne({ _id: id, guildId, status }) : null);
    const sub = options.getSubcommand();
    if (sub === 'liste') {
      const list = await Giveaway.find({ guildId, status: { $in: ['planned', 'running', 'paused'] } }).sort({ startAt: 1 }).limit(20);
      const lines = list.map((g) => `${STATUS[g.status]} **${g.prize}** <#${g.channelId}>${g.endAt ? ` <t:${Math.floor(g.endAt / 1000)}:R>` : ''}`);
      return interaction.editReply(lines.join('\n').slice(0, 2000) || 'Gerade läuft kein Giveaway.');
    }
    if (sub !== 'start') {
      const { action, from, done } = CONTROL[sub];
      const giveaway = await find(options.getString('giveaway'), { $in: from });
      const result = giveaway && await control(client, giveaway, action);
      if (!result) return interaction.editReply('❌ Das geht bei diesem Giveaway nicht. Wähle eins aus der Liste.');
      return interaction.editReply(action === 'reroll' && !result.length ? '❌ Es ist niemand mehr übrig, der gewinnen kann.' : done);
    }

    const templateId = options.getString('vorlage');
    const template = await find(templateId, 'template');
    if (templateId && !template) return interaction.editReply('❌ Diese Vorlage gibt es nicht. Wähle eine aus der Liste.');
    const base = template ? settingsOf(template) : { minutes: Math.max(1, Math.round((cfg?.giveaways?.defaultDuration ?? 86400) / 60)), conditions: {} };
    const prize = options.getString('preis') ?? base.prize;
    if (!prize) return interaction.editReply('❌ Bitte gib einen Preis oder eine Vorlage an.');
    const chosen = options.getChannel('kanal');
    const channel = chosen ?? interaction.guild.channels.cache.get(base.channelId) ?? interaction.channel;
    if (!channel.permissionsFor(interaction.guild.members.me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) {
      return interaction.editReply(`❌ Mir fehlen Rechte in ${channel} (Senden und Links einbetten).`);
    }
    const role = options.getRole('rolle');
    const planned = await Giveaway.create({
      ...base, guildId, prize, channelId: channel.id, hostedBy: interaction.user.id,
      kind: (options.getBoolean('drop') ?? base.kind === 'drop') ? 'drop' : 'raffle',
      winnerCount: options.getInteger('gewinner') ?? base.winnerCount ?? 1,
      minutes: options.getInteger('stunden') ? options.getInteger('stunden') * 60 : base.minutes,
      conditions: { ...base.conditions, ...(role && { roleIds: [role.id] }), ...(options.getInteger('level') && { level: options.getInteger('level') }) },
    });
    const running = await start(client, planned);
    return interaction.editReply(running ? `✅ Das Giveaway läuft in ${channel}.` : '❌ Ich konnte die Nachricht nicht senden. Bitte prüfe meine Rechte im Channel.');
  },
};
