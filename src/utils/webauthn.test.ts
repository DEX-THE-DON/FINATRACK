import assert from 'node:assert';
import { app } from '../index';
import { getSigningSecret, resetRateLimitStore } from './security';
import { toBase64Url, derToP1363 } from './webauthn';

process.env.SESSION_SECRET = 'finatrack-webauthn-test-secret-0123456789';

function getSetCookies(res: Response): string[] {
  const hdrs = res.headers as any;
  if (typeof hdrs.getSetCookie === 'function') return hdrs.getSetCookie() as string[];
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function mergeJar(setCookies: string[], existing: Record<string, string> = {}) {
  const jar = { ...existing };
  for (const line of setCookies) {
    const pair = line.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (/Max-Age=0/i.test(line) || val === '') delete jar[name];
    else jar[name] = val;
  }
  const header = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  return { jar, header };
}

function cookieHeader(jar: Record<string, string>) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function p1363ToDer(sig: Uint8Array): Uint8Array {
  const encodeInt = (bytes: Uint8Array): Uint8Array => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    let slice = bytes.slice(start);
    if (slice[0] & 0x80) {
      const padded = new Uint8Array(slice.length + 1);
      padded.set(slice, 1);
      slice = padded;
    }
    const out = new Uint8Array(2 + slice.length);
    out[0] = 0x02;
    out[1] = slice.length;
    out.set(slice, 2);
    return out;
  };
  const rDer = encodeInt(sig.slice(0, 32));
  const sDer = encodeInt(sig.slice(32, 64));
  const seq = new Uint8Array(2 + rDer.length + sDer.length);
  seq[0] = 0x30;
  seq[1] = rDer.length + sDer.length;
  seq.set(rDer, 2);
  seq.set(sDer, 2 + rDer.length);
  return seq;
}

async function buildAuthData(rpId: string, flags: number, signCount: number): Promise<Uint8Array> {
  const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)));
  const authData = new Uint8Array(37);
  authData.set(rpIdHash, 0);
  authData[32] = flags;
  authData[33] = (signCount >>> 24) & 0xff;
  authData[34] = (signCount >>> 16) & 0xff;
  authData[35] = (signCount >>> 8) & 0xff;
  authData[36] = signCount & 0xff;
  return authData;
}

async function postForm(urlPath: string, fields: Record<string, string>, jar: Record<string, string>, ip = '10.9.0.1', accept?: string) {
  const csrf = jar.finatrack_csrf || '';
  const body = new URLSearchParams({ ...fields, _csrf: csrf }).toString();
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Cookie: cookieHeader(jar),
    Origin: 'http://localhost',
    'X-CSRF-Token': csrf,
    'CF-Connecting-IP': ip,
  };
  if (accept) headers.Accept = accept;
  return app.fetch(new Request(`http://localhost${urlPath}`, { method: 'POST', headers, body }));
}

async function postJson(urlPath: string, payload: Record<string, any>, jar: Record<string, string>, ip = '10.9.0.2', origin = 'http://localhost') {
  const csrf = jar.finatrack_csrf || '';
  return app.fetch(
    new Request(`http://localhost${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: cookieHeader(jar),
        Origin: origin,
        'X-CSRF-Token': csrf,
        'CF-Connecting-IP': ip,
      },
      body: JSON.stringify(payload),
    })
  );
}

async function runTests() {
  console.log('🔐 RUNNING QUICK PIN FIX & WEBAUTHN FINGERPRINT TESTS...');
  resetRateLimitStore();

  // 1. Deterministic getSigningSecret fallback across Cloudflare isolates
  const origSess = process.env.SESSION_SECRET;
  delete process.env.SESSION_SECRET;
  const s1 = getSigningSecret({ PAYSTACK_SECRET_KEY: 'sk_test_0123456789abcdef' });
  const s2 = getSigningSecret({ PAYSTACK_SECRET_KEY: 'sk_test_0123456789abcdef' });
  assert.strictEqual(s1, s2, 'getSigningSecret must be deterministic across isolates when PAYSTACK_SECRET_KEY is bound');
  assert.strictEqual(s1, 'sk_test_0123456789abcdef');
  process.env.SESSION_SECRET = origSess;
  console.log('✅ 1. Deterministic signing secret across isolates passed');

  // 2. Setup authenticated user session
  const initRes = await app.fetch(new Request('http://localhost/login'));
  let jar = mergeJar(getSetCookies(initRes)).jar;

  const signupRes = await postForm(
    '/auth/signup',
    { name: 'PinBioUser', email: 'pinbio@example.com', password: 'StrongPassword99', redirect_to: '/' },
    jar,
    '10.9.1.1'
  );
  assert.strictEqual(signupRes.status, 303);
  jar = mergeJar(getSetCookies(signupRes), jar).jar;

  // 3. Quick PIN Regression Tests
  const setPinRes = await postForm('/auth/pin/set', { pin: '2580', confirm_pin: '2580', redirect_to: '/' }, jar, '10.9.1.2');
  assert.strictEqual(setPinRes.status, 303);
  jar = mergeJar(getSetCookies(setPinRes), jar).jar;
  assert.ok(jar.finatrack_quick_pin_hash, 'finatrack_quick_pin_hash cookie must be set');

  // Wrong PIN returns 401 WRONG_PIN (not wiped)
  const wrongRes = await postForm('/auth/pin/verify', { pin: '0000', redirect_to: '/' }, jar, '10.9.1.3', 'application/json');
  assert.strictEqual(wrongRes.status, 401);
  const wrongJson = (await wrongRes.json()) as any;
  assert.strictEqual(wrongJson.code, 'WRONG_PIN');
  assert.ok(jar.finatrack_quick_pin_hash, 'PIN hash must NOT be wiped on first wrong try');

  // Correct PIN with live session returns 200 success
  const liveOkRes = await postForm('/auth/pin/verify', { pin: '2580', redirect_to: '/' }, jar, '10.9.1.3', 'application/json');
  assert.strictEqual(liveOkRes.status, 200);
  const liveOkJson = (await liveOkRes.json()) as any;
  assert.strictEqual(liveOkJson.success, true);

  // Correct PIN with expired/removed sb-access-token restores session cleanly
  const expiredJar = { ...jar };
  delete expiredJar['sb-access-token'];
  delete expiredJar['finatrack_session_sig'];
  const restoreRes = await postForm('/auth/pin/verify', { pin: '2580', redirect_to: '/' }, expiredJar, '10.9.1.4', 'application/json');
  assert.strictEqual(restoreRes.status, 200);
  const restoreJson = (await restoreRes.json()) as any;
  assert.strictEqual(restoreJson.success, true);
  const restoredJar = mergeJar(getSetCookies(restoreRes), expiredJar).jar;
  assert.ok(restoredJar['sb-access-token'], 'PIN verify must restore sb-access-token');
  console.log('✅ 2. Quick PIN set, wrong-code inline error, live unlock & expired-session restore passed');

  // 4. WebAuthn Real ECDSA P-256 Registration & Login Flow
  // Unauthenticated registration rejected
  const anonJar = { finatrack_csrf: jar.finatrack_csrf };
  const anonBioOpt = await postJson('/auth/biometric/register/options', {}, anonJar, '10.9.2.1');
  assert.strictEqual(anonBioOpt.status, 401, 'Unauthenticated biometric registration must return 401');

  // Generate real P-256 keypair
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spkiBuf = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  const credId = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

  // Step 4a: Request registration options
  const regOptRes = await postJson('/auth/biometric/register/options', {}, jar, '10.9.2.2');
  assert.strictEqual(regOptRes.status, 200);
  const regOpt = (await regOptRes.json()) as any;
  jar = mergeJar(getSetCookies(regOptRes), jar).jar;

  // Step 4b: Verify registration with valid UP+UV flags (0x05)
  const regClientData = toBase64Url(
    new TextEncoder().encode(JSON.stringify({ type: 'webauthn.create', challenge: regOpt.challenge, origin: 'http://localhost' }))
  );
  const regAuthData = await buildAuthData('localhost', 0x05, 1);
  const regVerRes = await postJson(
    '/auth/biometric/register/verify',
    {
      credentialId: credId,
      clientDataJSON: regClientData,
      authenticatorData: toBase64Url(regAuthData),
      publicKeySpki: toBase64Url(spkiBuf),
    },
    jar,
    '10.9.2.2'
  );
  assert.strictEqual(regVerRes.status, 200);
  const regSetCookies = getSetCookies(regVerRes);
  assert.ok(regSetCookies.some((l) => l.startsWith('finatrack_biometric_cred=') && /HttpOnly/i.test(l)), 'Biometric cookie must be HttpOnly');
  jar = mergeJar(regSetCookies, jar).jar;

  // Helper to sign an assertion
  const makeAssertion = async (challenge: string, flags: number, signCount: number, origin = 'http://localhost', tamper = false) => {
    const clientDataBytes = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
    const authData = await buildAuthData('localhost', flags, signCount);
    const cdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const signedData = new Uint8Array(authData.length + cdHash.length);
    signedData.set(authData, 0);
    signedData.set(cdHash, authData.length);
    const p1363Sig = new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signedData)
    );
    const derSig = p1363ToDer(p1363Sig);
    const roundTrip = derToP1363(derSig);
    assert.ok(roundTrip && roundTrip.length === 64, 'DER->P1363 roundtrip failed');
    if (tamper) derSig[derSig.length - 1] ^= 0xff;
    return {
      credentialId: credId,
      clientDataJSON: toBase64Url(clientDataBytes),
      authenticatorData: toBase64Url(authData),
      signature: toBase64Url(derSig),
    };
  };

  // Step 4c: Clear access token and unlock via Fingerprint
  let bioJar = { ...jar };
  delete bioJar['sb-access-token'];
  delete bioJar['finatrack_session_sig'];

  const loginOptRes = await postJson('/auth/biometric/login/options', {}, bioJar, '10.9.2.3');
  assert.strictEqual(loginOptRes.status, 200);
  const loginOpt = (await loginOptRes.json()) as any;
  bioJar = mergeJar(getSetCookies(loginOptRes), bioJar).jar;

  const validAssertion = await makeAssertion(loginOpt.challenge, 0x05, 2);
  const loginVerRes = await postJson('/auth/biometric/login/verify', { ...validAssertion, redirect_to: '/' }, bioJar, '10.9.2.3');
  assert.strictEqual(loginVerRes.status, 200);
  const loginVerJson = (await loginVerRes.json()) as any;
  assert.strictEqual(loginVerJson.success, true);
  bioJar = mergeJar(getSetCookies(loginVerRes), bioJar).jar;
  assert.ok(bioJar['sb-access-token'], 'Fingerprint login must restore sb-access-token');

  // Step 4d: Replay of consumed challenge rejected (401)
  const replayRes = await postJson('/auth/biometric/login/verify', validAssertion, bioJar, '10.9.2.4');
  assert.strictEqual(replayRes.status, 401, 'Replayed challenge must be rejected');

  // Step 4e: Tampered signature rejected (401)
  const opt2Res = await postJson('/auth/biometric/login/options', {}, bioJar, '10.9.2.5');
  const opt2 = (await opt2Res.json()) as any;
  const jar2 = mergeJar(getSetCookies(opt2Res), bioJar).jar;
  const badSig = await makeAssertion(opt2.challenge, 0x05, 3, 'http://localhost', true);
  assert.strictEqual((await postJson('/auth/biometric/login/verify', badSig, jar2, '10.9.2.5')).status, 401, 'Tampered signature must be rejected');

  // Step 4f: Missing UV flag (0x01 only, no fingerprint/PIN verification) rejected (401)
  const opt3Res = await postJson('/auth/biometric/login/options', {}, jar2, '10.9.2.6');
  const opt3 = (await opt3Res.json()) as any;
  const jar3 = mergeJar(getSetCookies(opt3Res), jar2).jar;
  const noUv = await makeAssertion(opt3.challenge, 0x01, 4);
  assert.strictEqual((await postJson('/auth/biometric/login/verify', noUv, jar3, '10.9.2.6')).status, 401, 'Missing UV flag must be rejected');

  // Step 4g: Logout wipes biometric cookie
  const logoutRes = await postForm('/auth/logout', { redirect_to: '/login' }, jar3, '10.9.2.7');
  assert.ok(getSetCookies(logoutRes).some((l) => l.startsWith('finatrack_biometric_cred=') && /Max-Age=0/i.test(l)), 'Logout must wipe finatrack_biometric_cred');
  console.log('✅ 3. WebAuthn ECDSA P-256 register, unlock, anti-replay, tamper, UV & logout wipe passed');

  // 5. Rendered HTML checks for Fingerprint buttons & PIN UI
  const loginHtml = await (await app.fetch(new Request('http://localhost/login'))).text();
  assert.ok(loginHtml.includes('id="biometric-login-btn"') && loginHtml.includes('triggerBiometricLogin'), '/login missing biometric UI');
  assert.ok(loginHtml.includes('id="biometric-setup-hint"'), '/login must show clear Fingerprint setup hint when unregistered');
  const homeHtml = await (await app.fetch(new Request('http://localhost/'))).text();
  assert.ok(homeHtml.includes('id="app-biometric-setup-box"') && homeHtml.includes('registerAppBiometric'), '/ missing biometric setup UI');
  assert.ok(homeHtml.includes('id="quick-pin-bio-btn"') && homeHtml.includes('PIN &amp; Fingerprint'), '/ missing direct PIN & Fingerprint button');
  assert.ok(homeHtml.includes('overflow-x-auto sm:overflow-visible'), '/ header must scroll horizontally on narrow phones');
  const riderHtml = await (await app.fetch(new Request('http://localhost/rider'))).text();
  assert.ok(riderHtml.includes('id="rider-biometric-setup-box"') && riderHtml.includes('registerRiderBiometric'), '/rider missing biometric setup UI');
  assert.ok(riderHtml.includes('id="rider-quick-pin-bio-btn"'), '/rider missing direct PIN & Fingerprint button');
  assert.ok(riderHtml.includes('overflow-x-auto sm:overflow-visible'), '/rider header must scroll horizontally on narrow phones');
  console.log('✅ 4. Rendered HTML checks on /login, / and /rider passed');

  console.log('🎉 ALL QUICK PIN FIX & WEBAUTHN FINGERPRINT TESTS PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ WebAuthn/PIN Test Failed:', err);
  process.exit(1);
});
