import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getRequestContext, scopeQueryByOwner } from './db/supabase';
import {
  buildCookieOptions,
  checkRateLimit,
  escapeHtml,
  generateRandomToken,
  getClientIp,
  isSecureRequest,
  sanitizeText,
  timingSafeEqual,
} from './utils/security';
import { financeRoutes, resolveEffectiveAllocationRules, getSavedAllocationRules, getRecurringBills, reconcileRecurringBillsAndTransactions, doesTransactionMatchRecurringBill, getSavedGoalHorizons, resolveGoalHorizon, getSavedMmfSettings, saveMmfSettingsCookie, ALL_USER_DATA_COOKIES, clearAllUserDataCookies, getLastSmartBatch, getSmsBalanceDrift } from './routes/finance';
import { riderRoutes, classifyShiftWindow, resolveEffectiveComplianceDeadlines, resolveEffectiveMaintenanceSchedules, resolveEffectiveRiderLogs, reconcileRiderShiftLogsWithTransactions, findShiftLinkedTransaction, getOdometerConfig, getStrictSaverConfig, getPlatformRemittanceConfig, getRoadsideIncidents, getWeeklyBatchPot, getWeeklyRestDays, resolveEffectiveBatchPot } from './routes/rider';
import { traderRoutes, getSavedTraderLogs, getSavedTraderCredits, getTraderConfig } from './routes/trader';
import { salariedRoutes, getSalariedConfig, resolveEffectiveSalariedLoans } from './routes/salaried';
import { exportRoutes } from './routes/export';
import { authRoutes } from './routes/auth';
import { webhookRoutes } from './routes/webhook';
import { loadUserPreferences } from './utils/userPrefs';
import { computeQuestStreakAndChest } from './utils/dailyQuest';
import { renderFinanceDashboard } from './views/financeView';
import { renderRiderDashboard } from './views/riderView';
import { renderTraderDashboard } from './views/traderView';
import { renderSalariedDashboard } from './views/salariedView';
import { renderAuthView } from './views/authView';
import { getActiveProfile, setActiveProfile, PROFILES, ProfileMode } from './utils/profile';
import { getPaystackConfig, isPaystackServerConfigured, isUserPaywalled } from './utils/paystack';
import { addDaysIso, computeDailyQuest, getMondayIso } from './utils/dailyQuest';
import { computeSystemIntelligence, inferSmartShiftDefaults, computeSmartHoldingPot, mapExpenseToTargetBucket, TargetExpenseBucket } from './utils/smartEngine';
import {
  toDecimal,
  calculateMonthlyYield,
  calculateDailyYield,
  calculateAnnualYield,
  calculateBankMmfYieldBreakdown,
  inferKenyanInstitutionRate,
  calculateBudgetPace,
  calculateTargetPace,
  analyzeFlexibleWorkWeek,
  calculateDebtDeadline,
  calculateShiftHours,
  formatTimeDisplay,
  calculateEmergencyRunway,
  calculateEvRoiSavings,
  calculateFinancialHealthScore,
  buildUnifiedTimeline,
  sortTransactionsLatestFirst,
  isTransferTransaction,
  getNairobiTodayIso,
  getNairobiCurrentDay,
  getWeekBoundsIso
} from './utils/math';
import { Decimal } from 'decimal.js';

export const app = new Hono<{ Bindings: AppEnv }>();

const USD_TO_KES = 129.0;
const CLEAN_SLATE_EPOCH = '20261109_fresh_v1';
const MAX_REQUEST_BODY_BYTES = 524_288; // 512 KB

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://js.paystack.co",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://*.supabase.co https://api.paystack.co https://cdn.jsdelivr.net https://tessdata.projectnaptha.com",
  "worker-src 'self' blob: https://cdn.jsdelivr.net",
  "frame-src 'self' https://checkout.paystack.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function getRequestHost(c: any): string {
  const xfh = c.req.header('x-forwarded-host');
  if (xfh) return String(xfh).split(',')[0].trim().toLowerCase();
  const host = c.req.header('host');
  if (host) return String(host).trim().toLowerCase();
  try {
    return new URL(c.req.url).host.toLowerCase();
  } catch {
    return '';
  }
}

async function extractSubmittedCsrfToken(c: any): Promise<string> {
  const hdrToken = c.req.header('x-csrf-token');
  if (hdrToken) return String(hdrToken).trim();

  const ct = String(c.req.header('content-type') || '').toLowerCase();
  try {
    if (ct.includes('application/x-www-form-urlencoded')) {
      const rawText = await c.req.raw.clone().text();
      const params = new URLSearchParams(rawText);
      return String(params.get('_csrf') || '').trim();
    }
    if (ct.includes('multipart/form-data')) {
      const fd = await c.req.raw.clone().formData();
      const val = fd.get('_csrf');
      return typeof val === 'string' ? val.trim() : '';
    }
    if (ct.includes('application/json')) {
      const parsed = await c.req.raw.clone().json();
      return parsed && typeof parsed._csrf === 'string' ? parsed._csrf.trim() : '';
    }
  } catch {}
  return '';
}

// 1. Global Security Headers, CSP, Body Size Limit, Rate Limiter, and CSRF Middleware
app.use('*', async (c, next) => {
  const method = c.req.method.toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

  // Enforce 512 KB body limit on mutations
  if (isMutation) {
    const contentLen = parseInt(String(c.req.header('content-length') || '0'), 10);
    if (Number.isFinite(contentLen) && contentLen > MAX_REQUEST_BODY_BYTES) {
      return c.text('Payload Too Large', 413);
    }
    if (!c.req.header('content-length')) {
      try {
        const buf = await c.req.raw.clone().arrayBuffer();
        if (buf.byteLength > MAX_REQUEST_BODY_BYTES) {
          return c.text('Payload Too Large', 413);
        }
      } catch {}
    }

    // General mutation rate limit (60 requests/min per IP)
    const mutRl = checkRateLimit(`mut:${getClientIp(c)}`, 60, 60 * 1000);
    if (!mutRl.allowed) {
      c.header('Retry-After', String(mutRl.retryAfterSec));
      return c.text('Too Many Requests', 429);
    }

    // Machine-to-machine SMS webhook uses strict X-Finatrack-Webhook-Token auth instead of browser cookies/CSRF
    const isTokenAuthenticatedWebhook =
      c.req.path === '/api/mpesa/webhook' && Boolean(c.req.header('x-finatrack-webhook-token'));

    if (!isTokenAuthenticatedWebhook) {
      // Cross-site request check via Sec-Fetch-Site / Origin / Referer
      const secFetchSite = String(c.req.header('sec-fetch-site') || '').toLowerCase().trim();
      if (secFetchSite === 'cross-site') {
        return c.text('Forbidden: Cross-site request blocked', 403);
      }

      const expectedHost = getRequestHost(c);
      const originHeader = c.req.header('origin');
      const refererHeader = c.req.header('referer');

      if (originHeader && originHeader !== 'null') {
        try {
          const originHost = new URL(originHeader).host.toLowerCase();
          if (expectedHost && originHost !== expectedHost) {
            return c.text('Forbidden: Origin mismatch', 403);
          }
        } catch {
          return c.text('Forbidden: Invalid Origin header', 403);
        }
      } else if (originHeader === 'null') {
        return c.text('Forbidden: Null Origin blocked', 403);
      } else if (refererHeader) {
        try {
          const refHost = new URL(refererHeader).host.toLowerCase();
          if (expectedHost && refHost !== expectedHost) {
            return c.text('Forbidden: Referer mismatch', 403);
          }
        } catch {
          return c.text('Forbidden: Invalid Referer header', 403);
        }
      }

      // Double-submit CSRF token validation
      const cookieCsrf = getCookie(c, 'finatrack_csrf') || '';
      const submittedCsrf = await extractSubmittedCsrfToken(c);
      if (!cookieCsrf || !submittedCsrf || !timingSafeEqual(cookieCsrf, submittedCsrf)) {
        return c.text('Forbidden: Invalid or missing CSRF token', 403);
      }
    }
  }

  // Ensure every visitor has a CSRF cookie for subsequent forms & fetch calls
  let csrfToken = getCookie(c, 'finatrack_csrf') || '';
  if (!/^[0-9a-f]{32,128}$/.test(csrfToken)) {
    csrfToken = generateRandomToken(24);
    setCookie(c, 'finatrack_csrf', csrfToken, buildCookieOptions(c, { httpOnly: false, maxAge: 60 * 60 * 24 * 7 }));
  }

  await next();

  // Inject CSRF meta tag & hidden _csrf inputs into HTML responses
  const contentType = c.res.headers.get('content-type') || '';
  if (contentType.toLowerCase().includes('text/html') && c.res.status >= 200 && c.res.status < 300) {
    try {
      const originalHtml = await c.res.text();
      const safeCsrf = escapeHtml(csrfToken);
      let patched = originalHtml.replace(
        '</head>',
        `    <meta name="csrf-token" content="${safeCsrf}">\n</head>`
      );
      patched = patched.replace(
        /(<form\b[^>]*\bmethod\s*=\s*["']?post["']?[^>]*>)/gi,
        `$1\n<input type="hidden" name="_csrf" value="${safeCsrf}">`
      );
      const nextHeaders = new Headers(c.res.headers);
      nextHeaders.delete('content-length');
      c.res = new Response(patched, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: nextHeaders,
      });
    } catch {}
  }

  // Apply security headers to every response
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.res.headers.set('Permissions-Policy', 'geolocation=(), microphone=(self), payment=(self), camera=(self)');
  c.res.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  c.res.headers.set('X-XSS-Protection', '0');
  c.res.headers.set('Content-Security-Policy', CSP_HEADER);
  if (isSecureRequest(c)) {
    c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (!c.res.headers.has('Cache-Control')) {
    c.res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }
});

app.use('*', async (c, next) => {
  const currentEpoch = getCookie(c, 'finatrack_clean_epoch');
  if (currentEpoch !== CLEAN_SLATE_EPOCH) {
    const hasStaleCookies = ALL_USER_DATA_COOKIES.some((name) => Boolean(getCookie(c, name)));
    clearAllUserDataCookies(c);
    setCookie(c, 'finatrack_clean_epoch', CLEAN_SLATE_EPOCH, buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
    if (hasStaleCookies && c.req.method === 'GET' && ['/', '/rider', '/trader', '/salaried'].includes(c.req.path)) {
      return c.redirect(`${c.req.path}?toast=${encodeURIComponent('✨ Fresh Start Active: All previous data cleared!')}&reset_ls=1`, 303);
    }
  }
  await next();
});

export interface SmartNotificationItem {
  id: string;
  category: 'DAILY_LOGGER' | 'UPCOMING_LOAN' | 'RECURRING_BILL' | 'FLEET_ALERT';
  urgency: 'OVERDUE' | 'CRITICAL' | 'WARNING' | 'SAFE';
  icon: string;
  title: string;
  subtitle: string;
  amount_kes?: number;
  action_href: string;
  action_label: string;
}

export function buildSmartNotifications(opts: {
  todayIso: string;
  currentDay: number;
  riderLogs: any[];
  enrichedDebts: any[];
  recurringBills: any[];
  complianceDeadlines: any[];
  odometerConfig?: any;
  isRiderView?: boolean;
}): SmartNotificationItem[] {
  const items: SmartNotificationItem[] = [];
  const todayShifts = (opts.riderLogs || []).filter((l: any) => String(l.date || '').slice(0, 10) === opts.todayIso);
  const todayGross = todayShifts.reduce((s: number, l: any) => s + Number(l.total_earned || 0), 0);
  const todayExp = todayShifts.reduce(
    (s: number, l: any) =>
      s +
      Number(l.fuel_cost || 0) +
      Number(l.food_spent || 0) +
      Number(l.airtime_spent || 0) +
      Number(l.maintenance_cost || 0) +
      Number(l.misc_expenses || 0),
    0
  );
  const todayNet = todayGross - todayExp;

  // 1. Daily Logger Notification
  if (todayShifts.length === 0) {
    items.push({
      id: `notif-daily-logger-${opts.todayIso}`,
      category: 'DAILY_LOGGER',
      urgency: 'WARNING',
      icon: '📝',
      title: 'Daily Logger Pending Today',
      subtitle: `No shift or daily closeout logged yet for ${opts.todayIso}. Log earnings & expenses to keep your ledger synced.`,
      action_href: opts.isRiderView ? '#shift-log-card' : '#daily-logger-card',
      action_label: '⚡ Log Today',
    });
  } else {
    items.push({
      id: `notif-daily-logger-done-${opts.todayIso}`,
      category: 'DAILY_LOGGER',
      urgency: 'SAFE',
      icon: '✅',
      title: `Daily Logger Synced (${todayShifts.length} entry)`,
      subtitle: `Today's Gross Ksh ${todayGross.toLocaleString()} • Expenses Ksh ${todayExp.toLocaleString()} • Net Ksh ${todayNet.toLocaleString()}`,
      amount_kes: todayNet,
      action_href: opts.isRiderView ? '#shift-log-card' : '#daily-logger-card',
      action_label: '+ Add Entry',
    });
  }

  // 2. Upcoming & Overdue Loans
  const activeDebts = (opts.enrichedDebts || [])
    .filter((d: any) => !d.is_settled && Number(d.remaining || 0) > 0)
    .sort((a: any, b: any) => Number(a.danger_status?.daysRemaining ?? 999) - Number(b.danger_status?.daysRemaining ?? 999));

  for (const d of activeDebts) {
    const daysRem = Number(d.danger_status?.daysRemaining ?? 14);
    const urgency: 'OVERDUE' | 'CRITICAL' | 'WARNING' | 'SAFE' =
      daysRem < 0 ? 'OVERDUE' : daysRem <= 3 ? 'CRITICAL' : daysRem <= 7 ? 'WARNING' : 'SAFE';
    const typeLabel = d.debt_type === 'OWED_TO_ME' ? 'Loan Collection Due' : 'Upcoming Loan Repayment';
    items.push({
      id: `notif-loan-${d.id}`,
      category: 'UPCOMING_LOAN',
      urgency,
      icon: d.debt_type === 'OWED_TO_ME' ? '🤝' : '💳',
      title: `${typeLabel}: ${d.person_name}`,
      subtitle: `${d.danger_status?.badgeLabel || `Due ${d.due_at}`} • Remaining Ksh ${Number(d.remaining || 0).toLocaleString()}`,
      amount_kes: Number(d.remaining || 0),
      action_href: opts.isRiderView ? '/#debts-card' : '#debts-card',
      action_label: d.debt_type === 'OWED_TO_ME' ? 'Record Collection' : '💳 Repay Now',
    });
  }

  // 3. Unpaid Recurring Bills Due Soon or Overdue This Month
  const unpaidBills = (opts.recurringBills || []).filter((b: any) => !b.is_paid_this_month);
  for (const b of unpaidBills) {
    const dueDay = Number(b.due_day || 5);
    const diffDays = dueDay - opts.currentDay;
    if (diffDays <= 7) {
      const urgency: 'OVERDUE' | 'CRITICAL' | 'WARNING' =
        diffDays < 0 ? 'OVERDUE' : diffDays <= 2 ? 'CRITICAL' : 'WARNING';
      const dueText =
        diffDays < 0
          ? `Overdue by ${Math.abs(diffDays)} day(s) (Due Day ${dueDay})`
          : diffDays === 0
          ? `Due Today (Day ${dueDay})!`
          : `Due in ${diffDays} day(s) (Day ${dueDay})`;
      items.push({
        id: `notif-bill-${b.id}`,
        category: 'RECURRING_BILL',
        urgency,
        icon: b.icon || '⚡',
        title: `Unpaid Bill: ${b.name}`,
        subtitle: `${dueText} • Ksh ${Number(b.amount || 0).toLocaleString()}`,
        amount_kes: Number(b.amount || 0),
        action_href: opts.isRiderView ? '/#recurring-bills-card' : '#recurring-bills-card',
        action_label: '✅ Mark Paid',
      });
    }
  }

  // 4. Odometer Service & Compliance Alerts
  if (opts.odometerConfig && Number(opts.odometerConfig.remaining_to_service_km ?? 9999) <= 300) {
    const remKm = Number(opts.odometerConfig.remaining_to_service_km || 0);
    items.push({
      id: 'notif-odo-service',
      category: 'FLEET_ALERT',
      urgency: remKm <= 50 ? 'CRITICAL' : 'WARNING',
      icon: '🛢️',
      title: remKm <= 0 ? 'Oil & Bike Service Overdue!' : `Bike Service Due in ${remKm.toLocaleString()} km`,
      subtitle: `Odometer at ${Number(opts.odometerConfig.current_odometer_km || 0).toLocaleString()} km (Target: ${Number(opts.odometerConfig.next_service_km || 0).toLocaleString()} km)`,
      action_href: opts.isRiderView ? '#odometer-card' : '/rider#odometer-card',
      action_label: '🔧 View Odometer',
    });
  }

  for (const comp of opts.complianceDeadlines || []) {
    if (!comp || !comp.expiry_date) continue;
    const dl = calculateDebtDeadline(comp.expiry_date);
    if (dl.daysRemaining <= 10) {
      const compUrgency: 'OVERDUE' | 'CRITICAL' | 'WARNING' | 'SAFE' =
        dl.daysRemaining < 0 ? 'OVERDUE' : dl.daysRemaining <= 3 ? 'CRITICAL' : 'WARNING';
      items.push({
        id: `notif-comp-${comp.id}`,
        category: 'FLEET_ALERT',
        urgency: compUrgency,
        icon: '🛡️',
        title: `Permit/Insurance Alert: ${comp.title || comp.item_type || 'Document'}`,
        subtitle: `${dl.badgeLabel} • Renewal Ksh ${Number(comp.renewal_cost || 0).toLocaleString()}`,
        amount_kes: Number(comp.renewal_cost || 0),
        action_href: opts.isRiderView ? '#compliance-card' : '/rider#compliance-card',
        action_label: 'Renew',
      });
    }
  }

  return items;
}

// ------------------------------------------------------------------------------
// PWA MANIFEST & SERVICE WORKER
// ------------------------------------------------------------------------------
app.get('/manifest.json', (c) => {
  return c.body(JSON.stringify({
    name: "Finatrack - Financial Freedom & Fleet Hub",
    short_name: "Finatrack",
    id: "/",
    start_url: "/",
    scope: "/",
    description: "Smart personal finance management, MMF yields, savings goals, and rider fleet intelligence.",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0f172a",
    theme_color: "#0f172a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/static/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/static/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon.svg", sizes: "512x512", type: "image/svg+xml" },
      { src: "/favicon.ico", sizes: "64x64", type: "image/x-icon" }
    ],
    shortcuts: [
      { name: "Finance Hub", url: "/", description: "Personal finance, balances & waterfall allocation" },
      { name: "Rider Fleet", url: "/rider", description: "Shift intelligence, bike maintenance & earnings" }
    ]
  }), 200, {
    'Content-Type': 'application/manifest+json; charset=utf-8',
    'Cache-Control': 'public, max-age=3600'
  });
});

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="128" fill="#1e3a8a"/>
  <circle cx="256" cy="256" r="200" fill="#2563eb" stroke="#60a5fa" stroke-width="12"/>
  <g fill="#ffffff">
    <circle cx="170" cy="310" r="50" fill="none" stroke="#ffffff" stroke-width="20"/>
    <circle cx="342" cy="310" r="50" fill="none" stroke="#ffffff" stroke-width="20"/>
    <path d="M170 310 L220 230 L280 230 L342 310" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M220 230 L250 310" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round"/>
    <path d="M280 230 L320 180 L350 180" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="270" cy="150" r="22" fill="#ffffff"/>
    <path d="M250 180 L290 190 L260 230" fill="#ffffff"/>
  </g>
  <text x="256" y="420" font-family="sans-serif" font-size="36" font-weight="bold" fill="#93c5fd" text-anchor="middle" letter-spacing="2">FINATRACK</text>
</svg>`;

app.get('/icons/icon.svg', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/static/icons/icon.svg', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/favicon.ico', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/icons/icon-192.png', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/icons/icon-512.png', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/static/icons/icon-192.png', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/static/icons/icon-512.png', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/apple-touch-icon.png', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));
app.get('/apple-touch-icon-precomposed.png', (c) => c.body(ICON_SVG, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }));

app.get('/manifest.webmanifest', (c) => c.redirect('/manifest.json', 301));

app.get('/sw.js', (c) => {
  const swScript = `
const CACHE_NAME = 'finatrack-v15';
const STATIC_ASSETS = ['/manifest.json', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/favicon.ico'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req));
    return;
  }
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req))
  );
});`;

  return c.body(swScript, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Service-Worker-Allowed': '/',
    'Cache-Control': 'no-cache, no-store, must-revalidate'
  });
});

// ------------------------------------------------------------------------------
// 1. FINANCE DASHBOARD (GET /)
// ------------------------------------------------------------------------------
app.get('/', async (c) => {
  const { supabase, userId, username, isLoggedIn } = await getRequestContext(c);
  const toast = c.req.query('toast') || '';

  let accounts: any[] = [];
  let transactions: any[] = [];
  let goals: any[] = [];
  let budgets: any[] = [];
  let debts: any[] = [];
  let bills: any[] = [];
  let allocationRules: any[] = [];
  let riderLogs: any[] = [];
  let complianceDeadlines: any[] = [];

  if (userId && isLoggedIn) {
    try {
      const filterByUser = (q: any) => scopeQueryByOwner(q, userId);
      const [accRes, txRes, goalRes, bgtRes, debtRes, billRes, ruleRes, logRes, compRes] = await Promise.all([
        filterByUser(supabase.from('accounts').select('*')).order('created_at', { ascending: true }),
        filterByUser(supabase.from('transactions').select('*')).order('date', { ascending: false }).order('created_at', { ascending: false }).limit(100),
        filterByUser(supabase.from('goals').select('*')).order('created_at', { ascending: true }),
        filterByUser(supabase.from('budgets').select('*')),
        filterByUser(supabase.from('debts').select('*')).order('due_at', { ascending: true }),
        filterByUser(supabase.from('bills').select('*')).order('due_day', { ascending: true }),
        filterByUser(supabase.from('allocation_rules').select('*')).order('percentage', { ascending: false }),
        filterByUser(supabase.from('rider_logs').select('*')),
        filterByUser(supabase.from('compliance_deadlines').select('*')),
      ]);

      accounts = accRes?.data || [];
      transactions = sortTransactionsLatestFirst(txRes?.data || []);
      goals = goalRes?.data || [];
      budgets = bgtRes?.data || [];
      debts = debtRes?.data || [];
      bills = billRes?.data || [];
      allocationRules = ruleRes?.data || [];
      riderLogs = logRes?.data || [];
      complianceDeadlines = compRes?.data || [];
    } catch (e) {
      accounts = [];
      transactions = [];
      goals = [];
      budgets = [];
      debts = [];
      bills = [];
      allocationRules = [];
      riderLogs = [];
      complianceDeadlines = [];
    }

    const legacyDummyGoalTitles = new Set([
      '55" 4K Smart TV',
      '4-Burner Gas Cooker & Oven',
      '5-Seater Living Room Sofa / Seat',
    ]);
    const untouchedDummyIds = goals
      .filter((g: any) => legacyDummyGoalTitles.has(String(g.title || '').trim()) && Number(g.current_amount || 0) === 0)
      .map((g: any) => g.id)
      .filter(Boolean);
    if (untouchedDummyIds.length > 0) {
      goals = goals.filter((g: any) => !untouchedDummyIds.includes(g.id));
      try {
        await scopeQueryByOwner(supabase.from('goals').delete().in('id', untouchedDummyIds), userId);
      } catch (e) {}
    }

    const savedCookieRules = getSavedAllocationRules(c);
    if (allocationRules.length === 0 && (!savedCookieRules || savedCookieRules.length === 0)) {
      const defaultRulesToInsert = [
        { user_id: userId, bucket_name: '👑 Pay Yourself First — Ziidi / MMF', target_type: 'ACCOUNT', percentage: 15.0, icon: '👑', is_active: 1 },
        { user_id: userId, bucket_name: '🔒 Pay Yourself First — Sacco / Lock', target_type: 'ACCOUNT', percentage: 15.0, icon: '🔒', is_active: 1 },
        { user_id: userId, bucket_name: '🏖️ Goals & Malindi Vacation Vault', target_type: 'GOAL', percentage: 20.0, icon: '🏖️', is_active: 1 },
        { user_id: userId, bucket_name: '⚡ Monthly Bills & Rent Reserve', target_type: 'ACCOUNT', percentage: 15.0, icon: '⚡', is_active: 1 },
        { user_id: userId, bucket_name: '🛠️ Fleet Service & Docs Reserve', target_type: 'ACCOUNT', percentage: 10.0, icon: '🛠️', is_active: 1 },
        { user_id: userId, bucket_name: '💵 Guilt-Free Daily Pocket', target_type: 'CASH', percentage: 25.0, icon: '💵', is_active: 1 }
      ];
      try {
        const { data: insertedRules } = await supabase.from('allocation_rules').insert(defaultRulesToInsert).select();
        allocationRules = (insertedRules && insertedRules.length > 0) ? insertedRules : [];
      } catch (e) {
        allocationRules = [];
      }
    }
  } else {
    allocationRules = [];

    // Fetch strictly guest accounts (user_id IS NULL)
    try {
      const { data: guestAccs } = await supabase.from('accounts').select('*').is('user_id', null).order('created_at', { ascending: true });
      accounts = guestAccs || [];
    } catch (e) {
      accounts = [];
    }

    // Parse deleted goals cookie for guests
    let deletedGoalIds: string[] = [];
    try {
      const rawDel = getCookie(c, 'finatrack_deleted_goals') || '';
      if (rawDel) deletedGoalIds = JSON.parse(decodeURIComponent(rawDel));
    } catch (e) {}

    // Fetch guest goals strictly from this browser's cookie (no shared dummy goals)
    let cookieGuestGoals: any[] = [];
    try {
      const rawGuest = getCookie(c, 'finatrack_guest_goals') || '';
      if (rawGuest) {
        cookieGuestGoals = JSON.parse(decodeURIComponent(rawGuest));
      }
    } catch (e) {}

    const legacyDummyGoalTitles = new Set([
      '55" 4K Smart TV',
      '4-Burner Gas Cooker & Oven',
      '5-Seater Living Room Sofa / Seat',
    ]);

    const combinedMap = new Map<string, any>();
    for (const g of cookieGuestGoals) {
      const isLegacyUntouched = legacyDummyGoalTitles.has(String(g.title || '').trim()) && Number(g.current_amount || 0) === 0;
      if (!deletedGoalIds.includes(String(g.id)) && !isLegacyUntouched) {
        combinedMap.set(String(g.id), g);
      }
    }

    goals = Array.from(combinedMap.values());
    debts = [];
    transactions = [];
  }

  // Synchronize goal sub-splits from cookie (persists custom and proportional splits across guest mode & user changes)
  let cookieSplits: Record<string, number> = {};
  try {
    const rawCookie = getCookie(c, 'finatrack_goal_splits') || '';
    if (rawCookie) {
      cookieSplits = JSON.parse(decodeURIComponent(rawCookie));
    } else {
      const cookieHeader = c.req?.header('cookie') || '';
      const match = cookieHeader.match(/finatrack_goal_splits=([^;]+)/);
      if (match) cookieSplits = JSON.parse(decodeURIComponent(match[1]));
    }
  } catch (e) {
    cookieSplits = {};
  }

  const cookieHorizons = getSavedGoalHorizons(c);

  if (goals && goals.length > 0) {
    goals = goals.map((g: any, idx: number) => {
      let splitPct = g.split_percentage;
      if (cookieSplits[g.id] !== undefined) {
        splitPct = cookieSplits[g.id];
      } else if (cookieSplits[g.title] !== undefined) {
        splitPct = cookieSplits[g.title];
      } else if (cookieSplits[`goal-${idx + 1}`] !== undefined) {
        splitPct = cookieSplits[`goal-${idx + 1}`];
      }
      return {
        ...g,
        split_percentage: splitPct !== null && splitPct !== undefined ? Number(splitPct) : null,
        horizon: resolveGoalHorizon(g, cookieHorizons),
      };
    });
  }

  const accs = accounts;
  const rules = resolveEffectiveAllocationRules(c, allocationRules);

  // Aggregations
  const totalBalance = accs.reduce((sum, a) => sum + Number(a.balance || 0), 0);

  const today = new Date();
  const todayIsoStr = getNairobiTodayIso(today);
  const currentMonth = todayIsoStr.slice(0, 7);
  const currentYear = todayIsoStr.slice(0, 4);
  const [yrNum, moNum] = [Number(currentYear), Number(currentMonth.slice(5, 7))];
  const daysInMonth = new Date(Date.UTC(yrNum, moNum, 0)).getUTCDate();
  const currentDay = getNairobiCurrentDay(today);

  // Reconcile Rider Daily Logger shifts AND Recurring Bills & Standing Orders with Expenses (Transactions) bidirectionally
  const effectiveRiderLogs = resolveEffectiveRiderLogs(c, riderLogs);
  const txsWithRiderShifts = reconcileRiderShiftLogsWithTransactions(effectiveRiderLogs || [], transactions || []);
  const { recurringBills: reconciledRecurringBills, syncedTransactions: rawSyncedTxs } =
    reconcileRecurringBillsAndTransactions(c, getRecurringBills(c), bills || [], txsWithRiderShifts, currentMonth);

  // Exclude % MMF & Savings interest accruals from the main Transactions ledger so it stays clean and focused on real cashflow
  const isMmfOrSavingsInterestTx = (t: any): boolean => {
    if (!t || t.transaction_type !== 'INCOME') return false;
    const cat = String(t.category || '').toLowerCase();
    const desc = String(t.description || '').toLowerCase();
    const idStr = String(t.id || '');
    if (idStr.startsWith('auto-mmf-') || idStr.startsWith('mmf-int-')) return true;
    if (cat.includes('interest') || cat.includes('yield') || cat === 'mmf interest') return true;
    if (desc.includes('auto daily interest') || desc.includes('mmf/bank interest') || desc.includes('mmf/bank profit yield') || desc.includes('% p.a.')) return true;
    return false;
  };
  const txs = (rawSyncedTxs || []).filter((t: any) => !isMmfOrSavingsInterestTx(t));
  const recurringByBucket: Record<TargetExpenseBucket, number> = {
    'Living Expenses': 0,
    'Food & Groceries': 0,
    'Fuel & Petrol / EV Swaps': 0,
    'Utilities & Bills': 0,
  };
  for (const b of reconciledRecurringBills) {
    const bucket = mapExpenseToTargetBucket({ category: b.category, description: b.name }, b);
    if (bucket) {
      recurringByBucket[bucket] += Number(b.amount || 0);
    }
  }

  // Strict saver & flexible work days configuration (Cloud-synced with cookie fallback)
  const homeCloudPrefs = await loadUserPreferences(supabase, userId);
  const strictSaverConfig = getStrictSaverConfig(c, undefined, homeCloudPrefs?.strict_saver_json);
  const workDaysPerWeek = Math.min(7, Math.max(1, Number(strictSaverConfig?.work_days_per_week || 6)));
  const preferredOffDay = String(strictSaverConfig?.preferred_off_day || 'TUESDAY').toUpperCase();
  const weeklyRestDays = getWeeklyRestDays(c);

  // Weekly calculation (Mon - Sun calendar boundaries in Africa/Nairobi EAT, with daily pacing aligned to flexible work days)
  const { mondayIso: mondayStr, sundayIso: sundayStr } = getWeekBoundsIso(todayIsoStr);

  // Yearly calculation
  const startOfYearMs = Date.UTC(yrNum, 0, 1);
  const todayNoonMs = Date.parse(`${todayIsoStr}T00:00:00Z`);
  const isLeap = (yrNum % 4 === 0 && yrNum % 100 !== 0) || (yrNum % 400 === 0);
  const totalDaysInYear = isLeap ? 366 : 365;
  const dayOfYear = Math.floor((todayNoonMs - startOfYearMs) / 86400000) + 1;

  // Retrieve user target preferences or defaults
  const bgtMap = new Map((budgets || []).map((b: any) => [b.category, Number(b.limit_amount || 0)]));

  const targetIncWeekly = bgtMap.get('TARGET_INCOME_WEEKLY') || 15000;
  const targetIncMonthly = bgtMap.get('TARGET_INCOME_MONTHLY') || 65000;
  const targetIncYearly = bgtMap.get('TARGET_INCOME_YEARLY') || 780000;

  const targetExpWeekly = bgtMap.get('TARGET_EXPENSE_WEEKLY') || 6000;
  const targetExpMonthly = bgtMap.get('TARGET_EXPENSE_MONTHLY') || 25000;
  const targetExpYearly = bgtMap.get('TARGET_EXPENSE_YEARLY') || 300000;

  const savedLivingLimit = bgtMap.get('Living Expenses') || 0;
  const savedFoodLimit = bgtMap.get('Food & Groceries') || 0;
  const savedFuelLimit = bgtMap.get('Fuel & Petrol') || bgtMap.get('Fuel & Petrol / EV Swaps') || 0;
  const savedBillsLimit = bgtMap.get('Utilities & Bills') || 0;

  const catLimitLiving = savedLivingLimit > 0 ? Math.max(savedLivingLimit, recurringByBucket['Living Expenses']) : (recurringByBucket['Living Expenses'] || 8000);
  const catLimitFood = savedFoodLimit > 0 ? Math.max(savedFoodLimit, recurringByBucket['Food & Groceries']) : (recurringByBucket['Food & Groceries'] || 6000);
  const catLimitFuel = savedFuelLimit > 0 ? Math.max(savedFuelLimit, recurringByBucket['Fuel & Petrol / EV Swaps']) : (recurringByBucket['Fuel & Petrol / EV Swaps'] || 7000);
  const catLimitBills = savedBillsLimit > 0 ? Math.max(savedBillsLimit, recurringByBucket['Utilities & Bills']) : (recurringByBucket['Utilities & Bills'] || 4000);

  let weeklyIncome = 0;
  let weeklyExpenses = 0;
  let monthlyIncome = 0;
  let monthlyExpenses = 0;
  let yearlyIncome = 0;
  let yearlyExpenses = 0;
  const uniqueWorkDatesThisWeek = new Set<string>();
  const historicalIncomeRecords: Array<{ date?: string; amount?: number }> = [];

  for (const t of txs) {
    if (isTransferTransaction(t)) continue;

    const tDate = String(t.date || '').slice(0, 10);
    const amt = Number(t.amount || 0);
    const isInc = t.transaction_type === 'INCOME';
    const isExp = t.transaction_type === 'EXPENSE';

    if (isInc && amt > 0 && tDate) {
      historicalIncomeRecords.push({ date: tDate, amount: amt });
    }
    if (tDate >= mondayStr && tDate <= sundayStr) {
      if (isInc) {
        weeklyIncome += amt;
        if (amt > 0) uniqueWorkDatesThisWeek.add(tDate);
      }
      if (isExp) weeklyExpenses += amt;
    }
    if (tDate.startsWith(currentMonth)) {
      if (isInc) monthlyIncome += amt;
      if (isExp) monthlyExpenses += amt;
    }
    if (tDate.startsWith(currentYear)) {
      if (isInc) yearlyIncome += amt;
      if (isExp) yearlyExpenses += amt;
    }
  }

  for (const l of (effectiveRiderLogs || [])) {
    const lDate = String(l.date || '').slice(0, 10);
    const earned = Number(l.total_earned || 0);
    if (lDate >= mondayStr && lDate <= sundayStr && earned > 0) {
      uniqueWorkDatesThisWeek.add(lDate);
    }
  }

  const flexSchedule = analyzeFlexibleWorkWeek({
    todayIso: todayIsoStr,
    workDaysPerWeek,
    preferredOffDay,
    explicitRestDays: weeklyRestDays,
    workedDatesThisWeek: Array.from(uniqueWorkDatesThisWeek),
    historicalRecords: (effectiveRiderLogs && effectiveRiderLogs.length > 0) ? effectiveRiderLogs : historicalIncomeRecords,
  });

  // Multi-timeframe Income and Expense Target Objects (Smart flexible gig pacing)
  const incomeTargets = {
    weekly: calculateTargetPace(weeklyIncome, targetIncWeekly, 'WEEKLY', true, flexSchedule.elapsedWorkDaysForPace, workDaysPerWeek, flexSchedule.isRestDayToday, flexSchedule.restDayLabel),
    monthly: calculateTargetPace(monthlyIncome, targetIncMonthly, 'MONTHLY', true, currentDay, daysInMonth),
    yearly: calculateTargetPace(yearlyIncome, targetIncYearly, 'YEARLY', true, dayOfYear, totalDaysInYear),
  };

  const expenseTargets = {
    weekly: calculateTargetPace(weeklyExpenses, targetExpWeekly, 'WEEKLY', false, flexSchedule.elapsedWorkDaysForPace, workDaysPerWeek, flexSchedule.isRestDayToday, flexSchedule.restDayLabel),
    monthly: calculateTargetPace(monthlyExpenses, targetExpMonthly, 'MONTHLY', false, currentDay, daysInMonth),
    yearly: calculateTargetPace(yearlyExpenses, targetExpYearly, 'YEARLY', false, dayOfYear, totalDaysInYear),
  };

  const defaultCategories = [
    { name: 'Living Expenses', icon: '🏠', limit: catLimitLiving },
    { name: 'Food & Groceries', icon: '🛒', limit: catLimitFood },
    { name: 'Fuel & Petrol / EV Swaps', icon: '⛽', limit: catLimitFuel },
    { name: 'Utilities & Bills', icon: '⚡', limit: catLimitBills },
  ];

  const spentByTargetBucket: Record<TargetExpenseBucket, number> = {
    'Living Expenses': 0,
    'Food & Groceries': 0,
    'Fuel & Petrol / EV Swaps': 0,
    'Utilities & Bills': 0,
  };
  for (const t of txs) {
    if (isTransferTransaction(t) || t.transaction_type !== 'EXPENSE' || !(t.date || '').startsWith(currentMonth)) {
      continue;
    }
    const matchedBill = reconciledRecurringBills.find((b) => doesTransactionMatchRecurringBill(t, b, currentMonth)) || null;
    const bucket = mapExpenseToTargetBucket(t, matchedBill);
    if (bucket) {
      spentByTargetBucket[bucket] += Number(t.amount || 0);
    }
  }

  const categoryBudgets = defaultCategories.map(cat => {
    const spent = spentByTargetBucket[cat.name as TargetExpenseBucket] || 0;

    return {
      category: cat.name,
      icon: cat.icon,
      ...calculateBudgetPace(spent, cat.limit, currentDay, daysInMonth),
    };
  });

  // MMF & Bank Daily Compounding Interest Engine (Britam, Ziidi, Sanlam, CIC, Banks & SACCOs)
  const mmfSettings = getSavedMmfSettings(c);
  let mmfSettingsDirty = false;
  const todayIsoForMmf = today.toISOString().slice(0, 10);
  const mmfAccounts = [];
  let totalMonthlyPassive = new Decimal(0);

  for (let i = 0; i < accs.length; i++) {
    const a = accs[i];
    const accIdStr = String(a.id);
    const savedSetting = mmfSettings[accIdStr] || {};
    const inferred = inferKenyanInstitutionRate(a.name, a.account_type, savedSetting.rate_p_a ?? a.interest_rate_p_a);
    const effectiveRate =
      savedSetting.rate_p_a !== undefined
        ? Number(savedSetting.rate_p_a)
        : Number(a.interest_rate_p_a || 0) > 0
        ? Number(a.interest_rate_p_a)
        : inferred.ratePa;

    const applyWht15 = savedSetting.apply_wht_15 !== undefined ? Boolean(savedSetting.apply_wht_15) : true;
    const autoDailyAccrual = savedSetting.auto_daily_accrual !== undefined ? Boolean(savedSetting.auto_daily_accrual) : true;
    let bal = savedSetting.balance_override !== undefined ? Number(savedSetting.balance_override) : Number(a.balance || 0);

    const isEligibleYieldAccount =
      effectiveRate > 0 ||
      inferred.isMmfOrYieldAccount ||
      ['MMF', 'SAVINGS', 'INVESTMENT'].includes(String(a.account_type || '').toUpperCase());

    if (isEligibleYieldAccount) {
      // Find any legacy interest transactions for this account and migrate them out of the main transactions table
      const dbAccTxs = (rawSyncedTxs || []).filter(
        (t: any) => String(t.account_id) === accIdStr && isMmfOrSavingsInterestTx(t)
      );
      if (dbAccTxs.length > 0) {
        for (const legacyTx of dbAccTxs) {
          if (legacyTx.id && !String(legacyTx.id).startsWith('auto-mmf-')) {
            try {
              await scopeQueryByOwner(supabase.from('transactions').delete().eq('id', legacyTx.id), userId);
            } catch (e) {}
          }
        }
      }

      const cookieLogs = [...(savedSetting.accrued_logs || [])];
      const hasTodayTx =
        savedSetting.last_accrued_date === todayIsoForMmf ||
        dbAccTxs.some((t: any) => String(t.date || '').slice(0, 10) === todayIsoForMmf) ||
        cookieLogs.some((l: any) => String(l.date || '').slice(0, 10) === todayIsoForMmf);

      // Automatic Daily Interest Accrual (kept strictly inside MMF Yield logs — not injected into main Transactions table)
      if (autoDailyAccrual && bal > 0 && effectiveRate > 0 && !hasTodayTx) {
        let daysToAccrue = 1;
        if (savedSetting.last_accrued_date) {
          const prevMs = Date.parse(savedSetting.last_accrued_date);
          const todayMs = Date.parse(todayIsoForMmf);
          if (!isNaN(prevMs) && !isNaN(todayMs) && todayMs > prevMs) {
            daysToAccrue = Math.min(30, Math.max(1, Math.round((todayMs - prevMs) / 86400000)));
          }
        }
        const netRatePa = applyWht15 ? effectiveRate * 0.85 : effectiveRate;
        const dailyNetFactor = netRatePa / 100 / 365;

        for (let d = daysToAccrue - 1; d >= 0; d--) {
          const dt = new Date(today.getTime() - d * 86400000).toISOString().slice(0, 10);
          if (
            dbAccTxs.some((t: any) => String(t.date || '').slice(0, 10) === dt) ||
            cookieLogs.some((l: any) => String(l.date || '').slice(0, 10) === dt)
          ) {
            continue;
          }
          const dayGross = Number(((bal * (effectiveRate / 100)) / 365).toFixed(2));
          const dayNet = Number((bal * dailyNetFactor).toFixed(2));
          const dayTax = Number(Math.max(0, dayGross - dayNet).toFixed(2));
          if (dayNet > 0) {
            bal = Number((bal + dayNet).toFixed(2));
            const desc = `Auto Daily Interest (${a.name} @ ${effectiveRate}% p.a.${applyWht15 ? ' less 15% WHT' : ''})`;
            const logEntry = {
              id: `auto-mmf-${accIdStr}-${dt}`,
              date: dt,
              amount: dayNet,
              gross_amount: dayGross,
              wht_tax: dayTax,
              description: desc,
            };
            cookieLogs.unshift(logEntry);
          }
        }

        accs[i] = { ...a, balance: bal, interest_rate_p_a: effectiveRate };
        mmfSettings[accIdStr] = {
          ...savedSetting,
          rate_p_a: effectiveRate,
          apply_wht_15: applyWht15,
          auto_daily_accrual: autoDailyAccrual,
          last_accrued_date: todayIsoForMmf,
          balance_override: bal,
          accrued_logs: cookieLogs.slice(0, 35),
        };
        mmfSettingsDirty = true;
      } else {
        accs[i] = { ...a, balance: bal, interest_rate_p_a: effectiveRate };
      }

      // Merge DB interest transactions + cookie accrued logs (deduplicated by date)
      const byDate = new Map<string, any>();
      for (const l of cookieLogs) {
        if (l && l.date) byDate.set(String(l.date).slice(0, 10), l);
      }
      for (const t of dbAccTxs) {
        if (t && t.date) {
          const dKey = String(t.date).slice(0, 10);
          if (!byDate.has(dKey)) {
            byDate.set(dKey, {
              id: t.id,
              date: dKey,
              amount: Number(t.amount || 0),
              description: t.description || 'MMF Interest Yield',
            });
          }
        }
      }
      const mergedProfitLogs = Array.from(byDate.values()).sort(
        (x: any, y: any) => new Date(y.date || 0).getTime() - new Date(x.date || 0).getTime()
      );

      const accruedProfit = Number(
        mergedProfitLogs.reduce((sum: number, item: any) => sum + Number(item.amount || 0), 0).toFixed(2)
      );
      const principalDeposited = Number(Math.max(0, bal - accruedProfit).toFixed(2));

      const recentProfitLogs = mergedProfitLogs.slice(0, 7).map((t: any) => {
        const d = t.date ? new Date(t.date) : new Date();
        const dayName = isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        return {
          id: t.id,
          date: t.date,
          day_name: dayName,
          amount: Number(t.amount || 0),
          gross_amount: t.gross_amount,
          wht_tax: t.wht_tax,
          description: t.description || 'MMF Interest Yield',
        };
      });

      const yieldBreakdown = calculateBankMmfYieldBreakdown(bal, effectiveRate, applyWht15, daysInMonth);
      totalMonthlyPassive = totalMonthlyPassive.plus(yieldBreakdown.monthlyNetCompounded);

      mmfAccounts.push({
        ...accs[i],
        interest_rate_p_a: effectiveRate,
        net_rate_p_a: yieldBreakdown.netRatePa,
        effective_net_apy: yieldBreakdown.effectiveNetApyPct,
        apply_wht_15: applyWht15,
        auto_daily_accrual: autoDailyAccrual,
        institution_label: inferred.institutionLabel,
        total_balance: bal,
        total_accrued_profit: accruedProfit,
        principal_deposited: principalDeposited,
        recent_profit_logs: recentProfitLogs,
        daily_gross: yieldBreakdown.dailyGross.toFixed(2),
        daily_wht_tax: yieldBreakdown.dailyWhtTax.toFixed(2),
        daily_return: yieldBreakdown.dailyNet.toFixed(2),
        weekly_return: yieldBreakdown.weeklyNetCompounded.toFixed(2),
        monthly_gross: yieldBreakdown.monthlyGrossCompounded.toFixed(2),
        monthly_return: yieldBreakdown.monthlyNetCompounded.toFixed(2),
        annual_gross: yieldBreakdown.annualGrossCompounded.toFixed(2),
        annual_return: yieldBreakdown.annualNetCompounded.toFixed(2),
      });
    }
  }

  if (mmfSettingsDirty) {
    saveMmfSettingsCookie(c, mmfSettings);
  }

  const totalMmfBalance = mmfAccounts.reduce((sum, m) => sum + Number(m.balance || 0), 0);
  const totalMmfAccruedProfit = mmfAccounts.reduce((sum, m) => sum + Number(m.total_accrued_profit || 0), 0);
  const totalMmfPrincipal = mmfAccounts.reduce((sum, m) => sum + Number(m.principal_deposited || 0), 0);
  // strictSaverConfig already initialized above for work schedule and weekly target pacing

  // Enriched Debts & Loans with Danger Zone Intelligence (merged from DB + cookie so no loan is ever lost)
  const mergedDebts = resolveEffectiveSalariedLoans(c, debts || []);
  const enrichedDebts = (mergedDebts || []).map((d: any) => {
    const total = Number(d.total_amount || 0);
    const paid = Number(d.paid_amount || 0);
    const remaining = Math.max(0, total - paid);
    const percent = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
    const danger = calculateDebtDeadline(d.due_at);
    const isSettled = d.status === 'PAID' || remaining === 0;

    return {
      ...d,
      total,
      paid,
      remaining,
      percent,
      is_settled: isSettled,
      danger_status: danger,
    };
  });

  // Emergency Runway Meter
  const runwayStatus = calculateEmergencyRunway(totalBalance, monthlyExpenses, 25000);

  // Total Debt Liabilities
  const totalDebt = enrichedDebts.filter((d: any) => !d.is_settled).reduce((s: number, d: any) => s + Number(d.remaining || 0), 0);

  // Financial Freedom & Health Score (0 - 100)
  const healthScore = calculateFinancialHealthScore({
    liquidBalance: totalBalance,
    totalDebt,
    monthlyIncome,
    monthlyExpenses,
    monthlyIncomeTarget: incomeTargets.monthly.target,
    monthlyExpenseTarget: expenseTargets.monthly.target,
    runwayMonths: runwayStatus.months,
  });

  // EV vs Petrol ROI Intelligence & Shift Net Take-Home for Pay Yourself First
  const evRoiStats = calculateEvRoiSavings(effectiveRiderLogs || []);
  const todayShiftNet = (effectiveRiderLogs || [])
    .filter((l: any) => l.date === todayIsoStr)
    .reduce((acc: number, l: any) => {
      const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
      return acc + (Number(l.total_earned || 0) - exp);
    }, 0);
  const latestShiftObj = effectiveRiderLogs && effectiveRiderLogs.length > 0 ? effectiveRiderLogs[0] : null;
  const lastShiftNet = latestShiftObj
    ? (Number(latestShiftObj.total_earned || 0) - (Number(latestShiftObj.fuel_cost || 0) + Number(latestShiftObj.food_spent || 0) + Number(latestShiftObj.airtime_spent || 0) + Number(latestShiftObj.misc_expenses || 0) + Number(latestShiftObj.maintenance_cost || 0)))
    : 0;
  const payYourselfQueryAmt = parseFloat(c.req.query('pay_yourself_amount') || '0') || 0;

  // Unified Deadlines & Renewals Timeline
  const effectiveCompliance = resolveEffectiveComplianceDeadlines(c, complianceDeadlines);
  const complianceItems = (effectiveCompliance || []).map((c: any) => ({
    id: c.id,
    name: c.title || c.item_type || c.name || 'Vehicle Document',
    title: c.title || c.item_type || c.name || 'Vehicle Document',
    expiryDate: c.expiry_date,
    costKes: Number(c.renewal_cost || c.cost || 0),
    notes: c.notes,
  }));
  const timelineBills = reconciledRecurringBills.map((b) => ({
    id: b.id,
    name: b.name,
    title: `${b.icon || '⚡'} ${b.name}`,
    amount: b.amount,
    due_day: b.due_day,
    last_paid_date: b.is_paid_this_month ? (b.last_paid_date || `${currentMonth}-01`) : undefined,
  }));
  const unifiedTimeline = buildUnifiedTimeline({
    debts: enrichedDebts,
    bills: timelineBills,
    complianceItems,
  });

  // Monthly Expense Category Breakdown for Chart
  const categoryTotals: Record<string, number> = {};
  for (const t of txs) {
    if (!isTransferTransaction(t) && t.transaction_type === 'EXPENSE' && t.date && t.date.startsWith(currentMonth)) {
      let cat = t.category || 'Living Expenses';
      const lowerCat = String(cat).toLowerCase().trim();
      if (lowerCat === 'utilities & bills' || lowerCat.startsWith('utility:') || lowerCat.includes('utilities')) {
        const matchedBill = reconciledRecurringBills.find((b) => doesTransactionMatchRecurringBill(t, b, currentMonth)) || null;
        cat = mapExpenseToTargetBucket(t, matchedBill) || cat;
      }
      categoryTotals[cat] = (categoryTotals[cat] || 0) + Number(t.amount || 0);
    }
  }
  const categoryBreakdown = Object.entries(categoryTotals).map(([category, amount]) => ({
    category,
    name: category,
    amount,
    percentage: monthlyExpenses > 0 ? Math.round((amount / monthlyExpenses) * 100) : 0,
  })).sort((a, b) => b.amount - a.amount);

  const userCurrency = getCookie(c, 'finatrack_currency') === 'USD' ? 'USD' : 'Ksh';
  const odometerConfigForHome = getOdometerConfig(c, effectiveRiderLogs);
  const smartNotifications = buildSmartNotifications({
    todayIso: todayIsoStr,
    currentDay,
    riderLogs: effectiveRiderLogs,
    enrichedDebts,
    recurringBills: reconciledRecurringBills,
    complianceDeadlines: effectiveCompliance,
    odometerConfig: odometerConfigForHome,
    isRiderView: false,
  });

  const systemIntelligence = computeSystemIntelligence({
    accounts: accs,
    transactions: txs,
    recurringBills: reconciledRecurringBills,
    debts: enrichedDebts,
    goals: goals || [],
    monthlyIncome,
    monthlyExpenses,
    currentDay,
    daysInMonth,
    todayIso: todayIsoStr,
  });

  const { entries: homeBatchPotEntries, config: homeHoldingPotCfg } = await resolveEffectiveBatchPot(c, supabase, userId);
  const homePlatRemit = getPlatformRemittanceConfig(c);
  const homeWeeklyKm = (effectiveRiderLogs || [])
    .filter((l: any) => String(l.date || '') >= mondayStr)
    .reduce((s: number, l: any) => s + Number(l.kilometers ?? l.km_driven ?? 0), 0);
  const homeSmartHoldingPot = computeSmartHoldingPot({
    batchPotEntries: homeBatchPotEntries,
    config: homeHoldingPotCfg,
    accounts: accs,
    allocationRules: rules,
    platformOwedKes: homePlatRemit.total_owed,
    weeklyKmDriven: homeWeeklyKm,
    upcoming7DayBillsKes: systemIntelligence.upcoming7DayObligationsKes,
    todayIso: todayIsoStr,
  });

  const lastSmartBatch = getLastSmartBatch(c, userId);
  const rawSmsDrift = getSmsBalanceDrift(c, userId);
  const driftOwnedAcc = rawSmsDrift ? accs.find((a: any) => String(a.id) === String(rawSmsDrift.account_id)) : null;
  const activeSmsDrift = (rawSmsDrift && driftOwnedAcc)
    ? (() => {
        const liveTracked = Math.round(Number(driftOwnedAcc.balance || 0) * 100) / 100;
        const diff = Math.round((liveTracked - Number(rawSmsDrift.sms_balance || 0)) * 100) / 100;
        return Math.abs(diff) >= 1
          ? {
              ...rawSmsDrift,
              account_name: String(driftOwnedAcc.name || rawSmsDrift.account_name),
              tracked_balance: liveTracked,
              diff_kes: diff,
            }
          : null;
      })()
    : null;

  const homeYesterdayIso = addDaysIso(todayIsoStr, -1);
  const homeFixedExp = strictSaverConfig.fuel_allowance_kes + strictSaverConfig.personal_expense_cap_kes + strictSaverConfig.daily_kodi_kes;
  const homeUserSeed = userId || username || 'guest';
  const homeYesterdayTarget = computeDailyQuest({
    todayIso: homeYesterdayIso,
    baseNetFloorKes: strictSaverConfig.net_floor_kes,
    fixedExpensesKes: homeFixedExp,
    mode: strictSaverConfig.target_mode,
    minGrossKes: strictSaverConfig.flex_gross_min_kes,
    maxGrossKes: strictSaverConfig.flex_gross_max_kes,
    stepKes: strictSaverConfig.flex_step_kes,
    userSeed: homeUserSeed,
    workDaysPerWeek: strictSaverConfig.work_days_per_week,
    learnedPeakDay: flexSchedule?.learnedPeakDay || null,
  }).today.grossTargetKes;
  const homeYesterdayGross = (effectiveRiderLogs || [])
    .filter((l: any) => String(l.date || '').slice(0, 10) === homeYesterdayIso)
    .reduce((sum: number, l: any) => sum + Number(l.total_earned || 0), 0);
  const homeYesterdaySurplusKes = Math.max(0, Math.round(homeYesterdayGross - homeYesterdayTarget));
  const homeThisWeekMon = getMondayIso(todayIsoStr);

  const homeDailyQuest = computeDailyQuest({
    todayIso: todayIsoStr,
    baseNetFloorKes: strictSaverConfig.net_floor_kes,
    fixedExpensesKes: homeFixedExp,
    mode: strictSaverConfig.target_mode,
    minGrossKes: strictSaverConfig.flex_gross_min_kes,
    maxGrossKes: strictSaverConfig.flex_gross_max_kes,
    stepKes: strictSaverConfig.flex_step_kes,
    userSeed: homeUserSeed,
    rerollNonce: strictSaverConfig.daily_quest_date === todayIsoStr ? strictSaverConfig.daily_quest_nonce : 0,
    workDaysPerWeek: strictSaverConfig.work_days_per_week,
    learnedPeakDay: flexSchedule?.learnedPeakDay || null,
    isRevealedToday: strictSaverConfig.daily_quest_revealed_date === todayIsoStr,
    swappedTodayGrossKes: strictSaverConfig.daily_quest_swap_day === todayIsoStr ? strictSaverConfig.daily_quest_swap_target_gross : 0,
    swapsUsedThisWeek: strictSaverConfig.daily_quest_swap_week === homeThisWeekMon ? strictSaverConfig.daily_quest_swaps_used : 0,
    carryoverMode: strictSaverConfig.daily_quest_carryover_mode,
    yesterdaySurplusKes: homeYesterdaySurplusKes,
  });

  const html = renderFinanceDashboard({
    accounts: accs,
    transactions: txs,
    rider_logs: effectiveRiderLogs,
    notifications: smartNotifications,
    smart_intelligence: systemIntelligence,
    last_smart_batch: lastSmartBatch,
    sms_balance_drift: activeSmsDrift,
    smart_holding_pot: homeSmartHoldingPot,
    goals: goals || [],
    budgets: categoryBudgets,
    income_targets: incomeTargets,
    expense_targets: expenseTargets,
    category_budgets: categoryBudgets,
    category_breakdown: categoryBreakdown,
    debts: enrichedDebts,
    bills: bills || [],
    recurring_bills: reconciledRecurringBills,
    mmf_accounts: mmfAccounts,
    total_mmf_balance: totalMmfBalance,
    total_mmf_accrued_profit: totalMmfAccruedProfit,
    total_mmf_principal: totalMmfPrincipal,
    strict_saver_config: strictSaverConfig,
    daily_quest: homeDailyQuest,
    webhook_token_preview: getCookie(c, 'finatrack_wh_latest_token') || '',
    flex_schedule: flexSchedule,
    weekly_rest_days: weeklyRestDays,
    today_iso: todayIsoStr,
    allocation_rules: rules,
    total_balance: totalBalance,
    weekly_income: weeklyIncome,
    weekly_expenses: weeklyExpenses,
    monthly_income: monthlyIncome,
    monthly_expenses: monthlyExpenses,
    yearly_income: yearlyIncome,
    yearly_expenses: yearlyExpenses,
    net_savings: monthlyIncome - monthlyExpenses,
    total_monthly_passive_income: totalMonthlyPassive.toFixed(2),
    runway_status: runwayStatus,
    health_score: healthScore,
    ev_roi_stats: evRoiStats,
    today_shift_net: todayShiftNet,
    last_shift_net: lastShiftNet,
    pay_yourself_amount: payYourselfQueryAmt,
    unified_timeline: unifiedTimeline,
    usd_to_kes: USD_TO_KES,
    current_currency: userCurrency,
    has_quick_pin: Boolean(getCookie(c, 'finatrack_quick_pin_hash')),
    has_biometric: Boolean(getCookie(c, 'finatrack_biometric_cred')),
    toast,
    username,
    is_logged_in: isLoggedIn,
    active_profile: getActiveProfile(c),
  });

  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(html);
});

// ------------------------------------------------------------------------------
// 2. RIDER DASHBOARD (GET /rider)
// ------------------------------------------------------------------------------
app.get('/rider', async (c) => {
  const { supabase, userId, username, email, isLoggedIn } = await getRequestContext(c);
  const toast = c.req.query('toast') || '';

  let bikes: any[] = [];
  let logs: any[] = [];
  let accounts: any[] = [];
  let riderTxs: any[] = [];
  let maintenance: any[] = [];
  let compliance: any[] = [];
  let financing: any[] = [];
  let allocationRules: any[] = [];

  if (userId) {
    try {
      const [bikeRes, logRes, accRes, txRes, maintRes, compRes, finRes, ruleRes] = await Promise.all([
        supabase.from('bikes').select('*').eq('user_id', userId),
        supabase.from('rider_logs').select('*').eq('user_id', userId).order('date', { ascending: false }),
        supabase.from('accounts').select('*').eq('user_id', userId),
        supabase.from('transactions').select('id, rider_log_id, date, transaction_type, amount, category, description, account_id').eq('user_id', userId).order('date', { ascending: false }).limit(200),
        supabase.from('maintenance_schedules').select('*').eq('user_id', userId),
        supabase.from('compliance_deadlines').select('*').eq('user_id', userId),
        supabase.from('bike_financings').select('*').eq('user_id', userId),
        supabase.from('allocation_rules').select('*').eq('user_id', userId),
      ]);

      bikes = bikeRes?.data || [];
      logs = logRes?.data || [];
      accounts = accRes?.data || [];
      riderTxs = txRes?.data || [];
      maintenance = maintRes?.data || [];
      compliance = compRes?.data || [];
      financing = finRes?.data || [];
      allocationRules = ruleRes?.data || [];
    } catch (e) {
      bikes = [];
      logs = [];
      accounts = [];
      riderTxs = [];
      maintenance = [];
      compliance = [];
      financing = [];
      allocationRules = [];
    }
  } else {
    try {
      const [guestCompRes, guestLogsRes, guestMaintRes, guestAccRes, guestTxRes, guestBikesRes] = await Promise.all([
        supabase.from('compliance_deadlines').select('*').is('user_id', null),
        supabase.from('rider_logs').select('*').is('user_id', null).order('date', { ascending: false }),
        supabase.from('maintenance_schedules').select('*').is('user_id', null),
        supabase.from('accounts').select('*').is('user_id', null).order('created_at', { ascending: true }),
        supabase.from('transactions').select('id, rider_log_id, date, transaction_type, amount, category, description, account_id').is('user_id', null).order('date', { ascending: false }).limit(200),
        supabase.from('bikes').select('*').is('user_id', null),
      ]);
      compliance = guestCompRes?.data || [];
      logs = guestLogsRes?.data || [];
      maintenance = guestMaintRes?.data || [];
      accounts = guestAccRes?.data || [];
      riderTxs = guestTxRes?.data || [];
      bikes = guestBikesRes?.data || [];
    } catch (e) {
      compliance = [];
      logs = [];
      maintenance = [];
      accounts = [];
      riderTxs = [];
      bikes = [];
    }
  }

  const activeBikes = bikes;
  const rawShiftLogs = resolveEffectiveRiderLogs(c, logs);
  const accNameById = new Map<string, string>();
  for (const a of (accounts || [])) {
    if (a && a.id) accNameById.set(String(a.id), String(a.name || ''));
  }
  const shiftLogs = rawShiftLogs.map((l: any) => {
    const linkedTx = findShiftLinkedTransaction(l, riderTxs);
    const resolvedAccId = linkedTx?.account_id ? String(linkedTx.account_id) : (l.earnings_account_id ? String(l.earnings_account_id) : '');
    return {
      ...l,
      finance_synced: Boolean(linkedTx),
      synced_account_name: resolvedAccId ? (accNameById.get(resolvedAccId) || '') : '',
    };
  });
  const unsyncedShiftsCount = shiftLogs.filter((l: any) => !l.finance_synced).length;
  const odometerConfig = getOdometerConfig(c, shiftLogs);

  // Shift & Time Intelligence Engine (in KES)
  let totalHours = 0;
  let totalEarnedKes = 0;
  let totalExpensesKes = 0;

  const windowMap: Record<string, { label: string; hours: number; gross: number; net: number; count: number }> = {
    MORNING: { label: '🌅 Early Morning (05:00 – 11:00)', hours: 0, gross: 0, net: 0, count: 0 },
    LUNCH: { label: '🍲 Midday & Lunch (11:00 – 14:00)', hours: 0, gross: 0, net: 0, count: 0 },
    AFTERNOON: { label: '☀️ Afternoon Window (14:00 – 17:00)', hours: 0, gross: 0, net: 0, count: 0 },
    EVENING: { label: '🌆 Evening Rush (17:00 – 21:00)', hours: 0, gross: 0, net: 0, count: 0 },
    NIGHT: { label: '🌙 Late Night (21:00 – 05:00)', hours: 0, gross: 0, net: 0, count: 0 },
  };

  const dayMap: Record<number, { name: string; gross: number; count: number }> = {
    0: { name: 'Sunday', gross: 0, count: 0 },
    1: { name: 'Monday', gross: 0, count: 0 },
    2: { name: 'Tuesday', gross: 0, count: 0 },
    3: { name: 'Wednesday', gross: 0, count: 0 },
    4: { name: 'Thursday', gross: 0, count: 0 },
    5: { name: 'Friday', gross: 0, count: 0 },
    6: { name: 'Saturday', gross: 0, count: 0 },
  };

  for (const l of shiftLogs) {
    const hrs = Number(l.shift_hours || 8);
    const gross = Number(l.total_earned || 0);
    const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.maintenance_cost || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0);
    const net = gross - exp;

    totalHours += hrs;
    totalEarnedKes += gross;
    totalExpensesKes += exp;

    const win = classifyShiftWindow(l.start_time, l.end_time);
    if (windowMap[win.windowKey]) {
      windowMap[win.windowKey].hours += hrs;
      windowMap[win.windowKey].gross += gross;
      windowMap[win.windowKey].net += net;
      windowMap[win.windowKey].count += 1;
    }

    const d = new Date(l.date).getDay();
    if (dayMap[d]) {
      dayMap[d].gross += gross;
      dayMap[d].count += 1;
    }
  }

  const grossHourlyRate = totalHours > 0 ? (totalEarnedKes / totalHours).toFixed(2) : '0.00';
  const netHourlyRate = totalHours > 0 ? ((totalEarnedKes - totalExpensesKes) / totalHours).toFixed(2) : '0.00';

  // Best day computation
  let bestDayName = 'Friday';
  let bestDayAvg = 0;
  const dayAnalysis = Object.values(dayMap).map((d) => {
    const avg = d.count > 0 ? Math.round(d.gross / d.count) : 0;
    if (avg > bestDayAvg) {
      bestDayAvg = avg;
      bestDayName = d.name;
    }
    return {
      day_name: d.name,
      avg_earned: avg,
      avg_earned_display: avg.toLocaleString(),
      top_window: 'Evening (17:00 – 21:00)',
      is_best: false,
    };
  });
  dayAnalysis.forEach((d) => { if (d.day_name === bestDayName) d.is_best = true; });

  let topWindowName = 'Evening Rush (17:00 – 21:00)';
  let topWindowHourly = 0;
  const timeWindowAnalysis = Object.entries(windowMap).map(([_, w]) => {
    const gRate = w.hours > 0 ? Math.round(w.gross / w.hours) : 0;
    const nRate = w.hours > 0 ? Math.round(w.net / w.hours) : 0;
    const share = totalEarnedKes > 0 ? Math.round((w.gross / totalEarnedKes) * 100) : 0;
    if (gRate > topWindowHourly) {
      topWindowHourly = gRate;
      topWindowName = `${w.label} • Peak Ksh ${gRate.toLocaleString()}/hr`;
    }
    return {
      window_label: w.label,
      gross_hourly: gRate,
      net_hourly: nRate,
      share_pct: share,
      shifts_count: w.count,
    };
  });

  const timeIntelligence = {
    overall_avg_gross_hourly: grossHourlyRate,
    overall_avg_net_hourly: netHourlyRate,
    best_day: `${bestDayName} • Avg Ksh ${bestDayAvg.toLocaleString()} / shift`,
    best_time_window: topWindowName,
    time_window_analysis: timeWindowAnalysis,
    day_analysis: dayAnalysis,
    weekly_breakdown: [],
    monthly_breakdown: [],
  };

  const userCurrency = getCookie(c, 'finatrack_currency') === 'USD' ? 'USD' : 'Ksh';

  const primaryActiveBike = (activeBikes || []).find((b: any) => b.is_active === 1) || activeBikes[0] || null;
  const riderCloudPrefs = await loadUserPreferences(supabase, userId);
  const strictSaverConfig = getStrictSaverConfig(c, primaryActiveBike, riderCloudPrefs?.strict_saver_json);
  const platformRemittanceConfig = getPlatformRemittanceConfig(c);

  const paystackCfg = getPaystackConfig(c);
  const userIdentifier = email || (isLoggedIn ? username : '') || '';
  const isPaywalled = isUserPaywalled(userIdentifier, paystackCfg);

  const todayRiderIso = getNairobiTodayIso();
  const currentRiderDay = getNairobiCurrentDay();
  const riderDebts = resolveEffectiveSalariedLoans(c, []).map((d: any) => {
    const total = Number(d.total_amount || 0);
    const paid = Number(d.paid_amount || 0);
    const remaining = Math.max(0, total - paid);
    return {
      ...d,
      remaining,
      is_settled: d.status === 'PAID' || remaining === 0,
      danger_status: calculateDebtDeadline(d.due_at),
    };
  });
  const riderNotifications = buildSmartNotifications({
    todayIso: todayRiderIso,
    currentDay: currentRiderDay,
    riderLogs: shiftLogs,
    enrichedDebts: riderDebts,
    recurringBills: getRecurringBills(c),
    complianceDeadlines: resolveEffectiveComplianceDeadlines(c, compliance),
    odometerConfig,
    isRiderView: true,
  });

  const riderRestDays = getWeeklyRestDays(c);
  const { mondayIso: riderMonIso, sundayIso: riderSunIso } = getWeekBoundsIso(todayRiderIso);
  const riderWorkedDateSet = new Set<string>();
  for (const l of (shiftLogs || [])) {
    const lDate = String(l.date || '').slice(0, 10);
    if (lDate >= riderMonIso && lDate <= riderSunIso && Number(l.total_earned || 0) > 0) {
      riderWorkedDateSet.add(lDate);
    }
  }
  for (const t of (riderTxs || [])) {
    if (isTransferTransaction(t) || t.transaction_type !== 'INCOME') continue;
    const tDate = String(t.date || '').slice(0, 10);
    if (tDate >= riderMonIso && tDate <= riderSunIso && Number(t.amount || 0) > 0 && String(t.category || '').includes('Rider')) {
      riderWorkedDateSet.add(tDate);
    }
  }
  const riderWorkedDates = Array.from(riderWorkedDateSet);
  const riderFlexSchedule = analyzeFlexibleWorkWeek({
    todayIso: todayRiderIso,
    workDaysPerWeek: Number(strictSaverConfig?.work_days_per_week || 6),
    preferredOffDay: String(strictSaverConfig?.preferred_off_day || 'TUESDAY').toUpperCase(),
    explicitRestDays: riderRestDays,
    workedDatesThisWeek: riderWorkedDates,
    historicalRecords: shiftLogs || [],
  });

  const riderYesterdayIso = addDaysIso(todayRiderIso, -1);
  const riderFixedExp = strictSaverConfig.fuel_allowance_kes + strictSaverConfig.personal_expense_cap_kes + strictSaverConfig.daily_kodi_kes;
  const riderUserSeed = userId || username || 'guest';
  const riderYesterdayTarget = computeDailyQuest({
    todayIso: riderYesterdayIso,
    baseNetFloorKes: strictSaverConfig.net_floor_kes,
    fixedExpensesKes: riderFixedExp,
    mode: strictSaverConfig.target_mode,
    minGrossKes: strictSaverConfig.flex_gross_min_kes,
    maxGrossKes: strictSaverConfig.flex_gross_max_kes,
    stepKes: strictSaverConfig.flex_step_kes,
    userSeed: riderUserSeed,
    workDaysPerWeek: strictSaverConfig.work_days_per_week,
    learnedPeakDay: riderFlexSchedule?.learnedPeakDay || null,
  }).today.grossTargetKes;
  const riderYesterdayGross = (shiftLogs || [])
    .filter((l: any) => String(l.date || '').slice(0, 10) === riderYesterdayIso)
    .reduce((sum: number, l: any) => sum + Number(l.total_earned || 0), 0);
  const riderYesterdaySurplusKes = Math.max(0, Math.round(riderYesterdayGross - riderYesterdayTarget));
  const riderThisWeekMon = getMondayIso(todayRiderIso);

  const riderDailyQuest = computeDailyQuest({
    todayIso: todayRiderIso,
    baseNetFloorKes: strictSaverConfig.net_floor_kes,
    fixedExpensesKes: riderFixedExp,
    mode: strictSaverConfig.target_mode,
    minGrossKes: strictSaverConfig.flex_gross_min_kes,
    maxGrossKes: strictSaverConfig.flex_gross_max_kes,
    stepKes: strictSaverConfig.flex_step_kes,
    userSeed: riderUserSeed,
    rerollNonce: strictSaverConfig.daily_quest_date === todayRiderIso ? strictSaverConfig.daily_quest_nonce : 0,
    workDaysPerWeek: strictSaverConfig.work_days_per_week,
    learnedPeakDay: riderFlexSchedule?.learnedPeakDay || null,
    isRevealedToday: strictSaverConfig.daily_quest_revealed_date === todayRiderIso,
    swappedTodayGrossKes: strictSaverConfig.daily_quest_swap_day === todayRiderIso ? strictSaverConfig.daily_quest_swap_target_gross : 0,
    swapsUsedThisWeek: strictSaverConfig.daily_quest_swap_week === riderThisWeekMon ? strictSaverConfig.daily_quest_swaps_used : 0,
    carryoverMode: strictSaverConfig.daily_quest_carryover_mode,
    yesterdaySurplusKes: riderYesterdaySurplusKes,
  });

  const riderQuestStreak = computeQuestStreakAndChest({
    todayIso: todayRiderIso,
    riderLogs: shiftLogs || [],
    restDays: riderRestDays,
    dailyQuest: riderDailyQuest,
    baseNetFloorKes: strictSaverConfig.net_floor_kes,
    fixedExpensesKes: riderFixedExp,
    userSeed: riderUserSeed,
    learnedPeakDay: riderFlexSchedule?.learnedPeakDay || null,
  });

  const smartShiftDefaults = inferSmartShiftDefaults(shiftLogs || [], strictSaverConfig, primaryActiveBike, riderDailyQuest.today.grossTargetKes);
  const { entries: syncedBatchPot, config: syncedHoldingCfg } = await resolveEffectiveBatchPot(c, supabase, userId);
  const riderEffectiveRules = resolveEffectiveAllocationRules(c, allocationRules);
  const riderWeeklyKm = (shiftLogs || [])
    .filter((l: any) => String(l.date || '') >= riderMonIso)
    .reduce((s: number, l: any) => s + Number(l.kilometers ?? l.km_driven ?? 0), 0);
  const riderRecBills = getRecurringBills(c);
  const riderCurMonth = todayRiderIso.slice(0, 7);
  const riderUpcoming7DayBills = riderRecBills
    .filter((b: any) => !b.is_paid_this_month && b.last_paid_month !== riderCurMonth && (Number(b.due_day || 1) - currentRiderDay) >= -2 && (Number(b.due_day || 1) - currentRiderDay) <= 7)
    .reduce((s: number, b: any) => s + Number(b.amount || 0), 0);

  const riderSmartHoldingPot = computeSmartHoldingPot({
    batchPotEntries: syncedBatchPot,
    config: syncedHoldingCfg,
    accounts: accounts || [],
    allocationRules: riderEffectiveRules,
    platformOwedKes: platformRemittanceConfig.total_owed,
    weeklyKmDriven: riderWeeklyKm,
    upcoming7DayBillsKes: riderUpcoming7DayBills,
    todayIso: todayRiderIso,
  });

  const html = renderRiderDashboard({
    active_bike: primaryActiveBike,
    bikes: activeBikes,
    rider_logs: shiftLogs,
    unsynced_shifts_count: unsyncedShiftsCount,
    notifications: riderNotifications,
    odometer_config: odometerConfig,
    strict_saver_config: strictSaverConfig,
    daily_quest: riderDailyQuest,
    quest_streak: riderQuestStreak,
    flex_schedule: riderFlexSchedule,
    smart_shift_defaults: smartShiftDefaults,
    weekly_rest_days: riderRestDays,
    platform_remittance: platformRemittanceConfig,
    weekly_batch_pot: syncedBatchPot,
    smart_holding_pot: riderSmartHoldingPot,
    has_quick_pin: Boolean(getCookie(c, 'finatrack_quick_pin_hash')),
    has_biometric: Boolean(getCookie(c, 'finatrack_biometric_cred')),
    time_intelligence: timeIntelligence,
    maintenance_schedules: resolveEffectiveMaintenanceSchedules(c, maintenance),
    compliance_deadlines: resolveEffectiveComplianceDeadlines(c, compliance),
    roadside_incidents: getRoadsideIncidents(c),
    bike_financings: financing || [],
    ev_roi_stats: calculateEvRoiSavings(shiftLogs || []),
    allocation_rules: resolveEffectiveAllocationRules(c, allocationRules),
    accounts: accounts || [],
    toast,
    scorecard_week: String(c.req.query('scorecard_week') || '').toUpperCase(),
    usd_to_kes: USD_TO_KES,
    current_currency: userCurrency,
    today: todayRiderIso,
    username,
    email: userIdentifier,
    is_logged_in: isLoggedIn,
    active_profile: getActiveProfile(c),
    paystack_public_key: paystackCfg.publicKey,
    paystack_shift_fee_kes: paystackCfg.shiftFeeKes,
    is_paystack_paywalled: isPaywalled,
    paystack_server_configured: isPaystackServerConfigured(paystackCfg),
  });

  c.header('Cache-Control', 'no-cache, no-store, must-revalidate');
  return c.html(html);
});

// ------------------------------------------------------------------------------
// 3. AUTHENTICATION VIEWS
// ------------------------------------------------------------------------------
app.get('/login', (c) => {
  const toast = c.req.query('toast') || '';
  const hasQuickPin = Boolean(getCookie(c, 'finatrack_quick_pin_hash'));
  const hasBiometric = Boolean(getCookie(c, 'finatrack_biometric_cred'));
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(renderAuthView({ mode: 'login', toast, has_quick_pin: hasQuickPin, has_biometric: hasBiometric }));
});

app.get('/signup', (c) => {
  const toast = c.req.query('toast') || '';
  const hasQuickPin = Boolean(getCookie(c, 'finatrack_quick_pin_hash'));
  const hasBiometric = Boolean(getCookie(c, 'finatrack_biometric_cred'));
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(renderAuthView({ mode: 'signup', toast, has_quick_pin: hasQuickPin, has_biometric: hasBiometric }));
});

app.get('/auth', (c) => {
  const toast = c.req.query('toast') || '';
  const hasQuickPin = Boolean(getCookie(c, 'finatrack_quick_pin_hash'));
  const hasBiometric = Boolean(getCookie(c, 'finatrack_biometric_cred'));
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(renderAuthView({ mode: 'login', toast, has_quick_pin: hasQuickPin, has_biometric: hasBiometric }));
});

// ------------------------------------------------------------------------------
// 4. MAMA MBOGA & MICRO-SHOP DASHBOARD (GET /trader)
// ------------------------------------------------------------------------------
app.get('/trader', async (c) => {
  const { supabase, userId, username, isLoggedIn } = await getRequestContext(c);
  const toast = c.req.query('toast') || '';
  const traderCloudPrefs = await loadUserPreferences(supabase, userId);
  const traderConfig = getTraderConfig(c, traderCloudPrefs?.trader_config_json);
  const traderLogs = getSavedTraderLogs(c);
  const traderCredits = getSavedTraderCredits(c);
  const userCurrency = getCookie(c, 'finatrack_currency') === 'USD' ? 'USD' : 'Ksh';
  const todayTraderIso = getNairobiTodayIso();
  const minSales = traderConfig.flex_sales_min_kes || Math.max(1500, traderConfig.default_restock_kes + traderConfig.daily_profit_target - 500);
  const maxSales = Math.max(minSales, traderConfig.flex_sales_max_kes || minSales + 2000);
  const traderDailyQuest = computeDailyQuest({
    todayIso: todayTraderIso,
    baseNetFloorKes: traderConfig.daily_profit_target,
    fixedExpensesKes: traderConfig.default_restock_kes,
    mode: traderConfig.sales_target_mode === 'FIXED' ? 'FIXED' : 'FLEX_RANDOM',
    minGrossKes: minSales,
    maxGrossKes: maxSales,
    stepKes: 1,
    userSeed: `trader:${userId || username || 'guest'}`,
    rerollNonce: traderConfig.trader_quest_date === todayTraderIso ? Number(traderConfig.trader_quest_nonce || 0) : 0,
    isRevealedToday: traderConfig.trader_quest_revealed_date === todayTraderIso,
  });

  const html = renderTraderDashboard({
    username: username || 'Guest',
    is_logged_in: isLoggedIn,
    trader_config: traderConfig,
    trader_logs: traderLogs,
    trader_credits: traderCredits,
    trader_daily_quest: traderDailyQuest,
    toast,
    current_currency: userCurrency,
  });

  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(html);
});

// ------------------------------------------------------------------------------
// 5. SALARIED & PROFESSIONAL DASHBOARD (GET /salaried)
// ------------------------------------------------------------------------------
app.get('/salaried', async (c) => {
  const { supabase, userId, username, isLoggedIn } = await getRequestContext(c);
  const toast = c.req.query('toast') || '';
  const salariedConfig = getSalariedConfig(c);
  const userCurrency = getCookie(c, 'finatrack_currency') === 'USD' ? 'USD' : 'Ksh';

  let accounts: any[] = [];
  try {
    const accQuery = scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
    const { data: accData } = await accQuery.order('created_at', { ascending: true });
    accounts = (accData && accData.length > 0) ? accData : [];
  } catch (e) {
    accounts = [];
  }

  const { data: dbRules } = await scopeQueryByOwner(supabase.from('allocation_rules').select('*'), userId);
  const { data: dbDebts } = await scopeQueryByOwner(supabase.from('debts').select('*'), userId);
  const rules = resolveEffectiveAllocationRules(c, dbRules || []);
  const salariedLoans = resolveEffectiveSalariedLoans(c, dbDebts || []);

  const totalBal = (accounts || []).reduce((sum: number, a: any) => sum + Number(a.balance || 0), 0);

  const html = renderSalariedDashboard({
    username: username || 'Guest',
    is_logged_in: isLoggedIn,
    salaried_config: salariedConfig,
    total_balance: totalBal,
    toast,
    current_currency: userCurrency,
    accounts: accounts || [],
    allocation_rules: rules,
    salaried_loans: salariedLoans,
  });

  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(html);
});

// ------------------------------------------------------------------------------
// 6. UNIVERSAL PROFILE SWITCHER (POST /profile/switch)
// ------------------------------------------------------------------------------
app.post('/profile/switch', async (c) => {
  const body: any = await c.req.parseBody().catch(() => ({}));
  const rawMode = String(body['profile_mode'] || c.req.query('profile_mode') || 'RIDER').toUpperCase();
  const validMode: ProfileMode = (rawMode === 'TRADER' || rawMode === 'SALARIED') ? rawMode : 'RIDER';
  setActiveProfile(c, validMode);

  const profile = PROFILES[validMode];
  const targetRoute = profile.primaryRoute;
  const toastMsg = encodeURIComponent(`Switched to ${profile.label} Mode ${profile.icon}`);
  return c.redirect(`${targetRoute}?toast=${toastMsg}`, 303);
});

// Fallback GET /share-target handler when SW is not yet controlling the client
app.get('/share-target', (c) => {
  const title = sanitizeText(c.req.query('title') || '', 300);
  const text = sanitizeText(c.req.query('text') || '', 700);
  const sharedUrl = sanitizeText(c.req.query('url') || '', 300);
  const combined = [text, title, sharedUrl].filter(Boolean).join(' ').slice(0, 1000).trim();
  if (combined) {
    return c.redirect(`/?shared_text=${encodeURIComponent(combined)}#smart-autopilot-hub`, 303);
  }
  return c.redirect('/rider?auto_scan=1#live-shift-card', 303);
});

// ------------------------------------------------------------------------------
// 7. MOUNT ROUTE MODULES
// ------------------------------------------------------------------------------
app.route('/', financeRoutes);
app.route('/', riderRoutes);
app.route('/', traderRoutes);
app.route('/', salariedRoutes);
app.route('/', exportRoutes);
app.route('/', authRoutes);
app.route('/', webhookRoutes);

// Graceful Edge Error Boundary Handler
app.onError((err, c) => {
  console.error('⚠️ Finatrack Graceful Route Error Boundary:', err?.message || err);
  if (c.req.path === '/rider' && c.req.method === 'GET') {
    return c.html(renderRiderDashboard({
      active_bike: null,
      bikes: [],
      accounts: [],
      username: 'Guest',
      email: '',
      is_logged_in: false,
      active_profile: 'RIDER',
    }));
  }
  return c.redirect('/?toast=' + encodeURIComponent('Notice: Handled system error gracefully. All data safe.'), 303);
});

// Export for Cloudflare Pages / Workers & Local execution
export default app;
