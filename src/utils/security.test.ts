import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../index';
import { inMemoryStore } from '../db/supabase';
import {
  escapeHtml,
  safeJsonForScript,
  sanitizeCsvCell,
  sanitizeRedirectPath,
  parseSafeAmount,
  validatePasswordStrength,
  hashPin,
  verifyPin,
  resetRateLimitStore,
} from './security';
import { verifyPaystackPayment } from './paystack';

process.env.SESSION_SECRET = 'finatrack-security-test-secret-0123456789abcdef';

function getSetCookies(res: Response): string[] {
  const hdrs = res.headers as any;
  if (typeof hdrs.getSetCookie === 'function') {
    return hdrs.getSetCookie() as string[];
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function cookieHeaderFromSetCookies(setCookies: string[], existing: Record<string, string> = {}): {
  jar: Record<string, string>;
  header: string;
} {
  const jar: Record<string, string> = { ...existing };
  for (const line of setCookies) {
    const pair = line.split(';')[0];
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (/Max-Age=0/i.test(line) || val === '') {
      delete jar[name];
    } else {
      jar[name] = val;
    }
  }
  const header = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  return { jar, header };
}

async function getCsrfSession(existingJar: Record<string, string> = {}) {
  const cookieHdr = Object.entries(existingJar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  const res = await app.fetch(
    new Request('http://localhost/', {
      headers: cookieHdr ? { Cookie: cookieHdr } : {},
    })
  );
  const cookies = cookieHeaderFromSetCookies(getSetCookies(res), existingJar);
  const token = cookies.jar.finatrack_csrf;
  assert.ok(token && token.length >= 16, 'Expected finatrack_csrf cookie on GET /');
  return { csrfToken: token, ...cookies, html: await res.text() };
}

async function postForm(
  pathname: string,
  fields: Record<string, string>,
  opts: {
    jar?: Record<string, string>;
    csrfToken?: string;
    origin?: string | null;
    secFetchSite?: string;
    ip?: string;
    https?: boolean;
  } = {}
) {
  const base = opts.https ? 'https://finatrack.local' : 'http://localhost';
  const jar = opts.jar || {};
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const cookieHeader = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  if (cookieHeader) headers.Cookie = cookieHeader;
  if (opts.origin !== null) {
    headers.Origin = opts.origin ?? base;
  }
  if (opts.secFetchSite) {
    headers['Sec-Fetch-Site'] = opts.secFetchSite;
  }
  if (opts.ip) {
    headers['CF-Connecting-IP'] = opts.ip;
  }
  if (opts.csrfToken !== undefined) {
    fields = { ...fields, _csrf: opts.csrfToken };
  }
  const body = new URLSearchParams(fields).toString();
  return app.fetch(
    new Request(`${base}${pathname}`, {
      method: 'POST',
      headers,
      body,
    })
  );
}

async function runTests() {
  console.log('🛡️ RUNNING FINATRACK 12 SECURITY REQUIREMENTS TEST SUITE...\n');
  resetRateLimitStore();

  // --------------------------------------------------------------------------
  // REQ 1: Authentication & Session Integrity
  // --------------------------------------------------------------------------
  {
    // Unsigned finatrack_user / finatrack_email cookies MUST NOT authenticate
    const forgedRes = await app.fetch(
      new Request('http://localhost/', {
        headers: { Cookie: 'finatrack_user=AdminAttacker; finatrack_email=attacker@example.com' },
      })
    );
    const forgedHtml = await forgedRes.text();
    assert.ok(!forgedHtml.includes('Authenticated (AdminAttacker)'), 'Unsigned cookies must not authenticate user');

    // Forged synthetic mock token MUST NOT authenticate
    const forgedTokenRes = await app.fetch(
      new Request('http://localhost/', {
        headers: { Cookie: 'sb-access-token=mock-token-usr-999999; finatrack_user=Hacker' },
      })
    );
    const forgedTokenHtml = await forgedTokenRes.text();
    assert.ok(!forgedTokenHtml.includes('Authenticated (Hacker)'), 'Synthetic mock-token forgery must be rejected');

    // Mock login must reject nonexistent user and wrong password (never auto-create)
    const { csrfToken, jar } = await getCsrfSession();
    const badLogin = await postForm(
      '/auth/login',
      { email: 'nonexistent_user_xyz@example.com', password: 'Password123', redirect_to: '/' },
      { jar, csrfToken, ip: '10.0.0.10' }
    );
    assert.strictEqual(badLogin.status, 303);
    assert.ok((badLogin.headers.get('location') || '').includes('/login?'), 'Unknown user must redirect to /login');

    // Signup + Login valid user A
    const signupA = await postForm(
      '/auth/signup',
      { username: 'AliceTester', email: 'alice_sec@example.com', password: 'Password123', redirect_to: '/' },
      { jar, csrfToken, ip: '10.0.0.11' }
    );
    assert.strictEqual(signupA.status, 303);
    assert.ok((signupA.headers.get('location') || '').startsWith('/?'), 'Valid signup must redirect cleanly to internal /');
    const aliceJar = cookieHeaderFromSetCookies(getSetCookies(signupA), jar).jar;
    assert.ok(aliceJar['sb-access-token'], 'Signup must set sb-access-token');
    assert.ok(aliceJar.finatrack_session_sig, 'Signup must set HMAC finatrack_session_sig');

    // Wrong password for existing user MUST fail
    const wrongPw = await postForm(
      '/auth/login',
      { email: 'alice_sec@example.com', password: 'WrongPassword99', redirect_to: '/' },
      { jar, csrfToken, ip: '10.0.0.12' }
    );
    assert.ok((wrongPw.headers.get('location') || '').includes('/login?'), 'Wrong password must fail login');

    // PIN PBKDF2 hashing & unauthenticated /auth/pin/set block
    const pinHash = await hashPin('4829');
    assert.ok(pinHash.startsWith('pbkdf2_sha256$'), 'PIN must use PBKDF2-SHA256');
    assert.strictEqual(await verifyPin('4829', pinHash), true);
    assert.strictEqual(await verifyPin('0000', pinHash), false);

    const anonPinSet = await postForm(
      '/auth/pin/set',
      { pin: '1234', confirm_pin: '1234', redirect_to: '/' },
      { jar, csrfToken, ip: '10.0.0.13' }
    );
    assert.ok((anonPinSet.headers.get('location') || '').includes('/login?'), 'Unauthenticated /auth/pin/set must redirect to /login');

    console.log('✅ Req 1: Authentication & Session Integrity passed');
  }

  // --------------------------------------------------------------------------
  // REQ 2: Authorization, Ownership & Tenant Isolation
  // --------------------------------------------------------------------------
  {
    resetRateLimitStore();
    const { csrfToken, jar } = await getCsrfSession();

    // Sign up User A and User B
    const resA = await postForm(
      '/auth/signup',
      { username: 'TenantA', email: 'tenantA@example.com', password: 'Password123', redirect_to: '/' },
      { jar, csrfToken, ip: '10.0.1.1' }
    );
    const jarA = cookieHeaderFromSetCookies(getSetCookies(resA), jar).jar;

    const sessB = await getCsrfSession();
    const resB = await postForm(
      '/auth/signup',
      { username: 'TenantB', email: 'tenantB@example.com', password: 'Password123', redirect_to: '/' },
      { jar: sessB.jar, csrfToken: sessB.csrfToken, ip: '10.0.1.2' }
    );
    const jarB = cookieHeaderFromSetCookies(getSetCookies(resB), sessB.jar).jar;

    // Tenant A creates an account in inMemoryStore
    const createAccA = await postForm(
      '/accounts/create',
      { name: 'AliceSecretVault', account_type: 'MMF', balance: '50000', interest_rate_p_a: '13.5' },
      { jar: jarA, csrfToken, ip: '10.0.1.3' }
    );
    assert.strictEqual(createAccA.status, 303);
    const accA = inMemoryStore.accounts.find((a: any) => a.name === 'AliceSecretVault');
    assert.ok(accA, 'Account created for Tenant A');

    // Tenant B attempts to delete Tenant A's account -> must NOT delete it
    await postForm(
      `/accounts/delete/${accA.id}`,
      {},
      { jar: jarB, csrfToken: sessB.csrfToken, ip: '10.0.1.4' }
    );
    const stillExists = inMemoryStore.accounts.find((a: any) => a.id === accA.id);
    assert.ok(stillExists, 'Tenant B must NOT be able to delete Tenant A account');

    // Tenant B renders / and must NOT see Tenant A's account via anyAccs fallback
    const dashB = await app.fetch(
      new Request('http://localhost/', {
        headers: { Cookie: Object.entries(jarB).map(([k, v]) => `${k}=${v}`).join('; ') },
      })
    );
    const dashBHtml = await dashB.text();
    assert.ok(!dashBHtml.includes('AliceSecretVault'), 'Tenant B dashboard must not leak Tenant A account');

    // /finance/statement must require auth
    const anonStmt = await app.fetch(new Request('http://localhost/finance/statement'));
    assert.ok(anonStmt.status === 302 || anonStmt.status === 303, '/finance/statement must redirect unauthenticated users');
    assert.ok((anonStmt.headers.get('location') || '').includes('/login'), '/finance/statement must require login');

    // /system/reset-data must isolate tenants (anonymous & Tenant B resets cannot touch Tenant A rows)
    await postForm('/system/reset-data', { redirect_to: '/' }, { jar, csrfToken, ip: '10.0.1.5' });
    assert.ok(inMemoryStore.accounts.find((a: any) => a.id === accA.id), 'Anonymous reset must NOT delete Tenant A account');

    await postForm('/system/reset-data', { redirect_to: '/' }, { jar: jarB, csrfToken: sessB.csrfToken, ip: '10.0.1.6' });
    assert.ok(inMemoryStore.accounts.find((a: any) => a.id === accA.id), 'Tenant B reset must NOT delete Tenant A account');

    console.log('✅ Req 2: Authorization, Ownership & Tenant Isolation passed');
  }

  // --------------------------------------------------------------------------
  // REQ 3: XSS Prevention (Reflected, Stored & Script Serialization)
  // --------------------------------------------------------------------------
  {
    assert.strictEqual(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    const scriptJson = safeJsonForScript({ note: '</script><script>alert(1)</script>' });
    assert.ok(!scriptJson.includes('</script>'), 'safeJsonForScript must escape </script> tags');

    const payload = '<img src=x onerror=alert(1)>';
    for (const routePath of ['/', '/rider', '/trader', '/salaried', '/login']) {
      const res = await app.fetch(new Request(`http://localhost${routePath}?toast=${encodeURIComponent(payload)}`));
      const html = await res.text();
      assert.ok(!html.includes(payload), `Unescaped reflected XSS payload found on ${routePath}`);
      assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), `Expected HTML-escaped toast on ${routePath}`);
    }

    console.log('✅ Req 3: XSS Prevention passed');
  }

  // --------------------------------------------------------------------------
  // REQ 4: CSRF Protection
  // --------------------------------------------------------------------------
  {
    const { csrfToken, jar, html } = await getCsrfSession();
    assert.ok(html.includes(`<meta name="csrf-token" content="${csrfToken}">`), 'HTML must embed <meta name="csrf-token">');
    assert.ok(html.includes(`<input type="hidden" name="_csrf" value="${csrfToken}"`), 'POST forms must receive hidden _csrf input');

    // Cross-origin Origin rejected
    const badOrigin = await postForm(
      '/profile/switch',
      { profile: 'TRADER', redirect_to: '/' },
      { jar, csrfToken, origin: 'https://evil.attacker.com', ip: '10.0.2.1' }
    );
    assert.strictEqual(badOrigin.status, 403, 'Cross-origin POST must return 403');

    // Sec-Fetch-Site: cross-site rejected
    const badFetchSite = await postForm(
      '/profile/switch',
      { profile: 'TRADER', redirect_to: '/' },
      { jar, csrfToken, origin: null, secFetchSite: 'cross-site', ip: '10.0.2.2' }
    );
    assert.strictEqual(badFetchSite.status, 403, 'cross-site Sec-Fetch-Site POST must return 403');

    // Missing CSRF token rejected
    const missingToken = await postForm(
      '/profile/switch',
      { profile: 'TRADER', redirect_to: '/' },
      { jar, origin: 'http://localhost', ip: '10.0.2.3' }
    );
    assert.strictEqual(missingToken.status, 403, 'POST without CSRF token must return 403');

    // Valid double-submit succeeds
    const validSwitch = await postForm(
      '/profile/switch',
      { profile: 'TRADER', redirect_to: '/' },
      { jar, csrfToken, origin: 'http://localhost', ip: '10.0.2.4' }
    );
    assert.ok(validSwitch.status === 302 || validSwitch.status === 303, 'Valid double-submit CSRF POST must succeed');

    console.log('✅ Req 4: CSRF Protection passed');
  }

  // --------------------------------------------------------------------------
  // REQ 5: Security Headers & CSP
  // --------------------------------------------------------------------------
  {
    const httpsRes = await app.fetch(new Request('https://finatrack.app/'));
    assert.ok(httpsRes.headers.get('content-security-policy')?.includes("default-src 'self'"), 'CSP header missing');
    assert.strictEqual(httpsRes.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(httpsRes.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(httpsRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(httpsRes.headers.get('permissions-policy'), 'Permissions-Policy missing');
    assert.strictEqual(httpsRes.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.ok(httpsRes.headers.get('cache-control')?.includes('no-store'), 'Cache-Control must prevent caching');
    assert.ok(httpsRes.headers.get('strict-transport-security')?.includes('max-age='), 'HSTS header missing on HTTPS');

    console.log('✅ Req 5: Security Headers & CSP passed');
  }

  // --------------------------------------------------------------------------
  // REQ 6: Cookie Hardening & Logout Wipe
  // --------------------------------------------------------------------------
  {
    resetRateLimitStore();
    const resInit = await app.fetch(new Request('https://finatrack.local/'));
    const initCookies = cookieHeaderFromSetCookies(getSetCookies(resInit));
    const loginRes = await postForm(
      '/auth/signup',
      { name: 'CookieUser', email: 'cookie@example.com', password: 'Password123', redirect_to: '/' },
      { jar: initCookies.jar, csrfToken: initCookies.jar.finatrack_csrf, https: true, ip: '10.0.3.1' }
    );
    const setCookies = getSetCookies(loginRes);
    const tokenLine = setCookies.find((l) => l.startsWith('sb-access-token='));
    assert.ok(tokenLine && /HttpOnly/i.test(tokenLine) && /SameSite=Lax/i.test(tokenLine) && /Secure/i.test(tokenLine), 'Auth cookie must set HttpOnly, SameSite=Lax, and Secure on HTTPS');

    const userJar = cookieHeaderFromSetCookies(setCookies, initCookies.jar).jar;
    const logoutRes = await postForm(
      '/auth/logout',
      { redirect_to: '/login' },
      { jar: userJar, csrfToken: userJar.finatrack_csrf, https: true, ip: '10.0.3.2' }
    );
    const logoutCookies = getSetCookies(logoutRes);
    assert.ok(logoutCookies.some((l) => l.startsWith('sb-access-token=') && /Max-Age=0/i.test(l)), 'Logout must wipe sb-access-token');
    assert.ok(logoutCookies.some((l) => l.startsWith('finatrack_quick_pin_hash=') && /Max-Age=0/i.test(l)), 'Logout must wipe finatrack_quick_pin_hash');

    const viewFiles = ['src/views/authView.ts', 'src/views/financeView.ts', 'src/views/riderView.ts'];
    for (const vf of viewFiles) {
      const src = fs.readFileSync(path.resolve(vf), 'utf8');
      assert.ok(!src.includes("localStorage.setItem('finatrack_quick_pin'"), `${vf} must never store plaintext PIN in localStorage`);
      assert.ok(!src.includes("localStorage.getItem('finatrack_quick_pin'"), `${vf} must never read plaintext PIN from localStorage`);
    }

    console.log('✅ Req 6: Cookie Hardening & Logout Wipe passed');
  }

  // --------------------------------------------------------------------------
  // REQ 7: Input Validation, Open Redirect & Body Size Limit
  // --------------------------------------------------------------------------
  {
    assert.strictEqual(sanitizeRedirectPath('//evil.com'), '/');
    assert.strictEqual(sanitizeRedirectPath('https://evil.com'), '/');
    assert.strictEqual(sanitizeRedirectPath('/\\evil.com'), '/');
    assert.strictEqual(sanitizeRedirectPath('javascript:alert(1)'), '/');
    assert.strictEqual(sanitizeRedirectPath('/rider?toast=ok'), '/rider?toast=ok');

    assert.strictEqual(validatePasswordStrength('1234').valid, false);
    assert.strictEqual(validatePasswordStrength('password').valid, false);
    assert.strictEqual(validatePasswordStrength('Password1').valid, true);

    assert.strictEqual(parseSafeAmount('NaN', { fallback: 0 }), 0);
    assert.strictEqual(parseSafeAmount('-50', { min: 0 }), 0);
    assert.strictEqual(parseSafeAmount('9999999999999', { max: 1000000 }), 1000000);

    // Oversized body > 512 KB returns 413
    const { csrfToken, jar } = await getCsrfSession();
    const bigPayload = 'raw_sms=' + 'A'.repeat(600_000) + '&_csrf=' + csrfToken;
    const bigRes = await app.fetch(
      new Request('http://localhost/finance/mpesa/parse', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `finatrack_csrf=${jar.finatrack_csrf}`,
          Origin: 'http://localhost',
          'X-CSRF-Token': csrfToken,
          'CF-Connecting-IP': '10.0.4.1',
        },
        body: bigPayload,
      })
    );
    assert.strictEqual(bigRes.status, 413, 'Request exceeding 512 KB must return 413');

    console.log('✅ Req 7: Input Validation, Open Redirect & Body Size Limit passed');
  }

  // --------------------------------------------------------------------------
  // REQ 8: Payment Gateway Security (Paystack)
  // --------------------------------------------------------------------------
  {
    const mockInProd = await verifyPaystackPayment('', 'FT_TEST_MOCK_1234');
    assert.strictEqual(mockInProd.success, false, 'FT_TEST_MOCK_ must be rejected by default');

    const failOpenBlocked = await verifyPaystackPayment('', 'FT_RIDER_1700000000_123');
    assert.strictEqual(failOpenBlocked.success, false, 'FT_RIDER_ without secret key must fail closed');

    console.log('✅ Req 8: Payment Gateway Security passed');
  }

  // --------------------------------------------------------------------------
  // REQ 9: Brute-Force & Abuse Rate Limiting
  // --------------------------------------------------------------------------
  {
    resetRateLimitStore();
    const { csrfToken, jar } = await getCsrfSession();
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await postForm(
        '/auth/login',
        { email: 'brute@example.com', password: 'WrongPassword1', redirect_to: '/' },
        { jar, csrfToken, ip: '10.9.9.9' }
      );
      if (r.status === 429) {
        got429 = true;
        assert.ok(r.headers.get('retry-after'), '429 response must include Retry-After header');
        break;
      }
    }
    assert.strictEqual(got429, true, 'Rapid login attempts must trigger 429 rate limiting');
    resetRateLimitStore();

    console.log('✅ Req 9: Brute-Force & Abuse Rate Limiting passed');
  }

  // --------------------------------------------------------------------------
  // REQ 10: CSV Formula Injection & Export Security
  // --------------------------------------------------------------------------
  {
    for (const formula of ['=CMD()', '+1+1', '-2+3', '@SUM(A1)', '\t=1+1', ' =cmd']) {
      const escaped = sanitizeCsvCell(formula);
      assert.ok(escaped.startsWith('"\''), `Formula cell ${formula} must be prefixed with single quote: ${escaped}`);
    }

    const csvRes = await app.fetch(new Request('http://localhost/finance/export/csv'));
    assert.strictEqual(csvRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(csvRes.headers.get('cache-control')?.includes('no-store'), 'CSV export must set Cache-Control: no-store');

    console.log('✅ Req 10: CSV Formula Injection & Export Security passed');
  }

  // --------------------------------------------------------------------------
  // REQ 11: Database Schema & Error/Identity Leakage
  // --------------------------------------------------------------------------
  {
    const schemaSql = fs.readFileSync(path.resolve('supabase/schema.sql'), 'utf8');
    const tables = [
      'accounts', 'transactions', 'goals', 'budgets', 'debts', 'bills',
      'bikes', 'rider_logs', 'maintenance_schedules', 'compliance_deadlines',
      'bike_financings', 'allocation_rules',
    ];
    for (const tbl of tables) {
      assert.ok(schemaSql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`), `Missing FORCE ROW LEVEL SECURITY on ${tbl}`);
    }
    assert.ok(schemaSql.includes('chk_transactions_amount_nonneg'), 'Missing CHECK constraints in schema.sql');

    const filesToCheck = [
      'src/index.ts',
      'src/views/financeView.ts',
      'src/views/riderView.ts',
      'src/views/traderView.ts',
      'src/views/salariedView.ts',
      'src/views/statementView.ts',
    ];
    for (const f of filesToCheck) {
      const content = fs.readFileSync(path.resolve(f), 'utf8');
      assert.ok(!content.includes("'Dennis'"), `Hardcoded 'Dennis' identity fallback found in ${f}`);
    }

    console.log('✅ Req 11: Database Schema & Error/Identity Leakage passed');
  }

  // --------------------------------------------------------------------------
  // REQ 12: Mobile / Android Hardening
  // --------------------------------------------------------------------------
  {
    const capCfg = JSON.parse(fs.readFileSync(path.resolve('capacitor.config.json'), 'utf8'));
    assert.strictEqual(capCfg.server?.cleartext, false, 'Capacitor cleartext must be false');
    assert.strictEqual(capCfg.server?.androidScheme, 'https', 'Capacitor androidScheme must be https');

    const manifest = fs.readFileSync(path.resolve('android/app/src/main/AndroidManifest.xml'), 'utf8');
    assert.ok(manifest.includes('android:allowBackup="false"'), 'AndroidManifest allowBackup must be false');
    assert.ok(manifest.includes('android:usesCleartextTraffic="false"'), 'AndroidManifest usesCleartextTraffic must be false');

    const javaSms = fs.readFileSync(path.resolve('android/app/src/main/java/com/finatrack/app/MpesaSmsReceiver.java'), 'utf8');
    assert.ok(javaSms.includes('JSONObject'), 'MpesaSmsReceiver must serialize JSON using JSONObject');
    assert.ok(!javaSms.includes('http://10.0.2.2'), 'MpesaSmsReceiver must not use cleartext 10.0.2.2 URL');
    assert.ok(javaSms.includes('TRUSTED_SENDERS'), 'MpesaSmsReceiver must enforce trusted sender allowlist');

    console.log('✅ Req 12: Mobile / Android Hardening passed');
  }

  // --------------------------------------------------------------------------
  // REQ 13: Smart Entry, Undo, Transfers & SMS Reconcile Security Audit
  // --------------------------------------------------------------------------
  {
    resetRateLimitStore();
    const { csrfToken, jar } = await getCsrfSession();

    // 1. CSRF enforcement on new POST endpoints
    const noCsrfUndo = await postForm('/smart-entry/undo', {}, { jar, origin: 'http://localhost', ip: '10.0.13.1' });
    assert.strictEqual(noCsrfUndo.status, 403, '/smart-entry/undo without CSRF token must return 403');

    const noCsrfSync = await postForm(
      '/accounts/reconcile-sms-balance',
      { action: 'sync', account_id: 'acc-1', target_balance: '0' },
      { jar, origin: 'http://localhost', ip: '10.0.13.2' }
    );
    assert.strictEqual(noCsrfSync.status, 403, '/accounts/reconcile-sms-balance without CSRF token must return 403');

    // 2. Open redirect blocked on /smart-entry
    const openRedirectRes = await postForm(
      '/smart-entry',
      { smart_input: 'fuel 500', redirect_to: '//evil.com/phish' },
      { jar, csrfToken, origin: 'http://localhost', ip: '10.0.13.3' }
    );
    assert.strictEqual(openRedirectRes.status, 303);
    const loc = openRedirectRes.headers.get('location') || '';
    assert.ok(loc.startsWith('/?toast='), `Open redirect must sanitize to '/?toast=...', got ${loc}`);
    assert.ok(!loc.includes('evil.com'), 'Redirect location must never contain external host');

    // 3. Cross-tenant account tamper blocked on /accounts/reconcile-sms-balance
    const sA = await getCsrfSession();
    const signA = await postForm('/auth/signup', { username: 'AuditA', email: 'auditA@example.com', password: 'Password123', redirect_to: '/' }, { jar: sA.jar, csrfToken: sA.csrfToken, ip: '10.0.13.4' });
    const jA = cookieHeaderFromSetCookies(getSetCookies(signA), sA.jar).jar;
    await postForm('/accounts/create', { name: 'AuditWalletA', account_type: 'MOBILE', balance: '12345' }, { jar: jA, csrfToken: sA.csrfToken, ip: '10.0.13.5' });
    const walletA = inMemoryStore.accounts.find((a: any) => a.name === 'AuditWalletA');
    assert.ok(walletA, 'AuditWalletA created');

    const sB = await getCsrfSession();
    const signB = await postForm('/auth/signup', { username: 'AuditB', email: 'auditB@example.com', password: 'Password123', redirect_to: '/' }, { jar: sB.jar, csrfToken: sB.csrfToken, ip: '10.0.13.6' });
    const jB = cookieHeaderFromSetCookies(getSetCookies(signB), sB.jar).jar;

    await postForm(
      '/accounts/reconcile-sms-balance',
      { action: 'sync', account_id: String(walletA.id), target_balance: '1', log_fee_diff: '1' },
      { jar: jB, csrfToken: sB.csrfToken, ip: '10.0.13.7' }
    );
    const freshA = inMemoryStore.accounts.find((a: any) => a.id === walletA.id);
    assert.strictEqual(Number(freshA.balance), 12345, 'Tenant B must NOT alter Tenant A wallet via /accounts/reconcile-sms-balance');

    // 4. Live dashboard XSS check when smart-entry preview renders
    const dashA = await app.fetch(
      new Request(`http://localhost/?toast=${encodeURIComponent('<svg onload=alert(1)>')}`, {
        headers: { Cookie: Object.entries(jA).map(([k, v]) => `${k}=${v}`).join('; ') },
      })
    );
    const dashHtml = await dashA.text();
    assert.ok(!dashHtml.includes('<svg onload=alert(1)>'), 'Reflected XSS must be escaped on / with active smart hub');
    assert.ok(dashHtml.includes('previewSmartCommand'), 'Smart preview script must be rendered');

    console.log('✅ Req 13: Smart Entry, Undo, Transfers & SMS Reconcile Security Audit passed');
  }

  console.log('\n🎉 ALL 13 FINATRACK SECURITY REQUIREMENT SUITES PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ Security test suite failed:', err);
  process.exit(1);
});
