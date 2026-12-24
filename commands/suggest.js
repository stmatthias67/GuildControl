const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require('discord.js');
const mongoose = require('mongoose');
const Suggestion = require('../models/Suggestion');
const { getEngagement } = require('../utils/engagement');
const { logCatch } = require('../utils/errorLogger');

const STATUS_CONFIG = {
  offen:       { color: '#5865F2', emoji: '🔵', label: 'Offen'      },
  angenommen:  { color: '#57F287', emoji: '✅', label: 'Angenommen' },
  abgelehnt:   { color: '#ED4245', emoji: '❌', label: 'Abgelehnt'  },
  umgesetzt:   { color: '#57F287', emoji: '🚀', label: 'Umgesetzt'  },
};

/**
 * Baut das Suggestion-Embed.
 */
function buildSuggestionEmbed(author, content, status, upvotes, downvotes, suggestionId) {
  const cfg   = STATUS_CONFIG[status];
  const total = upvotes + downvotes;
  const upPct = total > 0 ? Math.round((upvotes / total) * 100) : 0;

  return new EmbedBuilder()
    .setTitle('💡 Neuer Vorschlag')
    .setDescription(`> ${content}`)
    .setColor(cfg.color)
    .addFields(
      {
        name: '👤 Eingereicht von',
        value: `${author} (\`${author.id}\`)`,
        inline: true,
      },
      {
        name: `${cfg.emoji} Status`,
        value: `\`${cfg.label}\``,
        inline: true,
      },
      {
        name: '📊 Abstimmung',
        value: [
          `👍 **${upvotes}** Upvotes`,
          `👎 **${downvotes}** Downvotes`,
          `📈 Zustimmung: **${upPct}%**`,
        ].join('\n'),
        inline: true,
      }
    )
    .setThumbnail(author.displayAvatarURL({ dynamic: true }))
    .setFooter({ text: `ID: ${suggestionId}` })
    .setTimestamp();
}

/**
 * Baut die Buttons passend zum Status: abstimmen und entscheiden nur solange offen,
 * „Umgesetzt“ erst nach der Annahme.
 */
function buildButtons(suggestionId, status = 'offen') {
  const button = (action, label, emoji, style, disabled) => new ButtonBuilder()
    .setCustomId(`suggest_${action}_${suggestionId}`)
    .setLabel(label)
    .setEmoji(emoji)
    .setStyle(style)
    .setDisabled(disabled);
  const closed = status !== 'offen';

  return [
    new ActionRowBuilder().addComponents(
      button('up', 'Dafür', '👍', ButtonStyle.Success, closed),
      button('down', 'Dagegen', '👎', ButtonStyle.Danger, closed),
    ),
    new ActionRowBuilder().addComponents(
      button('accept', 'Annehmen', '✅', ButtonStyle.Success, closed),
      button('reject', 'Ablehnen', '❌', ButtonStyle.Danger, closed),
      button('done', 'Umgesetzt', '🚀', ButtonStyle.Primary, status !== 'angenommen'),
    ),
  ];
}

// Entscheidung zusätzlich in den Channel posten, der im Dashboard dafür eingestellt ist.
async function announceDecision(interaction, embed, status) {
  const cfg = await getEngagement(interaction.guild.id);
  const field = { angenommen: 'approvedChannelId', abgelehnt: 'deniedChannelId', umgesetzt: 'implementedChannelId' }[status];
  const channelId = cfg?.enabled && cfg.suggestionsConfig?.enabled && cfg.suggestionsConfig[field];
  if (!channelId || channelId === interaction.channelId) return;
  const channel = interaction.guild.channels.cache.get(channelId);
  await channel?.send({ embeds: [embed] }).catch(logCatch('suggest.announce'));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('Reiche einen Vorschlag für den Server ein.')
    .addStringOption(o =>
      o
        .setName('vorschlag')
        .setDescription('Dein Vorschlag (max. 1000 Zeichen).')
        .setRequired(true)
        .setMaxLength(1000)
    )
    .addChannelOption(o =>
      o
        .setName('kanal')
        .setDescription('Zielkanal für den Vorschlag (Standard: Vorschlags-Kanal aus dem Dashboard).')
        .setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
      const content = interaction.options.getString('vorschlag');
      const author  = interaction.member;

      const cfg = await getEngagement(interaction.guild.id);
      if (cfg?.enabled && !cfg.suggestionsConfig?.enabled) {
        return interaction.editReply({ content: '❌ Vorschläge sind auf diesem Server deaktiviert.' });
      }
      const chosen = interaction.options.getChannel('kanal');
      const configured = !chosen && cfg?.enabled
        ? interaction.guild.channels.cache.get(cfg.suggestionsConfig.channelId)
        : null;
      const targetChannel = chosen ?? configured ?? interaction.channel;

      if (!targetChannel.isTextBased?.()) {
        return interaction.editReply({ content: '❌ Bitte wähle einen Textkanal.' });
      }
      // Auch der Nutzer muss dort schreiben dürfen, sonst postet der Bot stellvertretend in gesperrte Kanäle.
      // Der im Dashboard eingestellte Kanal ist freigegeben, auch wenn dort nur der Bot schreiben darf.
      if (!configured && !targetChannel.permissionsFor(author).has(PermissionFlagsBits.SendMessages)) {
        return interaction.editReply({ content: `❌ Du darfst in ${targetChannel} nicht schreiben.` });
      }
      if (!targetChannel.permissionsFor(interaction.guild.members.me).has(PermissionFlagsBits.SendMessages)) {
        return interaction.editReply({ content: `❌ Ich habe keine Schreibrechte in ${targetChannel}.` });
      }

      // Erst speichern (die DB-ID steckt in den Button-IDs), dann posten.
      const doc = await Suggestion.create({
        guildId:   interaction.guild.id,
        channelId: targetChannel.id,
        authorId:  author.id,
        content,
      });
      const suggestionId = doc._id.toString();

      let msg;
      try {
        msg = await targetChannel.send({
          embeds: [buildSuggestionEmbed(author, content, 'offen', 0, 0, suggestionId)],
          components: buildButtons(suggestionId),
        });
      } catch (error) {
        await doc.deleteOne().catch(logCatch('suggest.rollback'));
        throw error;
      }
      doc.messageId = msg.id;
      await doc.save();

      await interaction.editReply({
        content: `✅ Dein Vorschlag wurde in ${targetChannel} eingereicht! (ID: \`${suggestionId}\`)`,
      });
    } catch (error) {
      console.error('[suggest] Fehler:', error);
      await interaction.editReply({ content: '❌ Ein Fehler ist aufgetreten. Bitte versuche es erneut.' })
        .catch(logCatch('suggest.errorReply'));
    }
  },

  // Aufruf über interactions/router.js für customId "suggest_<up|down|accept|reject|done>_<suggestionId>".
  async handleButton(interaction) {
    await interaction.deferUpdate();

    try {
      const [, action, suggestionId] = interaction.customId.split('_');
      const userId = interaction.user.id;

      const UPDATES = {
        up:     { $addToSet: { upvoters: userId },   $pull: { downvoters: userId } },
        down:   { $addToSet: { downvoters: userId }, $pull: { upvoters: userId } },
        accept: { status: 'angenommen', decidedBy: userId },
        reject: { status: 'abgelehnt',  decidedBy: userId },
        done:   { status: 'umgesetzt',  decidedBy: userId },
      };
      const update = UPDATES[action];
      if (!update || !mongoose.isValidObjectId(suggestionId)) {
        return interaction.followUp({ content: '❌ Unbekannte Aktion.', ephemeral: true });
      }

      // Nur Staff darf entscheiden
      const isDecision = Boolean(update.status);
      if (isDecision
          && !interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.followUp({ content: '❌ Du hast keine Berechtigung dafür.', ephemeral: true });
      }

      // Atomar und nur solange offen: verhindert Doppelstimmen und Abstimmen nach der Entscheidung.
      const doc = await Suggestion.findOneAndUpdate(
        { _id: suggestionId, guildId: interaction.guild.id, status: action === 'done' ? 'angenommen' : 'offen' },
        update,
        { new: true },
      );
      if (!doc) {
        return interaction.followUp({ content: '❌ Vorschlag nicht gefunden oder bereits entschieden.', ephemeral: true });
      }

      const author  = await interaction.client.users.fetch(doc.authorId);
      const embed   = buildSuggestionEmbed(author, doc.content, doc.status, doc.upvoters.length, doc.downvoters.length, suggestionId);

      await interaction.message.edit({ embeds: [embed], components: buildButtons(suggestionId, doc.status) });
      if (isDecision) await announceDecision(interaction, embed, doc.status);
    } catch (error) {
      console.error('[suggest:button] Fehler:', error);
      await interaction.followUp({ content: '❌ Fehler beim Verarbeiten.', ephemeral: true })
        .catch(logCatch('suggest.button.errorReply'));
    }
  },
};

