// ==============================================================================
// FINATRACK — ZERO-TOUCH M-PESA & BANK SMS WEBHOOK API
// Pairs with Android MpesaSmsReceiver over HTTPS using X-Finatrack-Webhook-Token
// ==============================================================================

import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getRequestContext, getSupabaseClient, scopeQueryByOwner } from '../db/supabase';
import { parseMultipleMpesaMessages } from '../utils/mpesa';
import { parseMultipleBankMessages } from '../utils/bankSms';
import { loadUserPreferences, saveUserPreferences } from '../utils/userPrefs';
import {
  buildCookieOptions,
  checkRateLimit,
  getClientIp,
  getSigningSecret,
  parseSafeDate,
  sanitizeText,
  signValue,
  timingSafeEqual,
  verifySignedValue,
} from '../utils/security';

export const webhookRoutes = new Hono<{ Bindings: AppEnv }>();

export async function generateWebhookToken(
  userId: string,
  nonce: number,
  secret: string
): Promise<string> {
  return signValue(`mpesa_wh:${userId}:${Math.max(1, Math.floor(nonce))}`, secret);
}

export async function verifyWebhookToken(
  token: string,
  env?: any
): Promise<{ valid: boolean; userId: string | null; nonce?: number; isGlobal?: boolean }> {
  const clean = String(token || '').trim();
  if (!clean) return { valid: false, userId: null };

  const procEnv = typeof process !== 'undefined' && process.env ? process.env : ({} as Record<string, string | undefined>);
  const globalSecret = String(env?.MPESA_WEBHOOK_TOKEN || procEnv.MPESA_WEBHOOK_TOKEN || '').trim();
  if (globalSecret.length >= 16 && timingSafeEqual(clean, globalSecret)) {
    return { valid: true, userId: null, isGlobal: true };
  }

  const payload = await verifySignedValue(clean, getSigningSecret(env));
  if (!payload || !payload.startsWith('mpesa_wh:')) {
    return { valid: false, userId: null };
  }
  const rest = payload.slice('mpesa_wh:'.length);
  const lastColon = rest.lastIndexOf(':');
  if (lastColon <= 0) return { valid: false, userId: null };
  const userId = rest.slice(0, lastColon).trim();
  const nonce = parseInt(rest.slice(lastColon + 1), 10);
  if (!userId || !Number.isFinite(nonce) || nonce < 1) {
    return { valid: false, userId: null };
  }
  return { valid: true, userId, nonce };
}

// Pair / Rotate Android SMS Receiver Token (Authenticated Browser Session + CSRF)
webhookRoutes.post('/api/mpesa/webhook/pair', async (c) => {
  const { supabase, userId, isLoggedIn } = await getRequestContext(c);
  if (!isLoggedIn || !userId) {
    return c.redirect('/login?toast=' + encodeURIComponent('Please sign in to pair your Android SMS webhook.'), 303);
  }

  const existingPrefs = await loadUserPreferences(supabase, userId);
  const cookieNonce = parseInt(String(getCookie(c, 'finatrack_wh_nonce') || '0'), 10) || 0;
  const nextNonce = Math.max(existingPrefs?.webhook_nonce || 0, cookieNonce) + 1;

  await saveUserPreferences(supabase, userId, { webhook_nonce: nextNonce });
  const token = await generateWebhookToken(userId, nextNonce, getSigningSecret(c.env));

  setCookie(c, 'finatrack_wh_nonce', String(nextNonce), buildCookieOptions(c, { httpOnly: true, maxAge: 60 * 60 * 24 * 365 }));
  setCookie(c, 'finatrack_wh_latest_token', token, buildCookieOptions(c, { httpOnly: true, maxAge: 300 }));

  return c.redirect(
    '/?toast=' + encodeURIComponent('📲 Phone SMS webhook token generated! Copy it into your Android app settings.') + '#mpesa-card',
    303
  );
});

// Zero-Touch Incoming SMS Webhook (Android MpesaSmsReceiver -> HTTPS JSON POST)
webhookRoutes.post('/api/mpesa/webhook', async (c) => {
  const rl = checkRateLimit(`mpesa_wh:${getClientIp(c)}`, 30, 60 * 1000);
  if (!rl.allowed) {
    c.header('Retry-After', String(rl.retryAfterSec));
    return c.json({ ok: false, error: 'Too many webhook requests' }, 429);
  }

  const token = c.req.header('x-finatrack-webhook-token') || '';
  const auth = await verifyWebhookToken(token, c.env);
  if (!auth.valid) {
    return c.json({ ok: false, error: 'Unauthorized webhook token' }, 401);
  }

  const supabase = getSupabaseClient(c.env);
  if (!auth.isGlobal && auth.userId && auth.nonce !== undefined) {
    const prefs = await loadUserPreferences(supabase, auth.userId);
    if (prefs && prefs.webhook_nonce > auth.nonce) {
      return c.json({ ok: false, error: 'Webhook token has been rotated' }, 401);
    }
  }

  let body: any = null;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON payload' }, 400);
  }

  const rawSms = sanitizeText(body?.sms || '', 2000, true);
  if (!rawSms) {
    return c.json({ ok: false, error: 'Missing sms text' }, 400);
  }

  const isExplicitBank = /Dear Customer|credited with|debited with|MCo-op/i.test(rawSms) && !/New M-PESA/i.test(rawSms);
  const parsedList = isExplicitBank
    ? parseMultipleBankMessages(rawSms)
    : parseMultipleMpesaMessages(rawSms);

  if (parsedList.length === 0) {
    return c.json({ ok: true, imported: 0, skipped: 0, transactions: [], message: 'No transaction matched' });
  }

  const targetUserId = auth.userId;
  const { data: existingTxs } = await scopeQueryByOwner(
    supabase.from('transactions').select('description'),
    targetUserId
  ).limit(200);

  const existingCodes = new Set<string>();
  for (const row of existingTxs || []) {
    const desc = String(row?.description || '');
    const match = desc.match(/#([A-Z0-9]{6,20})/);
    if (match) existingCodes.add(match[1].toUpperCase());
  }

  // Resolve target mobile/bank account owned by this user
  const { data: accounts } = await scopeQueryByOwner(
    supabase.from('accounts').select('*'),
    targetUserId
  ).order('created_at', { ascending: true });
  const targetAccount =
    (accounts || []).find((a: any) => String(a.account_type || '').toUpperCase() === 'MOBILE' || /m-?pesa/i.test(String(a.name || ''))) ||
    (accounts || [])[0] ||
    null;

  let imported = 0;
  let skipped = 0;
  const saved: any[] = [];
  let balanceDelta = 0;

  for (const item of parsedList) {
    const code = String(item.code || '').toUpperCase().trim();
    if (code && existingCodes.has(code)) {
      skipped += 1;
      continue;
    }

    const amount = Number(item.amount_kes || 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      skipped += 1;
      continue;
    }

    const txType: 'INCOME' | 'EXPENSE' = item.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    const description = sanitizeText(`${code ? `#${code} ` : ''}${item.party || 'SMS Transaction'} (Auto-SMS)`, 240);
    const txPayload: Record<string, any> = {
      account_id: targetAccount?.id || null,
      transaction_type: txType,
      category: sanitizeText(item.suggested_category || (txType === 'INCOME' ? 'Rider & Boda Deliveries' : 'Living Expenses'), 100),
      amount,
      date: parseSafeDate(item.date),
      description,
    };
    if (targetUserId) txPayload.user_id = targetUserId;

    const { data: inserted } = await supabase.from('transactions').insert(txPayload).select().single();
    if (code) existingCodes.add(code);
    imported += 1;
    balanceDelta += txType === 'INCOME' ? amount : -amount;
    saved.push({
      id: inserted?.id || null,
      code,
      type: txType,
      amount,
      category: txPayload.category,
      party: item.party,
      date: txPayload.date,
    });
  }

  if (targetAccount && balanceDelta !== 0) {
    const nextBalance = Math.max(0, Math.round((Number(targetAccount.balance || 0) + balanceDelta) * 100) / 100);
    await scopeQueryByOwner(
      supabase.from('accounts').update({ balance: nextBalance }).eq('id', targetAccount.id),
      targetUserId
    );
  }

  return c.json({ ok: true, imported, skipped, transactions: saved });
});
