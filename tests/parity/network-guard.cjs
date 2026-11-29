/* Test-only preload: deny before DNS or connection, record destinations only. */
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns');
const tls = require('node:tls');
const { syncBuiltinESMExports } = require('node:module');
function check(host, kind) {
  host = String(host || 'localhost').replace(/^\[|\]$/g, '').toLowerCase();
  const allowed = host === 'localhost' || host === '::1' || (net.isIP(host) === 4 && host.startsWith('127.'));
  fs.appendFileSync(process.env.GOTOQUILL_NETWORK_LOG, JSON.stringify({kind, host, allowed}) + '\n');
  if (!allowed) throw new Error('Local network guard blocked ' + kind);
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  check(typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : 'localhost', 'connect');
  return connect.apply(this, args);
};
const tlsConnect = tls.connect;
tls.connect = function (...args) {
  const o = typeof args[0] === 'object' ? args[0] : args.find(x => x && typeof x === 'object') || {};
  check(o.servername || o.host || (typeof args[1] === 'string' ? args[1] : 'localhost'), 'tls');
  return tlsConnect.apply(this, args);
};
for (const target of [dns, dns.promises]) {
  for (const key of Object.keys(target)) {
    if (!/^(lookup|resolve)/.test(key) || typeof target[key] !== 'function') continue;
    const original = target[key];
    target[key] = function(host, ...args) { check(host, 'dns'); return original.call(this, host, ...args); };
  }
}
const fetch = globalThis.fetch;
globalThis.fetch = function(input, ...args) {
  check(new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname, 'fetch');
  return fetch.call(this, input, ...args);
};
syncBuiltinESMExports();
fs.appendFileSync(process.env.GOTOQUILL_NETWORK_LOG, JSON.stringify({kind: 'installed'}) + '\n');
