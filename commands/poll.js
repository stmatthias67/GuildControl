const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { getEngagement, isManager, savePoll } = require('../utils/engagement');
const { logCatch } = require('../utils/errorLogger');

const EMOJI_MAP = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

const DURATION_MAP = {
  '5m':  5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h':  60 * 60 * 1000,
  '6h':  6 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('poll')
    .setDescription('Erstellt eine Umfrage mit bis zu 10 Optionen.')
    .addStringOption(o =>
      o.setName('frage').setDescription('Die Frage der Umfrage.').setRequired(true).setMaxLength(256)
    )
    .addStringOption(o =>
      o.setName('optionen')
        .setDescription('Optionen, getrennt durch | (z.B. Ja | Nein | Vielleicht). Min. 2, Max. 10.')
        .setRequired(true)
    )
    .addStringOption(o =>
      o.setName('dauer')
        .setDescription('Wie lange läuft die Umfrage?')
        .setRequired(false)
        .addChoices(
          { name: '5 Minuten',  value: '5m'  },
          { name: '15 Minuten', value: '15m' },
          { name: '30 Minuten', value: '30m' },
          { name: '1 Stunde',   value: '1h'  },
          { name: '6 Stunden',  value: '6h'  },
          { name: '12 Stunden', value: '12h' },
          { name: '24 Stunden', value: '24h' },
        )
    )
    .addChannelOption(o =>
      o.setName('kanal')
        .setDescription('Zielkanal (Standard: aktueller Kanal).')
        .setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
      const question    = interaction.options.getString('frage');
      const rawOptions  = interaction.options.getString('optionen');
      const durationKey = interaction.options.getString('dauer') ?? null;
      const targetChannel = interaction.options.getChannel('kanal') ?? interaction.channel;

      const cfg = await getEngagement(interaction.guild.id);
      if (cfg?.enabled) {
        if (!cfg.polls?.enabled) {
          return interaction.editReply({ content: '❌ Umfragen sind auf diesem Server deaktiviert.' });
        }
        // Ohne ausgewählte Manager-Rollen darf wie bisher jeder Umfragen erstellen.
        if (cfg.polls.managerRoleIds?.length && !isManager(interaction.member, cfg.polls.managerRoleIds)) {
          return interaction.editReply({ content: '❌ Du darfst hier keine Umfragen erstellen.' });
        }
      }

      // Optionen parsen & validieren
      const options = rawOptions.split('|').map(o => o.trim()).filter(o => o.length > 0);

      if (options.length < 2) {
        return interaction.editReply({ content: '❌ Bitte gib mindestens **2 Optionen** an, getrennt durch `|`.' });
      }
      if (options.length > 10) {
        return interaction.editReply({ content: '❌ Maximal **10 Optionen** sind erlaubt.' });
      }

      if (!targetChannel.isTextBased?.()) {
        return interaction.editReply({ content: '❌ Bitte wähle einen Textkanal.' });
      }
      // Auch der Nutzer muss dort schreiben dürfen, sonst postet der Bot stellvertretend in gesperrte Kanäle.
      if (!targetChannel.permissionsFor(interaction.member).has(PermissionFlagsBits.SendMessages)) {
        return interaction.editReply({ content: `❌ Du darfst in ${targetChannel} nicht schreiben.` });
      }
      // Schreibrechte prüfen
      if (!targetChannel.permissionsFor(interaction.guild.members.me).has(PermissionFlagsBits.SendMessages)) {
        return interaction.editReply({ content: `❌ Ich habe keine Schreibrechte in ${targetChannel}.` });
      }

      const endsAt   = durationKey ? Date.now() + DURATION_MAP[durationKey] : null;
      const endsText = endsAt ? `\n⏱️ Endet: <t:${Math.floor(endsAt / 1000)}:R>` : '';

      const optionLines = options.map((opt, i) => `${EMOJI_MAP[i]} **${opt}**`).join('\n');

      const embed = new EmbedBuilder()
        .setTitle(`📊 ${question}`)
        .setDescription(`${optionLines}${endsText}`)
        .setColor('#5865F2')
        .setFooter({
          text: `Umfrage von ${interaction.user.tag}`,
          iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
        })
        .setTimestamp();

      const pollMessage = await targetChannel.send({ embeds: [embed] });

      try {
        // Reactions hinzufügen (sequenziell, um Rate Limits zu vermeiden)
        for (let i = 0; i < options.length; i++) {
          await pollMessage.react(EMOJI_MAP[i]);
        }
        // Die Auswertung übernimmt der Scheduler in utils/engagement.js, auch nach einem Neustart.
        if (endsAt) {
          await savePoll(interaction.guild.id, {
            id: pollMessage.id,
            title: question,
            channelId: targetChannel.id,
            messageId: pollMessage.id,
            options: options.map((label, i) => ({ label, emoji: EMOJI_MAP[i] })),
            allowMultiple: true, // Reaktionen lassen immer mehrere Antworten zu
            endAt: new Date(endsAt),
            createdBy: interaction.user.id,
          });
        }
      } catch (err) {
        await pollMessage.delete().catch(logCatch('poll.rollback'));
        throw err;
      }

      await interaction.editReply({
        content: `✅ Umfrage wurde in ${targetChannel} gepostet!${endsAt ? ` Sie endet <t:${Math.floor(endsAt / 1000)}:R>.` : ''}`,
      });
    } catch (error) {
      console.error('[poll] Fehler:', error);
      await interaction.editReply({ content: '❌ Ein Fehler ist aufgetreten. Bitte versuche es erneut.' });
    }
  },
};

