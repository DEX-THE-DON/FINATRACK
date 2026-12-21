// ==============================================================================
// FINATRACK — CORE SECURITY UTILITIES (Web Crypto / Node 22 & Cloudflare Edge)
// ==============================================================================

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

/**
 * Escapes untrusted text for safe interpolation inside HTML text nodes and attributes.
 */
export function escapeHtml(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] || ch);
}

/**
 * Safely serializes a value for embedding inside an inline <script> tag,
 * preventing </script> breakout and Unicode line-separator injection.
 */
export function safeJsonForScript(val: unknown): string {
  const json = JSON.stringify(val === undefined ? null : val);
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Neutralizes CSV/Spreadsheet formula injection (DDE / Excel / LibreOffice / Sheets)
 * and safely quotes the cell value.
 */
export function sanitizeCsvCell(val: unknown): string {
  let str = val === null || val === undefined ? '' : String(val);
  // Collapse newlines/CR inside cells so records cannot break CSV row structure
  str = str.replace(/\r\n|\r|\n/g, ' ');
  const trimmed = str.trimStart();
  if (/^[=+\-@\t\r]/.test(str) || /^[=+\-@\t\r]/.test(trimmed)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

const ALLOWED_REDIRECT_EXACT = new Set([
  '/',
  '/rider',
  '/trader',
  '/salaried',
  '/login',
  '/signup',
  '/auth',
  '/finance/statement',
]);

const ALLOWED_REDIRECT_PREFIXES = [
  '/rider',
  '/trader',
  '/salaried',
  '/finance/',
  '/login',
  '/signup',
  '/auth',
];

/**
 * Validates that a redirect target is a safe relative internal path, blocking
 * protocol-relative URLs (//evil.com), external URLs, backslash bypasses, and CRLF.
 */
export function sanitizeRedirectPath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return fallback;
  // Reject control characters / CRLF / backslashes
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) return fallback;
  // Must start with single slash and not //
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback;

  // Parse relative to dummy origin to verify path normalization
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'http://finatrack.local');
  } catch {
    return fallback;
  }

  if (parsed.origin !== 'http://finatrack.local') return fallback;
  const pathname = parsed.pathname;
  const isAllowed =
    ALLOWED_REDIRECT_EXACT.has(pathname) ||
    ALLOWED_REDIRECT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  if (!isAllowed) return fallback;

  return `${pathname}${parsed.search}${parsed.hash}`;
}

/**
 * Trims, removes ASCII control characters, and bounds text length.
 */
export function sanitizeText(val: unknown, maxLen = 200, allowNewlines = false): string {
  if (val === null || val === undefined) return '';
  let str = String(val);
  str = allowNewlines
    ? str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    : str.replace(/[\x00-\x1f\x7f]/g, ' ');
  return str.trim().slice(0, maxLen);
}

/**
 * Parses a bounded finite number (rejects NaN, Infinity, negative out-of-range values).
 */
export function parseSafeAmount(
  val: unknown,
  opts: { min?: number; max?: number; fallback?: number } = {}
): number {
  const min = opts.min ?? 0;
  const max = opts.max ?? 1_000_000_000;
  const fallback = opts.fallback ?? 0;
  const raw = typeof val === 'number' ? val : parseFloat(String(val ?? '').trim());
  if (!Number.isFinite(raw)) return fallback;
  if (raw < min) return min;
  if (raw > max) return max;
  return raw;
}

/**
 * Parses a bounded safe integer.
 */
export function parseSafeInt(
  val: unknown,
  opts: { min?: number; max?: number; fallback?: number } = {}
): number {
  const min = opts.min ?? 0;
  const max = opts.max ?? 1_000_000_000;
  const fallback = opts.fallback ?? 0;
  const parsed = parseInt(String(val ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

/**
 * Validates and normalizes YYYY-MM-DD dates.
 */
export function parseSafeDate(val: unknown, fallback?: string): string {
  const def = fallback || new Date().toISOString().slice(0, 10);
  if (val === null || val === undefined) return def;
  const str = String(val).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return def;
  const d = new Date(`${str}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== str) return def;
  return str;
}

/**
 * Validates email format and length.
 */
export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

/**
 * Enforces password complexity: 8-128 chars, at least one letter and one digit.
 */
export function validatePasswordStrength(password: string): { valid: boolean; reason?: string } {
  if (!password || password.length < 8) {
    return { valid: false, reason: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, reason: 'Password is too long (maximum 128 characters).' };
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return { valid: false, reason: 'Password must contain at least one letter and one number.' };
  }
  return { valid: true };
}

/**
 * Constant-time string comparison to mitigate timing side-channels.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    const byteA = i < bufA.length ? bufA[i] : 0;
    const byteB = i < bufB.length ? bufB[i] : 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Generates a cryptographically secure random hex token.
 */
export function generateRandomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

let ephemeralProcessSecret: string | null = null;

/**
 * Resolves the HMAC signing secret from environment bindings or generates an
 * ephemeral per-process CSPRNG key (never a static hardcoded string).
 */
export function getSigningSecret(env?: any): string {
  const procEnv = typeof process !== 'undefined' && process.env ? process.env : ({} as Record<string, string | undefined>);
  const candidates = [
    env?.SESSION_SECRET,
    procEnv.SESSION_SECRET,
    env?.APP_SECRET,
    procEnv.APP_SECRET,
    env?.PAYSTACK_SECRET_KEY,
    procEnv.PAYSTACK_SECRET_KEY,
    env?.SUPABASE_SERVICE_ROLE_KEY,
    procEnv.SUPABASE_SERVICE_ROLE_KEY,
  ];
  for (const val of candidates) {
    if (val && String(val).trim().length >= 16) {
      return String(val).trim();
    }
  }
  if (!ephemeralProcessSecret) {
    ephemeralProcessSecret = generateRandomToken(32);
  }
  return ephemeralProcessSecret;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/**
 * Signs a payload with HMAC-SHA256 -> "<base64urlPayload>.<hexSig>".
 */
export async function signValue(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const payloadBytes = enc.encode(payload);
  const b64 = btoa(String.fromCharCode(...payloadBytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(b64));
  return `${b64}.${toHex(new Uint8Array(sigBuf))}`;
}

/**
 * Verifies an HMAC-SHA256 signed string and returns the original payload or null.
 */
export async function verifySignedValue(signed: string, secret: string): Promise<string | null> {
  if (!signed || typeof signed !== 'string') return null;
  const dotIdx = signed.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const b64 = signed.slice(0, dotIdx);
  const sigHex = signed.slice(dotIdx + 1);
  if (!b64 || !sigHex) return null;

  try {
    const enc = new TextEncoder();
    const key = await importHmacKey(secret);
    const expectedBuf = await crypto.subtle.sign('HMAC', key, enc.encode(b64));
    const expectedHex = toHex(new Uint8Array(expectedBuf));
    if (!timingSafeEqual(sigHex.toLowerCase(), expectedHex.toLowerCase())) {
      return null;
    }
    const stdB64 = b64.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (stdB64.length % 4)) % 4;
    const binStr = atob(stdB64 + '='.repeat(padLen));
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

const PIN_PBKDF2_ITERATIONS = 100_000;

/**
 * Hashes a 4-digit PIN using PBKDF2-HMAC-SHA256 with a random 16-byte salt.
 */
export async function hashPin(pin: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PIN_PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  return `pbkdf2_sha256$${PIN_PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(new Uint8Array(derived))}`;
}

/**
 * Verifies a 4-digit PIN against a PBKDF2-SHA256 hash using constant-time comparison.
 */
export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  if (!pin || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = parseInt(parts[1], 10);
  const salt = fromHex(parts[2]);
  const expectedHex = parts[3];
  if (!Number.isFinite(iterations) || iterations < 10_000 || !salt || !expectedHex) return false;

  try {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
    const derived = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt.buffer as ArrayBuffer,
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      256
    );
    const actualHex = toHex(new Uint8Array(derived));
    return timingSafeEqual(actualHex.toLowerCase(), expectedHex.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Determines whether the current request arrived over HTTPS (directly or via proxy).
 */
export function isSecureRequest(c: any): boolean {
  try {
    const url = String(c?.req?.url || '');
    if (url.startsWith('https://')) return true;
    const xfp = String(c?.req?.header?.('x-forwarded-proto') || '').toLowerCase().trim();
    if (xfp === 'https') return true;
  } catch {}
  return false;
}

/**
 * Builds hardened cookie options with SameSite=Lax, HttpOnly=true by default,
 * and Secure=true whenever the request is HTTPS.
 */
export function buildCookieOptions(
  c: any,
  opts: { maxAge?: number; httpOnly?: boolean; sameSite?: 'Lax' | 'Strict' | 'None'; path?: string } = {}
): {
  path: string;
  httpOnly: boolean;
  sameSite: 'Lax' | 'Strict' | 'None';
  secure: boolean;
  maxAge?: number;
} {
  const res: {
    path: string;
    httpOnly: boolean;
    sameSite: 'Lax' | 'Strict' | 'None';
    secure: boolean;
    maxAge?: number;
  } = {
    path: opts.path ?? '/',
    httpOnly: opts.httpOnly !== undefined ? opts.httpOnly : true,
    sameSite: opts.sameSite ?? 'Lax',
    secure: isSecureRequest(c),
  };
  if (opts.maxAge !== undefined) {
    res.maxAge = opts.maxAge;
  }
  return res;
}

// ------------------------------------------------------------------------------
// SLIDING-WINDOW RATE LIMITER
// ------------------------------------------------------------------------------
interface RateLimitEntry {
  timestamps: number[];
  lastAccess: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();

function pruneRateLimitStore(now: number, maxAgeMs: number): void {
  if (rateLimitStore.size <= 2000) return;
  for (const [k, entry] of rateLimitStore.entries()) {
    if (now - entry.lastAccess > maxAgeMs) {
      rateLimitStore.delete(k);
    }
  }
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  pruneRateLimitStore(now, Math.max(windowMs, 15 * 60 * 1000));

  const existing = rateLimitStore.get(key);
  const cutoff = now - windowMs;
  const recent = existing ? existing.timestamps.filter((t) => t > cutoff) : [];

  if (recent.length >= limit) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateLimitStore.set(key, { timestamps: recent, lastAccess: now });
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  recent.push(now);
  rateLimitStore.set(key, { timestamps: recent, lastAccess: now });
  return {
    allowed: true,
    remaining: Math.max(0, limit - recent.length),
    retryAfterSec: 0,
  };
}

export const ALL_USER_DATA_COOKIES = [
  'finatrack_allocation_rules',
  'finatrack_deleted_goals',
  'finatrack_goal_horizons',
  'finatrack_goal_splits',
  'finatrack_guest_goals',
  'finatrack_mmf_settings',
  'finatrack_recurring_bills',
  'finatrack_batch_pot',
  'finatrack_holding_pot_cfg',
  'finatrack_rest_days',
  'finatrack_compliance_docs',
  'finatrack_maint_schedules',
  'finatrack_odometer_config',
  'finatrack_platform_remittance',
  'finatrack_rider_logs',
  'finatrack_roadside_incidents',
  'finatrack_strict_saver',
  'finatrack_salaried_config',
  'finatrack_salaried_loans',
  'finatrack_trader_config',
  'finatrack_trader_credits',
  'finatrack_trader_logs',
  'finatrack_last_smart_batch',
  'finatrack_sms_drift',
] as const;

export const ALL_AUTH_COOKIES = [
  'sb-access-token',
  'sb-refresh-token',
  'finatrack_user',
  'finatrack_email',
  'finatrack_pin_token',
  'finatrack_pin_refresh_token',
  'finatrack_pin_user',
  'finatrack_pin_email',
  'finatrack_quick_pin',
  'finatrack_quick_pin_hash',
  'finatrack_has_pin',
  'finatrack_biometric_cred',
  'finatrack_has_biometric',
  'finatrack_webauthn_challenge',
  'finatrack_session_sig',
] as const;

export function resetRateLimitStore(): void {
  rateLimitStore.clear();
}

export function getClientIp(c: any): string {
  try {
    const cfIp = c?.req?.header?.('cf-connecting-ip');
    if (cfIp) return String(cfIp).trim();
    const xff = c?.req?.header?.('x-forwarded-for');
    if (xff) return String(xff).split(',')[0].trim();
    const xri = c?.req?.header?.('x-real-ip');
    if (xri) return String(xri).trim();
  } catch {}
  return 'unknown';
}
