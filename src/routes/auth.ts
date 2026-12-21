import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getSupabaseClient, getRequestContext } from '../db/supabase';
import {
  ALL_AUTH_COOKIES,
  ALL_USER_DATA_COOKIES,
  buildCookieOptions,
  checkRateLimit,
  getClientIp,
  getSigningSecret,
  hashPin,
  isValidEmail,
  sanitizeRedirectPath,
  sanitizeText,
  signValue,
  validatePasswordStrength,
  verifyPin,
  verifySignedValue,
} from '../utils/security';
import { loadUserPreferences, saveUserPreferences } from '../utils/userPrefs';
import {
  createSignedChallenge,
  resolveExpectedOrigins,
  resolveWebAuthnRpId,
  StoredBiometricCredential,
  toBase64Url,
  verifySignedChallenge,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
} from '../utils/webauthn';

export const authRoutes = new Hono<{ Bindings: AppEnv }>();

function rateLimitResponse(c: any, retryAfterSec: number, message: string) {
  c.header('Retry-After', String(retryAfterSec));
  if (c.req.header('accept')?.includes('application/json')) {
    return c.json({ success: false, error: message, retry_after: retryAfterSec }, 429);
  }
  return c.text(message, 429);
}

function clearCookiesList(c: any, names: readonly string[]) {
  for (const name of names) {
    setCookie(c, name, '', buildCookieOptions(c, { maxAge: 0, httpOnly: true }));
  }
}

authRoutes.post('/auth/signup', async (c) => {
  const rl = checkRateLimit(`signup:${getClientIp(c)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return rateLimitResponse(c, rl.retryAfterSec, 'Too many signup attempts. Please try again later.');
  }

  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const email = sanitizeText(body['email'], 254).toLowerCase();
  const password = String(body['password'] || '');
  const firstName = sanitizeText(body['first_name'], 60);
  const lastName = sanitizeText(body['last_name'], 60);
  const name = sanitizeText(body['name'] || `${firstName} ${lastName}`.trim() || firstName, 100);
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');

  if (!email || !password) {
    return c.redirect(`/signup?toast=${encodeURIComponent('Email and password are required.')}`, 303);
  }

  if (!isValidEmail(email)) {
    return c.redirect(`/signup?toast=${encodeURIComponent('Please enter a valid email address.')}`, 303);
  }

  const pwCheck = validatePasswordStrength(password);
  if (!pwCheck.valid) {
    return c.redirect(`/signup?toast=${encodeURIComponent(pwCheck.reason || 'Password does not meet security requirements.')}`, 303);
  }

  const supabase = getSupabaseClient(c.env);
  const isMock = Boolean((supabase as any).__isMock);
  let signupData: any = null;
  let signupError: any = null;

  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          full_name: name || email.split('@')[0],
        },
      },
    });
    if (!error && data?.user) {
      signupData = data;
    } else {
      signupError = error;
    }
  } catch (err: any) {
    signupError = err;
  }

  if (signupError) {
    console.warn('Auth signup notice:', signupError?.message || signupError);
    return c.redirect(`/signup?toast=${encodeURIComponent('Unable to create account. Please verify your details or log in.')}`, 303);
  }

  if (!signupData?.user) {
    return c.redirect(`/signup?toast=${encodeURIComponent('Unable to create account. Please try again.')}`, 303);
  }

  if (signupData?.session) {
    const uname = sanitizeText(name || signupData.user.user_metadata?.full_name || email.split('@')[0], 100) || 'Member';
    const maxAgeAccess = Math.min(signupData.session.expires_in || 3600, 86400);

    setCookie(c, 'sb-access-token', signupData.session.access_token, buildCookieOptions(c, { maxAge: maxAgeAccess }));
    if (signupData.session.refresh_token) {
      setCookie(c, 'sb-refresh-token', signupData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
      setCookie(c, 'finatrack_pin_refresh_token', signupData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
    }
    if (isMock) {
      const sig = await signValue(signupData.session.access_token, getSigningSecret(c.env));
      setCookie(c, 'finatrack_session_sig', sig, buildCookieOptions(c, { maxAge: maxAgeAccess }));
    }
    setCookie(c, 'finatrack_user', uname, buildCookieOptions(c, { maxAge: maxAgeAccess }));
    setCookie(c, 'finatrack_email', email, buildCookieOptions(c, { maxAge: maxAgeAccess }));

    const sep = redirectTo.includes('?') ? '&' : '?';
    return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent(`Welcome to Finatrack, ${uname}!`)}`, 303);
  }

  return c.redirect(`/login?toast=${encodeURIComponent('Account created! Please check your email to confirm before logging in.')}`, 303);
});

authRoutes.post('/auth/login', async (c) => {
  const rl = checkRateLimit(`login:${getClientIp(c)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return rateLimitResponse(c, rl.retryAfterSec, 'Too many login attempts. Please wait before trying again.');
  }

  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const email = sanitizeText(body['email'], 254).toLowerCase();
  const password = String(body['password'] || '');
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');

  if (!email || !password) {
    return c.redirect(`/login?toast=${encodeURIComponent('Please enter both email and password.')}`, 303);
  }

  const supabase = getSupabaseClient(c.env);
  const isMock = Boolean((supabase as any).__isMock);
  let sessionData: any = null;

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (!error && data?.session && data?.user) {
      sessionData = data;
    }
  } catch (err: any) {
    console.warn('Auth login failure:', err?.message || err);
  }

  if (!sessionData || !sessionData.session || !sessionData.user) {
    return c.redirect(`/login?toast=${encodeURIComponent('Invalid email or password.')}`, 303);
  }

  const uname = sanitizeText(sessionData.user.user_metadata?.full_name || sessionData.user.email?.split('@')[0] || 'Member', 100) || 'Member';
  const userEmail = sessionData.user.email || email;
  const maxAgeAccess = Math.min(sessionData.session.expires_in || 3600, 86400);

  setCookie(c, 'sb-access-token', sessionData.session.access_token, buildCookieOptions(c, { maxAge: maxAgeAccess }));
  if (sessionData.session.refresh_token) {
    setCookie(c, 'sb-refresh-token', sessionData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
    setCookie(c, 'finatrack_pin_refresh_token', sessionData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  }
  if (isMock) {
    const sig = await signValue(sessionData.session.access_token, getSigningSecret(c.env));
    setCookie(c, 'finatrack_session_sig', sig, buildCookieOptions(c, { maxAge: maxAgeAccess }));
  }
  setCookie(c, 'finatrack_user', uname, buildCookieOptions(c, { maxAge: maxAgeAccess }));
  setCookie(c, 'finatrack_email', userEmail, buildCookieOptions(c, { maxAge: maxAgeAccess }));

  const sep = redirectTo.includes('?') ? '&' : '?';
  return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent(`Welcome back, ${uname}!`)}`, 303);
});

authRoutes.post('/auth/logout', async (c) => {
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');

  try {
    const { supabase } = await getRequestContext(c);
    if (supabase?.auth && typeof supabase.auth.signOut === 'function') {
      await supabase.auth.signOut();
    }
  } catch {}

  clearCookiesList(c, ALL_AUTH_COOKIES);
  clearCookiesList(c, ALL_USER_DATA_COOKIES);

  const sep = redirectTo.includes('?') ? '&' : '?';
  return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent('Logged out successfully')}&reset_ls=1`, 303);
});

// Shared helper to resolve the target route after Quick PIN / Fingerprint unlock
function resolveQuickUnlockRedirect(c: any, rawTarget: any): string {
  let redirectTo = sanitizeRedirectPath(rawTarget, '/');
  if (redirectTo === '/login' || redirectTo === '/') {
    const rawProfile = getCookie(c, 'finatrack_profile');
    if (rawProfile === 'SALARIED') redirectTo = '/salaried';
    else if (rawProfile === 'TRADER') redirectTo = '/trader';
    else if (rawProfile === 'RIDER') redirectTo = '/rider';
    else redirectTo = '/';
  }
  return redirectTo;
}

// Shared helper to restore session via: (1) live session, (2) freshest-first Supabase refresh token, (3) signed mock token
async function restoreQuickUnlockSession(
  c: any,
  secret: string
): Promise<{ restored: boolean; username: string; reason?: 'SESSION_EXPIRED' }> {
  // 1. Live session already valid (e.g., unlocking via in-app PIN/Fingerprint modal)
  try {
    const liveCtx = await getRequestContext(c);
    if (liveCtx.isLoggedIn) {
      // Never overwrite a freshly rotated refresh token with a stale request cookie
      if (!liveCtx.refreshedRefreshToken && !getCookie(c, 'finatrack_pin_refresh_token')) {
        const currentRefresh = getCookie(c, 'sb-refresh-token') || '';
        if (currentRefresh) {
          setCookie(c, 'finatrack_pin_refresh_token', currentRefresh, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
        }
      }
      return { restored: true, username: liveCtx.username || 'Member' };
    }
  } catch {}

  const supabase = getSupabaseClient(c.env);
  const isMock = Boolean((supabase as any)?.__isMock);

  // 2. Real Supabase: try freshest refresh token first, then stored quick-unlock refresh token
  if (!isMock) {
    const decodeSafe = (raw?: string) => {
      if (!raw) return '';
      try { return decodeURIComponent(raw); } catch { return raw; }
    };
    const candidates = Array.from(
      new Set([decodeSafe(getCookie(c, 'sb-refresh-token')), decodeSafe(getCookie(c, 'finatrack_pin_refresh_token'))].filter(Boolean))
    );
    for (const refreshToken of candidates) {
      try {
        const { data: refData, error: refError } = await supabase.auth.refreshSession({ refresh_token: refreshToken });
        if (!refError && refData?.session && refData?.user) {
          const restoredUser = sanitizeText(refData.user.user_metadata?.full_name || refData.user.email?.split('@')[0] || 'Member', 100) || 'Member';
          const restoredEmail = refData.user.email || '';
          const maxAgeAccess = Math.min(refData.session.expires_in || 3600, 86400);

          setCookie(c, 'sb-access-token', refData.session.access_token, buildCookieOptions(c, { maxAge: maxAgeAccess }));
          if (refData.session.refresh_token) {
            setCookie(c, 'sb-refresh-token', refData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
            setCookie(c, 'finatrack_pin_refresh_token', refData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
          }
          setCookie(c, 'finatrack_user', restoredUser, buildCookieOptions(c, { maxAge: maxAgeAccess }));
          setCookie(c, 'finatrack_email', restoredEmail, buildCookieOptions(c, { maxAge: maxAgeAccess }));
          return { restored: true, username: restoredUser };
        }
        if (refError) {
          console.warn('Quick unlock refresh notice:', refError.message);
        }
      } catch {}
    }
    return { restored: false, username: '', reason: 'SESSION_EXPIRED' };
  }

  // 3. Mock client mode: restore verified signed mock token
  const signedMock = getCookie(c, 'finatrack_pin_token') || '';
  const mockToken = signedMock ? await verifySignedValue(signedMock, secret) : null;
  if (mockToken && mockToken.startsWith('mock-token-')) {
    const { data: mockData } = await supabase.auth.getUser(mockToken);
    if (mockData?.user) {
      const restoredUser = sanitizeText(mockData.user.user_metadata?.full_name || mockData.user.email?.split('@')[0] || 'Member', 100) || 'Member';
      const restoredEmail = mockData.user.email || '';
      const newSig = await signValue(mockToken, secret);
      setCookie(c, 'sb-access-token', mockToken, buildCookieOptions(c, { maxAge: 3600 }));
      setCookie(c, 'finatrack_session_sig', newSig, buildCookieOptions(c, { maxAge: 3600 }));
      setCookie(c, 'finatrack_user', restoredUser, buildCookieOptions(c, { maxAge: 3600 }));
      setCookie(c, 'finatrack_email', restoredEmail, buildCookieOptions(c, { maxAge: 3600 }));
      return { restored: true, username: restoredUser };
    }
  }

  return { restored: false, username: '', reason: 'SESSION_EXPIRED' };
}

// ------------------------------------------------------------------------------
// 4-DIGIT QUICK PIN (PBKDF2-HASHED + HMAC-SIGNED + CLOUD PREFS BACKUP)
// ------------------------------------------------------------------------------
authRoutes.post('/auth/pin/set', async (c) => {
  const { isLoggedIn, supabase, token, userId } = await getRequestContext(c);
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const rawPin = String(body['pin'] || '').replace(/[^0-9]/g, '').slice(0, 4);
  const confirmPin = String(body['confirm_pin'] || '').replace(/[^0-9]/g, '').slice(0, 4);
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');

  if (!isLoggedIn) {
    return c.redirect(`/login?toast=${encodeURIComponent('Please log in with email and password before setting a Quick PIN.')}`, 303);
  }

  if (rawPin.length !== 4) {
    const sep = redirectTo.includes('?') ? '&' : '?';
    return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent('Please enter a valid 4-digit numeric PIN.')}`, 303);
  }

  if (body['confirm_pin'] !== undefined && rawPin !== confirmPin) {
    const sep = redirectTo.includes('?') ? '&' : '?';
    return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent('PINs do not match. Please re-enter and confirm your 4-digit PIN.')}`, 303);
  }

  const secret = getSigningSecret(c.env);
  const pinHash = await hashPin(rawPin);
  const signedPinHash = await signValue(pinHash, secret);

  // Store hashed PIN strictly in HttpOnly cookie; remove any legacy plaintext cookie
  setCookie(c, 'finatrack_quick_pin', '', buildCookieOptions(c, { maxAge: 0 }));
  setCookie(c, 'finatrack_quick_pin_hash', signedPinHash, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  setCookie(c, 'finatrack_has_pin', '1', buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30, httpOnly: false }));

  // Backup PBKDF2 hash in RLS-protected user_preferences so isolate rotations never break logged-in unlocks
  if (userId) {
    await saveUserPreferences(supabase, userId, {
      strict_saver_json: { quick_pin_hash: pinHash },
    });
  }

  const currentRefreshToken = getCookie(c, 'sb-refresh-token') || '';
  if (currentRefreshToken) {
    setCookie(c, 'finatrack_pin_refresh_token', currentRefreshToken, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  }

  // In mock mode, preserve a signed reference to the mock session token for PIN unlock
  const isMock = Boolean((supabase as any)?.__isMock);
  if (isMock && token && token.startsWith('mock-token-')) {
    const signedMock = await signValue(token, secret);
    setCookie(c, 'finatrack_pin_token', signedMock, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  }

  const sep = redirectTo.includes('?') ? '&' : '?';
  return c.redirect(
    `${redirectTo}${sep}toast=${encodeURIComponent('🔒 4-Digit Quick PIN saved securely!')}`,
    303
  );
});

authRoutes.post('/auth/pin/clear', async (c) => {
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');

  try {
    const { isLoggedIn, supabase, userId } = await getRequestContext(c);
    if (isLoggedIn && userId) {
      await saveUserPreferences(supabase, userId, {
        strict_saver_json: { quick_pin_hash: null },
      });
    }
  } catch {}

  clearCookiesList(c, [
    'finatrack_quick_pin',
    'finatrack_quick_pin_hash',
    'finatrack_has_pin',
    'finatrack_pin_user',
    'finatrack_pin_email',
  ]);

  // Only drop refresh/mock unlock token if biometric isn't active
  if (!getCookie(c, 'finatrack_biometric_cred')) {
    clearCookiesList(c, ['finatrack_pin_token', 'finatrack_pin_refresh_token']);
  }

  const sep = redirectTo.includes('?') ? '&' : '?';
  return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent('🔓 4-Digit Quick PIN removed.')}`, 303);
});

authRoutes.post('/auth/pin/verify', async (c) => {
  const rl = checkRateLimit(`pin:${getClientIp(c)}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    return rateLimitResponse(c, rl.retryAfterSec, 'Too many PIN attempts. Please wait or log in with Email and Password.');
  }

  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const enteredPin = String(body['pin'] || '').replace(/[^0-9]/g, '').slice(0, 4);
  const signedPinHash = getCookie(c, 'finatrack_quick_pin_hash') || '';
  const redirectTo = resolveQuickUnlockRedirect(c, body['redirect_to'] || c.req.query('redirect_to'));
  const wantsJson = c.req.header('accept')?.includes('application/json');

  const wrongPinMsg = 'Incorrect 4-digit PIN. Please try again.';
  const wrongPinUrl = `/login?toast=${encodeURIComponent(wrongPinMsg)}`;
  const expiredMsg = 'PIN verified, but your login session expired. Sign in once with Email & Password to refresh it.';
  const expiredUrl = `/login?pin_fallback=1&toast=${encodeURIComponent(expiredMsg)}`;

  if (enteredPin.length !== 4) {
    if (wantsJson) return c.json({ success: false, code: 'WRONG_PIN', error: wrongPinMsg }, 401);
    return c.redirect(wrongPinUrl, 303);
  }

  const secret = getSigningSecret(c.env);
  let storedHash = signedPinHash ? await verifySignedValue(signedPinHash, secret) : null;

  // Fallback: if cookie signature drifted or cookie missing while session is live, check RLS-protected cloud prefs
  if (!storedHash) {
    try {
      const liveCtx = await getRequestContext(c);
      if (liveCtx.isLoggedIn && liveCtx.userId) {
        const prefs = await loadUserPreferences(liveCtx.supabase, liveCtx.userId);
        const cloudHash = prefs?.strict_saver_json?.quick_pin_hash;
        if (typeof cloudHash === 'string' && cloudHash.startsWith('pbkdf2_sha256$')) {
          storedHash = cloudHash;
          // Re-sign cookie cleanly with current secret
          const resigned = await signValue(cloudHash, secret);
          setCookie(c, 'finatrack_quick_pin_hash', resigned, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
          setCookie(c, 'finatrack_has_pin', '1', buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30, httpOnly: false }));
        }
      }
    } catch {}
  }

  if (!storedHash) {
    if (wantsJson) return c.json({ success: false, code: 'SESSION_EXPIRED', error: expiredMsg, redirect_to: expiredUrl }, 401);
    return c.redirect(expiredUrl, 303);
  }

  if (!(await verifyPin(enteredPin, storedHash))) {
    if (wantsJson) return c.json({ success: false, code: 'WRONG_PIN', error: wrongPinMsg }, 401);
    return c.redirect(wrongPinUrl, 303);
  }

  const result = await restoreQuickUnlockSession(c, secret);
  if (!result.restored) {
    if (wantsJson) return c.json({ success: false, code: 'SESSION_EXPIRED', error: expiredMsg, redirect_to: expiredUrl }, 401);
    return c.redirect(expiredUrl, 303);
  }

  const targetUrl = `${redirectTo}${redirectTo.includes('?') ? '&' : '?'}toast=${encodeURIComponent(`⚡ Finatrack Unlocked with Quick PIN! Welcome back, ${result.username}!`)}`;
  if (wantsJson) {
    return c.json({ success: true, redirect_to: targetUrl });
  }
  return c.redirect(targetUrl, 303);
});

// ------------------------------------------------------------------------------
// FINGERPRINT / BIOMETRIC UNLOCK (WEBAUTHN PLATFORM AUTHENTICATOR)
// ------------------------------------------------------------------------------
authRoutes.post('/auth/biometric/register/options', async (c) => {
  const { isLoggedIn, userId, username, email } = await getRequestContext(c);
  if (!isLoggedIn || !userId) {
    return c.json({ success: false, error: 'Please log in with Email & Password before enabling Fingerprint Unlock.' }, 401);
  }

  const secret = getSigningSecret(c.env);
  const { challenge, signedCookie } = await createSignedChallenge(secret, userId);
  setCookie(c, 'finatrack_webauthn_challenge', signedCookie, buildCookieOptions(c, { maxAge: 300 }));

  const rpId = resolveWebAuthnRpId(c);
  const userHandle = toBase64Url(new TextEncoder().encode(userId).slice(0, 64));

  return c.json({
    success: true,
    challenge,
    rp: { name: 'Finatrack', id: rpId },
    user: {
      id: userHandle,
      name: email || username || 'member@finatrack.app',
      displayName: username || 'Finatrack Member',
    },
    pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      userVerification: 'required',
      residentKey: 'preferred',
    },
    timeout: 60000,
    attestation: 'none',
  });
});

authRoutes.post('/auth/biometric/register/verify', async (c) => {
  const { isLoggedIn, supabase, token, userId, username } = await getRequestContext(c);
  if (!isLoggedIn || !userId) {
    return c.json({ success: false, error: 'Authentication required to save fingerprint credential.' }, 401);
  }

  const challengeCookie = getCookie(c, 'finatrack_webauthn_challenge') || '';
  setCookie(c, 'finatrack_webauthn_challenge', '', buildCookieOptions(c, { maxAge: 0 }));

  const secret = getSigningSecret(c.env);
  const verifiedChal = await verifySignedChallenge(challengeCookie, secret);
  if (!verifiedChal || (verifiedChal.userId && verifiedChal.userId !== userId)) {
    return c.json({ success: false, error: 'Registration challenge expired or invalid. Please try again.' }, 401);
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const verified = await verifyWebAuthnRegistration({
    credentialId: String(body.credentialId || ''),
    clientDataJSON: String(body.clientDataJSON || ''),
    authenticatorData: String(body.authenticatorData || ''),
    publicKeySpki: body.publicKeySpki ? String(body.publicKeySpki) : undefined,
    expectedChallenge: verifiedChal.challenge,
    expectedRpId: resolveWebAuthnRpId(c),
    expectedOrigins: resolveExpectedOrigins(c),
  });

  if (!verified.ok || !verified.credentialId || !verified.publicKeyB64) {
    return c.json({ success: false, error: verified.error || 'Could not verify fingerprint credential.' }, 401);
  }

  const storedCred: StoredBiometricCredential = {
    credentialId: verified.credentialId,
    publicKeyFormat: verified.publicKeyFormat || 'spki',
    publicKeyB64: verified.publicKeyB64,
    signCount: Number(verified.signCount || 0),
    userId,
    username: username || 'Member',
    createdAt: new Date().toISOString(),
  };

  const signedCred = await signValue(JSON.stringify(storedCred), secret);
  setCookie(c, 'finatrack_biometric_cred', signedCred, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  setCookie(c, 'finatrack_has_biometric', '1', buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30, httpOnly: false }));

  // Preserve refresh/mock unlock token so biometric works even after access token expiry
  const currentRefresh = getCookie(c, 'sb-refresh-token') || '';
  if (currentRefresh) {
    setCookie(c, 'finatrack_pin_refresh_token', currentRefresh, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  }
  const isMock = Boolean((supabase as any)?.__isMock);
  if (isMock && token && token.startsWith('mock-token-')) {
    const signedMock = await signValue(token, secret);
    setCookie(c, 'finatrack_pin_token', signedMock, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
  }

  await saveUserPreferences(supabase, userId, {
    strict_saver_json: { biometric_cred: storedCred },
  });

  return c.json({
    success: true,
    message: '👆 Fingerprint Unlock enabled securely!',
  });
});

authRoutes.post('/auth/biometric/login/options', async (c) => {
  const rl = checkRateLimit(`bio_opt:${getClientIp(c)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return rateLimitResponse(c, rl.retryAfterSec, 'Too many fingerprint unlock attempts. Please wait or use Email + Password.');
  }

  const secret = getSigningSecret(c.env);
  const signedCred = getCookie(c, 'finatrack_biometric_cred') || '';
  const rawCred = signedCred ? await verifySignedValue(signedCred, secret) : null;
  if (!rawCred) {
    return c.json({ success: false, error: 'Fingerprint Unlock is not set up on this device yet.' }, 404);
  }

  let storedCred: StoredBiometricCredential;
  try {
    storedCred = JSON.parse(rawCred);
    if (!storedCred?.credentialId) throw new Error('Invalid credential');
  } catch {
    return c.json({ success: false, error: 'Stored fingerprint credential invalid.' }, 404);
  }

  const { challenge, signedCookie } = await createSignedChallenge(secret, storedCred.userId);
  setCookie(c, 'finatrack_webauthn_challenge', signedCookie, buildCookieOptions(c, { maxAge: 300 }));

  return c.json({
    success: true,
    challenge,
    rpId: resolveWebAuthnRpId(c),
    allowCredentials: [{ id: storedCred.credentialId, type: 'public-key' }],
    userVerification: 'required',
    timeout: 60000,
  });
});

authRoutes.post('/auth/biometric/login/verify', async (c) => {
  const rl = checkRateLimit(`bio_ver:${getClientIp(c)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return rateLimitResponse(c, rl.retryAfterSec, 'Too many fingerprint unlock attempts. Please wait or use Email + Password.');
  }

  // Always consume challenge immediately (single-use anti-replay)
  const challengeCookie = getCookie(c, 'finatrack_webauthn_challenge') || '';
  setCookie(c, 'finatrack_webauthn_challenge', '', buildCookieOptions(c, { maxAge: 0 }));

  const secret = getSigningSecret(c.env);
  const verifiedChal = await verifySignedChallenge(challengeCookie, secret);
  if (!verifiedChal) {
    return c.json({ success: false, code: 'CHALLENGE_EXPIRED', error: 'Fingerprint challenge expired. Please try again.' }, 401);
  }

  const signedCred = getCookie(c, 'finatrack_biometric_cred') || '';
  const rawCred = signedCred ? await verifySignedValue(signedCred, secret) : null;
  if (!rawCred) {
    return c.json({ success: false, code: 'NO_CRED', error: 'No registered fingerprint credential found.' }, 401);
  }

  let storedCred: StoredBiometricCredential;
  try {
    storedCred = JSON.parse(rawCred);
  } catch {
    return c.json({ success: false, code: 'NO_CRED', error: 'Stored fingerprint credential invalid.' }, 401);
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  if (body.credentialId && String(body.credentialId) !== storedCred.credentialId) {
    return c.json({ success: false, code: 'CRED_MISMATCH', error: 'Fingerprint credential mismatch.' }, 401);
  }

  const verified = await verifyWebAuthnAssertion({
    storedCred,
    clientDataJSON: String(body.clientDataJSON || ''),
    authenticatorData: String(body.authenticatorData || ''),
    signature: String(body.signature || ''),
    expectedChallenge: verifiedChal.challenge,
    expectedRpId: resolveWebAuthnRpId(c),
    expectedOrigins: resolveExpectedOrigins(c),
  });

  if (!verified.ok) {
    return c.json({ success: false, code: 'INVALID_ASSERTION', error: verified.error || 'Fingerprint verification failed.' }, 401);
  }

  // Update signature counter inside cookie
  storedCred.signCount = Number(verified.newSignCount ?? storedCred.signCount ?? 0);
  const resignedCred = await signValue(JSON.stringify(storedCred), secret);
  setCookie(c, 'finatrack_biometric_cred', resignedCred, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));

  const result = await restoreQuickUnlockSession(c, secret);
  if (!result.restored) {
    const expiredMsg = 'Fingerprint verified, but your login session expired. Sign in once with Email & Password to refresh it.';
    return c.json(
      { success: false, code: 'SESSION_EXPIRED', error: expiredMsg, redirect_to: `/login?pin_fallback=1&toast=${encodeURIComponent(expiredMsg)}` },
      401
    );
  }

  const redirectTo = resolveQuickUnlockRedirect(c, body.redirect_to || c.req.query('redirect_to'));
  const targetUrl = `${redirectTo}${redirectTo.includes('?') ? '&' : '?'}toast=${encodeURIComponent(`👆 Finatrack Unlocked with Fingerprint! Welcome back, ${result.username}!`)}`;
  return c.json({ success: true, redirect_to: targetUrl });
});

authRoutes.post('/auth/biometric/clear', async (c) => {
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');

  try {
    const { isLoggedIn, supabase, userId } = await getRequestContext(c);
    if (isLoggedIn && userId) {
      await saveUserPreferences(supabase, userId, {
        strict_saver_json: { biometric_cred: null },
      });
    }
  } catch {}

  clearCookiesList(c, ['finatrack_biometric_cred', 'finatrack_has_biometric', 'finatrack_webauthn_challenge']);
  if (!getCookie(c, 'finatrack_quick_pin_hash')) {
    clearCookiesList(c, ['finatrack_pin_token', 'finatrack_pin_refresh_token']);
  }

  const sep = redirectTo.includes('?') ? '&' : '?';
  return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent('🔓 Fingerprint Unlock removed.')}`, 303);
});
