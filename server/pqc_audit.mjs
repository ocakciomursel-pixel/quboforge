// SPDX-License-Identifier: Apache-2.0
import { lookup } from 'node:dns/promises';
import { connect as connectTcp, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { Duplex } from 'node:stream';
import { connect as connectTls, createSecureContext, checkServerIdentity } from 'node:tls';
import { domainToASCII } from 'node:url';

const hybridGroups = new Map([[0x11ec, 'X25519MLKEM768'], [0x11eb, 'SecP256r1MLKEM768'], [0x11ed, 'SecP384r1MLKEM1024']]);
const groups = new Map([
  [0x17, 'secp256r1'], [0x18, 'secp384r1'], [0x19, 'secp521r1'], [0x1d, 'X25519'], [0x1e, 'X448'],
  [0x100, 'ffdhe2048'], [0x101, 'ffdhe3072'], [0x102, 'ffdhe4096'], [0x103, 'ffdhe6144'], [0x104, 'ffdhe8192'],
  [0x0200, 'MLKEM512'], [0x0201, 'MLKEM768'], [0x0202, 'MLKEM1024'], [0x6399, 'X25519Kyber768Draft00'],
  ...hybridGroups,
]);
const legacyGroup = 0x6399;
const pqOnlyGroups = new Set([0x0200, 0x0201, 0x0202]);
const MAX_ADDRESSES = 3;

function auditError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

export function normalizeAuditDomain(value) {
  if (typeof value !== 'string' || value.length > 254 || /[\s/:@?#%\\\[\]]/.test(value.trim())) {
    throw auditError(400, 'invalid_domain', 'Enter a public DNS hostname without a scheme, port or path.');
  }
  const domain = domainToASCII(value.trim()).replace(/\.$/, '').toLowerCase();
  if (isIP(domain) || /(?:^|\.)(?:localhost|local|internal|lan|test|invalid|onion)$/.test(domain) ||
      /(?:^|\.)home\.arpa$/.test(domain)) {
    throw auditError(400, 'blocked_target', 'Only publicly routable DNS targets are allowed.');
  }
  const labels = domain.split('.');
  if (domain.length > 253 || labels.length < 2 ||
      labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw auditError(400, 'invalid_domain', 'Enter a public DNS hostname without a scheme, port or path.');
  }
  return domain;
}

function canonicalAddress(address) {
  return isIP(address) === 6 ? new URL(`http://[${address}]/`).hostname : address;
}

export function isPublicAuditAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      a === 100 && b >= 64 && b <= 127 ||
      a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
      a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99) ||
      a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
  }
  if (family === 6 && !address.includes('%')) {
    const parts = canonicalAddress(address).slice(1, -1).split(':');
    const a = Number.parseInt(parts[0], 16), b = Number.parseInt(parts[1] || '0', 16);
    return a >= 0x2000 && a <= 0x3fff && a !== 0x2002 &&
      !(a === 0x2001 && (b <= 0x01ff || b === 0x0db8)) && !(a === 0x3fff && b <= 0x0fff);
  }
  return false;
}

function withDeadline(promise, ms) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(auditError(504, 'audit_timeout', 'The audit timed out.')), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

const oidNames = new Map([
  ['1.2.840.113549.1.1.5', 'RSA-PKCS1/SHA-1'], ['1.2.840.113549.1.1.10', 'RSA-PSS'],
  ['1.2.840.113549.1.1.11', 'RSA-PKCS1/SHA-256'], ['1.2.840.113549.1.1.12', 'RSA-PKCS1/SHA-384'],
  ['1.2.840.113549.1.1.13', 'RSA-PKCS1/SHA-512'], ['1.2.840.10045.4.3.2', 'ECDSA/SHA-256'],
  ['1.2.840.10045.4.3.3', 'ECDSA/SHA-384'], ['1.2.840.10045.4.3.4', 'ECDSA/SHA-512'],
  ['1.3.101.112', 'Ed25519'], ['1.3.101.113', 'Ed448'],
  ['2.16.840.1.101.3.4.3.17', 'ML-DSA-44'], ['2.16.840.1.101.3.4.3.18', 'ML-DSA-65'],
  ['2.16.840.1.101.3.4.3.19', 'ML-DSA-87'],
]);

function derField(raw, start, limit, tag) {
  if (raw[start] !== tag || start + 2 > limit) throw new Error('Unexpected DER field');
  let at = start + 2, size = raw[start + 1];
  if (size & 128) {
    const width = size & 127;
    if (width < 1 || width > 4 || at + width > limit) throw new Error('Invalid DER size');
    size = raw.readUIntBE(at, width);
    at += width;
  }
  if (at + size > limit) throw new Error('Truncated DER');
  return { at, end: at + size };
}

function signatureOid(raw) {
  try {
    const cert = derField(raw, 0, raw.length, 0x30);
    const tbs = derField(raw, cert.at, cert.end, 0x30);
    const algorithm = derField(raw, tbs.end, cert.end, 0x30);
    const oid = derField(raw, algorithm.at, algorithm.end, 6);
    const values = [];
    let value = 0n;
    for (let i = oid.at; i < oid.end; i++) {
      value = 128n * value + BigInt(raw[i] & 127);
      if (!(raw[i] & 128)) { values.push(value); value = 0n; }
    }
    if (!values.length || raw[oid.end - 1] & 128) return null;
    const first = values.shift();
    const root = first < 40n ? 0n : first < 80n ? 1n : 2n;
    return [root, first - 40n * root, ...values].join('.');
  } catch {
    return null;
  }
}

function certificateOf(socket, domain) {
  const x509 = socket.getPeerX509Certificate();
  if (!x509) return null;
  const chain = [], seen = new Set();
  for (let entry = x509; entry && !seen.has(entry.fingerprint256) && chain.length < 20; entry = entry.issuerCertificate) {
    seen.add(entry.fingerprint256);
    const oid = signatureOid(entry.raw);
    chain.push({ oid, algorithm: oidNames.get(oid) ?? oid });
  }
  let key;
  try { key = x509.publicKey; } catch { key = null; }
  const publicKey = key?.asymmetricKeyType ?? null;
  const pqSignature = /^ml-dsa-/i.test(publicKey ?? '') &&
    chain.length > 0 && chain.every((entry) => /^ML-DSA-/.test(entry.algorithm ?? ''));
  return { publicKey, keyBits: key?.asymmetricKeyDetails?.modulusLength ?? null,
    curve: key?.asymmetricKeyDetails?.namedCurve ?? null,
    certificateSignature: chain[0]?.algorithm ?? null, certificateSignatureOid: chain[0]?.oid ?? null, chain,
    subject: x509.subject, issuer: x509.issuer, validFrom: x509.validFrom, validTo: x509.validTo,
    fingerprint256: x509.fingerprint256, hostnameMatches: !checkServerIdentity(domain, x509.toLegacyObject()),
    trusted: socket.authorized, trustError: socket.authorizationError ?? null, pqSignature };
}

function parseServerHello(hello) {
  if (hello.length < 40) return null;
  // An HRR encodes key_share with only a selected group. The final ServerHello
  // includes a key exchange and is the evidence used by the report.
  let at = 35 + hello[34] + 3;
  if (at + 2 > hello.length) return null;
  const end = at + 2 + hello.readUInt16BE(at);
  if (end > hello.length) return null;
  for (at += 2; at + 4 <= end;) {
    const type = hello.readUInt16BE(at), length = hello.readUInt16BE(at + 2);
    at += 4;
    if (at + length > end) break;
    if (type === 51 && length >= 5 && hello.readUInt16BE(at + 2) === length - 4) return hello.readUInt16BE(at);
    at += length;
  }
  return null;
}

function observeKeyShare() {
  let records = Buffer.alloc(0), messages = Buffer.alloc(0), total = 0, group = null, done = false;
  return {
    get group() { return group; },
    feed(chunk) {
      total += chunk.length;
      if (done || total > 65536) { done = true; return; }
      records = Buffer.concat([records, chunk]);
      while (records.length >= 5) {
        const type = records[0], length = records.readUInt16BE(3);
        if (length > 18432 || type === 23) { done = true; break; }
        if (records.length < 5 + length) return;
        if (type === 22) {
          messages = Buffer.concat([messages, records.subarray(5, 5 + length)]);
          while (messages.length >= 4) {
            const size = messages.readUIntBE(1, 3);
            if (messages.length < size + 4) break;
            if (messages[0] === 2) group = parseServerHello(messages.subarray(4, size + 4));
            messages = messages.subarray(size + 4);
            if (group !== null) { done = true; break; }
          }
        }
        records = records.subarray(5 + length);
        if (done) break;
      }
      if (done) { records = Buffer.alloc(0); messages = Buffer.alloc(0); }
    },
  };
}

function handshake({ domain, address, family, timeoutMs, ecdhCurve, ca, connect }) {
  return new Promise((resolve, reject) => {
    const observed = observeKeyShare();
    // Passing a Duplex keeps TLS on a numeric, prevalidated TCP destination
    // and exposes only the unencrypted ServerHello to the group observer.
    const tcp = connect({ host: address, family, port: 443, autoSelectFamily: false });
    const transport = new Duplex({
      read() { tcp.resume(); },
      write(chunk, encoding, callback) { tcp.write(chunk, encoding, callback); },
      destroy(error, callback) { tcp.destroy(); callback(error); },
    });
    tcp.on('data', (chunk) => { observed.feed(chunk); if (!transport.push(chunk)) tcp.pause(); });
    tcp.on('end', () => transport.push(null));
    tcp.on('error', (error) => transport.destroy(error));
    tcp.on('close', () => { if (!transport.readableEnded) transport.push(null); });
    const socket = connectTls({ socket: transport, servername: domain, rejectUnauthorized: false,
      minVersion: ecdhCurve ? 'TLSv1.3' : 'TLSv1.2', maxVersion: 'TLSv1.3', ecdhCurve, ca });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      transport.destroy();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(auditError(504, 'audit_timeout', 'The TLS handshake timed out.')), timeoutMs);
    socket.once('error', finish);
    socket.once('close', () => finish(auditError(502, 'handshake_failed', 'TLS closed before the audit completed.')));
    socket.once('secureConnect', () => {
      try {
        const protocol = socket.getProtocol();
        const ephemeral = socket.getEphemeralKeyInfo() ?? {};
        const id = observed.group;
        const group = id === null ? ephemeral.name ?? null : groups.get(id) ?? `0x${id.toString(16).padStart(4, '0')}`;
        const cipher = socket.getCipher()?.standardName ?? null;
        const mode = hybridGroups.has(id) ? 'hybrid' : id === legacyGroup ? 'legacy-hybrid' :
          pqOnlyGroups.has(id) ? 'pqc-only' : ephemeral.type === 'ECDH' || (group && /^(?:secp|X25519$|X448$)/.test(group))
            ? 'ecdhe' : ephemeral.type === 'DH' || group?.startsWith('ffdhe') ? 'dhe' :
              cipher?.startsWith('TLS_RSA_WITH_') ? 'rsa' : 'unknown';
        const result = { protocol, cipher,
          keyExchange: { mode, group, id, evidence: id !== null ? 'server-hello' : ephemeral.type ? 'node-tls' : null },
          certificate: certificateOf(socket, domain) };
        // Flush the client Finished and close_notify before destroying the transport.
        socket.end(() => finish(null, result));
      } catch (error) { finish(error); }
    });
  });
}

function availableHybridGroups() {
  return [...hybridGroups.values()].filter((group) => {
    try { createSecureContext({ ecdhCurve: group }); return true; }
    catch { return false; }
  });
}

function migrationRecipes(domain) {
  const verify = `openssl s_client -connect ${domain}:443 -servername ${domain} -tls1_3 -groups X25519MLKEM768 -brief`;
  const cloudflare = [
    'curl --fail-with-body -X PATCH "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID/settings/tls_1_3" \\',
    '  -H "Authorization: Bearer $CF_API_TOKEN" -H "Content-Type: application/json" \\',
    '  --data \'{"value":"on"}\'',
  ].join('\n');
  return {
    nginx: { snippet: 'ssl_protocols TLSv1.2 TLSv1.3;\nssl_conf_command Groups X25519MLKEM768:X25519:secp256r1;', verify },
    caddy: { snippet: 'tls {\n    protocols tls1.2 tls1.3\n}', verify },
    node: { snippet: "minVersion: 'TLSv1.2',\nmaxVersion: 'TLSv1.3',\necdhCurve: 'X25519MLKEM768:X25519:secp256r1',", verify },
    cloudflare: { snippet: cloudflare, verify },
  };
}

/** Fixed port, SNI preserved, no HTTP requests. Dependency overrides are for local tests only. */
export function createPqcAuditor({ resolve = lookup, connect = connectTcp, ca, timeoutMs = 8000, maxConcurrent = 8 } = {}) {
  const supportedGroups = availableHybridGroups();
  const hybridCurves = supportedGroups.join(':');
  let active = 0;
  return async function audit(body) {
    const domain = normalizeAuditDomain(body?.domain);
    if (active >= maxConcurrent) throw auditError(503, 'audit_busy', 'The TLS auditor is busy.');
    active++;
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(1, deadline - Date.now());
    try {
      let addresses;
      try { addresses = await withDeadline(resolve(domain, { all: true, verbatim: true }), Math.min(2500, remaining())); }
      catch (error) {
        if (error.code === 'audit_timeout') throw error;
        throw auditError(422, 'dns_failed', 'DNS could not resolve the hostname.');
      }
      if (!addresses?.length) throw auditError(422, 'dns_failed', 'DNS returned no addresses.');
      const localAddresses = new Set(Object.values(networkInterfaces()).flat()
        .filter((entry) => isPublicAuditAddress(entry.address)).map((entry) => canonicalAddress(entry.address)));
      if (addresses.some(({ address, family }) => isIP(address) !== family || !isPublicAuditAddress(address)
        || localAddresses.has(canonicalAddress(address)))) {
        throw auditError(400, 'blocked_target', 'DNS returned a non-public destination.');
      }
      const targets = [...new Map(addresses.map((record) => [record.address, record])).values()].slice(0, MAX_ADDRESSES);
      let primary, target, timedOut = false, offer = 'default';
      for (const { address, family } of targets) {
        target = { domain, address, family, ca, connect };
        try { primary = await handshake({ ...target, timeoutMs: Math.min(2200, remaining()) }); break; }
        catch (error) {
          timedOut ||= error.code === 'audit_timeout';
          if (hybridCurves && Date.now() < deadline && String(error.code).startsWith('ERR_SSL_')) {
            try {
              primary = await handshake({ ...target, timeoutMs: Math.min(2500, remaining()), ecdhCurve: hybridCurves });
              offer = 'hybrid-only';
              break;
            } catch (retryError) { timedOut ||= retryError.code === 'audit_timeout'; }
          }
        }
        if (Date.now() >= deadline) break;
      }
      if (!primary) {
        if (timedOut) throw auditError(504, 'audit_timeout', 'The TLS handshake timed out.');
        throw auditError(502, 'handshake_failed', 'TLS 1.2/1.3 could not be established.');
      }
      let hybridProbe = { status: supportedGroups.length ? 'not-observed' : 'unavailable', keyExchange: null };
      if (primary.keyExchange.mode === 'hybrid') hybridProbe = {
        status: offer === 'default' ? 'default' : 'confirmed', keyExchange: primary.keyExchange,
      };
      else if (hybridCurves) {
        if (Date.now() >= deadline) hybridProbe.status = 'inconclusive';
        else {
          try {
            const run = await handshake({ ...target, timeoutMs: Math.min(2500, remaining()), ecdhCurve: hybridCurves });
            if (run.keyExchange.mode === 'hybrid') hybridProbe = { status: 'confirmed', keyExchange: run.keyExchange };
            else hybridProbe.status = 'inconclusive';
          } catch (error) {
            if (!String(error.code).startsWith('ERR_SSL_')) hybridProbe.status = 'inconclusive';
          }
        }
      }
      const tls13 = primary.protocol === 'TLSv1.3' || hybridProbe.status === 'confirmed';
      const hybrid = ['default', 'confirmed'].includes(hybridProbe.status);
      const breakdown = { tls13: tls13 ? 25 : 0, hybrid: hybridProbe.status === 'default' ? 50 : hybrid ? 35 : 0,
        trustedCertificate: primary.certificate?.trusted ? 15 : 0,
        pqAuthentication: primary.certificate?.trusted && primary.certificate?.pqSignature ? 10 : 0 };
      const mode = primary.keyExchange.mode;
      return { domain, port: 443, ip: target.address, tested: new Date().toISOString(),
        tls13, ...primary, offer, hybridProbe, supportedGroups,
        score: Object.values(breakdown).reduce((a, b) => a + b, 0), breakdown,
        hnDlRisk: mode === 'hybrid' || mode === 'pqc-only' ? 'mitigated' : mode === 'ecdhe' || mode === 'dhe'
          || mode === 'legacy-hybrid' || mode === 'rsa' ? 'exposed' : 'unknown',
        recipes: migrationRecipes(domain) };
    } finally { active--; }
  };
}
