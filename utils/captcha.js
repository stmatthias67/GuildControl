'use strict';

/** Captcha-Bild ohne Zusatzpaket: Ziffern aus einem 5x7-Raster, schief und mit Störungen, als PNG in Graustufen. */

const { deflateSync } = require('node:zlib');
const { randomInt } = require('node:crypto');

// Je Ziffer sieben Zeilen mit fünf Bits. 0 und 1 fehlen, sie sehen Buchstaben zu ähnlich.
const DIGITS = {
  2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12],
};
const WIDTH = 260;
const HEIGHT = 90;
const SCALE = 7;

const newCode = () => Array.from({ length: 5 }, () => String(randomInt(2, 10))).join('');

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (buffer) => (buffer.reduce((c, byte) => CRC[(c ^ byte) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function drawCode(code) {
  const pixels = Buffer.alloc(WIDTH * HEIGHT, 245);
  const dot = (x, y, size, shade) => {
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
      const [px, py] = [Math.round(x) + dx, Math.round(y) + dy];
      if (px >= 0 && px < WIDTH && py >= 0 && py < HEIGHT) pixels[py * WIDTH + px] = shade;
    }
  };
  [...code].forEach((digit, i) => {
    const [left, top, slant, shade] = [12 + i * 48 + randomInt(-4, 5), 16 + randomInt(-9, 12), randomInt(-30, 31) / 100, randomInt(20, 110)];
    DIGITS[digit].forEach((bits, row) => {
      for (let col = 0; col < 5; col++) if (bits & (16 >> col)) dot(left + col * SCALE + (3 - row) * slant * SCALE, top + row * SCALE, SCALE, shade);
    });
  });
  for (let line = 0; line < 4; line++) {
    const [from, to, shade] = [randomInt(HEIGHT), randomInt(HEIGHT), randomInt(60, 170)];
    for (let x = 0; x < WIDTH; x++) dot(x, from + ((to - from) * x) / WIDTH + Math.sin(x / 14 + line) * 5, 2, shade);
  }
  for (let i = 0; i < 500; i++) dot(randomInt(WIDTH), randomInt(HEIGHT), 2, randomInt(80, 220));

  const rows = Buffer.concat(Array.from({ length: HEIGHT }, (_, y) => Buffer.concat([Buffer.from([0]), pixels.subarray(y * WIDTH, (y + 1) * WIDTH)])));
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8; // Bits je Pixel, Rest 0 = Graustufen
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { newCode, drawCode };
