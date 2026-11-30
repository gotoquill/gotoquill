import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const test = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { fetchPdf, publicIp } from '../src/input.js';

test('reserved IPv4/IPv6 ranges and globally routable exceptions', () => {
  for (const ip of ['0.1.2.3','172.31.0.1','192.0.0.8','192.0.2.1','198.18.0.1',
    '198.51.100.1','203.0.113.1','240.0.0.1','255.255.255.255','::','fc00::1',
    'fe80::1','ff02::1','100::1','2001:2::1','2001:10::1','2001:db8::1','3fff::1'])
    assert.equal(publicIp(ip), false, ip);
  for (const ip of ['192.0.0.9','192.0.0.10','8.8.8.8','2001:1::1','2001:3::1',
    '2001:20::1','2001:4860::1','2606:4700::1']) assert.equal(publicIp(ip), true, ip);
});

test('HTTPS pins validated DNS, rejects mixed answers and rechecks redirects', async (t) => {
  let answers = [{address:'8.8.8.8', family:4}];
  let redirect = 'https://127.0.0.1/private.pdf';
  const hosts: string[] = [], connections: string[] = [];
  t.mock.method(dns, 'lookup', async (host: string) => {
    hosts.push(host);
    return host === '127.0.0.1' ? [{address:host, family:4}] : answers;
  });
  t.mock.method(https, 'request', (url: URL, options: any, callback: any) => {
    connections.push(url.hostname);
    options.lookup(url.hostname, {}, (error: any, address: string, family: number) => {
      assert.equal(error, null); assert.equal(address, '8.8.8.8'); assert.equal(family, 4);
    });
    const req: any = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => queueMicrotask(() => {
      const res: any = new EventEmitter();
      res.statusCode = 302; res.headers = {location: redirect};
      callback(res); res.emit('end'); req.emit('close');
    });
    return req;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(fetchPdf('https://pdf.example.invalid/Dana.pdf'), /public HTTPS/);
    assert.deepEqual(hosts, ['pdf.example.invalid', '127.0.0.1']);
    assert.deepEqual(connections, ['pdf.example.invalid']);
    answers = [{address:'8.8.8.8', family:4}, {address:'10.0.0.1', family:4}];
    await assert.rejects(fetchPdf('https://pdf.example.invalid/Dana.pdf'), /public HTTPS/);
    assert.equal(connections.length, 1);
    answers = [{address:'8.8.8.8', family:4}];
    redirect = '/loop.pdf';
    await assert.rejects(fetchPdf('https://pdf.example.invalid/Dana.pdf'), /redirect limit/);
    assert.equal(connections.length, 5);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
