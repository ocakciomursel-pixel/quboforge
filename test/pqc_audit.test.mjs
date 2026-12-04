// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { connect as connectTcp, createServer as createTcpServer } from 'node:net';
import { createServer as createTlsServer, createSecureContext } from 'node:tls';
import test from 'node:test';
import { start } from '../server.mjs';
import { createPqcAuditor, isPublicAuditAddress, normalizeAuditDomain } from '../server/pqc_audit.mjs';

const host = 'audit.example.com';
const publicAnswer = [{ address: '93.184.216.34', family: 4 }];
const resolve = async () => publicAnswer;
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? [body.length]
    : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const hex = (s) => Buffer.from(s, 'hex');
const sequence = (...parts) => der(0x30, ...parts);
const oid = (s) => der(6, hex(s));
function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const subject = sequence(der(0x31, sequence(oid('550403'), der(12, Buffer.from(host)))));
  const algorithm = sequence(oid('2a8648ce3d040302'));
  const now = new Date().getUTCFullYear();
  const time = (year) => der(0x18, Buffer.from(`${year}0101000000Z`));
  const san = sequence(oid('551d11'), der(4, sequence(der(0x82, Buffer.from(host)))));
  const tbs = sequence(der(0xa0, der(2, hex('02'))), der(2, hex('01')), algorithm, subject,
    sequence(time(now - 1), time(now + 2)), subject, publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, sequence(san)));
  const raw = sequence(tbs, algorithm, der(3, hex('00'), sign('sha256', tbs, privateKey)));
  const cert = `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert };
}
const certificate = fixture();
const listen = (server) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const close = (server) => new Promise((resolve) => server.close(resolve));
const post = (url, body) => fetch(`${url}/api/pqc-audit`, { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('PQC SSRF policy blocks private, mapped and special-use addresses and malformed hostnames', () => {
  for (const address of ['127.255.1.2', '10.0.1.2', '172.16.0.1', '172.31.255.255', '192.168.5.4',
    '169.254.169.254', '0.0.0.0', '100.64.0.10', '198.18.1.2', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:93.184.216.34', '::ffff:127.0.0.1', '64:ff9b::a00:1', 'fe80::1%3', 'fc00::1',
    'ff02::1', '2001::1', '2001:db8::1', '2002:7f00:1::', '3fff:321::2']) {
    assert.equal(isPublicAuditAddress(address), false, address);
  }
  for (const address of ['93.184.216.34', '172.32.0.1', '2001:4860:4860::8888', '2606:4700::1111']) {
    assert.equal(isPublicAuditAddress(address), true, address);
  }
  for (const domain of ['localhost', 'sub.localhost.', 'host.local', '127.1', '2130706433', '0x7f000001',
    '[::1]', 'https://a.com', 'a.com:443', 'u@a.com', 'a.com/x', 'a.com\\x', 'a.com%2f', 'a.com?x', '-x.com', 'hello']) {
    assert.throws(() => normalizeAuditDomain(domain), domain);
  }
  assert.equal(normalizeAuditDomain('  Örnek.COM.  '), 'xn--rnek-4qa.com');
});

test('POST /api/pqc-audit validates all DNS results before opening a connection and rate limits separately', async () => {
  let lookedUp = 0;
  const { url, server } = await start(0, '127.0.0.1', { workers: 0, rateLimit: { pqc: 2 },
    pqc: { resolve: async () => { lookedUp++; return [...publicAnswer, { address: '::1', family: 6 }]; },
      connect: () => assert.fail('must not dial any address from a mixed answer') } });
  try {
    const local = await post(url, { domain: '127.0.0.1' });
    assert.equal(local.status, 400);
    assert.equal((await local.json()).code, 'blocked_target');
    assert.equal(lookedUp, 0);
    const mixed = await post(url, { domain: host });
    assert.equal(mixed.status, 400);
    assert.equal((await mixed.json()).code, 'blocked_target');
    assert.equal(lookedUp, 1);
    assert.equal((await post(url, { domain: host })).status, 429);
    assert.equal((await fetch(`${url}/api/health`)).status, 200);
  } finally { await close(server); }
});

for (const scenario of [
  { name: 'classical TLS 1.2', curve: 'X25519', protocol: 'TLSv1.2', mode: 'ecdhe', group: 'X25519', score: 15 },
  { name: 'classical TLS 1.3', curve: 'X25519', protocol: 'TLSv1.3', mode: 'ecdhe', group: 'X25519', score: 40 },
  { name: 'hybrid TLS 1.3', curve: 'X25519MLKEM768', protocol: 'TLSv1.3', mode: 'hybrid', group: 'X25519MLKEM768', score: 90 },
  { name: 'hybrid TLS 1.3 with a retry group', curve: 'SecP384r1MLKEM1024', protocol: 'TLSv1.3', mode: 'hybrid',
    group: 'SecP384r1MLKEM1024' },
]) {
  test(`POST /api/pqc-audit records real ${scenario.name}, certificate and pinned TCP destination`, async (t) => {
    try { createSecureContext({ ecdhCurve: scenario.curve }); }
    catch { return t.skip('The runtime lacks this TLS group'); }
    let sni;
    const peer = createTlsServer({ ...certificate, minVersion: scenario.protocol, maxVersion: scenario.protocol,
      ecdhCurve: scenario.curve }, (socket) => { sni = socket.servername; });
    const peerPort = await listen(peer);
    const calls = [];
    let lookups = 0;
    const { url, server } = await start(0, '127.0.0.1', { workers: 0,
      pqc: { ca: certificate.cert, resolve: async (name, options) => {
        assert.equal(name, host);
        assert.equal(options.all, true);
        lookups++;
        return publicAnswer;
      }, connect: (target) => {
        calls.push(target);
        return connectTcp({ host: '127.0.0.1', port: peerPort });
      } } });
    try {
      const response = await post(url, { domain: host });
      assert.equal(response.status, 200);
      const out = await response.json();
      assert.equal(out.protocol, scenario.protocol);
      assert.equal(out.keyExchange.mode, scenario.mode);
      assert.equal(out.keyExchange.group, scenario.group);
      if (scenario.protocol === 'TLSv1.3') assert.equal(out.keyExchange.evidence, 'server-hello');
      assert.equal(out.tls13, scenario.protocol === 'TLSv1.3');
      assert.equal(out.hnDlRisk, scenario.mode === 'hybrid' ? 'mitigated' : 'exposed');
      assert.equal(out.certificate.trusted, true, out.certificate.trustError);
      assert.equal(out.certificate.hostnameMatches, true);
      assert.equal(out.certificate.publicKey, 'ec');
      assert.equal(out.certificate.certificateSignature, 'ECDSA/SHA-256');
      assert.equal(out.certificate.chain.length, 1);
      assert.equal(out.score, scenario.score ?? (out.offer === 'default' ? 90 : 75));
      assert.equal(sni, host);
      assert.equal(lookups, 1);
      assert.ok(calls.length && calls.every(({ host, port, family }) => host === publicAnswer[0].address && port === 443 && family === 4));
      assert.deepEqual(Object.keys(out.recipes), ['nginx', 'caddy', 'node', 'cloudflare']);
      assert.match(out.recipes.cloudflare.verify, /audit\.example\.com:443.*X25519MLKEM768/);
    } finally { await close(server); await close(peer); }
  });
}

test('the hybrid-only TLS probe is scored separately from the default classical session', async (t) => {
  try { createSecureContext({ ecdhCurve: 'X25519MLKEM768' }); }
  catch { return t.skip('The runtime lacks X25519MLKEM768'); }
  const peers = ['X25519', 'X25519MLKEM768'].map((ecdhCurve) =>
    createTlsServer({ ...certificate, minVersion: 'TLSv1.3', ecdhCurve }));
  const ports = await Promise.all(peers.map(listen));
  let dial = 0;
  try {
    const audit = createPqcAuditor({ resolve, ca: certificate.cert, connect: ({ host, port }) => {
      assert.equal(host, publicAnswer[0].address);
      assert.equal(port, 443);
      return connectTcp({ host: '127.0.0.1', port: ports[dial++] });
    } });
    const out = await audit({ domain: host });
    assert.equal(dial, 2);
    assert.equal(out.keyExchange.mode, 'ecdhe');
    assert.equal(out.hybridProbe.status, 'confirmed');
    assert.equal(out.hybridProbe.keyExchange.group, 'X25519MLKEM768');
    assert.equal(out.hnDlRisk, 'exposed');
    assert.equal(out.score, 75);
  } finally { await Promise.all(peers.map(close)); }
});

test('audit distinguishes a failed trust check from successful TLS and times out silent TCP peers', async () => {
  const peer = createTlsServer({ ...certificate, ecdhCurve: 'X25519' });
  const peerPort = await listen(peer);
  try {
    const audit = createPqcAuditor({ resolve, connect: () => connectTcp({ host: '127.0.0.1', port: peerPort }) });
    const found = await audit({ domain: 'mismatch.example.com' });
    assert.equal(found.certificate.trusted, false);
    assert.equal(found.certificate.hostnameMatches, false);
    assert.equal(found.breakdown.trustedCertificate, 0);
  } finally { await close(peer); }
  const sockets = [];
  const silent = createTcpServer((socket) => { sockets.push(socket); });
  const port = await listen(silent);
  try {
    const audit = createPqcAuditor({ resolve, timeoutMs: 80, connect: () => connectTcp({ host: '127.0.0.1', port }) });
    await assert.rejects(audit({ domain: host }), { status: 504, code: 'audit_timeout' });
  } finally {
    for (const socket of sockets) socket.destroy();
    await close(silent);
  }
});
