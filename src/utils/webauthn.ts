// ==============================================================================
// FINATRACK — PURE WEBAUTHN (FINGERPRINT / BIOMETRIC PLATFORM AUTHENTICATOR)
// Zero external dependencies; uses Web Crypto (crypto.subtle) natively on both
// Cloudflare Pages/Workers and Node.js 22+.
// ==============================================================================

import { signValue, timingSafeEqual, verifySignedValue } from './security';

export interface StoredBiometricCredential {
  credentialId: string;
  publicKeyFormat: 'spki' | 'raw';
  publicKeyB64: string;
  signCount: number;
  userId?: string | null;
  username?: string;
  createdAt: string;
}

export interface WebAuthnRegistrationVerifyResult {
  ok: boolean;
  credentialId?: string;
  publicKeyFormat?: 'spki' | 'raw';
  publicKeyB64?: string;
  signCount?: number;
  error?: string;
}

export interface WebAuthnAssertionVerifyResult {
  ok: boolean;
  newSignCount?: number;
  error?: string;
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!clean) return new Uint8Array(new ArrayBuffer(0));
  const pad = (4 - (clean.length % 4)) % 4;
  const bin = atob(clean + '='.repeat(pad));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function getRequestHostWithPort(c: any): string {
  const xfh = c?.req?.header?.('x-forwarded-host');
  if (xfh) return String(xfh).split(',')[0].trim().toLowerCase();
  const host = c?.req?.header?.('host');
  if (host) return String(host).trim().toLowerCase();
  try {
    return new URL(c.req.url).host.toLowerCase();
  } catch {
    return 'localhost';
  }
}

/**
 * Resolves WebAuthn RP ID (hostname without port) matching the current request host.
 */
export function resolveWebAuthnRpId(c: any): string {
  const hostPort = getRequestHostWithPort(c);
  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']');
    return end > 0 ? hostPort.slice(1, end) : 'localhost';
  }
  const colonIdx = hostPort.indexOf(':');
  return colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort;
}

/**
 * Resolves allowed origins for WebAuthn clientDataJSON.origin verification.
 */
export function resolveExpectedOrigins(c: any): string[] {
  const hostPort = getRequestHostWithPort(c);
  const rpId = resolveWebAuthnRpId(c);
  const origins = new Set<string>([`https://${hostPort}`]);
  if (rpId === 'localhost' || rpId === '127.0.0.1') {
    origins.add(`http://${hostPort}`);
  }
  try {
    const parsed = new URL(c.req.url);
    if (parsed.protocol === 'https:' || rpId === 'localhost' || rpId === '127.0.0.1') {
      origins.add(parsed.origin.toLowerCase());
    }
  } catch {}
  return Array.from(origins);
}

/**
 * Creates a CSPRNG WebAuthn challenge bound to an HMAC-signed cookie with 5-minute TTL.
 */
export async function createSignedChallenge(
  secret: string,
  userId?: string | null
): Promise<{ challenge: string; signedCookie: string }> {
  const rand = new Uint8Array(32);
  crypto.getRandomValues(rand);
  const challenge = toBase64Url(rand);
  const payload = JSON.stringify({
    c: challenge,
    u: userId || null,
    exp: Date.now() + CHALLENGE_TTL_MS,
  });
  const signedCookie = await signValue(payload, secret);
  return { challenge, signedCookie };
}

/**
 * Verifies the HMAC-signed challenge cookie and checks expiry.
 */
export async function verifySignedChallenge(
  signedCookie: string,
  secret: string
): Promise<{ challenge: string; userId?: string | null } | null> {
  if (!signedCookie) return null;
  const raw = await verifySignedValue(signedCookie, secret);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.c !== 'string' || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null;
    return { challenge: parsed.c, userId: parsed.u || null };
  } catch {
    return null;
  }
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) >>> 0) +
    ((buf[offset + 1] << 16) >>> 0) +
    ((buf[offset + 2] << 8) >>> 0) +
    (buf[offset + 3] >>> 0)
  );
}

function arraysEqualConstTime(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Converts an ASN.1 DER-encoded ECDSA P-256 signature (from WebAuthn)
 * into a fixed 64-byte IEEE P1363 (r || s) signature for Web Crypto verify().
 */
export function derToP1363(derSig: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (!derSig || derSig.length < 8) return null;
  // Already IEEE P1363 (64 bytes)
  if (derSig.length === 64 && derSig[0] !== 0x30) {
    const copy = new Uint8Array(new ArrayBuffer(64));
    copy.set(derSig, 0);
    return copy;
  }
  if (derSig[0] !== 0x30) return null;

  let offset = 1;
  let seqLen = derSig[offset++];
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > derSig.length) return null;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) {
      seqLen = (seqLen << 8) | derSig[offset++];
    }
  }
  if (offset + seqLen > derSig.length) return null;

  // Read INTEGER r
  if (derSig[offset++] !== 0x02) return null;
  const rLen = derSig[offset++];
  if (rLen <= 0 || offset + rLen > derSig.length) return null;
  let rBytes = derSig.slice(offset, offset + rLen);
  offset += rLen;

  // Read INTEGER s
  if (offset >= derSig.length || derSig[offset++] !== 0x02) return null;
  const sLen = derSig[offset++];
  if (sLen <= 0 || offset + sLen > derSig.length) return null;
  let sBytes = derSig.slice(offset, offset + sLen);

  // Strip leading sign-padding 0x00 byte if present
  while (rBytes.length > 32 && rBytes[0] === 0) rBytes = rBytes.slice(1);
  while (sBytes.length > 32 && sBytes[0] === 0) sBytes = sBytes.slice(1);
  if (rBytes.length > 32 || sBytes.length > 32) return null;

  const out = new Uint8Array(new ArrayBuffer(64));
  out.set(rBytes, 32 - rBytes.length);
  out.set(sBytes, 64 - sBytes.length);
  return out;
}

/**
 * Minimal CBOR reader tailored to COSE EC2 P-256 public key maps inside WebAuthn authData.
 */
function readCborItem(buf: Uint8Array, startOffset: number): { value: any; next: number } | null {
  if (startOffset >= buf.length) return null;
  const initial = buf[startOffset];
  const major = initial >> 5;
  const additional = initial & 0x1f;
  let offset = startOffset + 1;

  let lenOrVal = 0;
  if (additional < 24) {
    lenOrVal = additional;
  } else if (additional === 24) {
    if (offset + 1 > buf.length) return null;
    lenOrVal = buf[offset++];
  } else if (additional === 25) {
    if (offset + 2 > buf.length) return null;
    lenOrVal = (buf[offset] << 8) | buf[offset + 1];
    offset += 2;
  } else if (additional === 26) {
    if (offset + 4 > buf.length) return null;
    lenOrVal = readUint32BE(buf, offset);
    offset += 4;
  } else {
    return null;
  }

  if (major === 0) return { value: lenOrVal, next: offset };
  if (major === 1) return { value: -1 - lenOrVal, next: offset };
  if (major === 2) {
    if (offset + lenOrVal > buf.length) return null;
    return { value: buf.slice(offset, offset + lenOrVal), next: offset + lenOrVal };
  }
  if (major === 3) {
    if (offset + lenOrVal > buf.length) return null;
    const text = new TextDecoder().decode(buf.slice(offset, offset + lenOrVal));
    return { value: text, next: offset + lenOrVal };
  }
  if (major === 5) {
    const map = new Map<any, any>();
    for (let i = 0; i < lenOrVal; i++) {
      const k = readCborItem(buf, offset);
      if (!k) return null;
      const v = readCborItem(buf, k.next);
      if (!v) return null;
      map.set(k.value, v.value);
      offset = v.next;
    }
    return { value: map, next: offset };
  }
  return null;
}

/**
 * Fallback extractor for COSE P-256 uncompressed raw public key (0x04 || x || y)
 * directly from WebAuthn authenticatorData (for older browsers without getPublicKey()).
 */
export function extractP256PublicKeyFromAuthData(
  authData: Uint8Array
): { credentialId: string; rawPublicKeyB64: string; signCount: number } | null {
  if (!authData || authData.length < 55) return null;
  const flags = authData[32];
  const hasAttestedCred = (flags & 0x40) !== 0; // AT flag
  if (!hasAttestedCred) return null;

  const signCount = readUint32BE(authData, 33);
  const credIdLenOffset = 37 + 16; // after aaguid[16]
  if (credIdLenOffset + 2 > authData.length) return null;
  const credIdLen = (authData[credIdLenOffset] << 8) | authData[credIdLenOffset + 1];
  const credIdStart = credIdLenOffset + 2;
  const coseStart = credIdStart + credIdLen;
  if (coseStart >= authData.length) return null;

  const credIdBytes = authData.slice(credIdStart, coseStart);
  const decoded = readCborItem(authData, coseStart);
  if (!decoded || !(decoded.value instanceof Map)) return null;

  const coseMap = decoded.value;
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);
  const crv = coseMap.get(-1);
  const x = coseMap.get(-2);
  const y = coseMap.get(-3);

  // COSE EC2 (2), ES256 (-7), P-256 (1)
  if (kty !== 2 || (alg !== -7 && alg !== undefined) || crv !== 1) return null;
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
    return null;
  }

  const rawUncompressed = new Uint8Array(65);
  rawUncompressed[0] = 0x04;
  rawUncompressed.set(x, 1);
  rawUncompressed.set(y, 33);

  return {
    credentialId: toBase64Url(credIdBytes),
    rawPublicKeyB64: toBase64Url(rawUncompressed),
    signCount,
  };
}

/**
 * Verifies a WebAuthn platform-authenticator registration response (fingerprint / Face ID).
 */
export async function verifyWebAuthnRegistration(params: {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKeySpki?: string;
  expectedChallenge: string;
  expectedRpId: string;
  expectedOrigins: string[];
}): Promise<WebAuthnRegistrationVerifyResult> {
  try {
    const clientDataBytes = fromBase64Url(params.clientDataJSON);
    const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
    if (clientData.type !== 'webauthn.create') {
      return { ok: false, error: 'Invalid WebAuthn ceremony type.' };
    }
    if (!timingSafeEqual(String(clientData.challenge || ''), String(params.expectedChallenge || ''))) {
      return { ok: false, error: 'WebAuthn challenge mismatch.' };
    }
    const gotOrigin = String(clientData.origin || '').toLowerCase();
    if (!params.expectedOrigins.includes(gotOrigin)) {
      return { ok: false, error: `Origin mismatch: ${gotOrigin}` };
    }

    const authData = fromBase64Url(params.authenticatorData);
    if (authData.length < 37) {
      return { ok: false, error: 'authenticatorData too short.' };
    }
    const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(params.expectedRpId)));
    if (!arraysEqualConstTime(authData.slice(0, 32), rpIdHash)) {
      return { ok: false, error: 'RP ID hash mismatch.' };
    }
    const flags = authData[32];
    const up = (flags & 0x01) !== 0; // User Present
    const uv = (flags & 0x04) !== 0; // User Verified (biometric/PIN)
    if (!up || !uv) {
      return { ok: false, error: 'Biometric user verification required.' };
    }
    const signCount = readUint32BE(authData, 33);

    let publicKeyFormat: 'spki' | 'raw' = 'spki';
    let publicKeyB64 = '';
    let credentialId = params.credentialId;

    if (params.publicKeySpki) {
      const spkiBytes = fromBase64Url(params.publicKeySpki);
      await crypto.subtle.importKey(
        'spki',
        spkiBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      publicKeyFormat = 'spki';
      publicKeyB64 = toBase64Url(spkiBytes);
    } else {
      const extracted = extractP256PublicKeyFromAuthData(authData);
      if (!extracted) {
        return { ok: false, error: 'Could not extract ECDSA P-256 public key.' };
      }
      const rawBytes = fromBase64Url(extracted.rawPublicKeyB64);
      await crypto.subtle.importKey(
        'raw',
        rawBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      publicKeyFormat = 'raw';
      publicKeyB64 = extracted.rawPublicKeyB64;
      if (!credentialId) credentialId = extracted.credentialId;
    }

    if (!credentialId) {
      return { ok: false, error: 'Missing credential ID.' };
    }

    return {
      ok: true,
      credentialId,
      publicKeyFormat,
      publicKeyB64,
      signCount,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Registration verification failed.' };
  }
}

/**
 * Verifies a WebAuthn biometric login assertion using Web Crypto ECDSA P-256 + SHA-256.
 */
export async function verifyWebAuthnAssertion(params: {
  storedCred: StoredBiometricCredential;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  expectedChallenge: string;
  expectedRpId: string;
  expectedOrigins: string[];
}): Promise<WebAuthnAssertionVerifyResult> {
  try {
    const clientDataBytes = fromBase64Url(params.clientDataJSON);
    const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
    if (clientData.type !== 'webauthn.get') {
      return { ok: false, error: 'Invalid WebAuthn assertion type.' };
    }
    if (!timingSafeEqual(String(clientData.challenge || ''), String(params.expectedChallenge || ''))) {
      return { ok: false, error: 'WebAuthn challenge mismatch.' };
    }
    const gotOrigin = String(clientData.origin || '').toLowerCase();
    if (!params.expectedOrigins.includes(gotOrigin)) {
      return { ok: false, error: 'Origin mismatch.' };
    }

    const authData = fromBase64Url(params.authenticatorData);
    if (authData.length < 37) {
      return { ok: false, error: 'authenticatorData too short.' };
    }
    const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(params.expectedRpId)));
    if (!arraysEqualConstTime(authData.slice(0, 32), rpIdHash)) {
      return { ok: false, error: 'RP ID hash mismatch.' };
    }
    const flags = authData[32];
    const up = (flags & 0x01) !== 0;
    const uv = (flags & 0x04) !== 0;
    if (!up || !uv) {
      return { ok: false, error: 'Biometric verification was not completed.' };
    }

    const newSignCount = readUint32BE(authData, 33);
    const prevCount = Number(params.storedCred.signCount || 0);
    if (prevCount > 0 && newSignCount > 0 && newSignCount <= prevCount) {
      return { ok: false, error: 'Authenticator signature counter anomaly detected.' };
    }

    const sigBytes = fromBase64Url(params.signature);
    const p1363Sig = derToP1363(sigBytes);
    if (!p1363Sig) {
      return { ok: false, error: 'Invalid ECDSA signature encoding.' };
    }

    const pubKeyBytes = fromBase64Url(params.storedCred.publicKeyB64);
    const cryptoKey = await crypto.subtle.importKey(
      params.storedCred.publicKeyFormat === 'raw' ? 'raw' : 'spki',
      pubKeyBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);

    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      p1363Sig,
      signedData
    );

    if (!valid) {
      return { ok: false, error: 'Invalid biometric signature.' };
    }

    return { ok: true, newSignCount };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Assertion verification failed.' };
  }
}
