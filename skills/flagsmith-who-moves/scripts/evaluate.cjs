'use strict';
// Offline evaluator: loads ONE pinned Flagsmith Node SDK, reads ONE environment document from disk,
// and evaluates the selected flags for each synthetic identity through the SDK's public API.
//
// Input (stdin, JSON): { sdkEntry, snapshot, fixtures: [{id, traits}], flags: [name] }
// Output (stdout, JSON): { sdkVersion, observations: {fixtureId: {flag: {present, enabled, value, reason} | {error}}}, networkAttempts }
//
// Any network access is blocked and counted: replay must never reach Flagsmith or the internet.

const net = require('node:net');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const networkAttempts = [];
function blocked(what) {
  return function () {
    networkAttempts.push(what);
    throw new Error(`who-moves: network access blocked during offline replay (${what})`);
  };
}
net.connect = blocked('net.connect');
net.createConnection = blocked('net.createConnection');
net.Socket.prototype.connect = blocked('net.Socket.connect');
dns.lookup = blocked('dns.lookup');
dns.resolve = blocked('dns.resolve');
http.request = blocked('http.request');
http.get = blocked('http.get');
https.request = blocked('https.request');
https.get = blocked('https.get');
globalThis.fetch = async () => {
  networkAttempts.push('fetch');
  throw new Error('who-moves: network access blocked during offline replay (fetch)');
};

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
  });
}

(async () => {
  const input = JSON.parse(await readStdin());
  const sdkPkg = JSON.parse(fs.readFileSync(path.join(input.sdkEntry, 'package.json'), 'utf8'));
  const { Flagsmith, LocalFileHandler } = require(input.sdkEntry);
  const sdk = new Flagsmith({
    offlineMode: true,
    offlineHandler: new LocalFileHandler(input.snapshot),
  });

  const observations = {};
  for (const fixture of input.fixtures) {
    const row = {};
    try {
      const flags = await sdk.getIdentityFlags(fixture.id, fixture.traits || {});
      // Presence first: getFlag() on a missing flag returns a default (enabled=false) that would
      // look like a real "off". allFlags() only lists flags that exist in the document.
      const all = flags.allFlags();
      for (const name of input.flags) {
        const f = all.find((x) => x.featureName === name);
        row[name] = f
          ? { present: true, enabled: Boolean(f.enabled), value: f.value === undefined ? null : f.value, reason: f.reason || null }
          : { present: false };
      }
    } catch (err) {
      for (const name of input.flags) row[name] = { error: String((err && err.message) || err).slice(0, 300) };
    }
    observations[fixture.id] = row;
  }
  try {
    if (typeof sdk.close === 'function') await sdk.close();
  } catch (_) {
    /* offline SDKs may have nothing to close */
  }
  process.stdout.write(JSON.stringify({ sdkVersion: sdkPkg.version, sdkName: sdkPkg.name, observations, networkAttempts }));
  process.exit(0);
})().catch((err) => {
  process.stdout.write(JSON.stringify({ fatal: String((err && err.message) || err).slice(0, 500), networkAttempts }));
  process.exit(0);
});
