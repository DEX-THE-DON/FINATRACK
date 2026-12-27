import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getRequestContext, scopeQueryByOwner } from '../db/supabase';
import { toDecimal, getNairobiTodayIso } from '../utils/math';
import { buildCookieOptions, parseSafeAmount, parseSafeDate, sanitizeRedirectPath, sanitizeText } from '../utils/security';
import { computeDailyQuest, DailyTargetMode } from '../utils/dailyQuest';
import { saveUserPreferences } from '../utils/userPrefs';
import { buildObligationsAlarmsIcs } from '../utils/riderTools';

export const traderRoutes = new Hono<{ Bindings: AppEnv }>();

export interface TraderCloseoutLog {
  id: string;
  user_id?: string;
  date: string;
  gross_sales: number;
  restock_fund: number;
  kanjo_fee: number;
  porter_fee: number;
  packaging_fee: number;
  airtime_fee: number;
  misc_fee: number;
  spoilage_kes?: number;
  total_expenses: number;
  net_profit: number;
  notes?: string;
  created_at: string;
}

export interface TraderCustomerCredit {
  id: string;
  user_id?: string;
  customer_name: string;
  phone?: string;
  items: string;
  amount: number;
  paid_amount: number;
  due_date?: string;
  status: 'UNPAID' | 'PAID' | 'PARTIAL';
  notes?: string;
  created_at: string;
}

export interface TraderConfig {
  daily_profit_target: number;
  default_restock_kes: number;
  stall_name: string;
  market_location: string;
  till_number: string;
  sales_target_mode?: DailyTargetMode;
  flex_sales_min_kes?: number;
  flex_sales_max_kes?: number;
  trader_quest_revealed_date?: string;
  trader_quest_nonce?: number;
  trader_quest_date?: string;
}

export function getSavedTraderLogs(c: any): TraderCloseoutLog[] {
  try {
    const raw = getCookie(c, 'finatrack_trader_logs') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveTraderLogsCookie(c: any, logs: TraderCloseoutLog[]): void {
  try {
    setCookie(c, 'finatrack_trader_logs', encodeURIComponent(JSON.stringify(logs.slice(0, 100))), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function getSavedTraderCredits(c: any): TraderCustomerCredit[] {
  try {
    const raw = getCookie(c, 'finatrack_trader_credits') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveTraderCreditsCookie(c: any, credits: TraderCustomerCredit[]): void {
  try {
    setCookie(c, 'finatrack_trader_credits', encodeURIComponent(JSON.stringify(credits.slice(0, 100))), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function getTraderConfig(c: any, cloudConfig?: Record<string, any> | null): TraderConfig {
  const defaults: TraderConfig = {
    daily_profit_target: 1000,
    default_restock_kes: 3000,
    stall_name: 'Mama Mboga Fresh Groceries',
    market_location: 'Marikiti / City Market',
    till_number: '',
    sales_target_mode: 'FLEX_RANDOM',
    flex_sales_min_kes: 3500,
    flex_sales_max_kes: 5500,
    trader_quest_revealed_date: '',
    trader_quest_nonce: 0,
    trader_quest_date: '',
  };
  let cookieParsed: Record<string, any> = {};
  try {
    const raw = getCookie(c, 'finatrack_trader_config') || '';
    if (raw) {
      cookieParsed = JSON.parse(decodeURIComponent(raw));
    }
  } catch (e) {}
  return {
    ...defaults,
    ...(cloudConfig && typeof cloudConfig === 'object' ? cloudConfig : {}),
    ...cookieParsed,
  };
}

export function saveTraderConfigCookie(c: any, config: TraderConfig): void {
  try {
    setCookie(c, 'finatrack_trader_config', encodeURIComponent(JSON.stringify(config)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

// ------------------------------------------------------------------------------
// 1. LOG DAILY MARKET / STALL CLOSEOUT
// ------------------------------------------------------------------------------
traderRoutes.post('/trader/closeout', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const date = parseSafeDate(body['date']);
  const grossSales = parseSafeAmount(body['gross_sales']);
  const restockFund = parseSafeAmount(body['restock_fund']);
  const kanjoFee = parseSafeAmount(body['kanjo_fee']);
  const porterFee = parseSafeAmount(body['porter_fee']);
  const packagingFee = parseSafeAmount(body['packaging_fee']);
  const airtimeFee = parseSafeAmount(body['airtime_fee']);
  const miscFee = parseSafeAmount(body['misc_fee']);
  const spoilageKes = parseSafeAmount(body['spoilage_kes']);
  const notes = sanitizeText(body['notes'], 300);

  const totalExpenses = kanjoFee + porterFee + packagingFee + airtimeFee + miscFee;
  // Pure Net = Gross Sales - (Inventory Restock Fund + Daily Operating Stall Expenses)
  const netProfit = toDecimal(grossSales).minus(restockFund).minus(totalExpenses).toNumber();

  const newLog: TraderCloseoutLog = {
    id: `trader-log-${Date.now()}`,
    user_id: userId || undefined,
    date,
    gross_sales: grossSales,
    restock_fund: restockFund,
    kanjo_fee: kanjoFee,
    porter_fee: porterFee,
    packaging_fee: packagingFee,
    airtime_fee: airtimeFee,
    misc_fee: miscFee,
    spoilage_kes: spoilageKes,
    total_expenses: totalExpenses,
    net_profit: netProfit,
    notes,
    created_at: new Date().toISOString(),
  };

  // 1. Persist to Cookie
  const savedLogs = getSavedTraderLogs(c);
  savedLogs.unshift(newLog);
  saveTraderLogsCookie(c, savedLogs);

  // 2. Also record as an income transaction for net profit into Till / Cash account
  try {
    const accQuery = scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
    const { data: accounts } = await accQuery.order('created_at', { ascending: true });
    const tillAcc = (accounts || []).find((a: any) => a.account_type === 'MOBILE_MONEY' || String(a.name || '').toLowerCase().includes('till') || a.account_type === 'CASH') || (accounts || [])[0];

    if (tillAcc && netProfit > 0) {
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: tillAcc.id,
        transaction_type: 'INCOME',
        category: 'Business Revenue',
        amount: netProfit,
        description: `Market Stall Daily Profit (${date}): Gross Ksh ${grossSales.toLocaleString()} - Restock Ksh ${restockFund.toLocaleString()} - Expenses Ksh ${totalExpenses.toLocaleString()}`,
        date,
      });
    }
  } catch (e) {}

  const config = getTraderConfig(c);
  const overflow = Math.max(0, netProfit - config.daily_profit_target);
  const toastMsg = overflow > 0
    ? `Soko closeout saved! Pure profit: Ksh ${netProfit.toLocaleString()} (Target Ksh ${config.daily_profit_target.toLocaleString()} + Ksh ${overflow.toLocaleString()} Overflow swept to MMF/Chama!)`
    : `Soko closeout saved! Pure profit: Ksh ${netProfit.toLocaleString()}`;

  return c.redirect(`/trader?toast=${encodeURIComponent(toastMsg)}`, 303);
});

// ------------------------------------------------------------------------------
// 2. DAFTARI YA MKOPO (CUSTOMER CREDIT TRACKING)
// ------------------------------------------------------------------------------
traderRoutes.post('/trader/credit/add', async (c) => {
  const { userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const customerName = sanitizeText(body['customer_name'], 120);
  const phone = sanitizeText(body['phone'], 30);
  const items = sanitizeText(body['items'], 200);
  const amount = parseSafeAmount(body['amount']);
  const dueDate = body['due_date'] ? parseSafeDate(body['due_date']) : '';
  const notes = sanitizeText(body['notes'], 300);

  if (!customerName || amount <= 0) {
    return c.redirect('/trader?toast=Please+enter+customer+name+and+valid+amount', 303);
  }

  const newCredit: TraderCustomerCredit = {
    id: `credit-${Date.now()}`,
    user_id: userId || undefined,
    customer_name: customerName,
    phone,
    items,
    amount,
    paid_amount: 0,
    due_date: dueDate || undefined,
    status: 'UNPAID',
    notes,
    created_at: new Date().toISOString(),
  };

  const savedCredits = getSavedTraderCredits(c);
  savedCredits.unshift(newCredit);
  saveTraderCreditsCookie(c, savedCredits);

  return c.redirect(`/trader?toast=${encodeURIComponent(`Daftari record added: ${customerName} owes Ksh ${amount.toLocaleString()}`)}`, 303);
});

traderRoutes.post('/trader/credit/settle/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const paidAmt = parseSafeAmount(body['amount']);

  const savedCredits = getSavedTraderCredits(c);
  const credit = savedCredits.find(cr => String(cr.id) === String(id));

  if (credit) {
    const settleAmt = paidAmt > 0 ? paidAmt : (credit.amount - credit.paid_amount);
    credit.paid_amount = Math.min(credit.amount, credit.paid_amount + settleAmt);
    credit.status = credit.paid_amount >= credit.amount ? 'PAID' : 'PARTIAL';
    saveTraderCreditsCookie(c, savedCredits);

    // Optionally credit Till / Cash account
    try {
      const accQuery = scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
      const { data: accounts } = await accQuery.order('created_at', { ascending: true });
      const cashAcc = (accounts || []).find((a: any) => a.account_type === 'MOBILE_MONEY' || a.account_type === 'CASH') || (accounts || [])[0];
      if (cashAcc && settleAmt > 0) {
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: cashAcc.id,
          transaction_type: 'INCOME',
          category: 'Customer Debt Repayment',
          amount: settleAmt,
          description: `Daftari ya Mkopo Payment: ${credit.customer_name} paid Ksh ${settleAmt.toLocaleString()}`,
          date: new Date().toISOString().slice(0, 10),
        });
      }
    } catch (e) {}

    return c.redirect(`/trader?toast=${encodeURIComponent(`Payment of Ksh ${settleAmt.toLocaleString()} recorded for ${credit.customer_name}!`)}`, 303);
  }

  return c.redirect('/trader?toast=Record+not+found', 303);
});

traderRoutes.post('/trader/credit/delete/:id', async (c) => {
  const id = c.req.param('id');
  let savedCredits = getSavedTraderCredits(c);
  savedCredits = savedCredits.filter(cr => String(cr.id) !== String(id));
  saveTraderCreditsCookie(c, savedCredits);
  return c.redirect('/trader?toast=Record+removed', 303);
});

// ------------------------------------------------------------------------------
// 3. UPDATE TRADER CONFIG
// ------------------------------------------------------------------------------
traderRoutes.post('/trader/config', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const current = getTraderConfig(c);

  const dailyProfitTarget = parseSafeAmount(body['daily_profit_target'], { fallback: current.daily_profit_target }) || current.daily_profit_target;
  const defaultRestock = parseSafeAmount(body['default_restock_kes'], { fallback: current.default_restock_kes }) || current.default_restock_kes;
  const minSales = Math.max(500, Math.round(parseSafeAmount(body['flex_sales_min_kes'], { min: 500, max: 500000, fallback: current.flex_sales_min_kes || Math.max(1500, defaultRestock + dailyProfitTarget - 500) })));
  const maxSales = Math.max(minSales, Math.round(parseSafeAmount(body['flex_sales_max_kes'], { min: minSales, max: 1000000, fallback: current.flex_sales_max_kes || (minSales + 2000) })));
  const rawMode = String(body['sales_target_mode'] || current.sales_target_mode || 'FLEX_RANDOM').toUpperCase();

  const updated: TraderConfig = {
    ...current,
    daily_profit_target: dailyProfitTarget,
    default_restock_kes: defaultRestock,
    stall_name: sanitizeText(body['stall_name'] || current.stall_name, 100) || current.stall_name,
    market_location: sanitizeText(body['market_location'] || current.market_location, 100) || current.market_location,
    till_number: sanitizeText(body['till_number'], 30),
    sales_target_mode: rawMode === 'FIXED' ? 'FIXED' : 'FLEX_RANDOM',
    flex_sales_min_kes: minSales,
    flex_sales_max_kes: maxSales,
  };

  saveTraderConfigCookie(c, updated);
  await saveUserPreferences(supabase, userId, { trader_config_json: updated });
  return c.redirect('/trader?toast=Stall+and+Soko+settings+updated+successfully', 303);
});

// ------------------------------------------------------------------------------
// 4. TRADER MYSTERY SALES CARD ACTIONS (reveal / reroll / toggle_mode)
// ------------------------------------------------------------------------------
traderRoutes.post('/trader/daily-quest/reroll', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const action = String(body['action'] || 'reroll').trim().toLowerCase();
  const returnTo = sanitizeRedirectPath(body['redirect_to'], '/trader');
  const todayIso = getNairobiTodayIso();
  const current = getTraderConfig(c);

  let nextMode: DailyTargetMode = current.sales_target_mode === 'FIXED' ? 'FIXED' : 'FLEX_RANDOM';
  let nextRevealed = current.trader_quest_revealed_date || '';
  let nextDate = current.trader_quest_date || '';
  let nextNonce = Number(current.trader_quest_nonce || 0);

  if (action === 'toggle_mode') {
    nextMode = nextMode === 'FLEX_RANDOM' ? 'FIXED' : 'FLEX_RANDOM';
  } else if (action === 'reveal') {
    nextMode = 'FLEX_RANDOM';
    nextRevealed = todayIso;
  } else {
    nextMode = 'FLEX_RANDOM';
    nextNonce = nextDate === todayIso ? nextNonce + 1 : 1;
    nextDate = todayIso;
    nextRevealed = todayIso;
  }

  const updated: TraderConfig = {
    ...current,
    sales_target_mode: nextMode,
    trader_quest_revealed_date: nextRevealed,
    trader_quest_date: nextDate,
    trader_quest_nonce: nextNonce,
  };

  saveTraderConfigCookie(c, updated);
  await saveUserPreferences(supabase, userId, { trader_config_json: updated });

  const minSales = updated.flex_sales_min_kes || Math.max(1500, updated.default_restock_kes + updated.daily_profit_target - 500);
  const maxSales = Math.max(minSales, updated.flex_sales_max_kes || minSales + 2000);
  const rolled = computeDailyQuest({
    todayIso,
    baseNetFloorKes: updated.daily_profit_target,
    fixedExpensesKes: updated.default_restock_kes,
    mode: nextMode,
    minGrossKes: minSales,
    maxGrossKes: maxSales,
    stepKes: 1,
    userSeed: `trader:${userId || 'guest'}`,
    rerollNonce: nextDate === todayIso ? nextNonce : 0,
    isRevealedToday: nextRevealed === todayIso,
  });

  const msg = action === 'reveal'
    ? `🎴 Soko Mystery Sales Card flipped: Ksh ${rolled.today.grossTargetKes.toLocaleString()}!`
    : action === 'toggle_mode'
      ? nextMode === 'FIXED'
        ? `🔒 Trader target switched to Fixed: Ksh ${rolled.today.grossTargetKes.toLocaleString()}/day`
        : `🎴 Trader Mystery Sales Deck ON (Ksh ${minSales.toLocaleString()}–${maxSales.toLocaleString()})`
      : `🎲 New Soko Sales Quest: Ksh ${rolled.today.grossTargetKes.toLocaleString()} (${rolled.today.tierIcon} ${rolled.today.tierBadge})!`;

  const sep = returnTo.includes('?') ? '&' : '?';
  return c.redirect(`${returnTo}${sep}toast=${encodeURIComponent(msg)}`, 303);
});

// Download recurring Trader Stall & Credit follow-up phone alarms (.ics)
traderRoutes.get('/trader/alarms.ics', async (c) => {
  const credits = getSavedTraderCredits(c)
    .filter((cr: any) => String(cr.status || '').toUpperCase() !== 'PAID')
    .map((cr: any) => ({
      name: cr.customer_name || 'Customer Credit',
      amount: Number(cr.amount || 0),
      due_date: cr.due_date,
      debt_type: 'OWED_TO_ME',
    }));

  let baseUrl = 'https://finatrack.pages.dev/trader';
  try {
    baseUrl = `${new URL(c.req.url).origin}/trader`;
  } catch {}

  const ics = buildObligationsAlarmsIcs({
    loans: credits,
    traderMode: true,
    baseUrl,
  });

  return c.body(ics, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'attachment; filename="finatrack-trader-alarms.ics"',
    'Cache-Control': 'no-store',
  });
});

