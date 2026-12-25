'use strict';

/**
 * check-voice.js
 * Prüft ohne Discord und ohne Datenbank, ob der Support-Warteraum auf diesem Rechner/Server laufen kann:
 * Voice-Pakete vorhanden, Sounds ohne ffmpeg abspielbar, Supportzeiten unabhängig von der Server-Zeitzone.
 *
 * Ausführen mit: node scripts/check-voice.js
 */

const assert = require('assert');

async function main() {
  require('@discordjs/voice'); // wirft, wenn ein natives Paket fehlt
  const { createResource, safeSoundPath } = require('../utils/voicePlayback');

  for (const [slot, name] of [['inside', 'support_welcome_active'], ['outside', 'support_welcome_outside_hours'], ['loop', 'support_waiting_loop']]) {
    const resource = createResource(safeSoundPath(`assets/sounds/${name}.mp3`, slot));
    assert.strictEqual(resource.edges.some(e => /ffmpeg/i.test(e.type)), false, `${name}: .opus fehlt, ffmpeg wäre nötig`);
    let packets = 0;
    for await (const _ of resource.playStream) packets++;
    assert.ok(packets > 100, `${name}: keine Audiodaten`);
    console.log(`✅ ${name}: ${Math.round(packets / 50)} s`); // 1 Paket = 20 ms
  }

  // Hochgeladener Sound: kaputtes Ende wird ignoriert statt gesendet
  const packets = [];
  for await (const p of createResource(Buffer.from([2, 0, 7, 8, 1, 0, 9, 50, 0, 1])).playStream) packets.push([...p]);
  assert.deepStrictEqual(packets, [[7, 8], [9]]);
  console.log('✅ Eigene Sounds');

  const VoiceConfig = require('../models/VoiceConfig');
  const { roomsOf, roomOf } = require('../utils/voiceRooms');
  const rooms = new VoiceConfig({ guildId: '1', waitingRoomChannelId: '10', notifyChannelId: '11', waitingRooms: [{ id: 'a', channelId: '20' }, { id: 'b' }] });
  assert.deepStrictEqual(roomsOf(rooms).map((r) => [r.id, r.channelId, r.notifyChannelId]), [['main', '10', '11'], ['a', '20', '11']]);
  assert.strictEqual(roomOf(rooms, '99'), null);
  console.log('✅ Warteräume');

  const { isWithinSupportWindow } = require('../events/voiceStateUpdate');
  const config = { supportWindows: [{ dayOfWeek: 1, startMinute: 600, endMinute: 1320 }] }; // Montag 10–22 Uhr
  const within = iso => isWithinSupportWindow(config, 'Europe/Berlin', new Date(iso));
  assert.strictEqual(within('2026-01-05T09:00:00Z'), true);  // Winter: 10:00
  assert.strictEqual(within('2026-01-05T08:59:00Z'), false);
  assert.strictEqual(within('2026-07-06T08:00:00Z'), true);  // Sommer: 10:00
  assert.strictEqual(within('2026-07-06T20:00:00Z'), false); // Sommer: 22:00
  assert.strictEqual(within('2026-01-06T12:00:00Z'), false); // Dienstag
  console.log('✅ Supportzeiten');
}

main().then(() => process.exit(0), (err) => {
  console.error('❌', err.message);
  process.exit(1);
});
