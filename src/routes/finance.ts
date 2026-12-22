import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getRequestContext, inMemoryStore, scopeQueryByOwner } from '../db/supabase';
import {
  ALL_USER_DATA_COOKIES,
  buildCookieOptions,
  checkRateLimit,
  getClientIp,
  parseSafeAmount,
  parseSafeDate,
  parseSafeInt,
  sanitizeRedirectPath,
  sanitizeText,
} from '../utils/security';
import {
  toDecimal,
  calculateMonthlyYield,
  calculateDailyYield,
  calculateBankMmfYieldBreakdown,
  inferKenyanInstitutionRate,
  allocateWaterfallSplit,
  allocateGoalSubSplits,
  calculateBudgetPace,
  formatMoney,
  calculateEmergencyRunway,
  calculateFinancialHealthScore,
  sortTransactionsLatestFirst,
  isTransferTransaction
} from '../utils/math';
import { parseMultipleMpesaMessages } from '../utils/mpesa';
import { buildObligationsAlarmsIcs } from '../utils/riderTools';
import { parseMultipleBankMessages } from '../utils/bankSms';
import { parseSmartCommand, inferSmartBillCategory, filterDuplicateSmsEntries } from '../utils/smartEngine';
import { renderFinancialStatement } from '../views/statementView';
import { Decimal } from 'decimal.js';
import { getStrictSaverConfig, saveStrictSaverConfigCookie, getSavedRiderLogs, saveRiderLogsCookie, toggleRestDay } from './rider';
import { getSavedSalariedLoans, resolveEffectiveSalariedLoans, saveSalariedLoansCookie, SalariedLoanRecord, extractLoanDescriptionMeta, encodeLoanDescriptionMeta, applyLoanAccountDelta } from './salaried';

export const financeRoutes = new Hono<{ Bindings: AppEnv }>();

export function getSavedGoalSplits(c: any): Record<string, number> {
  try {
    const raw = getCookie(c, 'finatrack_goal_splits');
    if (raw) return JSON.parse(decodeURIComponent(raw));
    const cookieHeader = c.req?.header('cookie') || '';
    const match = cookieHeader.match(/finatrack_goal_splits=([^;]+)/);
    if (match) return JSON.parse(decodeURIComponent(match[1]));
  } catch (e) {}
  return {};
}

export type GoalHorizon = 'SHORT_TERM' | 'LONG_TERM';

export function getSavedGoalHorizons(c: any): Record<string, GoalHorizon> {
  try {
    const raw = getCookie(c, 'finatrack_goal_horizons');
    if (raw) return JSON.parse(decodeURIComponent(raw));
    const cookieHeader = c.req?.header('cookie') || '';
    const match = cookieHeader.match(/finatrack_goal_horizons=([^;]+)/);
    if (match) return JSON.parse(decodeURIComponent(match[1]));
  } catch (e) {}
  return {};
}

export function saveGoalHorizonsCookie(c: any, horizons: Record<string, GoalHorizon>): void {
  try {
    setCookie(c, 'finatrack_goal_horizons', encodeURIComponent(JSON.stringify(horizons)), buildCookieOptions(c, {
      maxAge: 31536000,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function resolveGoalHorizon(goal: any, savedHorizons: Record<string, GoalHorizon> = {}): GoalHorizon {
  if (!goal) return 'SHORT_TERM';
  const explicit =
    savedHorizons[String(goal.id || '')] ||
    savedHorizons[String(goal.title || '')] ||
    goal.horizon;
  if (explicit === 'SHORT_TERM' || explicit === 'LONG_TERM') {
    return explicit;
  }
  if (goal.target_date) {
    const targetMs = Date.parse(String(goal.target_date).slice(0, 10));
    const nowMs = Date.parse(new Date().toISOString().slice(0, 10));
    if (!isNaN(targetMs)) {
      const diffDays = Math.round((targetMs - nowMs) / 86400000);
      return diffDays <= 185 ? 'SHORT_TERM' : 'LONG_TERM';
    }
  }
  const titleStr = String(goal.title || '').toLowerCase();
  if (/malindi|vacation|resort|emergency|shield|land|plot|house|home build|car|vehicle|bike upgrade|pension|retire|college|university/i.test(titleStr)) {
    return 'LONG_TERM';
  }
  if (/tire|tube|phone|gas|cooker|helmet|school|exam|rent|insurance|service|repair|festive|december|christmas|sofa|tv/i.test(titleStr)) {
    return 'SHORT_TERM';
  }
  const targetAmt = Number(goal.target_amount || 0);
  return targetAmt > 30000 ? 'LONG_TERM' : 'SHORT_TERM';
}

export const DEFAULT_ALLOCATION_RULES = [
  { id: 'rule-1', bucket_name: 'Ziidi MMF (Safaricom)', target_type: 'ACCOUNT', target_id: null, percentage: 20.0, icon: '📈', is_active: 1 },
  { id: 'rule-2', bucket_name: 'Lock / Sacco Savings', target_type: 'ACCOUNT', target_id: null, percentage: 20.0, icon: '🔒', is_active: 1 },
  { id: 'rule-3', bucket_name: 'Savings Goals', target_type: 'GOAL', target_id: null, percentage: 15.0, icon: '🎯', is_active: 1 },
  { id: 'rule-4', bucket_name: 'Recurring Bills Reserve', target_type: 'ACCOUNT', target_id: null, percentage: 15.0, icon: '⚡', is_active: 1 },
  { id: 'rule-5', bucket_name: 'Daily Living Expenses', target_type: 'CASH', target_id: null, percentage: 30.0, icon: '💵', is_active: 1 }
];

export const SPLIT_RATIO_PRESETS: Record<string, { label: string; rules: any[] }> = {
  PAY_YOURSELF_FLEET: {
    label: '30-20-15-10-25 Pay Yourself First + Fleet Formula',
    rules: [
      { id: 'rule-pyf-1', bucket_name: 'Pay Yourself #1: Ziidi / Britam MMF', target_type: 'ACCOUNT', target_id: null, percentage: 15.0, icon: '👑', is_active: 1 },
      { id: 'rule-pyf-2', bucket_name: 'Pay Yourself #2: Lock / Sacco Savings', target_type: 'ACCOUNT', target_id: null, percentage: 15.0, icon: '🔒', is_active: 1 },
      { id: 'rule-pyf-3', bucket_name: 'Savings Goals (Malindi & Home)', target_type: 'GOAL', target_id: null, percentage: 20.0, icon: '🎯', is_active: 1 },
      { id: 'rule-pyf-4', bucket_name: 'Recurring Bills & Rent Reserve', target_type: 'BILL', target_id: null, percentage: 15.0, icon: '⚡', is_active: 1 },
      { id: 'rule-pyf-5', bucket_name: 'Fleet Service & Docs Reserve', target_type: 'ACCOUNT', target_id: null, percentage: 10.0, icon: '🛠️', is_active: 1 },
      { id: 'rule-pyf-6', bucket_name: 'Daily Living & Personal Pocket', target_type: 'CASH', target_id: null, percentage: 25.0, icon: '💵', is_active: 1 },
    ],
  },
  AGGRESSIVE_WEALTH: {
    label: '40-20-15-25 Aggressive Wealth Formula',
    rules: [
      { id: 'rule-agg-1', bucket_name: 'Pay Yourself #1: Ziidi / Britam MMF', target_type: 'ACCOUNT', target_id: null, percentage: 25.0, icon: '👑', is_active: 1 },
      { id: 'rule-agg-2', bucket_name: 'Pay Yourself #2: Lock / Sacco Savings', target_type: 'ACCOUNT', target_id: null, percentage: 15.0, icon: '🔒', is_active: 1 },
      { id: 'rule-agg-3', bucket_name: 'Savings Goals (Malindi & Home)', target_type: 'GOAL', target_id: null, percentage: 20.0, icon: '🎯', is_active: 1 },
      { id: 'rule-agg-4', bucket_name: 'Bills & Fleet Maintenance Reserve', target_type: 'ACCOUNT', target_id: null, percentage: 15.0, icon: '⚡', is_active: 1 },
      { id: 'rule-agg-5', bucket_name: 'Daily Living & Personal Pocket', target_type: 'CASH', target_id: null, percentage: 25.0, icon: '💵', is_active: 1 },
    ],
  },
  DEBT_CRUSHER: {
    label: '20-20-15-15-30 Debt Crusher Formula',
    rules: [
      { id: 'rule-dc-1', bucket_name: 'Pay Yourself First (MMF / Sacco)', target_type: 'ACCOUNT', target_id: null, percentage: 20.0, icon: '👑', is_active: 1 },
      { id: 'rule-dc-2', bucket_name: 'Loan / Debt Crusher Payoff', target_type: 'DEBT', target_id: null, percentage: 20.0, icon: '💳', is_active: 1 },
      { id: 'rule-dc-3', bucket_name: 'Savings Goals (Malindi & Home)', target_type: 'GOAL', target_id: null, percentage: 15.0, icon: '🎯', is_active: 1 },
      { id: 'rule-dc-4', bucket_name: 'Bills & Fleet Maintenance Reserve', target_type: 'ACCOUNT', target_id: null, percentage: 15.0, icon: '⚡', is_active: 1 },
      { id: 'rule-dc-5', bucket_name: 'Daily Living & Personal Pocket', target_type: 'CASH', target_id: null, percentage: 30.0, icon: '💵', is_active: 1 },
    ],
  },
  DEFAULT_5: {
    label: '20-20-15-15-30 Classic 5 Buckets',
    rules: DEFAULT_ALLOCATION_RULES,
  },
};

export function getSavedAllocationRules(c: any): any[] | null {
  try {
    const raw = getCookie(c, 'finatrack_allocation_rules');
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    const cookieHeader = c.req?.header('cookie') || '';
    const match = cookieHeader.match(/finatrack_allocation_rules=([^;]+)/);
    if (match) {
      const parsed = JSON.parse(decodeURIComponent(match[1]));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  return null;
}

export function saveAllocationRulesCookie(c: any, rules: any[]) {
  try {
    const clean = (rules || []).map((r: any, idx: number) => ({
      id: String(r.id || `rule-${idx + 1}`),
      bucket_name: String(r.bucket_name || 'Custom Option').trim(),
      icon: String(r.icon || '💰').trim() || '💰',
      percentage: Number(r.percentage ?? 0),
      target_type: String(r.target_type || 'CASH').trim(),
      target_id: r.target_id ? String(r.target_id).trim() : null,
      is_active: 1,
    }));
    setCookie(c, 'finatrack_allocation_rules', encodeURIComponent(JSON.stringify(clean)), buildCookieOptions(c, {
      maxAge: 31536000,
      httpOnly: false,
    }));
  } catch (e) {}
}

export function resolveEffectiveAllocationRules(c: any, dbRules: any[] | null | undefined): any[] {
  const cookieRules = getSavedAllocationRules(c);
  if (cookieRules && cookieRules.length > 0) {
    if (dbRules && dbRules.length > 0) {
      const dbByName = new Map(dbRules.map((d: any) => [String(d.bucket_name || '').toLowerCase(), d]));
      const dbById = new Map(dbRules.map((d: any) => [String(d.id), d]));
      return cookieRules.map((cr: any) => {
        const matched = dbById.get(String(cr.id)) || dbByName.get(String(cr.bucket_name || '').toLowerCase());
        return {
          ...cr,
          id: matched?.id ? String(matched.id) : String(cr.id),
          target_id: cr.target_id || matched?.target_id || null,
        };
      });
    }
    return cookieRules;
  }
  if (dbRules && dbRules.length > 0) {
    return dbRules;
  }
  return DEFAULT_ALLOCATION_RULES.map(r => ({ ...r }));
}

function isValidUuid(val: string | null | undefined): boolean {
  return Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val).trim()));
}

const DEFAULT_USD_KES_RATE = 129.0;

function getExchangeRate(): number {
  return DEFAULT_USD_KES_RATE;
}

// ------------------------------------------------------------------------------
// MMF & BANK DAILY INTEREST ENGINE (BRITAM / ZIIDI / SANLAM / BANK DAILY ACCRUAL)
// ------------------------------------------------------------------------------
export interface MmfAccountSetting {
  rate_p_a?: number;
  apply_wht_15?: boolean; // Kenyan 15% Withholding Tax on MMF/Bank interest (default: true)
  auto_daily_accrual?: boolean; // Automatically add daily interest every day like banks/MMFs (default: true)
  last_accrued_date?: string; // YYYY-MM-DD
  balance_override?: number;
  accrued_logs?: Array<{
    id: string;
    date: string;
    amount: number;
    gross_amount?: number;
    wht_tax?: number;
    description: string;
  }>;
}

export function getSavedMmfSettings(c: any): Record<string, MmfAccountSetting> {
  try {
    const raw = getCookie(c, 'finatrack_mmf_settings');
    if (raw) return JSON.parse(decodeURIComponent(raw));
    const cookieHeader = c.req?.header('cookie') || '';
    const match = cookieHeader.match(/finatrack_mmf_settings=([^;]+)/);
    if (match) return JSON.parse(decodeURIComponent(match[1]));
  } catch (e) {}
  return {};
}

export function saveMmfSettingsCookie(c: any, settings: Record<string, MmfAccountSetting>): void {
  try {
    setCookie(c, 'finatrack_mmf_settings', encodeURIComponent(JSON.stringify(settings)), buildCookieOptions(c, {
      maxAge: 31536000,
      httpOnly: true,
    }));
  } catch (e) {}
}

// ------------------------------------------------------------------------------
// ACCOUNTS CRUD
// ------------------------------------------------------------------------------
financeRoutes.post('/accounts/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const name = sanitizeText(body['name'], 100);
  if (!name) {
    return c.redirect('/?toast=Please+enter+a+valid+account+name', 303);
  }
  const accountNumber = body['account_number'] ? sanitizeText(body['account_number'], 60) : null;
  const accountType = sanitizeText(body['account_type'] || 'BANK', 30).toUpperCase();
  const rawRate = parseSafeAmount(body['interest_rate_p_a'], { min: 0, max: 100 });
  const inferred = inferKenyanInstitutionRate(name, accountType, rawRate);
  const interestRate = rawRate > 0 ? rawRate : inferred.ratePa;
  const finalBalance = parseSafeAmount(body['balance'], { min: 0 });

  const { data: createdAcc, error } = await supabase.from('accounts').insert({
    ...(userId ? { user_id: userId } : {}),
    name,
    account_number: accountNumber,
    account_type: accountType,
    interest_rate_p_a: interestRate,
    balance: finalBalance,
  }).select().single();

  if (error) {
    console.error('Failed to create account:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to create account. Please try again.')}`, 303);
  }

  if (createdAcc && createdAcc.id && interestRate > 0) {
    const mmfSettings = getSavedMmfSettings(c);
    mmfSettings[String(createdAcc.id)] = {
      ...(mmfSettings[String(createdAcc.id)] || {}),
      rate_p_a: interestRate,
      apply_wht_15: true,
      auto_daily_accrual: true,
    };
    saveMmfSettingsCookie(c, mmfSettings);
  }

  return c.redirect('/?toast=Account+created+successfully#mmf-card', 303);
});

financeRoutes.post('/accounts/update/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const name = sanitizeText(body['name'], 100);
  if (!name) {
    return c.redirect('/?toast=Please+enter+a+valid+account+name', 303);
  }
  const accountNumber = body['account_number'] ? sanitizeText(body['account_number'], 60) : null;
  const accountType = sanitizeText(body['account_type'] || 'BANK', 30).toUpperCase();
  const rawRate = parseSafeAmount(body['interest_rate_p_a'], { min: 0, max: 100 });
  const inferred = inferKenyanInstitutionRate(name, accountType, rawRate);
  const interestRate = rawRate > 0 ? rawRate : inferred.ratePa;
  const finalBalance = parseSafeAmount(body['balance'], { min: 0 });

  const { error } = await scopeQueryByOwner(
    supabase.from('accounts').update({
      name,
      account_number: accountNumber,
      account_type: accountType,
      interest_rate_p_a: interestRate,
      balance: finalBalance,
      updated_at: new Date().toISOString(),
    }).eq('id', id),
    userId
  );

  const mmfSettings = getSavedMmfSettings(c);
  mmfSettings[String(id)] = {
    ...(mmfSettings[String(id)] || {}),
    rate_p_a: interestRate,
    balance_override: finalBalance,
  };
  saveMmfSettingsCookie(c, mmfSettings);

  if (error) {
    console.error('Failed to update account:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Account rate/balance saved locally.')}#mmf-card`, 303);
  }

  // Keep Rider Hub Strict Saver account in 100% sync if this account is linked
  try {
    const curStrict = getStrictSaverConfig(c);
    if (String(curStrict.savings_account_id) === String(id)) {
      saveStrictSaverConfigCookie(c, {
        ...curStrict,
        savings_account_name: name,
        starting_savings_balance: finalBalance,
      });
    }
  } catch (e) {}

  return c.redirect('/?toast=Account+updated+successfully', 303);
});

financeRoutes.post('/accounts/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');

  // Decouple any linked allocation rules or bills owned by current user
  await scopeQueryByOwner(supabase.from('allocation_rules').update({ target_id: null }).eq('target_id', id), userId);
  await scopeQueryByOwner(supabase.from('bills').update({ payment_account_id: null }).eq('payment_account_id', id), userId);

  // If deleted account is linked in Strict Saver, clear it
  try {
    const curStrict = getStrictSaverConfig(c);
    if (String(curStrict.savings_account_id) === String(id)) {
      saveStrictSaverConfigCookie(c, {
        ...curStrict,
        savings_account_id: '',
        savings_account_name: 'Strict Savings Account',
      });
    }
  } catch (e) {}

  const { error } = await scopeQueryByOwner(supabase.from('accounts').delete().eq('id', id), userId);
  if (error) {
    console.error('Failed to delete account:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to delete account.')}`, 303);
  }
  return c.redirect('/?toast=Account+deleted+successfully', 303);
});

financeRoutes.post('/accounts/interest/config/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();

  const ratePa = parseSafeAmount(body['interest_rate_p_a'] ?? 12.0, { min: 0, max: 100, fallback: 12.0 });
  const applyWht15 = body['apply_wht_15'] === '1' || body['apply_wht_15'] === 'on' || body['apply_wht_15'] === 'true';
  const autoDaily = body['auto_daily_accrual'] === '1' || body['auto_daily_accrual'] === 'on' || body['auto_daily_accrual'] === 'true';
  const balanceInput = body['balance'] !== undefined && body['balance'] !== '' ? parseSafeAmount(body['balance'], { min: 0 }) : undefined;

  const { data: ownedAcc } = await scopeQueryByOwner(supabase.from('accounts').select('id').eq('id', id), userId).single();
  if (!ownedAcc) {
    return c.redirect('/?toast=Account+not+found#mmf-card', 303);
  }

  try {
    const updatePayload: any = {
      interest_rate_p_a: ratePa,
      updated_at: new Date().toISOString(),
    };
    if (balanceInput !== undefined) {
      updatePayload.balance = balanceInput;
    }
    await scopeQueryByOwner(supabase.from('accounts').update(updatePayload).eq('id', id), userId);
  } catch (e) {}

  const mmfSettings = getSavedMmfSettings(c);
  mmfSettings[String(id)] = {
    ...(mmfSettings[String(id)] || {}),
    rate_p_a: ratePa,
    apply_wht_15: applyWht15,
    auto_daily_accrual: autoDaily,
    ...(balanceInput !== undefined ? { balance_override: balanceInput } : {}),
  };
  saveMmfSettingsCookie(c, mmfSettings);

  return c.redirect(
    `/?toast=${encodeURIComponent(`✅ Bank/MMF Interest updated: ${ratePa}% p.a. (${applyWht15 ? '15% KRA WHT deducted -> ' + (ratePa * 0.85).toFixed(2) + '% Net' : 'Net Rate'}) • Auto-Daily Accrual: ${autoDaily ? 'ON' : 'OFF'}`)}#mmf-card`,
    303
  );
});

financeRoutes.post('/accounts/interest/backfill/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const days = parseSafeInt(body['days'] ?? 7, { min: 1, max: 90, fallback: 7 });

  const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', id), userId).single();
  if (!acc) {
    return c.redirect('/?toast=Account+not+found#mmf-card', 303);
  }

  const mmfSettings = getSavedMmfSettings(c);
  const curSetting = mmfSettings[String(id)] || {};
  const inferred = inferKenyanInstitutionRate(acc.name, acc.account_type, curSetting.rate_p_a ?? acc.interest_rate_p_a);
  const grossRate = curSetting.rate_p_a ?? (Number(acc.interest_rate_p_a) > 0 ? Number(acc.interest_rate_p_a) : inferred.ratePa);
  const applyWht15 = curSetting.apply_wht_15 !== undefined ? curSetting.apply_wht_15 : true;
  const netRate = applyWht15 ? grossRate * 0.85 : grossRate;
  const dailyNetFactor = netRate / 100 / 365;

  let runningBal = Number(curSetting.balance_override ?? acc.balance ?? 0);
  if (runningBal <= 0 || grossRate <= 0) {
    return c.redirect('/?toast=Ensure+account+has+a+positive+balance+and+interest+rate#mmf-card', 303);
  }

  let totalAddedNet = 0;
  const newLogs = [...(curSetting.accrued_logs || [])];
  const txRows: any[] = [];
  const todayObj = new Date();

  for (let d = days - 1; d >= 0; d--) {
    const dt = new Date(todayObj.getTime() - d * 86400000);
    const dateStr = dt.toISOString().slice(0, 10);
    const dayGross = Number(((runningBal * (grossRate / 100)) / 365).toFixed(2));
    const dayNet = Number((runningBal * dailyNetFactor).toFixed(2));
    const dayTax = Number(Math.max(0, dayGross - dayNet).toFixed(2));

    if (dayNet > 0) {
      runningBal = Number((runningBal + dayNet).toFixed(2));
      totalAddedNet = Number((totalAddedNet + dayNet).toFixed(2));
      const desc = `Daily MMF/Bank Interest (${acc.name} @ ${grossRate}% p.a.${applyWht15 ? ` -> Net +Ksh ${dayNet.toFixed(2)} after 15% WHT` : ''})`;
      newLogs.unshift({
        id: `mmf-int-${id}-${dateStr}-${d}`,
        date: dateStr,
        amount: dayNet,
        gross_amount: dayGross,
        wht_tax: dayTax,
        description: desc,
      });
    }
  }

  try {
    await scopeQueryByOwner(supabase.from('accounts').update({ balance: runningBal, interest_rate_p_a: grossRate }).eq('id', id), userId);
  } catch (e) {}

  mmfSettings[String(id)] = {
    ...curSetting,
    rate_p_a: grossRate,
    apply_wht_15: applyWht15,
    auto_daily_accrual: true,
    last_accrued_date: todayObj.toISOString().slice(0, 10),
    balance_override: runningBal,
    accrued_logs: newLogs.slice(0, 35),
  };
  saveMmfSettingsCookie(c, mmfSettings);

  return c.redirect(
    `/?toast=${encodeURIComponent(`📈 Compounded & added ${days} day(s) of daily interest (+Ksh ${totalAddedNet.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Net) to ${acc.name}!`)}#mmf-card`,
    303
  );
});

financeRoutes.post('/accounts/interest/log/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  let body: any = {};
  try {
    body = await c.req.parseBody();
  } catch (e) {
    body = {};
  }

  const customAmt = parseSafeAmount(body['amount']);
  const period = sanitizeText(body['period'] || (customAmt > 0 ? 'custom' : 'daily'), 20).toLowerCase();
  const txDate = parseSafeDate(body['date']);
  const notes = sanitizeText(body['notes'], 200);

  const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', id), userId).single();
  if (acc) {
    const mmfSettings = getSavedMmfSettings(c);
    const curSetting = mmfSettings[String(id)] || {};
    const inferred = inferKenyanInstitutionRate(acc.name, acc.account_type, curSetting.rate_p_a ?? acc.interest_rate_p_a);
    const effectiveRate = curSetting.rate_p_a ?? (Number(acc.interest_rate_p_a) > 0 ? Number(acc.interest_rate_p_a) : inferred.ratePa);
    const applyWht15 = curSetting.apply_wht_15 !== undefined ? curSetting.apply_wht_15 : true;
    const currentBal = Number(curSetting.balance_override ?? acc.balance ?? 0);

    const breakdown = calculateBankMmfYieldBreakdown(currentBal, effectiveRate, applyWht15);

    let yieldAmount = new Decimal(0);
    let desc = '';

    if (customAmt > 0) {
      yieldAmount = toDecimal(customAmt).toDecimalPlaces(2);
      desc = notes || `Daily MMF/Bank Profit Yield (${acc.name})`;
    } else if (period === 'daily') {
      yieldAmount = toDecimal(breakdown.dailyNet).toDecimalPlaces(2);
      desc = notes || `Daily MMF/Bank Interest (${acc.name} @ ${effectiveRate}% p.a.${applyWht15 ? ` less 15% WHT` : ''})`;
    } else {
      yieldAmount = toDecimal(breakdown.monthlyNetCompounded).toDecimalPlaces(2);
      desc = notes || `Monthly Compounded MMF/Bank Interest (${acc.name} @ ${effectiveRate}% p.a.)`;
    }

    if (yieldAmount.greaterThan(0)) {
      const newBal = toDecimal(currentBal).plus(yieldAmount).toNumber();
      try {
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal, interest_rate_p_a: effectiveRate }).eq('id', id), userId);
      } catch (e) {}

      const prevLogs = curSetting.accrued_logs || [];
      mmfSettings[String(id)] = {
        ...curSetting,
        rate_p_a: effectiveRate,
        apply_wht_15: applyWht15,
        last_accrued_date: txDate,
        balance_override: newBal,
        accrued_logs: [
          {
            id: `mmf-int-${id}-${Date.now()}`,
            date: txDate,
            amount: yieldAmount.toNumber(),
            gross_amount: period === 'daily' ? breakdown.dailyGross : undefined,
            wht_tax: period === 'daily' ? breakdown.dailyWhtTax : undefined,
            description: desc,
          },
          ...prevLogs,
        ].slice(0, 35),
      };
      saveMmfSettingsCookie(c, mmfSettings);

      return c.redirect(`/?toast=${encodeURIComponent(`✅ Added +Ksh ${yieldAmount.toNumber().toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} Net Interest to ${acc.name} (New Balance: Ksh ${newBal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})})`)}#mmf-card`, 303);
    }
  }

  return c.redirect('/?toast=Unable+to+credit+yield#mmf-card', 303);
});

// ------------------------------------------------------------------------------
// QUICK TRANSFERS
// ------------------------------------------------------------------------------
financeRoutes.post('/transfers/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const fromId = sanitizeText(body['from_account_id'], 80);
  const toId = sanitizeText(body['to_account_id'], 80);
  const amtKes = parseSafeAmount(body['amount']);

  if (fromId && toId && fromId !== toId && amtKes > 0) {
    const { data: fromAcc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', fromId), userId).single();
    const { data: toAcc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', toId), userId).single();

    if (fromAcc && toAcc && Number(fromAcc.balance) >= amtKes) {
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: toDecimal(fromAcc.balance).minus(amtKes).toNumber() }).eq('id', fromId), userId);
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: toDecimal(toAcc.balance).plus(amtKes).toNumber() }).eq('id', toId), userId);

      const today = new Date().toISOString().slice(0, 10);
      await supabase.from('transactions').insert([
        {
          ...(userId ? { user_id: userId } : {}),
          account_id: fromId,
          transaction_type: 'TRANSFER',
          category: 'Transfer',
          amount: amtKes,
          description: `Transfer to ${toAcc.name}`,
          date: today,
        },
        {
          ...(userId ? { user_id: userId } : {}),
          account_id: toId,
          transaction_type: 'TRANSFER',
          category: 'Transfer',
          amount: amtKes,
          description: `Transfer from ${fromAcc.name}`,
          date: today,
        }
      ]);
    }
  }

  return c.redirect('/?toast=Funds+transferred+successfully', 303);
});

// ------------------------------------------------------------------------------
// TRANSACTIONS CRUD
// ------------------------------------------------------------------------------
financeRoutes.post('/transactions/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const accountId = sanitizeText(body['account_id'], 80);
  const rawTxType = sanitizeText(body['transaction_type'] || 'EXPENSE', 20).toUpperCase();
  const txType = (rawTxType === 'INCOME' || rawTxType === 'TRANSFER') ? rawTxType : 'EXPENSE';
  const rawCategory = sanitizeText(body['category'] || 'Living Expenses', 80);
  const customCategory = body['custom_category'] ? sanitizeText(body['custom_category'], 80) : '';
  const description = body['description'] ? sanitizeText(body['description'], 300) : null;

  let category = rawCategory;
  let linkedBillId = body['linked_bill_id'] ? sanitizeText(body['linked_bill_id'], 80) : '';
  let syncedBillName = '';

  if (rawCategory.startsWith('BILL:')) {
    linkedBillId = rawCategory.replace('BILL:', '').trim();
  }

  if (customCategory) {
    category = customCategory;
  } else if (rawCategory.startsWith('BILL:')) {
    category = 'Utilities & Bills';
  } else if (rawCategory === 'Other' && description) {
    category = description.length > 25 ? description.slice(0, 25) : description;
  }

  const amtKes = parseSafeAmount(body['amount']);
  if (amtKes <= 0) {
    return c.redirect(`/?toast=${encodeURIComponent('Please enter a valid positive transaction amount.')}`, 303);
  }
  const tDate = parseSafeDate(body['t_date']);
  const currentMonth = tDate.slice(0, 7);

  let matchedBillIdx = -1;
  let billsList: RecurringBillItem[] = [];
  if (txType === 'EXPENSE') {
    try {
      billsList = getRecurringBills(c);
      if (linkedBillId) {
        matchedBillIdx = billsList.findIndex((b) => String(b.id) === String(linkedBillId));
      } else if (description || category) {
        const probeTx = {
          transaction_type: txType,
          category,
          description: description || category,
          date: tDate,
          amount: amtKes,
        };
        matchedBillIdx = billsList.findIndex((b) => doesTransactionMatchRecurringBill(probeTx, b, currentMonth));
      }
      if (matchedBillIdx >= 0) {
        const b = billsList[matchedBillIdx];
        syncedBillName = b.name;
        const resolvedBillCat = inferSmartBillCategory(b.name, b.category).category;
        if (rawCategory.startsWith('BILL:') || rawCategory === 'Utilities & Bills') {
          category = resolvedBillCat;
        }
      }
    } catch (e) {}
  }

  const effectiveDescription = description || (syncedBillName ? `${billsList[matchedBillIdx]?.icon || '⚡'} ${syncedBillName} (Monthly Bill — ${currentMonth})` : null);

  const { data: insertedTx, error } = await supabase.from('transactions').insert({
    ...(userId ? { user_id: userId } : {}),
    account_id: accountId || null,
    transaction_type: txType,
    category,
    amount: amtKes,
    date: tDate,
    description: effectiveDescription,
  }).select().single();

  if (error) {
    console.error('Failed to create transaction:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to save transaction.')}`, 303);
  }

  if (matchedBillIdx >= 0 && billsList[matchedBillIdx]) {
    try {
      const b = billsList[matchedBillIdx];
      billsList[matchedBillIdx] = {
        ...b,
        amount: amtKes > 0 ? amtKes : b.amount,
        is_paid_this_month: true,
        last_paid_month: currentMonth,
        last_paid_date: tDate,
        account_id: accountId || b.account_id,
        last_tx_id: insertedTx?.id ? String(insertedTx.id) : b.last_tx_id,
        unpaid_override_month: undefined,
      };
      saveRecurringBillsCookie(c, billsList);
    } catch (e) {}
  }

  // Update account balance (strictly owner-scoped)
  if (accountId) {
    const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
    if (acc) {
      const curBal = toDecimal(acc.balance);
      const newBal = txType === 'INCOME' ? curBal.plus(amtKes) : curBal.minus(amtKes);
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal.toNumber() }).eq('id', accountId), userId);
    }
  }

  const toastMsg = syncedBillName
    ? `✅ Transaction recorded & monthly bill "${syncedBillName}" (Ksh ${amtKes.toLocaleString()}) synced as PAID for ${currentMonth}!`
    : 'Transaction saved successfully';

  return c.redirect(`/?toast=${encodeURIComponent(toastMsg)}#recurring-bills-card`, 303);
});

financeRoutes.post('/transactions/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const currentMonth = new Date().toISOString().slice(0, 7);

  try {
    const { data: txToDelete } = await scopeQueryByOwner(supabase.from('transactions').select('*').eq('id', id), userId).single();
    if (txToDelete) {
      // Reverse account balance impact if linked to an account
      if (txToDelete.account_id && !isTransferTransaction(txToDelete)) {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', txToDelete.account_id), userId).single();
        if (acc) {
          const curBal = toDecimal(acc.balance);
          const amt = Number(txToDelete.amount || 0);
          const restoredBal = txToDelete.transaction_type === 'INCOME' ? curBal.minus(amt) : curBal.plus(amt);
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: restoredBal.toNumber() }).eq('id', txToDelete.account_id), userId);
        }
      }

      // If this expense transaction had settled a recurring bill, reopen that recurring bill
      if (txToDelete.transaction_type === 'EXPENSE') {
        const bills = getRecurringBills(c);
        let updated = false;
        const txMonth = String(txToDelete.date || currentMonth).slice(0, 7);
        for (let i = 0; i < bills.length; i++) {
          const b = bills[i];
          if (
            (b.last_tx_id && String(b.last_tx_id) === String(id)) ||
            doesTransactionMatchRecurringBill(txToDelete, b, txMonth)
          ) {
            bills[i] = {
              ...b,
              is_paid_this_month: false,
              last_paid_month: undefined,
              last_paid_date: undefined,
              last_tx_id: undefined,
              unpaid_override_month: txMonth,
            };
            updated = true;
          }
        }
        if (updated) {
          saveRecurringBillsCookie(c, bills);
        }
      }
    }
  } catch (e) {}

  const { error } = await scopeQueryByOwner(supabase.from('transactions').delete().eq('id', id), userId);
  if (error) {
    console.error('Failed to delete transaction:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to delete transaction.')}`, 303);
  }
  return c.redirect('/?toast=Transaction+deleted+(Accounts+%26+Recurring+Bills+re-synced)', 303);
});

// ------------------------------------------------------------------------------
// BUDGETS
// ------------------------------------------------------------------------------
financeRoutes.post('/budgets/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const category = sanitizeText(body['category'], 80);
  if (!category) {
    return c.redirect('/?toast=Please+enter+a+valid+budget+category', 303);
  }
  const rawLimit = parseSafeAmount(body['limit_amount']);

  const { error } = await supabase.from('budgets').upsert({
    ...(userId ? { user_id: userId } : {}),
    category,
    limit_amount: rawLimit,
  }, { onConflict: 'user_id, category' });

  if (error) {
    console.error('Failed to create budget:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to save budget.')}`, 303);
  }

  return c.redirect('/?toast=Budget+saved+successfully', 303);
});

financeRoutes.post('/budgets/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const { error } = await scopeQueryByOwner(supabase.from('budgets').delete().eq('id', id), userId);
  if (error) {
    console.error('Failed to delete budget:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to delete budget.')}`, 303);
  }
  return c.redirect('/?toast=Budget+category+removed', 303);
});

// ------------------------------------------------------------------------------
// TARGETS UPDATE (WEEKLY / MONTHLY / YEARLY INCOME & EXPENSE CHECKERS)
// ------------------------------------------------------------------------------
financeRoutes.post('/targets/update', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const entriesToUpsert = [
    { category: 'TARGET_INCOME_WEEKLY', limit_amount: parseFloat(String(body['target_income_weekly'] || '15000')) || 15000 },
    { category: 'TARGET_INCOME_MONTHLY', limit_amount: parseFloat(String(body['target_income_monthly'] || '65000')) || 65000 },
    { category: 'TARGET_INCOME_YEARLY', limit_amount: parseFloat(String(body['target_income_yearly'] || '780000')) || 780000 },
    { category: 'TARGET_EXPENSE_WEEKLY', limit_amount: parseFloat(String(body['target_expense_weekly'] || '6000')) || 6000 },
    { category: 'TARGET_EXPENSE_MONTHLY', limit_amount: parseFloat(String(body['target_expense_monthly'] || '25000')) || 25000 },
    { category: 'TARGET_EXPENSE_YEARLY', limit_amount: parseFloat(String(body['target_expense_yearly'] || '300000')) || 300000 },
  ];

  if (body['cat_limit_living'] !== undefined && body['cat_limit_living'] !== '') {
    entriesToUpsert.push({ category: 'Living Expenses', limit_amount: parseFloat(String(body['cat_limit_living'])) || 8000 });
  }
  if (body['cat_limit_food'] !== undefined && body['cat_limit_food'] !== '') {
    entriesToUpsert.push({ category: 'Food & Groceries', limit_amount: parseFloat(String(body['cat_limit_food'])) || 6000 });
  }
  if (body['cat_limit_fuel'] !== undefined && body['cat_limit_fuel'] !== '') {
    entriesToUpsert.push({ category: 'Fuel & Petrol', limit_amount: parseFloat(String(body['cat_limit_fuel'])) || 7000 });
  }
  if (body['cat_limit_bills'] !== undefined && body['cat_limit_bills'] !== '') {
    entriesToUpsert.push({ category: 'Utilities & Bills', limit_amount: parseFloat(String(body['cat_limit_bills'])) || 4000 });
  }

  // Work days & flexible off-day schedule synchronization (e.g. 6 work days/week default, Tuesday or any flexible off day)
  if (
    (body['work_days_per_week'] !== undefined && body['work_days_per_week'] !== '') ||
    (body['preferred_off_day'] !== undefined && body['preferred_off_day'] !== '')
  ) {
    const curStrict = getStrictSaverConfig(c);
    const wDays = body['work_days_per_week'] !== undefined && body['work_days_per_week'] !== ''
      ? Math.min(7, Math.max(1, parseInt(String(body['work_days_per_week']), 10) || 6))
      : curStrict.work_days_per_week;
    const offDay = body['preferred_off_day'] !== undefined && body['preferred_off_day'] !== ''
      ? String(body['preferred_off_day']).toUpperCase().trim()
      : (curStrict.preferred_off_day || 'TUESDAY');
    saveStrictSaverConfigCookie(c, {
      ...curStrict,
      work_days_per_week: wDays,
      preferred_off_day: offDay,
    });
  }

  if (userId) {
    for (const item of entriesToUpsert) {
      await supabase.from('budgets').upsert({
        user_id: userId,
        category: item.category,
        limit_amount: item.limit_amount,
      }, { onConflict: 'user_id, category' });
    }
  }

  return c.redirect('/?toast=Targets+and+budget+limits+updated+successfully', 303);
});

financeRoutes.post('/rest-day/toggle', async (c) => {
  const body = await c.req.parseBody();
  const dateStr = String(body['date'] || new Date().toISOString().slice(0, 10));
  const isRest = toggleRestDay(c, dateStr);
  const msg = isRest
    ? `🛋️ Marked ${dateStr} as an Off / Rest Day! Weekly targets & pacing adapted.`
    : `🛵 Cleared off day for ${dateStr}! Active work day restored.`;
  return c.redirect(`/?toast=${encodeURIComponent(msg)}#target-checkers-card`, 303);
});

export interface SmartBatchUndoState {
  id: string;
  owner: string;
  created_at: number;
  tx_ids: string[];
  ops: Array<{
    type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
    account_id?: string | null;
    to_account_id?: string | null;
    amount: number;
  }>;
  summary: string;
}

export interface SmsBalanceDriftState {
  owner: string;
  account_id: string;
  account_name: string;
  tracked_balance: number;
  sms_balance: number;
  diff_kes: number;
  detected_at: string;
}

export function getLastSmartBatch(c: any, ownerId?: string | null): SmartBatchUndoState | null {
  try {
    const raw = getCookie(c, 'finatrack_last_smart_batch') || '';
    if (!raw) return null;
    const parsed = JSON.parse(decodeURIComponent(raw));
    if (!parsed || typeof parsed !== 'object') return null;
    if (Date.now() - Number(parsed.created_at || 0) > 30 * 60 * 1000) return null;
    if (ownerId !== undefined && parsed.owner && parsed.owner !== (ownerId || 'guest')) return null;
    return parsed as SmartBatchUndoState;
  } catch {
    return null;
  }
}

export function saveLastSmartBatchCookie(c: any, batch: SmartBatchUndoState | null): void {
  try {
    if (!batch) {
      setCookie(c, 'finatrack_last_smart_batch', '', buildCookieOptions(c, { maxAge: 0, httpOnly: true }));
      return;
    }
    setCookie(c, 'finatrack_last_smart_batch', encodeURIComponent(JSON.stringify(batch)), buildCookieOptions(c, {
      maxAge: 30 * 60,
      httpOnly: true,
    }));
  } catch {}
}

export function getSmsBalanceDrift(c: any, ownerId?: string | null): SmsBalanceDriftState | null {
  try {
    const raw = getCookie(c, 'finatrack_sms_drift') || '';
    if (!raw) return null;
    const parsed = JSON.parse(decodeURIComponent(raw));
    if (!parsed || !parsed.account_id) return null;
    if (ownerId !== undefined && parsed.owner && parsed.owner !== (ownerId || 'guest')) return null;
    return parsed as SmsBalanceDriftState;
  } catch {
    return null;
  }
}

export function saveSmsBalanceDriftCookie(c: any, drift: SmsBalanceDriftState | null): void {
  try {
    if (!drift) {
      setCookie(c, 'finatrack_sms_drift', '', buildCookieOptions(c, { maxAge: 0, httpOnly: true }));
      return;
    }
    setCookie(c, 'finatrack_sms_drift', encodeURIComponent(JSON.stringify(drift)), buildCookieOptions(c, {
      maxAge: 7 * 24 * 60 * 60,
      httpOnly: true,
    }));
  } catch {}
}

// ------------------------------------------------------------------------------
// ⚡ UNIVERSAL 1-LINE SMART ENTRY (Shorthand Commands OR Raw M-Pesa / Bank SMS)
// ------------------------------------------------------------------------------
financeRoutes.post('/smart-entry', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const rawInput = sanitizeText(body['smart_input'], 2000, true);
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');
  const todayIso = new Date().toISOString().slice(0, 10);

  if (!rawInput) {
    return c.redirect(`${redirectTo}?toast=${encodeURIComponent('⚠️ Type a quick entry like "fuel 500" or "uber 2.5k, lunch 150" or paste an M-Pesa SMS.')}`, 303);
  }

  const { data: accounts } = await scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
  const accList = accounts || [];

  const allParsed = parseSmartCommand(rawInput, accList, todayIso);
  if (allParsed.length === 0) {
    return c.redirect(`${redirectTo}?toast=${encodeURIComponent('⚠️ Could not detect an amount. Try e.g. "fuel 500", "uber 2500", "transfer 3k mpesa to ziidi", or paste an M-Pesa SMS.')}`, 303);
  }

  // 🛡️ Duplicate M-Pesa / Bank SMS Ref-Code Protection
  let parsedEntries = allParsed;
  let skippedDupCount = 0;
  if (allParsed.some(e => e.ref_code)) {
    try {
      const { data: existingTxs } = await scopeQueryByOwner(supabase.from('transactions').select('id, description'), userId);
      const dedup = filterDuplicateSmsEntries(allParsed, existingTxs || []);
      parsedEntries = dedup.unique;
      skippedDupCount = dedup.skippedCount;
    } catch {}
  }

  if (parsedEntries.length === 0 && skippedDupCount > 0) {
    return c.redirect(
      `${redirectTo}?toast=${encodeURIComponent(`🛡️ Skipped ${skippedDupCount} duplicate SMS — already recorded in your ledger!`)}`,
      303
    );
  }

  let billsList: RecurringBillItem[] = [];
  let billsUpdated = false;
  try {
    billsList = getRecurringBills(c);
  } catch (e) {}

  const summaryParts: string[] = [];
  const createdTxIds: string[] = [];
  const balanceOps: SmartBatchUndoState['ops'] = [];
  const accountBalances = new Map<string, Decimal>();
  const accountNames = new Map<string, string>();
  for (const a of accList) {
    accountBalances.set(String(a.id), toDecimal(a.balance || 0));
    accountNames.set(String(a.id), String(a.name || 'Wallet'));
  }

  let latestSmsBalanceCheck: { accountId: string; reportedBalance: number } | null = null;

  for (const item of parsedEntries) {
    const currentMonth = item.date.slice(0, 7);

    // Handle 1-Line Smart Internal Transfers / Savings Commands
    if (item.transaction_type === 'TRANSFER') {
      const srcId = item.account_id;
      const dstId = item.to_account_id;
      if (!srcId || !dstId || srcId === dstId) {
        continue;
      }

      const { data: insertedTx, error } = await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: srcId,
        transaction_type: 'TRANSFER',
        category: 'Internal Transfer',
        amount: item.amount,
        date: item.date,
        description: item.description,
      }).select().single();

      if (error) {
        console.error('Smart transfer insert failed:', error);
        continue;
      }
      if (insertedTx?.id) createdTxIds.push(String(insertedTx.id));

      if (accountBalances.has(srcId)) {
        const nextSrc = accountBalances.get(srcId)!.minus(item.amount);
        accountBalances.set(srcId, nextSrc);
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: nextSrc.toNumber() }).eq('id', srcId), userId);
      }
      if (accountBalances.has(dstId)) {
        const nextDst = accountBalances.get(dstId)!.plus(item.amount);
        accountBalances.set(dstId, nextDst);
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: nextDst.toNumber() }).eq('id', dstId), userId);
      }

      balanceOps.push({ type: 'TRANSFER', account_id: srcId, to_account_id: dstId, amount: item.amount });
      summaryParts.push(`🔄 Ksh ${item.amount.toLocaleString()} (${accountNames.get(srcId) || 'Wallet'} → ${accountNames.get(dstId) || 'Savings'})`);
      continue;
    }

    const { data: insertedTx, error } = await supabase.from('transactions').insert({
      ...(userId ? { user_id: userId } : {}),
      account_id: item.account_id || null,
      transaction_type: item.transaction_type,
      category: item.category,
      amount: item.amount,
      date: item.date,
      description: item.description,
    }).select().single();

    if (error) {
      console.error('Smart entry insert failed:', error);
      continue;
    }
    if (insertedTx?.id) createdTxIds.push(String(insertedTx.id));

    // Auto-sync recurring bill if expense matches
    if (item.transaction_type === 'EXPENSE' && billsList.length > 0) {
      const probeTx = {
        transaction_type: item.transaction_type,
        category: item.category,
        description: item.description,
        date: item.date,
        amount: item.amount,
      };
      const matchedIdx = billsList.findIndex(b => doesTransactionMatchRecurringBill(probeTx, b, currentMonth));
      if (matchedIdx >= 0) {
        const b = billsList[matchedIdx];
        billsList[matchedIdx] = {
          ...b,
          amount: item.amount > 0 ? item.amount : b.amount,
          is_paid_this_month: true,
          last_paid_month: currentMonth,
          last_paid_date: item.date,
          account_id: item.account_id || b.account_id,
          last_tx_id: insertedTx?.id ? String(insertedTx.id) : b.last_tx_id,
          unpaid_override_month: undefined,
        };
        billsUpdated = true;
      }
    }

    // Auto-update account balance
    if (item.account_id && accountBalances.has(item.account_id)) {
      const prev = accountBalances.get(item.account_id)!;
      const next = item.transaction_type === 'INCOME' ? prev.plus(item.amount) : prev.minus(item.amount);
      accountBalances.set(item.account_id, next);
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: next.toNumber() }).eq('id', item.account_id), userId);
      balanceOps.push({ type: item.transaction_type, account_id: item.account_id, amount: item.amount });
    }

    if (item.account_id && typeof item.reported_balance === 'number' && isFinite(item.reported_balance) && item.reported_balance >= 0) {
      latestSmsBalanceCheck = { accountId: item.account_id, reportedBalance: item.reported_balance };
    }

    const sign = item.transaction_type === 'INCOME' ? '+' : '-';
    summaryParts.push(`${sign}Ksh ${item.amount.toLocaleString()} (${item.description})`);
  }

  if (billsUpdated) {
    saveRecurringBillsCookie(c, billsList);
  }

  if (createdTxIds.length > 0) {
    saveLastSmartBatchCookie(c, {
      id: `sb-${Date.now()}`,
      owner: userId || 'guest',
      created_at: Date.now(),
      tx_ids: createdTxIds.slice(0, 20),
      ops: balanceOps.slice(0, 20),
      summary: summaryParts.slice(0, 2).join(', '),
    });
  }

  // Detect or clear SMS balance drift (e.g. M-Pesa transaction tariffs / unlogged cash)
  if (latestSmsBalanceCheck && accountBalances.has(latestSmsBalanceCheck.accountId)) {
    const trackedBal = accountBalances.get(latestSmsBalanceCheck.accountId)!.toNumber();
    const smsBal = Math.round(latestSmsBalanceCheck.reportedBalance * 100) / 100;
    const diff = Math.round((trackedBal - smsBal) * 100) / 100;
    if (Math.abs(diff) >= 1) {
      saveSmsBalanceDriftCookie(c, {
        owner: userId || 'guest',
        account_id: latestSmsBalanceCheck.accountId,
        account_name: accountNames.get(latestSmsBalanceCheck.accountId) || 'Wallet',
        tracked_balance: Math.round(trackedBal * 100) / 100,
        sms_balance: smsBal,
        diff_kes: diff,
        detected_at: todayIso,
      });
    } else {
      saveSmsBalanceDriftCookie(c, null);
    }
  }

  const dupSuffix = skippedDupCount > 0 ? ` • 🛡️ Skipped ${skippedDupCount} duplicate SMS` : '';
  const toastMsg = summaryParts.length > 0
    ? `⚡ Smart Auto-Logged ${summaryParts.length} item${summaryParts.length === 1 ? '' : 's'}: ${summaryParts.slice(0, 3).join(' • ')}${summaryParts.length > 3 ? ` +${summaryParts.length - 3} more` : ''}${dupSuffix}`
    : '⚠️ Could not save entries (verify distinct source & destination wallets for transfers).';

  return c.redirect(`${redirectTo}?toast=${encodeURIComponent(toastMsg)}`, 303);
});

financeRoutes.post('/smart-entry/undo', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody().catch(() => ({} as any));
  const redirectTo = sanitizeRedirectPath(body['redirect_to'], '/');
  const batch = getLastSmartBatch(c, userId);

  if (!batch) {
    return c.redirect(`${redirectTo}?toast=${encodeURIComponent('Nothing recent to undo (or undo window expired).')}`, 303);
  }

  for (const txId of (batch.tx_ids || [])) {
    try {
      await scopeQueryByOwner(supabase.from('transactions').delete().eq('id', txId), userId);
    } catch {}
  }

  for (const op of (batch.ops || [])) {
    try {
      if (op.type === 'TRANSFER') {
        if (op.account_id) {
          const { data: src } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', op.account_id), userId).single();
          if (src) {
            await scopeQueryByOwner(
              supabase.from('accounts').update({ balance: toDecimal(src.balance || 0).plus(op.amount).toNumber() }).eq('id', op.account_id),
              userId
            );
          }
        }
        if (op.to_account_id) {
          const { data: dst } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', op.to_account_id), userId).single();
          if (dst) {
            await scopeQueryByOwner(
              supabase.from('accounts').update({ balance: toDecimal(dst.balance || 0).minus(op.amount).toNumber() }).eq('id', op.to_account_id),
              userId
            );
          }
        }
      } else if (op.account_id) {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', op.account_id), userId).single();
        if (acc) {
          const cur = toDecimal(acc.balance || 0);
          const restored = op.type === 'INCOME' ? cur.minus(op.amount) : cur.plus(op.amount);
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: restored.toNumber() }).eq('id', op.account_id), userId);
        }
      }
    } catch {}
  }

  saveLastSmartBatchCookie(c, null);
  return c.redirect(`${redirectTo}?toast=${encodeURIComponent('↺ Undid last Smart Entry batch & restored wallet balances!')}`, 303);
});

financeRoutes.post('/accounts/reconcile-sms-balance', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const action = sanitizeText(body['action'] || 'sync', 20).toLowerCase();
  const accountId = sanitizeText(body['account_id'], 80);

  if (action === 'dismiss') {
    saveSmsBalanceDriftCookie(c, null);
    return c.redirect('/?toast=Dismissed+SMS+balance+sync+notice', 303);
  }

  const targetBalance = parseSafeAmount(body['target_balance'], { min: 0 });
  const logFeeDiff = body['log_fee_diff'] === '1';

  if (!accountId) {
    saveSmsBalanceDriftCookie(c, null);
    return c.redirect('/?toast=Account+not+specified+for+SMS+sync', 303);
  }

  const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
  if (!acc) {
    return c.redirect('/?toast=Account+not+found+or+unauthorized', 303);
  }

  const tracked = Number(acc.balance || 0);
  const diff = Math.round((tracked - targetBalance) * 100) / 100;

  if (logFeeDiff && diff > 0) {
    await supabase.from('transactions').insert({
      ...(userId ? { user_id: userId } : {}),
      account_id: accountId,
      transaction_type: 'EXPENSE',
      category: 'Utilities & Bills',
      amount: diff,
      date: new Date().toISOString().slice(0, 10),
      description: 'M-Pesa / Bank Transaction Fees (Auto-Reconciled)',
    });
  }

  await scopeQueryByOwner(
    supabase.from('accounts').update({ balance: targetBalance, updated_at: new Date().toISOString() }).eq('id', accountId),
    userId
  );
  saveSmsBalanceDriftCookie(c, null);

  return c.redirect(
    `/?toast=${encodeURIComponent(`⚖️ ${acc.name} synced to Ksh ${targetBalance.toLocaleString()}${logFeeDiff && diff > 0 ? ` (Ksh ${diff.toLocaleString()} tariff fees logged)` : ''}!`)}`,
    303
  );
});


// ------------------------------------------------------------------------------
// SAVINGS GOALS (LINKED TO SINGLE MASTER VAULT WITH SUB-SPLIT %)
// ------------------------------------------------------------------------------
financeRoutes.post('/goals/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const title = sanitizeText(body['title'], 120);
  const rawTarget = parseSafeAmount(body['target_amount']);
  const rawSplit = parseSafeAmount(body['split_percentage'], { min: 0, max: 100 });
  const targetDate = body['target_date'] ? parseSafeDate(body['target_date']) : null;
  const rawHorizon = sanitizeText(body['horizon'] || 'AUTO', 20).toUpperCase();
  const addToSplit = body['add_to_split'] === '1' || body['add_to_split'] === 'on';

  if (!title) {
    return c.redirect('/?toast=Please+enter+a+goal+title', 303);
  }
  if (rawTarget <= 0) {
    return c.redirect('/?toast=Please+enter+a+valid+target+amount', 303);
  }

  // 1. Insert into Supabase goals using only valid schema columns
  const insertPayload: any = {
    title,
    target_amount: rawTarget,
    current_amount: 0.00,
    target_date: targetDate || null,
  };
  if (userId) {
    insertPayload.user_id = userId;
  }

  const { data: goal, error } = await supabase
    .from('goals')
    .insert(insertPayload)
    .select()
    .single();

  if (error) {
    console.error('Failed to create goal in database:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to create goal.')}`, 303);
  }

  const effectiveHorizon: GoalHorizon =
    rawHorizon === 'SHORT_TERM' || rawHorizon === 'LONG_TERM'
      ? rawHorizon
      : resolveGoalHorizon({ title, target_amount: rawTarget, target_date: targetDate });

  if (goal) {
    const existingHorizons = getSavedGoalHorizons(c);
    existingHorizons[String(goal.id)] = effectiveHorizon;
    existingHorizons[title] = effectiveHorizon;
    saveGoalHorizonsCookie(c, existingHorizons);
  }

  // 2. Persist sub-split share % into finatrack_goal_splits cookie
  if (rawSplit > 0 && goal) {
    try {
      const existingSplits = getSavedGoalSplits(c);
      existingSplits[goal.id] = rawSplit;
      existingSplits[goal.title] = rawSplit;
      setCookie(c, 'finatrack_goal_splits', encodeURIComponent(JSON.stringify(existingSplits)), buildCookieOptions(c, {
        maxAge: 31536000,
        httpOnly: false,
      }));
    } catch (e) {
      console.warn('Failed to save goal split cookie:', e);
    }
  }

  // 3. Persist guest goals in cookie if unauthenticated
  if (!userId && goal) {
    try {
      let guestGoalsList: any[] = [];
      const raw = getCookie(c, 'finatrack_guest_goals') || '';
      if (raw) guestGoalsList = JSON.parse(decodeURIComponent(raw));
      guestGoalsList.push({ ...goal, horizon: effectiveHorizon });
      setCookie(c, 'finatrack_guest_goals', encodeURIComponent(JSON.stringify(guestGoalsList)), buildCookieOptions(c, {
        maxAge: 31536000,
        httpOnly: true,
      }));
    } catch (e) {
      console.warn('Failed to save guest goal cookie:', e);
    }
  }

  // 4. Optional: Add to allocation rules if requested
  if (goal && addToSplit) {
    await supabase.from('allocation_rules').insert({
      ...(userId ? { user_id: userId } : {}),
      bucket_name: title,
      target_type: 'GOAL',
      target_id: goal.id,
      percentage: 10.0,
      icon: '🎯',
      is_active: 1,
    });
  }

  const horizonLabel = effectiveHorizon === 'SHORT_TERM' ? 'Short-Term' : 'Long-Term';
  return c.redirect(`/?toast=${encodeURIComponent(`${horizonLabel} goal "${title}" created!`)}#goals-card`, 303);
});

financeRoutes.post('/goals/horizon/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.parseBody().catch(() => ({} as any));
  const title = body['title'] ? String(body['title']).trim() : '';
  const requested = String(body['horizon'] || '').toUpperCase();
  const nextHorizon: GoalHorizon = requested === 'LONG_TERM' ? 'LONG_TERM' : 'SHORT_TERM';

  const existingHorizons = getSavedGoalHorizons(c);
  existingHorizons[String(id)] = nextHorizon;
  if (title) existingHorizons[title] = nextHorizon;
  saveGoalHorizonsCookie(c, existingHorizons);

  // Also update guest cookie if present
  try {
    const rawGuest = getCookie(c, 'finatrack_guest_goals') || '';
    if (rawGuest) {
      const list = JSON.parse(decodeURIComponent(rawGuest));
      if (Array.isArray(list)) {
        const updated = list.map((g: any) =>
          String(g.id) === String(id) ? { ...g, horizon: nextHorizon } : g
        );
        setCookie(c, 'finatrack_guest_goals', encodeURIComponent(JSON.stringify(updated)), buildCookieOptions(c, {
          maxAge: 31536000,
          httpOnly: true,
        }));
      }
    }
  } catch (e) {}

  const label = nextHorizon === 'SHORT_TERM' ? '⚡ Short-Term Goal (≤ 6 Months)' : '🏔️ Long-Term Goal (> 6 Months)';
  return c.redirect(`/?toast=${encodeURIComponent(`Categorized as ${label}`)}#goals-card`, 303);
});

financeRoutes.post('/goals/link-vault', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const vaultAccountId = String(body['vault_account_id'] || '').trim();

  if (!vaultAccountId) {
    return c.redirect('/?toast=Please+select+a+valid+holding+account', 303);
  }

  // 1. Get the account info (owner-scoped)
  const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', vaultAccountId), userId).single();
  if (!acc) {
    return c.redirect('/?toast=Account+not+found', 303);
  }
  const accName = acc.name || 'Master Vault';

  // 2. Update allocation_rules where target_type is 'GOAL'
  await scopeQueryByOwner(supabase.from('allocation_rules').update({ target_id: vaultAccountId }).eq('target_type', 'GOAL'), userId);

  // 3. Update all active goals owned by this user with this master vault account_id
  try {
    await scopeQueryByOwner(supabase.from('goals').update({ account_id: vaultAccountId }), userId);
  } catch (e) {
    console.warn('account_id column not present in goals schema:', e);
  }

  return c.redirect(`/?toast=${encodeURIComponent(`Master Goal Vault linked to ${accName}!`)}`, 303);
});

financeRoutes.post('/goals/splits/update', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  // Parse split inputs e.g. split_goal-1 = 40, split_goal-2 = 30
  const updates: Array<{ id: string; pct: number }> = [];
  const splitMap: Record<string, number> = {};
  for (const [key, val] of Object.entries(body)) {
    if (key.startsWith('split_')) {
      const goalId = key.replace('split_', '');
      const pct = parseFloat(String(val || '0.0')) || 0.0;
      const cleanPct = Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
      updates.push({ id: goalId, pct: cleanPct });
      splitMap[goalId] = cleanPct;
    }
  }

  for (const u of updates) {
    try {
      await scopeQueryByOwner(supabase.from('goals').update({ split_percentage: u.pct }).eq('id', u.id), userId);
    } catch (e) {
      console.warn('Failed to update goal split in DB:', e);
    }
  }

  // Set cookie finatrack_goal_splits so custom & proportional splits survive page reloads and work across guest & user sessions
  setCookie(c, 'finatrack_goal_splits', encodeURIComponent(JSON.stringify(splitMap)), buildCookieOptions(c, {
    maxAge: 31536000,
    httpOnly: false,
  }));

  return c.redirect('/?toast=Goal+sub-split+shares+saved+successfully!', 303);
});

financeRoutes.post('/goals/deposit-vault', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const rawAmt = parseSafeAmount(body['amount']);
  const vaultAccountId = sanitizeText(body['vault_account_id'], 80);
  const sourceAccountId = sanitizeText(body['source_account_id'], 80);

  if (rawAmt <= 0) {
    return c.redirect('/?toast=Please+enter+a+valid+deposit+amount', 303);
  }

  // Get user accounts & active goals (strictly owner-scoped)
  const [accRes, goalRes] = await Promise.all([
    scopeQueryByOwner(supabase.from('accounts').select('*'), userId),
    scopeQueryByOwner(supabase.from('goals').select('*'), userId),
  ]);

  const userAccounts = accRes.data || [];
  let userGoals = goalRes.data || [];

  const cookieSplits = getSavedGoalSplits(c);
  userGoals = userGoals.map((g: any, idx: number) => {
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
      split_percentage: splitPct !== null && splitPct !== undefined ? Number(splitPct) : null
    };
  });

  // Find vault account
  let vaultAcc = userAccounts.find(a => a.id === vaultAccountId);
  if (!vaultAcc && userGoals.some(g => g.account_id)) {
    const linkedId = userGoals.find(g => g.account_id)?.account_id;
    vaultAcc = userAccounts.find(a => a.id === linkedId);
  }
  if (!vaultAcc) {
    vaultAcc = userAccounts.find(a =>
      a.account_type === 'SAVINGS' ||
      a.name.toLowerCase().includes('lock') ||
      a.name.toLowerCase().includes('sacco') ||
      a.name.toLowerCase().includes('save')
    ) || userAccounts[0];
  }

  const today = new Date().toISOString().slice(0, 10);

  // If source account specified, deduct from source wallet
  if (sourceAccountId && sourceAccountId !== vaultAcc?.id) {
    const srcAcc = userAccounts.find(a => a.id === sourceAccountId);
    if (srcAcc) {
      const newSrcBal = toDecimal(srcAcc.balance).minus(rawAmt).toNumber();
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: newSrcBal }).eq('id', sourceAccountId), userId);
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: sourceAccountId,
        transaction_type: 'TRANSFER',
        category: 'Goals Vault Transfer',
        amount: rawAmt,
        description: `Transfer to ${vaultAcc ? vaultAcc.name : 'Goals Vault'} for Goal Sub-Splits`,
        date: today,
      });
    }
  }

  // Credit Master Vault Account
  if (vaultAcc) {
    const newBal = toDecimal(vaultAcc.balance).plus(rawAmt).toNumber();
    await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', vaultAcc.id), userId);
    await supabase.from('transactions').insert({
      ...(userId ? { user_id: userId } : {}),
      account_id: vaultAcc.id,
      transaction_type: 'TRANSFER',
      category: 'Goals Vault Transfer',
      amount: rawAmt,
      description: `Master Vault Deposit: Sub-split across ${userGoals.length} goals`,
      date: today,
    });
  }

  // Sub-allocate exact zero-cent portions across goals
  const subResults = allocateGoalSubSplits(rawAmt, userGoals);
  for (const sub of subResults) {
    if (sub.allocated_amount > 0) {
      const g = userGoals.find(item => item.id === sub.goal_id);
      if (g) {
        const newGoalAmt = toDecimal(g.current_amount).plus(sub.allocated_amount).toNumber();
        await scopeQueryByOwner(supabase.from('goals').update({ current_amount: newGoalAmt }).eq('id', sub.goal_id), userId);
      }
    }
  }

  const vaultLabel = vaultAcc ? ` (${vaultAcc.name})` : '';
  return c.redirect(`/?toast=${encodeURIComponent(`Ksh ${rawAmt.toLocaleString()} deposited into Vault${vaultLabel} & sub-allocated to ${userGoals.length} goals!`)}`, 303);
});

financeRoutes.post('/goals/fund/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const rawAmt = parseSafeAmount(body['amount']);
  const accountId = sanitizeText(body['account_id'], 80);

  const { data: goal } = await scopeQueryByOwner(supabase.from('goals').select('*').eq('id', id), userId).single();
  if (goal && rawAmt > 0) {
    const newAmt = toDecimal(goal.current_amount).plus(rawAmt).toNumber();
    await scopeQueryByOwner(supabase.from('goals').update({ current_amount: newAmt }).eq('id', id), userId);

    if (accountId) {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
      if (acc) {
        const newBal = toDecimal(acc.balance).minus(rawAmt).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);

        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: accountId,
          transaction_type: 'TRANSFER',
          category: 'Goal Funding Transfer',
          amount: rawAmt,
          date: new Date().toISOString().slice(0, 10),
          description: `Funded Goal: ${goal.title}`,
        });
      }
    }
  }

  return c.redirect('/?toast=Funds+deposited+to+goal', 303);
});

financeRoutes.post('/goals/withdraw/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const rawAmt = parseSafeAmount(body['amount']);
  const accountId = sanitizeText(body['account_id'], 80);

  const { data: goal } = await scopeQueryByOwner(supabase.from('goals').select('*').eq('id', id), userId).single();
  if (goal && rawAmt > 0) {
    const actualWithdraw = Math.min(Number(goal.current_amount || 0), rawAmt);
    const newAmt = Decimal.max(0, toDecimal(goal.current_amount).minus(rawAmt)).toNumber();
    await scopeQueryByOwner(supabase.from('goals').update({ current_amount: newAmt }).eq('id', id), userId);

    if (accountId && actualWithdraw > 0) {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
      if (acc) {
        const newBal = toDecimal(acc.balance).plus(actualWithdraw).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);

        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: accountId,
          transaction_type: 'TRANSFER',
          category: 'Goal Withdrawal Transfer',
          amount: actualWithdraw,
          date: new Date().toISOString().slice(0, 10),
          description: `Withdrawal from Goal: ${goal.title}`,
        });
      }
    }
  }

  return c.redirect('/?toast=Funds+withdrawn+from+goal', 303);
});

financeRoutes.post('/goals/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  await scopeQueryByOwner(supabase.from('allocation_rules').delete().eq('target_id', id), userId);
  try {
    await scopeQueryByOwner(supabase.from('goals').delete().eq('id', id), userId);
  } catch (e) {
    console.warn('Failed to delete goal from DB:', e);
  }

  // Update finatrack_guest_goals cookie
  try {
    const rawGuest = getCookie(c, 'finatrack_guest_goals') || '';
    if (rawGuest) {
      let guestGoalsList = JSON.parse(decodeURIComponent(rawGuest));
      guestGoalsList = guestGoalsList.filter((g: any) => String(g.id) !== String(id));
      setCookie(c, 'finatrack_guest_goals', encodeURIComponent(JSON.stringify(guestGoalsList)), buildCookieOptions(c, {
        maxAge: 31536000,
        httpOnly: true,
      }));
    }
  } catch (e) {}

  // Save to finatrack_deleted_goals cookie to persist guest deletions across reloads
  if (!userId) {
    try {
      let deletedList: string[] = [];
      const rawDel = getCookie(c, 'finatrack_deleted_goals') || '';
      if (rawDel) deletedList = JSON.parse(decodeURIComponent(rawDel));
      if (!deletedList.includes(String(id))) deletedList.push(String(id));
      setCookie(c, 'finatrack_deleted_goals', encodeURIComponent(JSON.stringify(deletedList)), buildCookieOptions(c, {
        maxAge: 31536000,
        httpOnly: true,
      }));
    } catch (e) {}
  }

  // Also clean up from goal splits cookie if present
  try {
    const splits = getSavedGoalSplits(c);
    if (splits[id] !== undefined) {
      delete splits[id];
      setCookie(c, 'finatrack_goal_splits', encodeURIComponent(JSON.stringify(splits)), buildCookieOptions(c, {
        maxAge: 31536000,
        httpOnly: false,
      }));
    }
  } catch (e) {}

  return c.redirect('/?toast=Goal+deleted', 303);
});

financeRoutes.post('/goals/reset/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  await scopeQueryByOwner(supabase.from('goals').update({ current_amount: 0.00 }).eq('id', id), userId);
  return c.redirect('/?toast=Goal+saved+amount+reset+to+Ksh+0.00', 303);
});

financeRoutes.post('/goals/reset-all', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  await scopeQueryByOwner(supabase.from('goals').update({ current_amount: 0.00 }), userId);
  return c.redirect('/?toast=All+goal+balances+reset+to+Ksh+0.00#goals-card', 303);
});

financeRoutes.post('/goals/clear-all', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  try {
    await scopeQueryByOwner(supabase.from('goals').delete(), userId);
  } catch (e) {}

  try {
    setCookie(c, 'finatrack_guest_goals', encodeURIComponent(JSON.stringify([])), buildCookieOptions(c, {
      maxAge: 31536000,
      httpOnly: true,
    }));
    setCookie(c, 'finatrack_goal_splits', encodeURIComponent(JSON.stringify({})), buildCookieOptions(c, {
      maxAge: 31536000,
      httpOnly: false,
    }));
  } catch (e) {}

  return c.redirect('/?toast=All+goals+cleared.+Ready+for+your+personal+goals!#goals-card', 303);
});


// ------------------------------------------------------------------------------
// DEBTS & LOANS (BORROWED LOANS & LENT MONEY WITH DANGER ZONES)
// ------------------------------------------------------------------------------
financeRoutes.post('/debts/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const personName = sanitizeText(body['person_name'], 120) || 'Lender / Counterparty';
  const debtType = String(body['debt_type'] || 'I_OWE') === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE';
  const rawTotal = parseSafeAmount(body['total_amount']);
  const rawPaid = parseSafeAmount(body['paid_amount']);
  const issuedAt = parseSafeDate(body['issued_at']);
  const dueAt = parseSafeDate(body['due_at'], new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10));
  const description = body['description'] ? sanitizeText(body['description'], 300) : null;
  const accountId = body['account_id'] ? sanitizeText(body['account_id'], 80) : null;
  const linkAccount = body['link_account'] === '1' || body['link_account'] === 'on';

  const isPaid = rawPaid >= rawTotal && rawTotal > 0;
  const statusVal: 'ACTIVE' | 'PAID' = isPaid ? 'PAID' : 'ACTIVE';

  if (rawTotal <= 0) {
    return c.redirect(`/?toast=${encodeURIComponent('Please enter a valid loan amount greater than 0.')}#debts-card`, 303);
  }

  const encodedDbDesc = encodeLoanDescriptionMeta({
    accountId: accountId || null,
    notes: description,
  });

  let recordId = `loan-${Date.now()}`;
  try {
    const { data: newDebt, error } = await supabase.from('debts').insert({
      ...(userId ? { user_id: userId } : {}),
      person_name: personName,
      debt_type: debtType,
      total_amount: rawTotal,
      paid_amount: rawPaid,
      issued_at: issuedAt,
      due_at: dueAt,
      status: statusVal,
      description: encodedDbDesc || null,
    }).select().single();

    if (!error && newDebt && newDebt.id) {
      recordId = String(newDebt.id);
    }
  } catch (e) {}

  // Also save in cookie so loans always appear in Upcoming Loans & Loans card even if DB is offline/restricted
  const currentCookieLoans = getSavedSalariedLoans(c);
  const newCookieLoan: SalariedLoanRecord = {
    id: recordId,
    ...(userId ? { user_id: userId } : {}),
    person_name: personName,
    debt_type: debtType,
    loan_category: debtType === 'OWED_TO_ME' ? 'Personal Credit / Lent' : 'Personal / Mobile Loan',
    account_id: accountId || null,
    total_amount: rawTotal,
    paid_amount: rawPaid,
    monthly_installment: 0,
    issued_at: issuedAt,
    due_at: dueAt,
    status: statusVal,
    description: description || undefined,
    created_at: new Date().toISOString(),
  };
  saveSalariedLoansCookie(c, [newCookieLoan, ...currentCookieLoans.filter((l) => String(l.id) !== recordId)]);

  // If linking account for initial loan disbursement (owner-scoped)
  if (linkAccount && accountId && rawTotal > 0) {
    const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
    if (acc) {
      if (debtType === 'I_OWE') {
        // I borrowed -> funds received in account
        const newBal = toDecimal(acc.balance).plus(rawTotal).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: accountId,
          transaction_type: 'INCOME',
          category: 'Loans & Borrowing',
          amount: rawTotal,
          date: issuedAt.slice(0, 10),
          description: `Loan Disbursed: ${personName} (Principal)`,
        });
      } else {
        // I lent out -> funds paid out from account
        const newBal = toDecimal(acc.balance).minus(rawTotal).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: accountId,
          transaction_type: 'EXPENSE',
          category: 'Money Lent Out',
          amount: rawTotal,
          date: issuedAt.slice(0, 10),
          description: `Loan Issued to: ${personName}`,
        });
      }
    }
  }

  // If initial paid_amount > 0 on a borrowed loan, record that repayment in expenses
  if (rawPaid > 0 && debtType === 'I_OWE') {
    try {
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        ...(accountId ? { account_id: accountId } : {}),
        transaction_type: 'EXPENSE',
        category: 'Debt & Loan Repayments',
        amount: rawPaid,
        date: issuedAt.slice(0, 10),
        description: `Loan Repayment: ${personName}`,
      });
    } catch (e) {}
  }

  const label = debtType === 'I_OWE' ? 'Borrowed loan' : 'Lending record';
  return c.redirect(`/?toast=${encodeURIComponent(`✅ ${label} (${personName}) saved & synced with Upcoming Deadlines!`)}#debts-card`, 303);
});

financeRoutes.post('/debts/repay/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const rawAmt = parseSafeAmount(body['amount']);
  const rawAccInput = body['account_id'] !== undefined ? sanitizeText(body['account_id'], 80) : '';
  const paymentDate = parseSafeDate(body['payment_date']);

  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(id));
  const { data: dbDebt } = await scopeQueryByOwner(supabase.from('debts').select('*').eq('id', id), userId).single();

  const dbMeta = dbDebt ? extractLoanDescriptionMeta(dbDebt.description) : { category: null, accountId: null, cleanDescription: '' };
  const targetDebt: any = dbDebt
    ? {
        ...dbDebt,
        account_id: dbMeta.accountId || (cookieIdx >= 0 ? cookieLoans[cookieIdx].account_id : null) || null,
        loan_category: dbMeta.category || (cookieIdx >= 0 ? cookieLoans[cookieIdx].loan_category : null),
        description: dbMeta.cleanDescription,
      }
    : (cookieIdx >= 0 ? cookieLoans[cookieIdx] : null);

  let toastMsg = 'Payment recorded and expenses synced';
  if (targetDebt && rawAmt > 0) {
    const skipAccount = rawAccInput.toUpperCase() === 'NONE';
    const effectiveAccountId = skipAccount ? null : (rawAccInput || targetDebt.account_id || null);
    const debtType: 'I_OWE' | 'OWED_TO_ME' = targetDebt.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE';
    const newPaid = toDecimal(targetDebt.paid_amount || 0).plus(rawAmt).toDecimalPlaces(2).toNumber();
    const totalAmt = Number(targetDebt.total_amount || 0);
    const remainingAfter = Math.max(0, toDecimal(totalAmt).minus(newPaid).toDecimalPlaces(2).toNumber());
    const isPaid = newPaid >= totalAmt;
    const newStatus: 'ACTIVE' | 'PAID' = isPaid ? 'PAID' : 'ACTIVE';
    const nextDbDesc = encodeLoanDescriptionMeta({
      category: targetDebt.loan_category,
      accountId: effectiveAccountId || targetDebt.account_id || null,
      notes: targetDebt.description,
    });

    try {
      await scopeQueryByOwner(supabase.from('debts').update({
        paid_amount: newPaid,
        status: newStatus,
        description: nextDbDesc || null,
        updated_at: new Date().toISOString(),
      }).eq('id', id), userId);
    } catch (e) {}

    if (cookieIdx >= 0) {
      cookieLoans[cookieIdx] = {
        ...cookieLoans[cookieIdx],
        paid_amount: newPaid,
        status: newStatus,
        account_id: effectiveAccountId || cookieLoans[cookieIdx].account_id || null,
      };
      saveSalariedLoansCookie(c, cookieLoans);
    } else {
      saveSalariedLoansCookie(c, [
        {
          id: String(targetDebt.id),
          person_name: String(targetDebt.person_name || 'Lender'),
          debt_type: debtType,
          loan_category: targetDebt.loan_category || 'Personal / Mobile Loan',
          account_id: effectiveAccountId || targetDebt.account_id || null,
          total_amount: totalAmt,
          paid_amount: newPaid,
          issued_at: String(targetDebt.issued_at || paymentDate),
          due_at: String(targetDebt.due_at || paymentDate),
          status: newStatus,
          description: targetDebt.description,
        },
        ...cookieLoans,
      ]);
    }

    let syncSummary = '';
    if (effectiveAccountId) {
      const res = await applyLoanAccountDelta({
        supabase,
        userId,
        accountId: effectiveAccountId,
        debtType,
        paidDelta: rawAmt,
        personName: String(targetDebt.person_name || 'Counterparty'),
        paymentDate,
        reasonTag: isPaid ? 'Final Payment' : 'Partial Payment',
      });
      if (res.synced && res.newBalance !== null) {
        syncSummary = ` • ${res.action === 'DEBITED' ? '🔴 Debited' : '🟢 Credited'} ${res.accountName} (Now Ksh ${res.newBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
      }
    } else {
      try {
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          transaction_type: debtType === 'I_OWE' ? 'EXPENSE' : 'INCOME',
          category: debtType === 'I_OWE' ? 'Debt & Loan Repayments' : 'Debt Collections',
          amount: rawAmt,
          date: paymentDate,
          description: debtType === 'I_OWE'
            ? `Loan Repayment: ${targetDebt.person_name}`
            : `Debt Recovery from: ${targetDebt.person_name}`,
        });
      } catch (e) {}
    }

    const verb = debtType === 'I_OWE' ? 'Paid' : 'Collected';
    const remPart = isPaid ? ' • Fully Settled! 🎉' : ` • Remaining: Ksh ${remainingAfter.toLocaleString()}`;
    toastMsg = `✅ ${verb} Ksh ${rawAmt.toLocaleString()} for ${targetDebt.person_name}${remPart}${syncSummary}`;
  }

  return c.redirect(`/?toast=${encodeURIComponent(toastMsg)}#debts-card`, 303);
});

financeRoutes.post('/debts/edit/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();

  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(id));
  const { data: dbDebt } = await scopeQueryByOwner(supabase.from('debts').select('*').eq('id', id), userId).single();

  const dbMeta = dbDebt ? extractLoanDescriptionMeta(dbDebt.description) : { category: null, accountId: null, cleanDescription: '' };
  const existing: any = dbDebt
    ? {
        ...dbDebt,
        account_id: dbMeta.accountId || (cookieIdx >= 0 ? cookieLoans[cookieIdx].account_id : null) || null,
        loan_category: dbMeta.category || (cookieIdx >= 0 ? cookieLoans[cookieIdx].loan_category : null),
        description: dbMeta.cleanDescription,
      }
    : (cookieIdx >= 0 ? cookieLoans[cookieIdx] : null);

  if (!existing) {
    return c.redirect(`/?toast=${encodeURIComponent('⚠️ Loan record not found.')}#debts-card`, 303);
  }

  const personName = sanitizeText(body['person_name'] ?? existing.person_name, 120);
  const debtType: 'I_OWE' | 'OWED_TO_ME' = String(body['debt_type'] || existing.debt_type) === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE';
  const totalAmount = parseSafeAmount(body['total_amount'] ?? existing.total_amount);
  const paidAmount = Math.max(0, parseSafeAmount(body['paid_amount'] ?? existing.paid_amount));
  const dueAt = parseSafeDate(body['due_at'], String(existing.due_at || '').slice(0, 10));
  const rawDesc = body['description'] !== undefined ? sanitizeText(body['description'], 300) : String(existing.description || '');
  const rawAcc = body['account_id'] !== undefined ? sanitizeText(body['account_id'], 80) : String(existing.account_id || '');
  const accountId = rawAcc && rawAcc.toUpperCase() !== 'NONE' ? rawAcc : null;
  const syncAccount = body['sync_account'] === '1' || body['sync_account'] === 'on' || body['sync_account'] === 'true';

  if (!personName || totalAmount <= 0) {
    return c.redirect(`/?toast=${encodeURIComponent('⚠️ Enter a valid lender/borrower name and principal amount.')}#debts-card`, 303);
  }

  const oldPaid = Number(existing.paid_amount || 0);
  const paidDelta = toDecimal(paidAmount).minus(oldPaid).toDecimalPlaces(2).toNumber();
  const newStatus: 'ACTIVE' | 'PAID' = paidAmount >= totalAmount ? 'PAID' : 'ACTIVE';
  const encodedDesc = encodeLoanDescriptionMeta({
    category: existing.loan_category,
    accountId,
    notes: rawDesc,
  });

  try {
    await scopeQueryByOwner(supabase.from('debts').update({
      person_name: personName,
      debt_type: debtType,
      total_amount: totalAmount,
      paid_amount: paidAmount,
      due_at: dueAt,
      status: newStatus,
      description: encodedDesc || null,
      updated_at: new Date().toISOString(),
    }).eq('id', id), userId);
  } catch (e) {}

  const updatedCookie: SalariedLoanRecord = {
    id: String(existing.id),
    ...(userId ? { user_id: userId } : {}),
    person_name: personName,
    debt_type: debtType,
    loan_category: existing.loan_category || (debtType === 'OWED_TO_ME' ? 'Personal Credit / Lent' : 'Personal / Mobile Loan'),
    account_id: accountId,
    total_amount: totalAmount,
    paid_amount: paidAmount,
    monthly_installment: existing.monthly_installment || 0,
    issued_at: String(existing.issued_at || new Date().toISOString().slice(0, 10)),
    due_at: dueAt,
    status: newStatus,
    description: extractLoanDescriptionMeta(rawDesc).cleanDescription,
  };
  if (cookieIdx >= 0) {
    cookieLoans[cookieIdx] = updatedCookie;
    saveSalariedLoansCookie(c, cookieLoans);
  } else {
    saveSalariedLoansCookie(c, [updatedCookie, ...cookieLoans]);
  }

  let syncSummary = '';
  if (syncAccount && accountId && paidDelta !== 0) {
    const res = await applyLoanAccountDelta({
      supabase,
      userId,
      accountId,
      debtType,
      paidDelta,
      personName,
      paymentDate: new Date().toISOString().slice(0, 10),
      reasonTag: 'Loan Edit',
    });
    if (res.synced && res.newBalance !== null) {
      syncSummary = ` • ${res.action === 'DEBITED' ? '🔴 Debited' : '🟢 Credited'} ${res.accountName} Ksh ${res.amount.toLocaleString()} (Now Ksh ${res.newBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
    }
  }

  const remaining = Math.max(0, toDecimal(totalAmount).minus(paidAmount).toDecimalPlaces(2).toNumber());
  return c.redirect(
    `/?toast=${encodeURIComponent(`✏️ Updated ${personName} (Paid: Ksh ${paidAmount.toLocaleString()} • Remaining: Ksh ${remaining.toLocaleString()})${syncSummary}`)}#debts-card`,
    303
  );
});

financeRoutes.post('/debts/toggle-status/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(id));
  const { data: dbDebt } = await scopeQueryByOwner(supabase.from('debts').select('*').eq('id', id), userId).single();

  const dbMeta = dbDebt ? extractLoanDescriptionMeta(dbDebt.description) : { category: null, accountId: null, cleanDescription: '' };
  const debt: any = dbDebt
    ? { ...dbDebt, account_id: dbMeta.accountId || (cookieIdx >= 0 ? cookieLoans[cookieIdx].account_id : null) || null }
    : (cookieIdx >= 0 ? cookieLoans[cookieIdx] : null);

  let syncSummary = '';
  if (debt) {
    const newStatus: 'ACTIVE' | 'PAID' = debt.status === 'PAID' ? 'ACTIVE' : 'PAID';
    const prevPaid = Number(debt.paid_amount || 0);
    const totalAmt = Number(debt.total_amount || 0);
    const newPaid = newStatus === 'PAID' ? totalAmt : 0.00;
    const settledDelta = Math.max(0, toDecimal(totalAmt).minus(prevPaid).toDecimalPlaces(2).toNumber());
    const debtType: 'I_OWE' | 'OWED_TO_ME' = debt.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE';

    try {
      await scopeQueryByOwner(supabase.from('debts').update({
        status: newStatus,
        paid_amount: newPaid,
        updated_at: new Date().toISOString(),
      }).eq('id', id), userId);
    } catch (e) {}

    if (cookieIdx >= 0) {
      cookieLoans[cookieIdx] = {
        ...cookieLoans[cookieIdx],
        status: newStatus,
        paid_amount: newPaid,
      };
      saveSalariedLoansCookie(c, cookieLoans);
    }

    if (newStatus === 'PAID' && settledDelta > 0) {
      if (debt.account_id) {
        const res = await applyLoanAccountDelta({
          supabase,
          userId,
          accountId: debt.account_id,
          debtType,
          paidDelta: settledDelta,
          personName: String(debt.person_name || 'Counterparty'),
          paymentDate: new Date().toISOString().slice(0, 10),
          reasonTag: 'Marked Settled',
        });
        if (res.synced && res.newBalance !== null) {
          syncSummary = ` • ${res.action === 'DEBITED' ? '🔴 Debited' : '🟢 Credited'} ${res.accountName}`;
        }
      } else {
        try {
          await supabase.from('transactions').insert({
            ...(userId ? { user_id: userId } : {}),
            transaction_type: debtType === 'I_OWE' ? 'EXPENSE' : 'INCOME',
            category: debtType === 'I_OWE' ? 'Debt & Loan Repayments' : 'Debt Collections',
            amount: settledDelta,
            date: new Date().toISOString().slice(0, 10),
            description: debtType === 'I_OWE'
              ? `Loan Repayment: ${debt.person_name} (Marked Settled)`
              : `Debt Recovery from: ${debt.person_name} (Marked Settled)`,
          });
        } catch (e) {}
      }
    }
  }
  return c.redirect(`/?toast=${encodeURIComponent(`Debt status updated${syncSummary}`)}#debts-card`, 303);
});

financeRoutes.post('/debts/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  try {
    await scopeQueryByOwner(supabase.from('debts').delete().eq('id', id), userId);
  } catch (e) {}
  const remainingCookieLoans = getSavedSalariedLoans(c).filter((l) => String(l.id) !== String(id));
  saveSalariedLoansCookie(c, remainingCookieLoans);
  return c.redirect('/?toast=Debt+record+deleted#debts-card', 303);
});


// ------------------------------------------------------------------------------
// RECURRING BILLS
// ------------------------------------------------------------------------------
financeRoutes.post('/bills/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const title = sanitizeText(body['title'], 120);
  if (!title) {
    return c.redirect('/?toast=Please+enter+a+valid+bill+title', 303);
  }
  const rawCategory = String(body['category'] || 'AUTO').trim();
  const resolvedCreate = inferSmartBillCategory(title, rawCategory);
  const category = sanitizeText(resolvedCreate.category, 60);
  const rawAmt = parseSafeAmount(body['amount']);
  const dueDay = parseSafeInt(body['due_day'] ?? 1, { min: 1, max: 31, fallback: 1 });
  const paymentAccountId = body['payment_account_id'] ? sanitizeText(body['payment_account_id'], 80) : null;
  const notes = body['notes'] ? sanitizeText(body['notes'], 300) : null;

  const { error } = await supabase.from('bills').insert({
    ...(userId ? { user_id: userId } : {}),
    title,
    category,
    amount: rawAmt,
    due_day: dueDay,
    payment_account_id: paymentAccountId,
    is_recurring: 1,
    notes,
  });

  if (error) {
    console.error('Failed to create bill:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to save bill.')}`, 303);
  }

  return c.redirect('/?toast=Recurring+bill+added+successfully', 303);
});

financeRoutes.post('/bills/pay/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const paymentAccountId = body['payment_account_id'] ? sanitizeText(body['payment_account_id'], 80) : null;

  const { data: bill } = await scopeQueryByOwner(supabase.from('bills').select('*').eq('id', id), userId).single();
  if (bill) {
    const today = new Date().toISOString().slice(0, 10);
    await scopeQueryByOwner(supabase.from('bills').update({ last_paid_date: today }).eq('id', id), userId);

    const accId = paymentAccountId || bill.payment_account_id;
    if (accId) {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accId), userId).single();
      if (acc) {
        const newBal = toDecimal(acc.balance).minus(bill.amount).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accId), userId);
        const billCatResolved = inferSmartBillCategory(bill.title || '', bill.category).category;
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: accId,
          transaction_type: 'EXPENSE',
          category: billCatResolved,
          amount: bill.amount,
          description: `Bill Payment: ${bill.title}`,
          date: today,
        });
      }
    }
  }

  return c.redirect('/?toast=Bill+paid+and+expense+recorded', 303);
});

financeRoutes.post('/bills/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const { error } = await scopeQueryByOwner(supabase.from('bills').delete().eq('id', id), userId);
  if (error) {
    console.error('Failed to delete bill:', error);
    return c.redirect(`/?toast=${encodeURIComponent('Failed to delete bill.')}`, 303);
  }
  return c.redirect('/?toast=Bill+removed', 303);
});

// ------------------------------------------------------------------------------
// DYNAMIC WATERFALL AUTO-SPLIT EXECUTION
// ------------------------------------------------------------------------------
// ------------------------------------------------------------------------------
// DYNAMIC WATERFALL AUTO-SPLIT EXECUTION
// ------------------------------------------------------------------------------
financeRoutes.post('/split/distribute', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const rawAmt = parseSafeAmount(body['amount']);
  const sourceAccountId = body['source_account_id'] ? sanitizeText(body['source_account_id'], 80) : null;
  const sweepOverflow = String(body['sweep_overflow'] || '') === '1';
  const baseTarget = parseSafeAmount(body['base_target']);

  if (rawAmt <= 0) return c.redirect('/?toast=Please+enter+a+valid+amount', 303);

  let splitBaseAmt = rawAmt;
  let overflowAmt = 0;
  if (sweepOverflow && baseTarget > 0 && rawAmt > baseTarget) {
    splitBaseAmt = baseTarget;
    overflowAmt = toDecimal(rawAmt).minus(baseTarget).toDecimalPlaces(2).toNumber();
  }

  let dbRules: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('allocation_rules').select('*').eq('is_active', 1), userId);
    dbRules = data || [];
  } catch (e) {
    dbRules = [];
  }

  const rules = resolveEffectiveAllocationRules(c, dbRules);

  // Get user accounts, goals, debts & bills for smart destination matching (strictly owner-scoped)
  const [accRes, goalRes, debtRes, billRes] = await Promise.all([
    scopeQueryByOwner(supabase.from('accounts').select('*'), userId),
    scopeQueryByOwner(supabase.from('goals').select('*'), userId),
    scopeQueryByOwner(supabase.from('debts').select('*'), userId),
    scopeQueryByOwner(supabase.from('bills').select('*'), userId),
  ]);
  const userAccounts = accRes.data || [];
  let userGoals = goalRes.data || [];
  const userDebts = debtRes.data || [];
  const userBills = billRes.data || [];

  const cookieSplits = getSavedGoalSplits(c);
  userGoals = userGoals.map((g: any, idx: number) => {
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
      split_percentage: splitPct !== null && splitPct !== undefined ? Number(splitPct) : null
    };
  });

  // If a source account was chosen, deduct the total amount from source wallet
  if (sourceAccountId) {
    const srcAcc = userAccounts.find(a => String(a.id) === String(sourceAccountId));
    if (srcAcc) {
      const newSrcBal = toDecimal(srcAcc.balance).minus(rawAmt).toNumber();
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: newSrcBal }).eq('id', sourceAccountId), userId);
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: sourceAccountId,
        transaction_type: 'TRANSFER',
        category: 'Waterfall Split',
        amount: rawAmt,
        description: `Waterfall Auto-Split: Distributed Ksh ${rawAmt.toLocaleString()}`,
        date: new Date().toISOString().slice(0, 10),
      });
    }
  }

  const splitResults = allocateWaterfallSplit(
    splitBaseAmt,
    rules.map((r: any) => ({
      id: r.id,
      bucket_name: r.bucket_name,
      target_type: r.target_type,
      target_id: r.target_id,
      percentage: Number(r.percentage),
    }))
  );

  const today = new Date().toISOString().slice(0, 10);

  for (const res of splitResults) {
    const splitAmt = parseFloat(res.allocated_amount);
    if (splitAmt <= 0) continue;

    if (res.target_type === 'ACCOUNT' || res.target_type === 'BILL') {
      let targetAcc = userAccounts.find(a => String(a.id) === String(res.target_id));
      if (!targetAcc && res.target_type === 'BILL' && res.target_id) {
        const matchedBill = userBills.find(b => String(b.id) === String(res.target_id));
        if (matchedBill && matchedBill.payment_account_id) {
          targetAcc = userAccounts.find(a => String(a.id) === String(matchedBill.payment_account_id));
        }
      }
      if (!targetAcc) {
        // Smart match by bucket name or account type
        const bName = res.bucket_name.toLowerCase();
        if (bName.includes('mmf') || bName.includes('ziidi') || bName.includes('yield') || bName.includes('invest')) {
          targetAcc = userAccounts.find(a => a.account_type === 'MMF' || a.name.toLowerCase().includes('mmf'));
        } else if (bName.includes('lock') || bName.includes('sacco') || bName.includes('save') || bName.includes('emergenc') || bName.includes('chama')) {
          targetAcc = userAccounts.find(a => a.account_type === 'SAVINGS' || a.name.toLowerCase().includes('sacco') || a.name.toLowerCase().includes('lock'));
        } else if (bName.includes('bill') || bName.includes('utilit') || bName.includes('rent')) {
          targetAcc = userAccounts.find(a => a.name.toLowerCase().includes('bill') || a.account_type === 'BANK' || a.account_type === 'MOBILE');
        }
      }

      if (targetAcc) {
        const newBal = toDecimal(targetAcc.balance).plus(splitAmt).toNumber();
        targetAcc.balance = newBal;
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', targetAcc.id), userId);
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: targetAcc.id,
          transaction_type: 'TRANSFER',
          category: 'Waterfall Split',
          amount: splitAmt,
          description: `Auto-Split Allocation: ${res.bucket_name} (${res.percentage}%)`,
          date: today,
        });
      }
    } else if (res.target_type === 'GOAL') {
      // Check if target_id points to a specific goal
      const specificGoal = res.target_id ? userGoals.find(g => String(g.id) === String(res.target_id)) : null;

      // 1. Find the linked Master Holding Vault account for goals
      let vaultAcc = userAccounts.find(a => String(a.id) === String(res.target_id));
      if (!vaultAcc && specificGoal && specificGoal.account_id) {
        vaultAcc = userAccounts.find(a => String(a.id) === String(specificGoal.account_id));
      }
      if (!vaultAcc) {
        const goalWithAcc = userGoals.find(g => g.account_id);
        if (goalWithAcc) {
          vaultAcc = userAccounts.find(a => String(a.id) === String(goalWithAcc.account_id));
        }
      }
      if (!vaultAcc) {
        vaultAcc = userAccounts.find(a =>
          a.account_type === 'SAVINGS' ||
          a.name.toLowerCase().includes('lock') ||
          a.name.toLowerCase().includes('sacco') ||
          a.name.toLowerCase().includes('vault') ||
          a.name.toLowerCase().includes('save')
        ) || userAccounts.find(a => a.account_type === 'MMF' || a.account_type === 'BANK');
      }

      // 2. Deposit full split bucket amount into the Master Holding Vault account
      if (vaultAcc) {
        const newBal = toDecimal(vaultAcc.balance).plus(splitAmt).toNumber();
        vaultAcc.balance = newBal;
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', vaultAcc.id), userId);
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: vaultAcc.id,
          transaction_type: 'TRANSFER',
          category: 'Waterfall Split',
          amount: splitAmt,
          description: `Auto-Split Goal Vault Deposit: Ksh ${splitAmt.toLocaleString()} (${res.bucket_name} - ${res.percentage}% into ${vaultAcc.name})`,
          date: today,
        });
      }

      // 3. Allocate to specific goal if chosen, otherwise sub-allocate across all active goals
      if (specificGoal) {
        const newGoalAmt = toDecimal(specificGoal.current_amount).plus(splitAmt).toNumber();
        specificGoal.current_amount = newGoalAmt;
        try {
          await scopeQueryByOwner(supabase.from('goals').update({ current_amount: newGoalAmt }).eq('id', specificGoal.id), userId);
        } catch (e) {}
      } else if (userGoals.length > 0) {
        const subAllocations = allocateGoalSubSplits(splitAmt, userGoals);
        for (const sub of subAllocations) {
          if (sub.allocated_amount > 0) {
            const currentGoal = userGoals.find(g => String(g.id) === String(sub.goal_id));
            if (currentGoal) {
              const newGoalAmt = toDecimal(currentGoal.current_amount).plus(sub.allocated_amount).toNumber();
              currentGoal.current_amount = newGoalAmt;
              try {
                await scopeQueryByOwner(supabase.from('goals').update({ current_amount: newGoalAmt }).eq('id', sub.goal_id), userId);
              } catch (e) {}
            }
          }
        }
      }
    } else if (res.target_type === 'DEBT') {
      const targetDebt = (res.target_id && userDebts.find(d => String(d.id) === String(res.target_id))) ||
        userDebts.find(d => d.debt_type === 'I_OWE' && d.status !== 'PAID');
      if (targetDebt) {
        const newPaid = toDecimal(targetDebt.paid_amount || 0).plus(splitAmt).toNumber();
        const totalAmt = Number(targetDebt.total_amount || 0);
        const newStatus = newPaid >= totalAmt && totalAmt > 0 ? 'PAID' : (targetDebt.status || 'ACTIVE');
        try {
          await scopeQueryByOwner(supabase.from('debts').update({ paid_amount: newPaid, status: newStatus }).eq('id', targetDebt.id), userId);
        } catch (e) {}
      }
      const payAcc = (res.target_id && userAccounts.find(a => String(a.id) === String(res.target_id))) ||
        userAccounts.find(a => a.account_type === 'MOBILE' || a.account_type === 'BANK' || a.account_type === 'CASH');
      if (payAcc) {
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: payAcc.id,
          transaction_type: 'EXPENSE',
          category: 'Debt Repayment',
          amount: splitAmt,
          description: `Auto-Split Debt Allocation: ${res.bucket_name} (${res.percentage}%)`,
          date: today,
        });
      }
    } else {
      // 'CASH' or 'CUSTOM' or any custom user-defined bucket type
      const explicitAcc = res.target_id ? userAccounts.find(a => String(a.id) === String(res.target_id)) : null;
      if (explicitAcc) {
        const newBal = toDecimal(explicitAcc.balance).plus(splitAmt).toNumber();
        explicitAcc.balance = newBal;
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', explicitAcc.id), userId);
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: explicitAcc.id,
          transaction_type: 'TRANSFER',
          category: 'Waterfall Split',
          amount: splitAmt,
          description: `Auto-Split Allocation: ${res.bucket_name} (${res.percentage}%)`,
          date: today,
        });
      } else {
        const cashAcc = userAccounts.find(a => a.account_type === 'CASH' || a.account_type === 'MOBILE' || a.account_type === 'MOBILE_MONEY');
        if (cashAcc && !sourceAccountId) {
          const newBal = toDecimal(cashAcc.balance).plus(splitAmt).toNumber();
          cashAcc.balance = newBal;
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', cashAcc.id), userId);
          await supabase.from('transactions').insert({
            ...(userId ? { user_id: userId } : {}),
            account_id: cashAcc.id,
            transaction_type: 'INCOME',
            category: 'Living Expenses',
            amount: splitAmt,
            description: `Daily Allocation: ${res.bucket_name} (${res.percentage}%)`,
            date: today,
          });
        }
      }
    }
  }

  // 100% Overflow Sweep: Extra profit above base target sweeps directly to MMF / Savings
  if (overflowAmt > 0) {
    const targetMmf = userAccounts.find(a => a.account_type === 'MMF' || (a.name || '').toLowerCase().includes('mmf') || (a.name || '').toLowerCase().includes('ziidi') || (a.name || '').toLowerCase().includes('britam')) ||
      userAccounts.find(a => a.account_type === 'SAVINGS') ||
      userAccounts[0];

    if (targetMmf) {
      const newBal = toDecimal(targetMmf.balance).plus(overflowAmt).toNumber();
      targetMmf.balance = newBal;
      await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', targetMmf.id), userId);
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: targetMmf.id,
        transaction_type: 'TRANSFER',
        category: 'Waterfall Split',
        amount: overflowAmt,
        description: `🚀 100% Overflow Sweep: Extra Ksh ${overflowAmt.toLocaleString(undefined, {minimumFractionDigits: 2})} profit swept directly to ${targetMmf.name}`,
        date: today,
      });

      return c.redirect(`/?toast=${encodeURIComponent(`Distributed base Ksh ${splitBaseAmt.toLocaleString()} across rules + Swept Ksh ${overflowAmt.toLocaleString()} overflow directly to ${targetMmf.name}!`)}#waterfall-card`, 303);
    }
  }

  return c.redirect('/?toast=Income+successfully+distributed+via+Waterfall+Split!#waterfall-card', 303);
});

// ------------------------------------------------------------------------------
// ALLOCATION RULES UPDATE (FULL BUCKET EDITING + DYNAMIC CUSTOM OPTIONS)
// ------------------------------------------------------------------------------
financeRoutes.post('/rules/update', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const deletedIds = new Set<string>(
    String(body['deleted_rule_ids'] || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );

  const orderedIds: string[] = [];
  const rawOrdered = String(body['ordered_rule_ids'] || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  for (const id of rawOrdered) {
    if (!deletedIds.has(id) && !orderedIds.includes(id)) {
      orderedIds.push(id);
    }
  }

  for (const key of Object.keys(body)) {
    if (key.startsWith('percentage_')) {
      const id = key.replace('percentage_', '');
      if (id && !deletedIds.has(id) && !orderedIds.includes(id)) {
        orderedIds.push(id);
      }
    } else if (key.startsWith('bucket_name_')) {
      const id = key.replace('bucket_name_', '');
      if (id && !deletedIds.has(id) && !orderedIds.includes(id)) {
        orderedIds.push(id);
      }
    }
  }

  const updatedRulesList: any[] = [];
  for (const id of orderedIds) {
    if (body[`bucket_name_${id}`] === undefined && body[`percentage_${id}`] === undefined) continue;
    const pct = parseFloat(String(body[`percentage_${id}`] ?? '0')) || 0.0;
    const bucketName = String(body[`bucket_name_${id}`] || 'Custom Option').trim() || 'Custom Option';
    const icon = String(body[`icon_${id}`] || '💰').trim() || '💰';
    const targetType = String(body[`target_type_${id}`] || 'CASH').trim() || 'CASH';
    const rawTargetId = body[`target_id_${id}`] ? String(body[`target_id_${id}`]).trim() : null;
    const targetId = rawTargetId && rawTargetId !== '' ? rawTargetId : null;

    updatedRulesList.push({
      id: String(id),
      bucket_name: bucketName,
      icon,
      percentage: pct,
      target_type: targetType,
      target_id: targetId,
      is_active: 1,
    });
  }

  // Also check if user typed a new option into the inline quick-add fields before hitting Save
  const inlineNewName = String(body['new_bucket_name'] || '').trim();
  if (inlineNewName) {
    const inlinePct = parseFloat(String(body['new_percentage'] || '10')) || 10.0;
    const inlineIcon = String(body['new_icon'] || '✨').trim() || '✨';
    const inlineType = String(body['new_target_type'] || 'CASH').trim() || 'CASH';
    const rawInlineTarget = body['new_target_id'] ? String(body['new_target_id']).trim() : null;
    updatedRulesList.push({
      id: `custom-${Date.now()}`,
      bucket_name: inlineNewName,
      icon: inlineIcon,
      percentage: inlinePct,
      target_type: inlineType,
      target_id: rawInlineTarget && rawInlineTarget !== '' ? rawInlineTarget : null,
      is_active: 1,
    });
  }

  // Sync with Supabase DB (resilient to schema cache or non-UUID target_ids, strictly owner-scoped)
  try {
    const { data: existingRules } = await scopeQueryByOwner(supabase.from('allocation_rules').select('*'), userId);
    const existingMap = new Map((existingRules || []).map((r: any) => [String(r.id), r]));

    const activeIdSet = new Set(updatedRulesList.map(r => String(r.id)));
    for (const [existingId] of existingMap.entries()) {
      if (!activeIdSet.has(existingId) || deletedIds.has(existingId)) {
        try {
          await scopeQueryByOwner(supabase.from('allocation_rules').delete().eq('id', existingId), userId);
        } catch (e) {}
      }
    }

    for (let i = 0; i < updatedRulesList.length; i++) {
      const r = updatedRulesList[i];
      const dbTargetId = isValidUuid(r.target_id) ? r.target_id : null;
      if (existingMap.has(String(r.id))) {
        try {
          await scopeQueryByOwner(supabase.from('allocation_rules').update({
            percentage: r.percentage,
            bucket_name: r.bucket_name,
            icon: r.icon,
            target_type: r.target_type,
            target_id: dbTargetId,
            is_active: 1,
          }).eq('id', r.id), userId);
        } catch (e) {}
      } else {
        try {
          const { data: inserted } = await supabase.from('allocation_rules').insert({
            ...(userId ? { user_id: userId } : {}),
            bucket_name: r.bucket_name,
            icon: r.icon,
            percentage: r.percentage,
            target_type: r.target_type,
            target_id: dbTargetId,
            is_active: 1,
          }).select().single();
          if (inserted && inserted.id) {
            r.id = String(inserted.id);
          }
        } catch (e) {}
      }
    }
  } catch (e) {
    console.warn('Allocation rules DB sync notice:', e);
  }

  if (updatedRulesList.length > 0) {
    saveAllocationRulesCookie(c, updatedRulesList);
  }

  return c.redirect('/?toast=Waterfall+split+rules+updated+successfully!', 303);
});

// ------------------------------------------------------------------------------
// ALLOCATION RULE CREATE (ADD NEW BUCKET)
// ------------------------------------------------------------------------------
financeRoutes.post('/rules/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const bucketName = String(body['bucket_name'] || 'New Allocation Bucket').trim();
  const icon = String(body['icon'] || '💰').trim() || '💰';
  const percentage = parseFloat(String(body['percentage'] || '10')) || 10.0;
  const targetType = String(body['target_type'] || 'CASH').trim() || 'CASH';
  const rawTargetId = body['target_id'] ? String(body['target_id']).trim() : null;
  const targetId = rawTargetId && rawTargetId !== '' ? rawTargetId : null;

  let existingDbRules: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('allocation_rules').select('*'), userId);
    existingDbRules = data || [];
  } catch (e) {}

  const currentRules = resolveEffectiveAllocationRules(c, existingDbRules);

  let newRuleId = `custom-${Date.now()}`;
  try {
    const { data: inserted } = await supabase.from('allocation_rules').insert({
      ...(userId ? { user_id: userId } : {}),
      bucket_name: bucketName,
      icon: icon,
      percentage: percentage,
      target_type: targetType,
      target_id: isValidUuid(targetId) ? targetId : null,
      is_active: 1,
    }).select().single();
    if (inserted && inserted.id) {
      newRuleId = String(inserted.id);
    }
  } catch (e) {}

  currentRules.push({
    id: newRuleId,
    bucket_name: bucketName,
    icon,
    percentage,
    target_type: targetType,
    target_id: targetId,
    is_active: 1,
  });

  saveAllocationRulesCookie(c, currentRules);

  return c.redirect('/?toast=New+allocation+bucket+added+successfully!', 303);
});

// ------------------------------------------------------------------------------
// ALLOCATION RULE DELETE (REMOVE BUCKET)
// ------------------------------------------------------------------------------
financeRoutes.post('/rules/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');

  let existingDbRules: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('allocation_rules').select('*'), userId);
    existingDbRules = data || [];
  } catch (e) {}

  const currentRules = resolveEffectiveAllocationRules(c, existingDbRules);
  const remainingRules = currentRules.filter((r: any) => String(r.id) !== String(id));

  if (id) {
    try {
      await scopeQueryByOwner(supabase.from('allocation_rules').delete().eq('id', id), userId);
    } catch (e) {}
  }

  if (remainingRules.length > 0) {
    saveAllocationRulesCookie(c, remainingRules);
  }

  return c.redirect('/?toast=Allocation+bucket+removed', 303);
});

// ------------------------------------------------------------------------------
// ALLOCATION RULES RESET TO DEFAULT 5
// ------------------------------------------------------------------------------
financeRoutes.post('/rules/reset', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  try {
    await scopeQueryByOwner(supabase.from('allocation_rules').delete(), userId);
  } catch (e) {}

  saveAllocationRulesCookie(c, DEFAULT_ALLOCATION_RULES);
  return c.redirect('/?toast=Split+rules+reset+to+default+5+buckets!', 303);
});

financeRoutes.post('/rules/preset', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const presetKey = String(body['preset_key'] || 'PAY_YOURSELF_FLEET').trim();
  const preset = SPLIT_RATIO_PRESETS[presetKey] || SPLIT_RATIO_PRESETS.PAY_YOURSELF_FLEET;
  const targetRules = preset.rules.map(r => ({ ...r }));

  try {
    if (userId) {
      await scopeQueryByOwner(supabase.from('allocation_rules').delete(), userId);
      const toInsert = targetRules.map(r => ({
        user_id: userId,
        bucket_name: r.bucket_name,
        target_type: r.target_type,
        target_id: null,
        percentage: r.percentage,
        icon: r.icon,
        is_active: 1,
      }));
      const { data: inserted } = await supabase.from('allocation_rules').insert(toInsert).select();
      if (inserted && inserted.length > 0) {
        saveAllocationRulesCookie(c, inserted);
        return c.redirect(`/?toast=${encodeURIComponent(`Applied ${preset.label}!`)}`, 303);
      }
    } else {
      await scopeQueryByOwner(supabase.from('allocation_rules').delete(), null);
    }
  } catch (e) {}

  saveAllocationRulesCookie(c, targetRules);
  return c.redirect(`/?toast=${encodeURIComponent(`Applied ${preset.label}!`)}`, 303);
});

// ------------------------------------------------------------------------------
// SYSTEM DATA RESET (CLEAN SLATE - STRICTLY OWNER-SCOPED & RATE-LIMITED)
// ------------------------------------------------------------------------------
export { ALL_USER_DATA_COOKIES };

export function clearAllUserDataCookies(c: any): void {
  try {
    for (const cookieName of ALL_USER_DATA_COOKIES) {
      setCookie(c, cookieName, '', buildCookieOptions(c, { maxAge: 0 }));
    }
  } catch (e) {}
}

export function clearInMemoryStoreData(userId?: string | null): void {
  const tablesToClear = [
    'accounts',
    'transactions',
    'goals',
    'budgets',
    'debts',
    'bills',
    'bikes',
    'rider_logs',
    'maintenance_schedules',
    'compliance_deadlines',
    'bike_financings',
    'allocation_rules',
  ];
  for (const t of tablesToClear) {
    const list = inMemoryStore[t] || [];
    inMemoryStore[t] = list.filter((row: any) => {
      const rowOwner = row?.user_id ?? null;
      return userId ? rowOwner !== userId : rowOwner !== null;
    });
  }
}

financeRoutes.post('/system/reset-data', async (c) => {
  const rl = checkRateLimit(`reset:${getClientIp(c)}`, 3, 10 * 60 * 1000);
  if (!rl.allowed) {
    c.header('Retry-After', String(rl.retryAfterSec));
    return c.text('Too many reset requests. Please wait before trying again.', 429);
  }

  const { supabase, userId } = await getRequestContext(c);
  const body: any = await c.req.parseBody().catch(() => ({}));
  const returnTo = sanitizeRedirectPath(body['return_to'] || c.req.query('return_to'), '/');

  const tables = [
    'transactions',
    'rider_logs',
    'debts',
    'budgets',
    'goals',
    'bills',
    'maintenance_schedules',
    'compliance_deadlines',
    'bike_financings',
    'allocation_rules',
    'bikes',
    'accounts',
  ];

  for (const t of tables) {
    try {
      await scopeQueryByOwner(supabase.from(t).delete(), userId);
    } catch (e) {}
  }

  clearInMemoryStoreData(userId);
  clearAllUserDataCookies(c);

  const sep = returnTo.includes('?') ? '&' : '?';
  return c.redirect(`${returnTo}${sep}toast=All+data+cleared!+Ready+for+a+fresh+start.&reset_ls=1`, 303);
});

// ------------------------------------------------------------------------------
// M-PESA & BANK BATCH SMS PARSING & IMPORT
// ------------------------------------------------------------------------------
// Helper to accurately extract all M-Pesa and Kenyan Bank SMS transactions
function extractAllSmsTransactions(rawText: string): any[] {
  if (!rawText || !rawText.trim()) return [];

  // Split into chunks by double newline or common SMS boundary markers
  const chunks = rawText.split(/\n\s*\n+|(?=Dear Customer)|(?=MCo-op Cash:)/i).map(s => s.trim()).filter(Boolean);
  const results: any[] = [];
  const seen = new Set<string>();

  for (const chunk of chunks) {
    const isExplicitBank = /Dear Customer|credited with|debited with|Ref:\s*(?:BQD|EQ|KCB|COOP|[A-Za-z0-9]+)|MCo-op/i.test(chunk) && !/New M-PESA/i.test(chunk);
    if (isExplicitBank) {
      const bRes = parseMultipleBankMessages(chunk);
      for (const b of bRes) {
        if (!seen.has(b.code)) {
          seen.add(b.code);
          results.push(b);
        }
      }
    } else {
      const mRes = parseMultipleMpesaMessages(chunk);
      for (const m of mRes) {
        if (!seen.has(m.code)) {
          seen.add(m.code);
          results.push(m);
        }
      }
    }
  }

  // Fallback for contiguous unchunked text
  if (results.length === 0) {
    const isExplicitBank = /Dear Customer|credited with|debited with|MCo-op/i.test(rawText) && !/New M-PESA/i.test(rawText);
    return isExplicitBank ? parseMultipleBankMessages(rawText) : parseMultipleMpesaMessages(rawText);
  }

  return results;
}

financeRoutes.post('/finance/mpesa/parse', async (c) => {
  const body = await c.req.parseBody();
  const rawText = sanitizeText(body['raw_sms'], 20000, true);
  const parsed = extractAllSmsTransactions(rawText);
  return c.json({ success: true, count: parsed.length, transactions: parsed });
});

financeRoutes.post('/finance/mpesa/import', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const accountId = sanitizeText(body['account_id'], 80);
  const rawText = sanitizeText(body['raw_sms'], 20000, true);
  const reviewedJson = sanitizeText(body['reviewed_transactions'], 40000, true);

  if (!accountId) {
    return c.redirect('/?toast=Please+select+an+account+to+import+into', 303);
  }

  let parsedList: any[] = [];
  if (reviewedJson && reviewedJson.trim()) {
    try {
      parsedList = JSON.parse(reviewedJson);
    } catch {
      parsedList = [];
    }
  }

  if (parsedList.length === 0) {
    parsedList = extractAllSmsTransactions(rawText);
  }

  if (parsedList.length === 0) {
    return c.redirect('/?toast=No+valid+M-Pesa+or+Bank+SMS+found+in+the+pasted+text', 303);
  }

  const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
  if (!acc) {
    return c.redirect('/?toast=Account+not+found', 303);
  }

  // 🛡️ Duplicate SMS Ref-Code Protection across batch import
  let uniqueList = parsedList;
  let skippedDupCount = 0;
  try {
    const { data: existingTxs } = await scopeQueryByOwner(supabase.from('transactions').select('id, description'), userId);
    const dedup = filterDuplicateSmsEntries(
      parsedList.map(t => ({ ...t, ref_code: t.code || t.ref_code || null })),
      existingTxs || []
    );
    uniqueList = dedup.unique;
    skippedDupCount = dedup.skippedCount;
  } catch {}

  let currentBalance = toDecimal(acc.balance);
  const bills = getRecurringBills(c);
  let billsUpdated = false;
  const currentMonth = new Date().toISOString().slice(0, 7);

  let importedCount = 0;
  let latestSmsBalance: number | null = null;
  for (const t of uniqueList) {
    const amountKes = Number(t.amount_kes || t.amount || 0);
    if (!amountKes || amountKes <= 0) continue;

    const category = t.category || t.suggested_category || 'Living Expenses';
    const description = t.description || `SMS import #${t.code || ''}`;
    const date = t.date || new Date().toISOString().slice(0, 10);
    const txType = (t.type === 'INCOME') ? 'INCOME' : 'EXPENSE';
    if (typeof t.balance_kes === 'number' && isFinite(t.balance_kes) && t.balance_kes >= 0) {
      latestSmsBalance = t.balance_kes;
    }
    
    const { data: insertedTx, error: txError } = await supabase.from('transactions').insert({
      ...(userId ? { user_id: userId } : {}),
      account_id: accountId,
      amount: amountKes,
      transaction_type: txType,
      category: category,
      description: description,
      date: date,
    }).select().single();

    if (!txError) {
      if (txType === 'INCOME') {
        currentBalance = currentBalance.plus(amountKes);
      } else {
        currentBalance = currentBalance.minus(amountKes);
        const probeTx = {
          id: insertedTx?.id,
          transaction_type: 'EXPENSE',
          category,
          description,
          date,
          amount: amountKes,
        };
        const bIdx = bills.findIndex((b) => doesTransactionMatchRecurringBill(probeTx, b, currentMonth));
        if (bIdx >= 0) {
          bills[bIdx] = {
            ...bills[bIdx],
            amount: amountKes,
            is_paid_this_month: true,
            last_paid_month: currentMonth,
            last_paid_date: date,
            account_id: accountId || bills[bIdx].account_id,
            last_tx_id: insertedTx?.id ? String(insertedTx.id) : bills[bIdx].last_tx_id,
            unpaid_override_month: undefined,
          };
          billsUpdated = true;
        }
      }
      importedCount++;
    }
  }

  if (billsUpdated) {
    saveRecurringBillsCookie(c, bills);
  }

  if (acc) {
    await scopeQueryByOwner(supabase.from('accounts').update({ balance: currentBalance.toNumber() }).eq('id', accountId), userId);
    if (latestSmsBalance !== null) {
      const tracked = currentBalance.toNumber();
      const diff = Math.round((tracked - latestSmsBalance) * 100) / 100;
      if (Math.abs(diff) >= 1) {
        saveSmsBalanceDriftCookie(c, {
          owner: userId || 'guest',
          account_id: accountId,
          account_name: String(acc.name || 'Wallet'),
          tracked_balance: Math.round(tracked * 100) / 100,
          sms_balance: Math.round(latestSmsBalance * 100) / 100,
          diff_kes: diff,
          detected_at: new Date().toISOString().slice(0, 10),
        });
      } else {
        saveSmsBalanceDriftCookie(c, null);
      }
    }
  }

  const importMsg = skippedDupCount > 0
    ? `Successfully imported ${importedCount} SMS transaction${importedCount === 1 ? '' : 's'}! (🛡️ Skipped ${skippedDupCount} duplicate${skippedDupCount === 1 ? '' : 's'})`
    : `Successfully imported ${importedCount} SMS transactions into ledger!`;
  return c.redirect(`/?toast=${encodeURIComponent(importMsg)}`, 303);
});

// ------------------------------------------------------------------------------
// 📄 1-CLICK PRINTABLE / PDF FINANCIAL STATEMENT
// ------------------------------------------------------------------------------
financeRoutes.get('/finance/statement', async (c) => {
  const { supabase, userId, username } = await getRequestContext(c);
  if (!userId) {
    return c.redirect('/login?toast=Please+log+in+to+view+your+financial+statement', 303);
  }

  const accQuery = scopeQueryByOwner(supabase.from('accounts').select('*'), userId).order('created_at', { ascending: true });
  const txQuery = scopeQueryByOwner(supabase.from('transactions').select('*'), userId).order('date', { ascending: false }).order('created_at', { ascending: false });
  const debtQuery = scopeQueryByOwner(supabase.from('debts').select('*'), userId).order('due_at', { ascending: true });
  const goalQuery = scopeQueryByOwner(supabase.from('goals').select('*'), userId).order('created_at', { ascending: true });

  const [accRes, txRes, debtRes, goalRes] = await Promise.all([accQuery, txQuery, debtQuery, goalQuery]);
  const accounts = accRes.data || [];
  const transactions = sortTransactionsLatestFirst(txRes.data || []);
  const debts = debtRes.data || [];
  const savedHorizons = getSavedGoalHorizons(c);
  const goals = (goalRes.data || []).map((g: any) => ({
    ...g,
    horizon: resolveGoalHorizon(g, savedHorizons),
  }));

  const totalBalance = accounts.reduce((sum, a) => sum + Number(a.balance || 0), 0);
  
  const now = new Date();
  const currentMonthStr = now.toISOString().slice(0, 7);
  const monthlyTxs = transactions.filter((t: any) => t.date && t.date.startsWith(currentMonthStr));
  const monthlyIncome = monthlyTxs.filter((t: any) => !isTransferTransaction(t) && t.transaction_type === 'INCOME').reduce((sum: number, t: any) => sum + Number(t.amount || 0), 0);
  const monthlyExpenses = monthlyTxs.filter((t: any) => !isTransferTransaction(t) && t.transaction_type === 'EXPENSE').reduce((sum: number, t: any) => sum + Number(t.amount || 0), 0);
  const netSavings = monthlyIncome - monthlyExpenses;

  const totalDebt = debts.filter((d: any) => d.status !== 'PAID').reduce((sum: number, d: any) => sum + (Number(d.total_amount || 0) - Number(d.paid_amount || 0)), 0);

  const runwayStatus = calculateEmergencyRunway(totalBalance, monthlyExpenses, 25000);
  const healthScore = calculateFinancialHealthScore({
    liquidBalance: totalBalance,
    totalDebt,
    monthlyIncome,
    monthlyExpenses,
    runwayMonths: runwayStatus.months,
  });

  const html = renderFinancialStatement({
    username: username || 'Member',
    accounts,
    transactions,
    goals,
    debts,
    total_balance: totalBalance,
    monthly_income: monthlyIncome,
    monthly_expenses: monthlyExpenses,
    net_savings: netSavings,
    total_debt: totalDebt,
    runway_status: runwayStatus,
    health_score: healthScore,
    currency: 'Ksh',
  });

  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return c.html(html);
});

// ------------------------------------------------------------------------------
// 🔁 RECURRING MONTHLY BILLS & STANDING ORDERS CHECKLIST
// ------------------------------------------------------------------------------
export interface RecurringBillItem {
  id: string;
  name: string;
  category: string;
  amount: number;
  due_day: number; // 1 - 31
  icon: string;
  is_paid_this_month: boolean;
  last_paid_month?: string; // YYYY-MM
  last_paid_date?: string;  // YYYY-MM-DD
  account_id?: string;
  last_tx_id?: string;
  unpaid_override_month?: string;
}

export const DEFAULT_RECURRING_BILLS: RecurringBillItem[] = [];

export function doesTransactionMatchRecurringBill(t: any, b: RecurringBillItem, currentMonth: string): boolean {
  if (!t || !b) return false;
  if (isTransferTransaction(t) || t.transaction_type !== 'EXPENSE') return false;
  const txDate = String(t.date || '');
  if (currentMonth && txDate && !txDate.startsWith(currentMonth)) return false;

  if (b.last_tx_id && t.id && String(t.id) === String(b.last_tx_id)) {
    return true;
  }

  const desc = String(t.description || '').toLowerCase().trim();
  const cat = String(t.category || '').toLowerCase().trim();
  const billName = String(b.name || '').toLowerCase().trim();
  if (!billName) return false;

  if (desc && desc.includes(billName)) return true;
  if (desc.length >= 4 && billName.length >= 4 && billName.includes(desc)) return true;

  // Smart keyword matching for standard recurring bills & standing orders
  const combinedTxText = `${desc} ${cat}`;
  if ((b.id === 'bill-rent' || /\b(rent|landlord)\b/i.test(billName)) && /\b(house\s+rent|monthly\s+rent|rent|landlord)\b/i.test(combinedTxText)) {
    return true;
  }
  if ((b.id === 'bill-kplc' || /\b(kplc|token|prepaid|electricity)\b/i.test(billName)) && /\b(kplc|k\.p\.l\.c|token|tokens|prepaid|kenya\s+power|electricity)\b/i.test(combinedTxText)) {
    return true;
  }
  if ((b.id === 'bill-wifi' || /\b(wifi|wi-fi|internet|zuku|fibre|fiber|data\s+bundle)\b/i.test(billName)) && /\b(wifi|wi-fi|internet|zuku|safaricom\s+home|fibre|fiber|monthly\s+data)\b/i.test(combinedTxText)) {
    return true;
  }
  if ((b.id === 'bill-sha' || /\b(sha|shif|nhif)\b/i.test(billName)) && /\b(sha|shif|nhif|social\s+health)\b/i.test(combinedTxText)) {
    return true;
  }
  if ((b.id === 'bill-water' || /\b(water|garbage)\b/i.test(billName)) && /\b(water|garbage|sewerage|nairobi\s+water)\b/i.test(combinedTxText)) {
    return true;
  }

  return false;
}

export function reconcileRecurringBillsAndTransactions(
  c: any,
  rawBills: RecurringBillItem[],
  dbBills: any[] = [],
  txs: any[] = [],
  currentMonth: string
): { recurringBills: RecurringBillItem[]; syncedTransactions: any[] } {
  const bills = [...(rawBills || [])];
  const existingNames = new Set(bills.map((b) => String(b.name || '').toLowerCase().trim()));

  // Merge any DB bills from `bills` table so Standing Orders & DB bills are unified
  for (const dbBill of (dbBills || [])) {
    const title = String(dbBill.title || dbBill.name || '').trim();
    if (!title || existingNames.has(title.toLowerCase())) continue;
    existingNames.add(title.toLowerCase());
    const paidThisMonth = Boolean(dbBill.last_paid_date && String(dbBill.last_paid_date).startsWith(currentMonth));
    const resolvedDbCat = inferSmartBillCategory(title, dbBill.category ? String(dbBill.category) : 'AUTO');
    bills.push({
      id: String(dbBill.id || `db-bill-${Date.now()}`),
      name: title,
      category: resolvedDbCat.category,
      amount: Number(dbBill.amount || 0),
      due_day: Math.min(31, Math.max(1, Number(dbBill.due_day || 5))),
      icon: resolvedDbCat.icon,
      is_paid_this_month: paidThisMonth,
      last_paid_month: paidThisMonth ? currentMonth : undefined,
      last_paid_date: paidThisMonth ? String(dbBill.last_paid_date) : undefined,
      account_id: dbBill.payment_account_id ? String(dbBill.payment_account_id) : undefined,
    });
  }

  const syncedTxs = [...(txs || [])];
  let cookieDirty = false;

  for (let i = 0; i < bills.length; i++) {
    const b = bills[i];
    const matchedTxs = syncedTxs.filter((t) => doesTransactionMatchRecurringBill(t, b, currentMonth));

    if (matchedTxs.length > 0) {
      // Expense transaction(s) exist in the ledger for this recurring bill this month
      if (b.unpaid_override_month !== currentMonth) {
        const latestTx = matchedTxs[0];
        const totalPaidKes = matchedTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);
        const nextAmt = totalPaidKes > 0 ? totalPaidKes : b.amount;
        if (!b.is_paid_this_month || b.amount !== nextAmt || b.last_paid_month !== currentMonth) {
          bills[i] = {
            ...b,
            amount: nextAmt,
            is_paid_this_month: true,
            last_paid_month: currentMonth,
            last_paid_date: latestTx.date || `${currentMonth}-01`,
            account_id: latestTx.account_id || b.account_id,
            last_tx_id: latestTx.id ? String(latestTx.id) : b.last_tx_id,
          };
          cookieDirty = true;
        }
      }
    } else if (b.is_paid_this_month && b.amount > 0) {
      // Bill is marked as paid in the checklist, but no corresponding expense transaction is in `txs` yet!
      // Inject the expense transaction into `syncedTxs` so Monthly Expenses, Category Budgets, and Ledger match 100%.
      const paidDate = b.last_paid_date && String(b.last_paid_date).startsWith(currentMonth)
        ? b.last_paid_date
        : new Date().toISOString().slice(0, 10);
      const resolvedBillCat = inferSmartBillCategory(b.name, b.category).category;
      syncedTxs.unshift({
        id: b.last_tx_id || `bill-sync-${b.id}-${currentMonth}`,
        account_id: b.account_id || null,
        transaction_type: 'EXPENSE',
        category: resolvedBillCat,
        amount: Number(b.amount) || 0,
        description: `${b.icon || '⚡'} ${b.name} (Monthly Bill — ${currentMonth})`,
        date: paidDate,
        created_at: new Date().toISOString(),
      });
    }
  }

  if (cookieDirty) {
    saveRecurringBillsCookie(c, bills);
  }

  return {
    recurringBills: bills,
    syncedTransactions: syncedTxs,
  };
}

export function getRecurringBills(c: any): RecurringBillItem[] {
  const currentMonth = new Date().toISOString().slice(0, 7);
  try {
    const raw = getCookie(c, 'finatrack_recurring_bills') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) {
        return parsed.map((b: any) => {
          const resolved = inferSmartBillCategory(String(b.name || ''), b.category);
          const rawIcon = String(b.icon || '').trim();
          const finalIcon = (!rawIcon || (rawIcon === '⚡' && resolved.category !== 'Utilities & Bills'))
            ? resolved.icon
            : rawIcon;
          return {
            ...b,
            category: resolved.category,
            icon: finalIcon,
            amount: Number(b.amount) || 0,
            due_day: Math.min(31, Math.max(1, Number(b.due_day) || 5)),
            // Auto-reset paid flag if a new calendar month has started
            is_paid_this_month: b.last_paid_month === currentMonth ? Boolean(b.is_paid_this_month) : false,
          };
        });
      }
    }
  } catch (e) {}
  return DEFAULT_RECURRING_BILLS;
}

export function saveRecurringBillsCookie(c: any, bills: RecurringBillItem[]): void {
  try {
    const trimmed = (bills || []).slice(0, 30);
    setCookie(c, 'finatrack_recurring_bills', encodeURIComponent(JSON.stringify(trimmed)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

financeRoutes.post('/finance/bills/create', async (c) => {
  const body = await c.req.parseBody();
  const name = String(body['name'] || '').trim();
  const amount = Math.max(0, parseFloat(String(body['amount'] || '0')) || 0);
  const due_day = Math.min(31, Math.max(1, parseInt(String(body['due_day'] || '5'), 10) || 5));
  const rawIcon = String(body['icon'] || '').trim();
  const resolved = inferSmartBillCategory(name, String(body['category'] || 'AUTO'));
  const category = resolved.category;
  const icon = (!rawIcon || (rawIcon === '⚡' && resolved.icon !== '⚡')) ? resolved.icon : rawIcon;
  const accountId = body['account_id'] ? String(body['account_id']).trim() : undefined;

  if (!name || amount <= 0) {
    return c.redirect('/?toast=Please+enter+a+valid+bill+name+and+amount#recurring-bills-card', 303);
  }

  const bills = getRecurringBills(c);
  const newBill: RecurringBillItem = {
    id: 'bill_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
    name,
    category,
    amount,
    due_day,
    icon,
    is_paid_this_month: false,
    ...(accountId ? { account_id: accountId } : {}),
  };

  saveRecurringBillsCookie(c, [...bills, newBill]);
  return c.redirect(`/?toast=${encodeURIComponent(`✅ Added recurring bill: ${name} → ${icon} ${category} (Ksh ${amount.toLocaleString()}/mo)`)}#recurring-bills-card`, 303);
});

financeRoutes.post('/finance/bills/toggle-pay/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const billId = c.req.param('id');
  const body = await c.req.parseBody().catch(() => ({} as any));
  const accountId = String(body['account_id'] || '').trim();
  const customAmt = parseFloat(String(body['paid_amount'] || '0'));

  const bills = getRecurringBills(c);
  const idx = bills.findIndex((b) => String(b.id) === String(billId));
  if (idx < 0) {
    return c.redirect('/?toast=Recurring+bill+not+found#recurring-bills-card', 303);
  }

  const target = bills[idx];
  const nowIso = new Date().toISOString().slice(0, 10);
  const currentMonth = nowIso.slice(0, 7);
  const markingPaid = !target.is_paid_this_month;
  const effectiveAmt = customAmt > 0 ? customAmt : target.amount;
  const effectiveAccId = accountId || target.account_id || '';

  let createdTxId: string | undefined = undefined;

  if (markingPaid && effectiveAmt > 0) {
    // Always record the expense transaction so Recurring Bills and Monthly Expenses stay 100% synced
    try {
      if (effectiveAccId) {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', effectiveAccId), userId).single();
        if (acc) {
          const updatedBal = toDecimal(acc.balance).minus(effectiveAmt).toNumber();
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: updatedBal }).eq('id', effectiveAccId), userId);
        }
      }
      const resolvedTargetCat = inferSmartBillCategory(target.name, target.category).category;
      const { data: insertedTx } = await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: effectiveAccId || null,
        transaction_type: 'EXPENSE',
        category: resolvedTargetCat,
        amount: effectiveAmt,
        description: `${target.icon || '⚡'} ${target.name} (Monthly Bill — ${currentMonth})`,
        date: nowIso,
      }).select().single();
      if (insertedTx && insertedTx.id) {
        createdTxId = String(insertedTx.id);
      }
    } catch (e) {}
  } else if (!markingPaid) {
    // Reopening as unpaid: remove the corresponding expense transaction(s) for this month and restore account balance
    try {
      const { data: expTxs } = await scopeQueryByOwner(supabase.from('transactions').select('*').eq('transaction_type', 'EXPENSE'), userId);
      const matchingTxs = (expTxs || []).filter((t: any) =>
        (target.last_tx_id && String(t.id) === String(target.last_tx_id)) ||
        doesTransactionMatchRecurringBill(t, target, currentMonth)
      );

      for (const mTx of matchingTxs) {
        if (mTx.account_id) {
          const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', mTx.account_id), userId).single();
          if (acc) {
            const restoredBal = toDecimal(acc.balance).plus(Number(mTx.amount || 0)).toNumber();
            await scopeQueryByOwner(supabase.from('accounts').update({ balance: restoredBal }).eq('id', mTx.account_id), userId);
          }
        }
        await scopeQueryByOwner(supabase.from('transactions').delete().eq('id', mTx.id), userId);
      }
    } catch (e) {}
  }

  bills[idx] = {
    ...target,
    amount: effectiveAmt,
    is_paid_this_month: markingPaid,
    last_paid_month: markingPaid ? currentMonth : undefined,
    last_paid_date: markingPaid ? nowIso : undefined,
    account_id: effectiveAccId || undefined,
    last_tx_id: markingPaid ? createdTxId : undefined,
    unpaid_override_month: markingPaid ? undefined : currentMonth,
  };
  saveRecurringBillsCookie(c, bills);

  const msg = markingPaid
    ? `✅ Marked "${target.name}" (Ksh ${effectiveAmt.toLocaleString()}) as PAID & recorded in Monthly Expenses!`
    : `↺ Reopened "${target.name}" as unpaid & removed from Monthly Expenses.`;
  return c.redirect(`/?toast=${encodeURIComponent(msg)}#recurring-bills-card`, 303);
});

financeRoutes.post('/finance/bills/sync-expenses', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const nowIso = new Date().toISOString().slice(0, 10);
  const currentMonth = nowIso.slice(0, 7);

  const { data: existingTxs } = await scopeQueryByOwner(supabase.from('transactions').select('*'), userId).order('date', { ascending: false });
  const txs = existingTxs || [];

  const bills = getRecurringBills(c);
  let newlyRecordedInLedger = 0;
  let newlyMarkedPaidFromLedger = 0;

  for (let i = 0; i < bills.length; i++) {
    const b = bills[i];
    const matchedTxs = txs.filter((t: any) => doesTransactionMatchRecurringBill(t, b, currentMonth));

    if (matchedTxs.length > 0) {
      const latestTx = matchedTxs[0];
      const totalPaid = matchedTxs.reduce((s: number, t: any) => s + Number(t.amount || 0), 0);
      if (!b.is_paid_this_month || b.amount !== totalPaid) {
        newlyMarkedPaidFromLedger++;
      }
      bills[i] = {
        ...b,
        amount: totalPaid > 0 ? totalPaid : b.amount,
        is_paid_this_month: true,
        last_paid_month: currentMonth,
        last_paid_date: latestTx.date || nowIso,
        account_id: latestTx.account_id || b.account_id,
        last_tx_id: latestTx.id ? String(latestTx.id) : b.last_tx_id,
        unpaid_override_month: undefined,
      };
    } else if (b.is_paid_this_month && b.amount > 0) {
      // Paid in checklist but missing in `transactions` table -> insert it now
      try {
        const paidDate = b.last_paid_date && String(b.last_paid_date).startsWith(currentMonth) ? b.last_paid_date : nowIso;
        const resolvedBillCat = inferSmartBillCategory(b.name, b.category).category;
        const { data: insertedTx } = await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: b.account_id || null,
          transaction_type: 'EXPENSE',
          category: resolvedBillCat,
          amount: Number(b.amount) || 0,
          description: `${b.icon || '⚡'} ${b.name} (Monthly Bill — ${currentMonth})`,
          date: paidDate,
        }).select().single();
        if (insertedTx && insertedTx.id) {
          bills[i] = {
            ...b,
            last_tx_id: String(insertedTx.id),
          };
        }
        newlyRecordedInLedger++;
      } catch (e) {}
    }
  }

  saveRecurringBillsCookie(c, bills);
  const summaryMsg = `🔄 Recurring Bills & Monthly Expenses 100% synced (${newlyMarkedPaidFromLedger} matched from ledger, ${newlyRecordedInLedger} backfilled to expenses)!`;
  return c.redirect(`/?toast=${encodeURIComponent(summaryMsg)}#recurring-bills-card`, 303);
});

financeRoutes.post('/finance/bills/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const billId = c.req.param('id');
  const currentMonth = new Date().toISOString().slice(0, 7);
  const allBills = getRecurringBills(c);
  const target = allBills.find((b) => String(b.id) === String(billId));

  if (target && target.is_paid_this_month && target.last_tx_id) {
    try {
      const { data: mTx } = await scopeQueryByOwner(supabase.from('transactions').select('*').eq('id', target.last_tx_id), userId).single();
      if (mTx) {
        if (mTx.account_id) {
          const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', mTx.account_id), userId).single();
          if (acc) {
            const restoredBal = toDecimal(acc.balance).plus(Number(mTx.amount || 0)).toNumber();
            await scopeQueryByOwner(supabase.from('accounts').update({ balance: restoredBal }).eq('id', mTx.account_id), userId);
          }
        }
        await scopeQueryByOwner(supabase.from('transactions').delete().eq('id', mTx.id), userId);
      }
    } catch (e) {}
  }

  const bills = allBills.filter((b) => String(b.id) !== String(billId));
  saveRecurringBillsCookie(c, bills);
  return c.redirect('/?toast=Recurring+bill+removed#recurring-bills-card', 303);
});

// ------------------------------------------------------------------------------
// QUICK DAILY LOGGER (1-TAP DAILY EARNINGS & EXPENSES CLOSEOUT FROM FINANCE HUB)
// ------------------------------------------------------------------------------
financeRoutes.post('/finance/daily-logger', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const shiftDate = parseSafeDate(body['date']);
  const totalEarned = parseSafeAmount(body['total_earned']);
  const fuelCost = parseSafeAmount(body['fuel_cost']);
  const foodSpent = parseSafeAmount(body['food_spent']);
  const airtimeSpent = parseSafeAmount(body['airtime_spent']);
  const maintenanceCost = parseSafeAmount(body['maintenance_cost']);
  const miscExpenses = parseSafeAmount(body['misc_expenses']);
  const kilometers = parseSafeAmount(body['kilometers']);
  const channel = body['channel'] ? sanitizeText(body['channel'], 40) : 'ALL';
  const powerType = String(channel || '').toUpperCase().includes('_EV') ? 'ELECTRIC' : 'PETROL';
  const notes = sanitizeText(body['notes'], 300) || 'Daily Logger Closeout';
  let accountId = body['account_id'] ? sanitizeText(body['account_id'], 80) : null;

  const totalExpenses = toDecimal(fuelCost)
    .plus(foodSpent)
    .plus(airtimeSpent)
    .plus(maintenanceCost)
    .plus(miscExpenses)
    .toNumber();
  const netProfit = toDecimal(totalEarned).minus(totalExpenses).toNumber();

  // Auto-select primary account if none selected (owner-scoped)
  if (!accountId) {
    try {
      const { data: allAccs } = await scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
      if (allAccs && allAccs.length > 0) {
        const primary =
          allAccs.find((a: any) => /m-pesa|mpesa|wallet|cash/i.test(String(a.name || ''))) ||
          allAccs[0];
        if (primary && primary.id) {
          accountId = String(primary.id);
        }
      }
    } catch (e) {}
  }

  // 1. Insert into rider_logs (DB + Cookie) so Rider Command Center & Daily Logger stay 100% synced
  let primaryLogId = `shift-${Date.now()}`;
  try {
    const { data: insertedLog, error: logErr } = await supabase
      .from('rider_logs')
      .insert({
        ...(userId ? { user_id: userId } : {}),
        date: shiftDate,
        total_earned: totalEarned,
        fuel_cost: fuelCost,
        food_spent: foodSpent,
        airtime_spent: airtimeSpent,
        maintenance_cost: maintenanceCost,
        misc_expenses: miscExpenses,
        kilometers,
        net_profit: netProfit,
        notes,
      })
      .select()
      .single();
    if (!logErr && insertedLog && insertedLog.id) {
      primaryLogId = String(insertedLog.id);
    }
  } catch (e) {}

  const existingLogs = getSavedRiderLogs(c);
  const cookieEntry = {
    id: primaryLogId,
    ...(userId ? { user_id: userId } : {}),
    date: shiftDate,
    channel,
    power_type: powerType,
    total_earned: totalEarned,
    fuel_cost: fuelCost,
    food_spent: foodSpent,
    airtime_spent: airtimeSpent,
    maintenance_cost: maintenanceCost,
    misc_expenses: miscExpenses,
    kilometers,
    net_profit: netProfit,
    notes,
    created_at: new Date().toISOString(),
  };
  saveRiderLogsCookie(c, [cookieEntry, ...existingLogs]);

  // 2. Insert Income & Expense records into `transactions`
  const isValidUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(primaryLogId);
  const baseRow: any = {
    ...(userId ? { user_id: userId } : {}),
    ...(accountId ? { account_id: accountId } : {}),
    ...(isValidUuid ? { rider_log_id: primaryLogId } : {}),
    date: shiftDate,
  };

  const txInserts: any[] = [];
  if (totalEarned > 0) {
    const chLabel = channel && channel !== 'ALL' ? ` • ${channel}` : '';
    txInserts.push({
      ...baseRow,
      transaction_type: 'INCOME',
      category: 'Rider Earnings',
      amount: totalEarned,
      description: `Shift Gross Earnings${chLabel} (${shiftDate})`,
    });
  }
  if (fuelCost > 0) {
    txInserts.push({
      ...baseRow,
      transaction_type: 'EXPENSE',
      category: 'Fuel',
      amount: fuelCost,
      description: `Shift Fuel (${shiftDate})`,
    });
  }
  if (foodSpent > 0) {
    txInserts.push({
      ...baseRow,
      transaction_type: 'EXPENSE',
      category: 'Food & Lunch',
      amount: foodSpent,
      description: `Shift Food & Lunch (${shiftDate})`,
    });
  }
  if (airtimeSpent > 0) {
    txInserts.push({
      ...baseRow,
      transaction_type: 'EXPENSE',
      category: 'Airtime & Data',
      amount: airtimeSpent,
      description: `Shift Airtime & Data (${shiftDate})`,
    });
  }
  if (maintenanceCost > 0) {
    txInserts.push({
      ...baseRow,
      transaction_type: 'EXPENSE',
      category: 'Maintenance & Spares',
      amount: maintenanceCost,
      description: `Shift Maintenance (${shiftDate})`,
    });
  }
  if (miscExpenses > 0) {
    txInserts.push({
      ...baseRow,
      transaction_type: 'EXPENSE',
      category: 'Misc Expenses',
      amount: miscExpenses,
      description: `Shift Misc (${shiftDate})`,
    });
  }

  if (txInserts.length > 0) {
    try {
      const { error: txErr } = await supabase.from('transactions').insert(txInserts);
      if (txErr) {
        const cleanTxInserts = txInserts.map(({ rider_log_id, ...rest }) => rest);
        await supabase.from('transactions').insert(cleanTxInserts);
      }
    } catch (e) {}
  }

  // 3. Update account balance by Net Profit if an account was linked (owner-scoped)
  if (accountId && netProfit !== 0) {
    try {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
      if (acc) {
        const updatedBal = toDecimal(acc.balance).plus(netProfit).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: updatedBal }).eq('id', accountId), userId);
      }
    } catch (e) {}
  }

  return c.redirect(
    `/?toast=${encodeURIComponent(`✅ Daily Logger Synced! Earned Ksh ${totalEarned.toLocaleString()} | Expenses Ksh ${totalExpenses.toLocaleString()} | Net Ksh ${netProfit.toLocaleString()}`)}#tx-card`,
    303
  );
});

// Download recurring Bills & Active Loan due-date phone alarms (.ics)
financeRoutes.get('/finance/alarms.ics', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const bills = getRecurringBills(c);
  let dbDebts: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('debts').select('*'), userId);
    if (Array.isArray(data)) dbDebts = data;
  } catch (e) {}
  const activeLoans = resolveEffectiveSalariedLoans(c, dbDebts)
    .filter((d: any) => String(d.status || '').toUpperCase() !== 'PAID')
    .map((d: any) => ({
      name: d.person_name || d.description || 'Loan',
      person_name: d.person_name,
      remaining: Math.max(0, Number(d.total_amount || 0) - Number(d.paid_amount || 0)),
      due_date: String(d.due_at || d.due_date || '').slice(0, 10),
      debt_type: d.debt_type,
    }));

  let baseUrl = 'https://finatrack.pages.dev/';
  try {
    baseUrl = `${new URL(c.req.url).origin}/#recurring-bills-card`;
  } catch {}

  const ics = buildObligationsAlarmsIcs({
    bills,
    loans: activeLoans,
    baseUrl,
  });

  return c.body(ics, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'attachment; filename="finatrack-bills-loans-alarms.ics"',
    'Cache-Control': 'no-store',
  });
});




