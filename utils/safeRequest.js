'use strict';

/** Sendet JSON an eine Adresse, die ein Nutzer eingetragen hat. Interne Adressen des Servers, auf dem der Bot läuft, sind gesperrt. */

const https = require('node:https');
const dns = require('node:dns');
const { BlockList, isIP } = require('node:net');

const TIMEOUT_MS = 10_000;
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(net, bits, 'ipv4');
// IPv6: nur öffentliche Adressen (2000::/3), ohne die Bereiche, in denen eine IPv4-Adresse steckt
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]]) blocked.addSubnet(net, bits, 'ipv6');

function isPublicAddress(address) {
  if (isIP(address) === 4) return !blocked.check(address, 'ipv4');
  return isIP(address) === 6 && publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

/** Prüft die Adresse beim Verbinden, nicht vorher: Sonst könnte ein Name zwischen Prüfung und Aufruf woandershin zeigen. */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) return callback(new Error('Adresse ist nicht öffentlich'));
    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  });
}

/** Weiterleitungen folgt der Bot nicht. @returns {Promise<number>} HTTP-Status */
function postJson(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    // Bei einer IP-Adresse fragt Node keinen Namen ab, die Prüfung liefe also nicht
    if (target.protocol !== 'https:' || isIP(target.hostname.replace(/^\[|\]$/g, ''))) {
      reject(new Error('Nur https-Adressen mit einem Namen sind erlaubt'));
      return;
    }
    const req = https.request(target, {
      method: 'POST', lookup: publicLookup, signal: AbortSignal.timeout(TIMEOUT_MS), agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'GuildControl-Webhook/1', ...headers },
    }, (res) => {
      res.destroy(); // die Antwort selbst braucht niemand
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end(body);
  });
}

module.exports = { isPublicAddress, postJson, publicLookup };
