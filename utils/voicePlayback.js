'use strict';

let voiceLib = null;
try {
  voiceLib = require('@discordjs/voice');
} catch (err) {
  console.warn('[voicePlayback] @discordjs/voice konnte nicht geladen werden. Audio-Wiedergabe ist deaktiviert:', err.message);
}

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const VoiceSound = require('../models/VoiceSound');
const { logCriticalError, logCatch } = require('./errorLogger');

// Sicherheit: Der Sound-Pfad kommt aus der DB (vom Web gesetzt) und geht an ffmpeg.
// Erlaubt sind nur "<name>" oder "assets/sounds/<name>" mit festem Muster, keine URLs/Pfade.
const SOUNDS_DIR = path.resolve(__dirname, '..', 'assets', 'sounds');
const SOUND_NAME_RE = /^[A-Za-z0-9_-]{1,64}\.(mp3|ogg|wav|opus)$/;
const DEFAULT_SOUNDS = {
  inside:  'support_welcome_active.mp3',
  outside: 'support_welcome_outside_hours.mp3',
  loop:    'support_waiting_loop.mp3',
};

function toSafePath(value) {
  if (typeof value !== 'string') return null;
  const name = path.basename(value);
  if (value !== name && value !== `assets/sounds/${name}`) return null;
  if (!SOUND_NAME_RE.test(name)) return null;
  const full = path.resolve(SOUNDS_DIR, name);
  if (path.dirname(full) !== SOUNDS_DIR || !fs.existsSync(full)) return null;
  return full;
}

/**
 * Liefert den absoluten Pfad eines erlaubten Sounds in assets/sounds,
 * sonst (geloggt) den Standard-Sound des Slots, sonst null (Sound wird übersprungen).
 */
function safeSoundPath(value, slot) {
  if (!value) return null;
  const ok = toSafePath(value);
  if (ok) return ok;
  console.warn(`[voicePlayback] Ungültiger Sound-Pfad (${slot}) abgelehnt, nutze Standard: ${String(value).slice(0, 200)}`);
  logCriticalError('voicePlayback.invalidSound', new Error('Ungültiger Sound-Pfad abgelehnt'), { slot, value: String(value).slice(0, 200) });
  return toSafePath(DEFAULT_SOUNDS[slot]);
}

/** Hochgeladener Sound: je Opus-Paket zwei Bytes Länge und die Daten (siehe models/VoiceSound.js). */
function* readPackets(buffer) {
  for (let at = 0; at + 2 <= buffer.length;) {
    const size = buffer.readUInt16LE(at);
    if (!size || at + 2 + size > buffer.length) return;
    yield buffer.subarray(at + 2, at + 2 + size);
    at += 2 + size;
  }
}

/** @param source absoluter Pfad oder die Pakete eines hochgeladenen Sounds */
function createResource(source) {
  const { createAudioResource, StreamType } = voiceLib;
  if (Buffer.isBuffer(source)) return createAudioResource(Readable.from(readPackets(source), { objectMode: true }), { inputType: StreamType.Opus });
  const absolutePath = source;
  // Gleichnamige .opus-Datei bevorzugen: läuft ohne ffmpeg. Wird die .mp3 ersetzt, muss die .opus neu erzeugt werden.
  const opusPath = absolutePath.replace(/\.[^.]+$/, '.opus');
  if (!fs.existsSync(opusPath)) return createAudioResource(absolutePath);
  return createAudioResource(fs.createReadStream(opusPath), { inputType: StreamType.OggOpus });
}

// Spielt eine einzelne Datei ab und wartet (per Promise), bis sie fertig ist.
// absolutePath ist bereits über safeSoundPath geprüft.
function playOnce(player, absolutePath) {
  return new Promise((resolve) => {
    if (!absolutePath) {
      console.warn('[voicePlayback] Kein gültiger Sound vorhanden, übersprungen.');
      return resolve(); // überspringen statt die ganze Sequenz abzubrechen
    }

    const resource = createResource(absolutePath);

    const onIdle = () => {
      player.off('error', onError);
      resolve();
    };
    const onError = (err) => {
      player.off('idle', onIdle);
      console.error('[voicePlayback] Player-Fehler:', err);
      resolve(); // Sequenz trotzdem fortsetzen
    };

    player.once('idle', onIdle);
    player.once('error', onError);
    player.play(resource);
  });
}

/** Eigener Sound aus dem Dashboard, sonst die mitgelieferte Datei. */
async function loadSound(guildId, soundId, file, slot) {
  const own = soundId && await VoiceSound.findOne({ _id: soundId, guildId }).catch(logCatch('voicePlayback.sound'));
  return own?.packets ?? safeSoundPath(file, slot);
}

// Verbindet sich einmalig und spielt: intro -> loopFile x loopCount -> outro, dann trennt die Verbindung.
async function playSequenceInChannel(channel, { intro, loopFile, loopCount = 1, outro }) {
  return playResolved(channel, { intro, loopFile, loopCount, outro });
}

// Erwartet Sounds aus loadSound (geprüfter Pfad, Opus-Pakete oder null).
async function playResolved(channel, { intro, loopFile, loopCount, outro }) {
  if (!voiceLib) {
    console.warn('[voicePlayback] Wiedergabe übersprungen – @discordjs/voice fehlt.');
    return;
  }

  const { joinVoiceChannel, getVoiceConnection, createAudioPlayer, VoiceConnectionStatus, entersState } = voiceLib;
  const guildId = channel.guild.id;

  // Läuft schon etwas, hört der neue Nutzer einfach mit
  if (getVoiceConnection(guildId)) return;
  // Nutzer ist inzwischen schon wieder weg
  if (!channel.members.some(m => !m.user.bot)) return;

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId,
    adapterCreator: channel.guild.voiceAdapterCreator,
  });
  const player = createAudioPlayer();
  const isDestroyed = () => connection.state.status === VoiceConnectionStatus.Destroyed;

  connection.on('error', err => logCriticalError('voicePlayback.connection', err, { guildId }));
  // Beendet auch das Warten in playOnce, sonst hinge die Sequenz für immer
  connection.on(VoiceConnectionStatus.Destroyed, () => player.stop(true));
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      // Kurzer Aussetzer oder Verschieben: die Verbindung baut sich selbst neu auf
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      console.warn('[voicePlayback] Bot wurde aus dem Voice-Channel getrennt, Wiedergabe beendet.');
      if (!isDestroyed()) connection.destroy();
    }
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    connection.subscribe(player);

    for (const file of [intro, ...Array(loopCount).fill(loopFile), outro]) {
      if (isDestroyed()) break;
      if (file) await playOnce(player, file);
    }
  } catch (err) {
    // Hat der Nutzer den Warteraum vorher verlassen, ist der Abbruch gewollt
    if (!isDestroyed()) {
      console.error('[voicePlayback] Wiedergabe fehlgeschlagen:', err);
      logCriticalError('voicePlayback.play', err, { guildId, channelId: channel.id });
    }
  } finally {
    if (!isDestroyed()) connection.destroy();
  }
}

// Beendet die laufende Wiedergabe in diesem Channel und verlässt ihn
function stopPlayback(guildId, channelId) {
  const connection = voiceLib?.getVoiceConnection(guildId);
  if (connection?.joinConfig.channelId === channelId) connection.destroy();
}

// Beibehalten für Fälle, in denen nur EIN Sound gebraucht wird (z.B. außerhalb der Zeiten)
async function playSoundInChannel(channel, sound) {
  return playResolved(channel, { intro: sound, loopFile: null, loopCount: 0, outro: null });
}

module.exports = {
  playSoundInChannel,
  playSequenceInChannel,
  stopPlayback,
  createResource,
  loadSound,
  safeSoundPath,
};