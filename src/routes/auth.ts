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

// ------------------------------------------------------------------------------
// 4-DIGIT QUICK PIN (PBKDF2-HASHED + HMAC-SIGNED, AUTHENTICATED USERS ONLY)
// ------------------------------------------------------------------------------
authRoutes.post('/auth/pin/set', async (c) => {
  const { isLoggedIn, supabase, token } = await getRequestContext(c);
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

  clearCookiesList(c, [
    'finatrack_quick_pin',
    'finatrack_quick_pin_hash',
    'finatrack_has_pin',
    'finatrack_pin_token',
    'finatrack_pin_refresh_token',
    'finatrack_pin_user',
    'finatrack_pin_email',
  ]);

  const sep = redirectTo.includes('?') ? '&' : '?';
  return c.redirect(`${redirectTo}${sep}toast=${encodeURIComponent('🔓 4-Digit Quick PIN removed.')}`, 303);
});

authRoutes.post('/auth/pin/verify', async (c) => {
  const rl = checkRateLimit(`pin:${getClientIp(c)}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    clearCookiesList(c, ['finatrack_quick_pin', 'finatrack_quick_pin_hash', 'finatrack_has_pin', 'finatrack_pin_token', 'finatrack_pin_refresh_token']);
    return rateLimitResponse(c, rl.retryAfterSec, 'Too many PIN attempts. Please log in with Email and Password.');
  }

  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const enteredPin = String(body['pin'] || '').replace(/[^0-9]/g, '').slice(0, 4);
  const signedPinHash = getCookie(c, 'finatrack_quick_pin_hash') || '';

  let redirectTo = sanitizeRedirectPath(body['redirect_to'] || c.req.query('redirect_to'), '/');
  if (redirectTo === '/login' || redirectTo === '/') {
    const rawProfile = getCookie(c, 'finatrack_profile');
    if (rawProfile === 'SALARIED') redirectTo = '/salaried';
    else if (rawProfile === 'TRADER') redirectTo = '/trader';
    else if (rawProfile === 'RIDER') redirectTo = '/rider';
    else redirectTo = '/';
  }

  const wantsJson = c.req.header('accept')?.includes('application/json');
  const failUrl = `/login?pin_fallback=1&toast=${encodeURIComponent('Incorrect or expired PIN. Please sign in with Email + Password.')}`;

  if (enteredPin.length !== 4 || !signedPinHash) {
    if (wantsJson) return c.json({ success: false, redirect_to: failUrl }, 401);
    return c.redirect(failUrl, 303);
  }

  const secret = getSigningSecret(c.env);
  const storedHash = await verifySignedValue(signedPinHash, secret);
  if (!storedHash || !(await verifyPin(enteredPin, storedHash))) {
    if (wantsJson) return c.json({ success: false, redirect_to: failUrl }, 401);
    return c.redirect(failUrl, 303);
  }

  // PIN verified — now restore session ONLY via real Supabase refresh token or verified signed mock session
  const supabase = getSupabaseClient(c.env);
  const isMock = Boolean((supabase as any)?.__isMock);
  let restoredUser = 'Member';
  let sessionRestored = false;

  if (!isMock) {
    const pinRefreshToken = getCookie(c, 'finatrack_pin_refresh_token') || getCookie(c, 'sb-refresh-token') || '';
    if (pinRefreshToken) {
      try {
        const { data: refData, error: refError } = await supabase.auth.refreshSession({ refresh_token: pinRefreshToken });
        if (!refError && refData?.session && refData?.user) {
          restoredUser = sanitizeText(refData.user.user_metadata?.full_name || refData.user.email?.split('@')[0] || 'Member', 100) || 'Member';
          const restoredEmail = refData.user.email || '';
          const maxAgeAccess = Math.min(refData.session.expires_in || 3600, 86400);

          setCookie(c, 'sb-access-token', refData.session.access_token, buildCookieOptions(c, { maxAge: maxAgeAccess }));
          if (refData.session.refresh_token) {
            setCookie(c, 'sb-refresh-token', refData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
            setCookie(c, 'finatrack_pin_refresh_token', refData.session.refresh_token, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
          }
          setCookie(c, 'finatrack_user', restoredUser, buildCookieOptions(c, { maxAge: maxAgeAccess }));
          setCookie(c, 'finatrack_email', restoredEmail, buildCookieOptions(c, { maxAge: maxAgeAccess }));
          sessionRestored = true;
        }
      } catch {}
    }
  } else {
    const signedMock = getCookie(c, 'finatrack_pin_token') || '';
    const mockToken = signedMock ? await verifySignedValue(signedMock, secret) : null;
    if (mockToken && mockToken.startsWith('mock-token-')) {
      const { data: mockData } = await supabase.auth.getUser(mockToken);
      if (mockData?.user) {
        restoredUser = sanitizeText(mockData.user.user_metadata?.full_name || mockData.user.email?.split('@')[0] || 'Member', 100) || 'Member';
        const restoredEmail = mockData.user.email || '';
        const newSig = await signValue(mockToken, secret);
        setCookie(c, 'sb-access-token', mockToken, buildCookieOptions(c, { maxAge: 3600 }));
        setCookie(c, 'finatrack_session_sig', newSig, buildCookieOptions(c, { maxAge: 3600 }));
        setCookie(c, 'finatrack_user', restoredUser, buildCookieOptions(c, { maxAge: 3600 }));
        setCookie(c, 'finatrack_email', restoredEmail, buildCookieOptions(c, { maxAge: 3600 }));
        sessionRestored = true;
      }
    }
  }

  if (!sessionRestored) {
    if (wantsJson) return c.json({ success: false, redirect_to: failUrl }, 401);
    return c.redirect(failUrl, 303);
  }

  const targetUrl = `${redirectTo}${redirectTo.includes('?') ? '&' : '?'}toast=${encodeURIComponent(`⚡ Finatrack Unlocked with Quick PIN! Welcome back, ${restoredUser}!`)}`;
  if (wantsJson) {
    return c.json({ success: true, redirect_to: targetUrl });
  }
  return c.redirect(targetUrl, 303);
});
