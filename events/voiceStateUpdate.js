'use strict';

/**
 * voiceStateUpdate.js
 * 1) Erkennt Beitritt zum Interview-Voice-Channel (Bewerbungssystem)
 * 2) Erkennt Beitritt zum Support-Warteraum (Voice-Setup-System) -> Sound-Sequenz + Support-Fall erstellen
 * 3) Erkennt Verlassen des Warteraums -> offenen Support-Fall automatisch abbrechen
 */

const Application = require('../models/Application');
const { handleApplicantJoinedInterview } = require('../interactions/applicationHandler');

const VoiceConfig = require('../models/VoiceConfig');

const { playSoundInChannel, playSequenceInChannel, stopPlayback, loadSound } = require('../utils/voicePlayback');
const { logCriticalError } = require('../utils/errorLogger');
const { roomOf } = require('../utils/voiceRooms');
const { getTimeZone } = require('../utils/guildContext');
const { zonedParts } = require('../utils/zonedTime');
const { openCase, handleUserLeftWaitingRoom } = require('../interactions/supportCaseHandler');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isWithinSupportWindow(config, timeZone, now = new Date()) {
  const { weekday: dayOfWeek, hour, minute } = zonedParts(now, timeZone);
  const minuteOfDay = hour * 60 + minute;

  return config.supportWindows.some(w =>
    w.dayOfWeek === dayOfWeek && minuteOfDay >= w.startMinute && minuteOfDay < w.endMinute
  );
}

// ---------------------------------------------------------------------------
// Beitritt zum Warteraum
// ---------------------------------------------------------------------------

async function handleWaitingRoomJoin(newState) {
  const { guild, member, channel } = newState;
  const voiceConfig = await VoiceConfig.findOne({ guildId: guild.id });
  const room = roomOf(voiceConfig, newState.channelId);
  if (!room) return;

  console.log(`[Voice] ${member.user.tag} ist dem Warteraum beigetreten.`);
  const { sounds } = voiceConfig;

  if (!isWithinSupportWindow(voiceConfig, await getTimeZone(guild.id))) {
    // Außerhalb der Zeiten: nur Hinweis-Sound, KEINE Benachrichtigung, KEIN Support-Fall
    return playSoundInChannel(channel, await loadSound(guild.id, sounds.outside, voiceConfig.soundFileOutsideWindow, 'outside'));
  }

  // Erst das Team benachrichtigen: die Sound-Sequenz dauert rund 10 Minuten
  await openCase(guild, member, voiceConfig, room).catch((err) => {
    console.error('[voiceStateUpdate] Fehler bei Support-Benachrichtigung:', err);
    logCriticalError('voiceStateUpdate.notify', err, { guildId: guild.id });
  });

  // Sound-Sequenz: Sprache -> 3x Loop-Musik -> Sprache erneut
  const welcome = await loadSound(guild.id, sounds.inside, voiceConfig.soundFileInsideWindow, 'inside');
  return playSequenceInChannel(channel, {
    intro: welcome,
    loopFile: await loadSound(guild.id, room.loop, voiceConfig.soundFileLoopMusic, 'loop'),
    loopCount: 3,
    outro: welcome,
  });
}

// ---------------------------------------------------------------------------
// Verlassen des Warteraums -> offenen Support-Fall abbrechen
// ---------------------------------------------------------------------------

async function checkWaitingRoomLeave(oldState, newState) {
  if (!oldState.channelId || newState.channelId === oldState.channelId) return; // kein echtes Verlassen
  if (!roomOf(await VoiceConfig.findOne({ guildId: oldState.guild.id }), oldState.channelId)) return;

  // Niemand mehr da (gegangen oder in den Support-Channel verschoben): Musik beenden
  if (!oldState.channel?.members.some(m => !m.user.bot)) stopPlayback(oldState.guild.id, oldState.channelId);

  await handleUserLeftWaitingRoom(oldState.client, oldState.guild.id, oldState.id);
}

// ---------------------------------------------------------------------------
// Haupt-Event
// ---------------------------------------------------------------------------

module.exports = {
  name: 'voiceStateUpdate',
  isWithinSupportWindow, // für scripts/check-voice.js
  async execute(oldState, newState) {
    // Bots (inkl. uns selbst) immer ignorieren
    if (newState.member?.user?.bot) return;

    // Warteraum-Verlassen prüfen, unabhängig davon, ob ein neuer Channel betreten wurde
    await checkWaitingRoomLeave(oldState, newState);

    if (!newState.channelId || oldState.channelId === newState.channelId) return;

    // 1) Interview-Channel-Check (Bewerbungssystem)
    const application = await Application.findOne({
      interviewChannelId: newState.channelId,
      status: 'scheduled',
      userId: newState.member.id,
    });
    if (application) {
      await handleApplicantJoinedInterview(newState.client, application);
      return;
    }

    // 2) Warteraum-Check (Voice-Setup-System)
    await handleWaitingRoomJoin(newState);
  },
};