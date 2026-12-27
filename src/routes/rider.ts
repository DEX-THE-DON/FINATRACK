import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getRequestContext, scopeQueryByOwner } from '../db/supabase';
import {
  toDecimal,
  calculateShiftHours,
  parseTimeToMinutes,
  formatMoney,
  allocateWaterfallSplit,
  getNairobiTodayIso,
  getWeekBoundsIso
} from '../utils/math';
import { Decimal } from 'decimal.js';
import { getPaystackConfig, isPaystackServerConfigured, isUserPaywalled, verifyPaystackPayment } from '../utils/paystack';
import { HoldingPotConfig, normalizeHoldingPotConfig, computeSmartHoldingPot } from '../utils/smartEngine';
import { computeDailyQuest, CarryoverMode, DailyTargetMode, DEFAULT_FLEX_MAX_KES, DEFAULT_FLEX_MIN_KES, DEFAULT_FLEX_STEP_KES, getMondayIso } from '../utils/dailyQuest';
import { loadUserPreferences, saveUserPreferences } from '../utils/userPrefs';
import { buildCookieOptions, parseSafeAmount, parseSafeDate, parseSafeInt, sanitizeRedirectPath, sanitizeText } from '../utils/security';
import { buildRiderAlarmsIcs, sanitizeAlarmTime } from '../utils/riderTools';

export const riderRoutes = new Hono<{ Bindings: AppEnv }>();

const DEFAULT_USD_KES_RATE = 129.0;

function getExchangeRate(): number {
  return DEFAULT_USD_KES_RATE;
}

export function getSavedComplianceDocs(c: any): any[] {
  try {
    const raw = getCookie(c, 'finatrack_compliance_docs') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveComplianceDocsCookie(c: any, docs: any[]): void {
  try {
    setCookie(c, 'finatrack_compliance_docs', encodeURIComponent(JSON.stringify(docs)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function resolveEffectiveComplianceDeadlines(c: any, dbDocs: any[]): any[] {
  const cookieDocs = getSavedComplianceDocs(c);
  const merged = new Map<string, any>();
  for (const d of (dbDocs || [])) {
    if (d && d.id) merged.set(String(d.id), d);
  }
  for (const d of cookieDocs) {
    if (d && d.id) merged.set(String(d.id), d);
  }
  return Array.from(merged.values());
}

export function getSavedMaintenanceSchedules(c: any): any[] {
  try {
    const raw = getCookie(c, 'finatrack_maint_schedules') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveMaintenanceSchedulesCookie(c: any, list: any[]): void {
  try {
    const trimmed = (list || []).slice(0, 30);
    setCookie(c, 'finatrack_maint_schedules', encodeURIComponent(JSON.stringify(trimmed)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function resolveEffectiveMaintenanceSchedules(c: any, dbSchedules: any[]): any[] {
  const cookieList = getSavedMaintenanceSchedules(c);
  const merged = new Map<string, any>();
  for (const m of (dbSchedules || [])) {
    if (m && m.id) merged.set(String(m.id), m);
  }
  for (const m of cookieList) {
    if (!m || !m.id) continue;
    const existing = merged.get(String(m.id));
    if (existing) {
      merged.set(String(m.id), {
        ...existing,
        cost_kes: m.cost_kes ?? existing.cost_kes ?? existing.brake_pad_cost_last ?? 0,
        service_odometer: m.service_odometer ?? existing.service_odometer,
      });
    } else {
      merged.set(String(m.id), m);
    }
  }
  return Array.from(merged.values()).sort((a, b) =>
    String(b.last_service_date || '').localeCompare(String(a.last_service_date || ''))
  );
}

export function getSavedRiderLogs(c: any): any[] {
  try {
    const raw = getCookie(c, 'finatrack_rider_logs') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveRiderLogsCookie(c: any, logs: any[]): void {
  try {
    const compact = (logs || []).slice(0, 12).map((l: any) => ({
      id: l.id,
      bike_id: l.bike_id ?? null,
      power_type: l.power_type || 'PETROL',
      date: l.date,
      start_time: l.start_time ?? null,
      end_time: l.end_time ?? null,
      shift_hours: Number(l.shift_hours || 0),
      trips_completed: Number(l.trips_completed || 0),
      kilometers: Number(l.kilometers || 0),
      total_earned: Number(l.total_earned || 0),
      fuel_station: l.fuel_station || 'RUBIS',
      fuel_litres: Number(l.fuel_litres || 0),
      swaps_count: Number(l.swaps_count || 0),
      fuel_cost: Number(l.fuel_cost || 0),
      food_spent: Number(l.food_spent || 0),
      airtime_spent: Number(l.airtime_spent || 0),
      maintenance_cost: Number(l.maintenance_cost || 0),
      misc_expenses: Number(l.misc_expenses || 0),
      earnings_account_id: l.earnings_account_id ?? null,
      expense_account_id: l.expense_account_id ?? null,
      channel: l.channel || 'ALL',
      ...(Number(l.uber_earned || 0) > 0 ? { uber_earned: Number(l.uber_earned) } : {}),
      ...(Number(l.bolt_earned || 0) > 0 ? { bolt_earned: Number(l.bolt_earned) } : {}),
      ...(Number(l.glovo_earned || 0) > 0 ? { glovo_earned: Number(l.glovo_earned) } : {}),
      ...(Number(l.faras_earned || 0) > 0 ? { faras_earned: Number(l.faras_earned) } : {}),
      ...(Number(l.yego_earned || 0) > 0 ? { yego_earned: Number(l.yego_earned) } : {}),
      ...(Number(l.little_earned || 0) > 0 ? { little_earned: Number(l.little_earned) } : {}),
      ...(Number(l.direct_cash_earned || 0) > 0 ? { direct_cash_earned: Number(l.direct_cash_earned) } : {}),
      ...(Number(l.cash_in_hand || 0) > 0 ? { cash_in_hand: Number(l.cash_in_hand) } : {}),
      ...(Number(l.app_wallet_balance || 0) > 0 ? { app_wallet_balance: Number(l.app_wallet_balance) } : {}),
    }));
    while (compact.length > 0 && encodeURIComponent(JSON.stringify(compact)).length > 3200) {
      compact.pop();
    }
    setCookie(c, 'finatrack_rider_logs', encodeURIComponent(JSON.stringify(compact)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function resolveEffectiveRiderLogs(c: any, dbLogs: any[]): any[] {
  const cookieLogs = getSavedRiderLogs(c);
  const merged = new Map<string, any>();
  for (const l of (dbLogs || [])) {
    if (l && l.id) merged.set(String(l.id), l);
  }
  for (const l of cookieLogs) {
    if (!l || !l.id) continue;
    const existing = merged.get(String(l.id));
    if (existing) {
      merged.set(String(l.id), {
        ...existing,
        uber_earned: l.uber_earned ?? existing.uber_earned,
        bolt_earned: l.bolt_earned ?? existing.bolt_earned,
        little_earned: l.little_earned ?? existing.little_earned,
        direct_cash_earned: l.direct_cash_earned ?? existing.direct_cash_earned,
        cash_in_hand: l.cash_in_hand ?? existing.cash_in_hand,
        app_wallet_balance: l.app_wallet_balance ?? existing.app_wallet_balance,
        channel: l.channel ?? existing.channel,
      });
    } else {
      merged.set(String(l.id), l);
    }
  }
  return Array.from(merged.values())
    .map((l) => ({ ...l, date: String(l.date || '').slice(0, 10) }))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

export function findShiftLinkedTransaction(log: any, existingTxs: any[] = []): any | null {
  if (!log || !log.id) return null;
  const logIdStr = String(log.id);
  const logDate = String(log.date || '').slice(0, 10);
  const gross = Number(log.total_earned || 0);
  const bracketTag = `[${logIdStr}]`;

  for (const t of (existingTxs || [])) {
    if (!t) continue;
    if (t.rider_log_id && String(t.rider_log_id) === logIdStr) return t;
    const desc = String(t.description || '');
    if (desc.includes(bracketTag) || desc.includes(logIdStr)) return t;
    if (
      gross > 0 &&
      logDate &&
      String(t.date || '').slice(0, 10) === logDate &&
      t.transaction_type === 'INCOME' &&
      Number(t.amount || 0) === gross &&
      String(t.category || '').includes('Rider')
    ) {
      return t;
    }
  }
  return null;
}

export function doesShiftHaveSyncedTransaction(log: any, existingTxs: any[] = []): boolean {
  return Boolean(findShiftLinkedTransaction(log, existingTxs));
}

function isUuidString(val: any): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val || ''));
}

export function extractMissingColumnFromPgrst204(error: any): string | null {
  if (!error) return null;
  const msg = String(error.message || error.details || '');
  const m = msg.match(/['"]([^'"]+)['"]\s+column/i) || msg.match(/column\s+['"]?([a-zA-Z0-9_]+)['"]?\s+of/i);
  return m ? m[1] : null;
}

export async function resolveVerifiedTargetAccount(
  supabase: any,
  userId: string | null,
  options: {
    explicitAccId?: string | null;
    strictCfg?: StrictSaverConfig | null;
    holdingPotAccId?: string | null;
  } = {}
): Promise<any | null> {
  const explicitRaw = options.explicitAccId !== undefined && options.explicitAccId !== null
    ? String(options.explicitAccId).trim()
    : '';
  if (explicitRaw.toUpperCase() === 'NONE') {
    return null;
  }

  let allAccs: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('accounts').select('*'), userId).order('created_at', { ascending: true });
    allAccs = Array.isArray(data) ? data : [];
  } catch (e) {
    allAccs = [];
  }
  if (allAccs.length === 0) return null;

  // 1. Explicit account ID (if it actually exists & belongs to user)
  if (explicitRaw) {
    const hit = allAccs.find((a: any) => String(a.id) === explicitRaw);
    if (hit) return hit;
  }

  // 2. Strict Saver linked account ID
  const strictAccId = String(options.strictCfg?.savings_account_id || '').trim();
  if (strictAccId) {
    const hit = allAccs.find((a: any) => String(a.id) === strictAccId);
    if (hit) return hit;
  }

  // 3. Holding Pot source account ID
  const potAccId = String(options.holdingPotAccId || '').trim();
  if (potAccId) {
    const hit = allAccs.find((a: any) => String(a.id) === potAccId);
    if (hit) return hit;
  }

  // 4. Case-insensitive name match on strictCfg.savings_account_name
  const strictAccName = String(options.strictCfg?.savings_account_name || '').trim();
  if (strictAccName && strictAccName.toLowerCase() !== 'strict savings account') {
    const targetLower = strictAccName.toLowerCase();
    const hit = allAccs.find((a: any) => String(a.name || '').trim().toLowerCase() === targetLower)
      || allAccs.find((a: any) => String(a.name || '').toLowerCase().includes(targetLower));
    if (hit) return hit;
  }

  // 5. Primary fallback: M-Pesa/MOBILE account, else first account
  const primary = allAccs.find((a: any) => String(a.account_type || '').toUpperCase() === 'MOBILE' || /pesa/i.test(String(a.name || '')))
    || allAccs[0]
    || null;
  return primary;
}

export async function insertRiderLogResilient(
  supabase: any,
  payload: Record<string, any>
): Promise<{ data: any; error: any }> {
  const workingPayload: Record<string, any> = { ...payload };
  let lastError: any = null;

  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const { data, error } = await supabase.from('rider_logs').insert(workingPayload).select().single();
      if (!error && data) return { data, error: null };
      lastError = error;
      if (error && error.code === 'PGRST204') {
        const missingCol = extractMissingColumnFromPgrst204(error);
        if (missingCol && Object.prototype.hasOwnProperty.call(workingPayload, missingCol)) {
          delete workingPayload[missingCol];
          continue;
        }
        let strippedAny = false;
        for (const fallbackCol of ['power_type', 'swaps_count', 'earnings_account_id', 'expense_account_id']) {
          if (Object.prototype.hasOwnProperty.call(workingPayload, fallbackCol)) {
            delete workingPayload[fallbackCol];
            strippedAny = true;
          }
        }
        if (strippedAny) continue;
      }
      return { data: null, error: lastError };
    } catch (e) {
      lastError = e;
      return { data: null, error: lastError };
    }
  }
  return { data: null, error: lastError };
}

export function buildShiftTransactionsPayload(
  log: any,
  targetAccId: string | null,
  userId: string | null,
  channelTag = '',
  stintCount = 1
): any[] {
  if (!log || !log.id) return [];
  const logIdStr = String(log.id);
  const logDate = String(log.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const shiftHours = Number(log.shift_hours || 8);
  const powerType = String(log.power_type || 'PETROL').toUpperCase();
  const fuelStation = String(log.fuel_station || (powerType === 'ELECTRIC' ? 'SPIRO' : 'RUBIS'));
  const totalEarnedKes = Number(log.total_earned || 0);
  const fuelCostKes = Number(log.fuel_cost || 0);
  const foodSpentKes = Number(log.food_spent || 0);
  const airtimeSpentKes = Number(log.airtime_spent || 0);
  const maintCostKes = Number(log.maintenance_cost || 0);
  const miscExpensesKes = Number(log.misc_expenses || 0);
  const isLogIdUuid = isUuidString(logIdStr);
  const ownerPatch = userId ? { user_id: userId } : {};
  const linkPatch = isLogIdUuid ? { rider_log_id: logIdStr } : {};

  const txInserts: any[] = [];

  if (totalEarnedKes > 0) {
    txInserts.push({
      ...ownerPatch,
      account_id: targetAccId,
      transaction_type: 'INCOME',
      category: 'Rider & Boda Deliveries',
      amount: totalEarnedKes,
      description: `Fleet & Ride-Hail Gross Revenue${channelTag} (${logDate} • ${shiftHours}h shift${stintCount > 1 ? ` • ${stintCount} stints` : ''}) [${logIdStr}]`,
      ...linkPatch,
      date: logDate,
    });
  }

  if (fuelCostKes > 0) {
    const energyCategory = powerType === 'ELECTRIC' ? 'EV Battery Swap & Charging' : 'Fuel & Petrol';
    const energyLabel = powerType === 'ELECTRIC' ? `EV Battery Swap (${fuelStation || 'Station'})` : `Fuel & Petrol (${fuelStation || 'Station'})`;
    txInserts.push({
      ...ownerPatch,
      account_id: targetAccId,
      transaction_type: 'EXPENSE',
      category: energyCategory,
      amount: fuelCostKes,
      description: `Rider Shift: ${energyLabel} [${logIdStr}]`,
      ...linkPatch,
      date: logDate,
    });
  }

  if (foodSpentKes > 0) {
    txInserts.push({
      ...ownerPatch,
      account_id: targetAccId,
      transaction_type: 'EXPENSE',
      category: 'Food & Groceries',
      amount: foodSpentKes,
      description: `Rider Shift: Food & Lunch (${logDate}) [${logIdStr}]`,
      ...linkPatch,
      date: logDate,
    });
  }

  if (airtimeSpentKes > 0) {
    txInserts.push({
      ...ownerPatch,
      account_id: targetAccId,
      transaction_type: 'EXPENSE',
      category: 'Airtime & Data Bundles',
      amount: airtimeSpentKes,
      description: `Rider Shift: Airtime & Delivery App Data (${logDate}) [${logIdStr}]`,
      ...linkPatch,
      date: logDate,
    });
  }

  if (maintCostKes > 0) {
    txInserts.push({
      ...ownerPatch,
      account_id: targetAccId,
      transaction_type: 'EXPENSE',
      category: 'Bike Maintenance & Repairs',
      amount: maintCostKes,
      description: `Rider Shift: Bike Maintenance & Spares (${logDate}) [${logIdStr}]`,
      ...linkPatch,
      date: logDate,
    });
  }

  if (miscExpensesKes > 0) {
    txInserts.push({
      ...ownerPatch,
      account_id: targetAccId,
      transaction_type: 'EXPENSE',
      category: 'Daily Upkeep & Misc',
      amount: miscExpensesKes,
      description: `Rider Shift: Parking, Puncture & Daily Upkeep (${logDate}) [${logIdStr}]`,
      ...linkPatch,
      date: logDate,
    });
  }

  return txInserts;
}

export async function insertShiftTransactionsResilient(
  supabase: any,
  txRows: any[]
): Promise<{ inserted: boolean; count: number; error: any }> {
  if (!txRows || txRows.length === 0) {
    return { inserted: true, count: 0, error: null };
  }
  let workingRows = txRows.map((r) => ({ ...r }));
  let lastError: any = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const { error } = await supabase.from('transactions').insert(workingRows);
      if (!error) {
        return { inserted: true, count: workingRows.length, error: null };
      }
      lastError = error;
      if (attempt === 0 && workingRows.some((r) => Object.prototype.hasOwnProperty.call(r, 'rider_log_id'))) {
        workingRows = workingRows.map(({ rider_log_id, ...rest }) => rest);
        continue;
      }
      if (error && error.code === 'PGRST204') {
        const missingCol = extractMissingColumnFromPgrst204(error);
        if (missingCol && workingRows.some((r) => Object.prototype.hasOwnProperty.call(r, missingCol))) {
          workingRows = workingRows.map((r) => {
            const copy = { ...r };
            delete copy[missingCol];
            return copy;
          });
          continue;
        }
      }
      console.error('Failed to insert shift transactions:', lastError);
      return { inserted: false, count: 0, error: lastError };
    } catch (e) {
      lastError = e;
      console.error('Failed to insert shift transactions:', e);
      return { inserted: false, count: 0, error: lastError };
    }
  }
  return { inserted: false, count: 0, error: lastError };
}

export async function syncSingleShiftToFinance(params: {
  supabase: any;
  userId: string | null;
  log: any;
  targetAcc: any | null;
  existingTxs?: any[];
  channelTag?: string;
  stintCount?: number;
  overrideTotals?: {
    total_earned?: number;
    fuel_cost?: number;
    food_spent?: number;
    airtime_spent?: number;
    maintenance_cost?: number;
    misc_expenses?: number;
  };
}): Promise<{
  alreadySynced: boolean;
  txInserted: boolean;
  txCount: number;
  accountUpdated: boolean;
  targetAcc: any | null;
  newBalance: number | null;
  error: any;
}> {
  const { supabase, userId, log, targetAcc, existingTxs = [], channelTag = '', stintCount = 1, overrideTotals } = params;
  if (!log || !log.id) {
    return { alreadySynced: false, txInserted: false, txCount: 0, accountUpdated: false, targetAcc, newBalance: targetAcc ? Number(targetAcc.balance || 0) : null, error: new Error('Invalid shift log') };
  }

  if (doesShiftHaveSyncedTransaction(log, existingTxs)) {
    return {
      alreadySynced: true,
      txInserted: false,
      txCount: 0,
      accountUpdated: false,
      targetAcc,
      newBalance: targetAcc ? Number(targetAcc.balance || 0) : null,
      error: null,
    };
  }

  const effectiveLog = overrideTotals ? { ...log, ...overrideTotals } : log;
  const targetAccId = targetAcc?.id ? String(targetAcc.id) : null;
  const txRows = buildShiftTransactionsPayload(effectiveLog, targetAccId, userId, channelTag, stintCount);
  const txRes = await insertShiftTransactionsResilient(supabase, txRows);

  const totalEarnedKes = Number(effectiveLog.total_earned || 0);
  const totalExpensesKes = toDecimal(effectiveLog.fuel_cost || 0)
    .plus(effectiveLog.food_spent || 0)
    .plus(effectiveLog.maintenance_cost || 0)
    .plus(effectiveLog.airtime_spent || 0)
    .plus(effectiveLog.misc_expenses || 0)
    .toNumber();
  const netDelta = toDecimal(totalEarnedKes).minus(totalExpensesKes).toNumber();

  let accountUpdated = false;
  let newBalance: number | null = targetAcc ? Number(targetAcc.balance || 0) : null;
  let accErr: any = null;

  if (targetAcc && targetAccId && txRes.inserted) {
    const computedBal = toDecimal(targetAcc.balance || 0).plus(netDelta).toDecimalPlaces(2).toNumber();
    try {
      const { error } = await scopeQueryByOwner(
        supabase.from('accounts').update({ balance: computedBal }).eq('id', targetAccId),
        userId
      );
      if (!error) {
        accountUpdated = true;
        newBalance = computedBal;
      } else {
        accErr = error;
        console.error('Failed to update target account balance for rider shift:', error);
      }
    } catch (e) {
      accErr = e;
      console.error('Failed to update target account balance for rider shift:', e);
    }
  }

  return {
    alreadySynced: false,
    txInserted: txRes.inserted,
    txCount: txRes.count,
    accountUpdated,
    targetAcc,
    newBalance,
    error: txRes.error || accErr || null,
  };
}

export function reconcileRiderShiftLogsWithTransactions(riderLogs: any[] = [], existingTxs: any[] = []): any[] {
  const syncedTxs = [...(existingTxs || [])];
  for (const log of (riderLogs || [])) {
    if (!log || !log.id) continue;
    const logIdStr = String(log.id);
    const logDate = String(log.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const gross = Number(log.total_earned || 0);
    const fuel = Number(log.fuel_cost || 0);
    const food = Number(log.food_spent || 0);
    const airtime = Number(log.airtime_spent || 0);
    const maint = Number(log.maintenance_cost || 0);
    const misc = Number(log.misc_expenses || 0);
    const linkedAccId = log.earnings_account_id ? String(log.earnings_account_id) : null;

    if (doesShiftHaveSyncedTransaction(log, syncedTxs)) continue;

    const powerType = String(log.power_type || 'PETROL').toUpperCase();
    const station = String(log.fuel_station || (powerType === 'ELECTRIC' ? 'SPIRO' : 'RUBIS'));

    if (gross > 0) {
      syncedTxs.unshift({
        id: `shift-inc-${logIdStr}`,
        account_id: linkedAccId,
        transaction_type: 'INCOME',
        category: 'Rider & Boda Deliveries',
        amount: gross,
        description: `Fleet & Ride-Hail Gross Revenue (${logDate} • ${log.shift_hours || 8}h shift) [${logIdStr}]`,
        rider_log_id: logIdStr,
        date: logDate,
        created_at: log.created_at || new Date().toISOString(),
      });
    }
    if (fuel > 0) {
      syncedTxs.unshift({
        id: `shift-fuel-${logIdStr}`,
        account_id: linkedAccId,
        transaction_type: 'EXPENSE',
        category: powerType === 'ELECTRIC' ? 'EV Battery Swap & Charging' : 'Fuel & Petrol',
        amount: fuel,
        description: `Rider Shift: ${powerType === 'ELECTRIC' ? `EV Battery Swap (${station})` : `Fuel & Petrol (${station})`} [${logIdStr}]`,
        rider_log_id: logIdStr,
        date: logDate,
        created_at: log.created_at || new Date().toISOString(),
      });
    }
    if (food > 0) {
      syncedTxs.unshift({
        id: `shift-food-${logIdStr}`,
        account_id: linkedAccId,
        transaction_type: 'EXPENSE',
        category: 'Food & Groceries',
        amount: food,
        description: `Rider Shift: Food & Lunch (${logDate}) [${logIdStr}]`,
        rider_log_id: logIdStr,
        date: logDate,
        created_at: log.created_at || new Date().toISOString(),
      });
    }
    if (airtime > 0) {
      syncedTxs.unshift({
        id: `shift-air-${logIdStr}`,
        account_id: linkedAccId,
        transaction_type: 'EXPENSE',
        category: 'Airtime & Data Bundles',
        amount: airtime,
        description: `Rider Shift: Airtime & Delivery App Data (${logDate}) [${logIdStr}]`,
        rider_log_id: logIdStr,
        date: logDate,
        created_at: log.created_at || new Date().toISOString(),
      });
    }
    if (maint > 0) {
      syncedTxs.unshift({
        id: `shift-maint-${logIdStr}`,
        account_id: linkedAccId,
        transaction_type: 'EXPENSE',
        category: 'Bike Maintenance & Repairs',
        amount: maint,
        description: `Rider Shift: Bike Maintenance & Spares (${logDate}) [${logIdStr}]`,
        rider_log_id: logIdStr,
        date: logDate,
        created_at: log.created_at || new Date().toISOString(),
      });
    }
    if (misc > 0) {
      syncedTxs.unshift({
        id: `shift-misc-${logIdStr}`,
        account_id: linkedAccId,
        transaction_type: 'EXPENSE',
        category: 'Daily Upkeep & Misc',
        amount: misc,
        description: `Rider Shift: Parking, Puncture & Daily Upkeep (${logDate}) [${logIdStr}]`,
        rider_log_id: logIdStr,
        date: logDate,
        created_at: log.created_at || new Date().toISOString(),
      });
    }
  }
  return syncedTxs;
}

export interface OdometerConfig {
  base_odometer: number;
  last_service_odo: number;
  service_interval_km: number;
  current_odometer: number;
  total_shift_km: number;
}

export function getOdometerConfig(c: any, shiftLogs: any[] = []): OdometerConfig {
  const totalShiftKm = Math.round(
    (shiftLogs || []).reduce((acc: number, l: any) => acc + (Number(l.kilometers) || 0), 0) * 10
  ) / 10;

  let currentOdo = 0;
  let lastServiceOdo = 0;
  let intervalKm = 3000;

  try {
    const raw = getCookie(c, 'finatrack_odometer_config') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (typeof parsed.last_service_odo === 'number' && !isNaN(parsed.last_service_odo)) {
        lastServiceOdo = parsed.last_service_odo;
      }
      if (typeof parsed.current_odometer === 'number' && !isNaN(parsed.current_odometer) && parsed.current_odometer > 0) {
        currentOdo = parsed.current_odometer;
      } else if (typeof parsed.base_odometer === 'number' && !isNaN(parsed.base_odometer) && parsed.base_odometer > 0) {
        currentOdo = parsed.base_odometer;
      } else {
        currentOdo = lastServiceOdo;
      }
      if (typeof parsed.service_interval_km === 'number' && parsed.service_interval_km > 0) {
        intervalKm = parsed.service_interval_km;
      }
    }
  } catch (e) {}

  const roundedOdo = Math.round(currentOdo * 10) / 10;

  return {
    base_odometer: roundedOdo,
    last_service_odo: lastServiceOdo,
    service_interval_km: intervalKm,
    current_odometer: roundedOdo,
    total_shift_km: totalShiftKm,
  };
}

export function saveOdometerConfigCookie(
  c: any,
  config: { base_odometer: number; current_odometer?: number; last_service_odo: number; service_interval_km: number }
): void {
  try {
    const normalized = {
      ...config,
      current_odometer: config.current_odometer ?? config.base_odometer,
    };
    setCookie(c, 'finatrack_odometer_config', encodeURIComponent(JSON.stringify(normalized)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: false,
    }));
  } catch (e) {}
}

export interface StrictSaverConfig {
  net_floor_kes: number;
  fuel_allowance_kes: number;
  lunch_allowance_kes: number;
  airtime_allowance_kes: number;
  personal_expense_cap_kes: number;
  daily_kodi_kes: number;
  save_unspent_lunch: boolean;
  savings_account_id: string;
  savings_account_name: string;
  starting_savings_balance: number;
  work_days_per_week: number;
  preferred_off_day: string;
  daily_bonus_target_kes: number;
  bonus_mission: string;
  required_gross_kes: number;
  target_mode: DailyTargetMode;
  flex_gross_min_kes: number;
  flex_gross_max_kes: number;
  flex_step_kes: number;
  daily_quest_date: string;
  daily_quest_nonce: number;
  daily_quest_revealed_date: string;
  daily_quest_swap_week: string;
  daily_quest_swap_day: string;
  daily_quest_swap_target_gross: number;
  daily_quest_swaps_used: number;
  daily_quest_carryover_mode: CarryoverMode;
}

export function getStrictSaverConfig(c: any, activeBike?: any, cloudConfig?: Record<string, any> | null): StrictSaverConfig {
  const defaultNetFloor = Number(activeBike?.daily_target) > 0 ? Number(activeBike.daily_target) : 1000;
  const isEv = String(activeBike?.power_type || '').toUpperCase() === 'ELECTRIC';
  let netFloor = defaultNetFloor;
  let fuelAllowance = isEv ? 300 : 500;
  let lunchAllowance = 150;
  let airtimeAllowance = 50;
  let personalCap = 200;
  let dailyKodi = 0;
  let saveUnspentLunch = true;
  let savingsAccountId = '';
  let savingsAccountName = 'Strict Savings Account';
  let startingSavingsBalance = 0;
  let workDaysPerWeek = 6;
  let preferredOffDay = 'TUESDAY';
  let dailyBonusTarget = 300;
  let bonusMission = '80_20_REWARD';
  let targetMode: DailyTargetMode = 'FLEX_RANDOM';
  let flexGrossMin: number | null = null;
  let flexGrossMax: number | null = null;
  let flexStep = DEFAULT_FLEX_STEP_KES;
  let dailyQuestDate = '';
  let dailyQuestNonce = 0;
  let dailyQuestRevealedDate = '';
  let dailyQuestSwapWeek = '';
  let dailyQuestSwapDay = '';
  let dailyQuestSwapTargetGross = 0;
  let dailyQuestSwapsUsed = 0;
  let dailyQuestCarryoverMode: CarryoverMode = 'BANK_ALL';

  try {
    const raw = getCookie(c, 'finatrack_strict_saver') || '';
    const cookieParsed = raw ? JSON.parse(decodeURIComponent(raw)) : {};
    const parsed: Record<string, any> = {
      ...(cloudConfig && typeof cloudConfig === 'object' ? cloudConfig : {}),
    };
    if (cookieParsed && typeof cookieParsed === 'object') {
      for (const [k, v] of Object.entries(cookieParsed)) {
        if (v === undefined || v === null) continue;
        if (typeof v === 'string' && v.trim() === '' && typeof parsed[k] === 'string' && parsed[k].trim() !== '') {
          continue;
        }
        parsed[k] = v;
      }
    }
    if (Object.keys(parsed).length > 0) {
      if (typeof parsed.net_floor_kes === 'number' && parsed.net_floor_kes > 0) {
        netFloor = parsed.net_floor_kes;
      }
      if (typeof parsed.fuel_allowance_kes === 'number' && parsed.fuel_allowance_kes >= 0) {
        fuelAllowance = parsed.fuel_allowance_kes;
      }
      if (typeof parsed.lunch_allowance_kes === 'number' && parsed.lunch_allowance_kes >= 0) {
        lunchAllowance = parsed.lunch_allowance_kes;
      }
      if (typeof parsed.airtime_allowance_kes === 'number' && parsed.airtime_allowance_kes >= 0) {
        airtimeAllowance = parsed.airtime_allowance_kes;
      }
      if (typeof parsed.personal_expense_cap_kes === 'number' && parsed.personal_expense_cap_kes >= 0) {
        personalCap = parsed.personal_expense_cap_kes;
      } else {
        personalCap = lunchAllowance + airtimeAllowance;
      }
      if (typeof parsed.daily_kodi_kes === 'number' && parsed.daily_kodi_kes >= 0) {
        dailyKodi = parsed.daily_kodi_kes;
      }
      if (typeof parsed.save_unspent_lunch === 'boolean') {
        saveUnspentLunch = parsed.save_unspent_lunch;
      }
      if (typeof parsed.savings_account_id === 'string') {
        savingsAccountId = parsed.savings_account_id;
      }
      if (typeof parsed.savings_account_name === 'string' && parsed.savings_account_name.trim()) {
        savingsAccountName = parsed.savings_account_name.trim();
      }
      if (typeof parsed.starting_savings_balance === 'number' && parsed.starting_savings_balance >= 0) {
        startingSavingsBalance = parsed.starting_savings_balance;
      }
      if (typeof parsed.work_days_per_week === 'number' && parsed.work_days_per_week >= 1 && parsed.work_days_per_week <= 7) {
        workDaysPerWeek = Math.round(parsed.work_days_per_week);
      }
      if (typeof parsed.preferred_off_day === 'string' && parsed.preferred_off_day.trim()) {
        preferredOffDay = parsed.preferred_off_day.trim().toUpperCase();
      }
      if (typeof parsed.daily_bonus_target_kes === 'number' && parsed.daily_bonus_target_kes >= 50) {
        dailyBonusTarget = Math.round(parsed.daily_bonus_target_kes);
      }
      if (typeof parsed.bonus_mission === 'string' && parsed.bonus_mission.trim()) {
        bonusMission = parsed.bonus_mission.trim();
      }
      if (parsed.target_mode === 'FIXED' || parsed.target_mode === 'FLEX_RANDOM') {
        targetMode = parsed.target_mode;
      }
      if (typeof parsed.flex_gross_min_kes === 'number' && Number.isFinite(parsed.flex_gross_min_kes) && parsed.flex_gross_min_kes >= 500) {
        flexGrossMin = Math.round(parsed.flex_gross_min_kes);
      }
      if (typeof parsed.flex_gross_max_kes === 'number' && Number.isFinite(parsed.flex_gross_max_kes) && parsed.flex_gross_max_kes >= 500) {
        flexGrossMax = Math.round(parsed.flex_gross_max_kes);
      }
      if (typeof parsed.flex_step_kes === 'number' && [1, 50, 100, 200, 250, 500].includes(parsed.flex_step_kes)) {
        flexStep = parsed.flex_step_kes;
      }
      if (typeof parsed.daily_quest_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.daily_quest_date)) {
        dailyQuestDate = parsed.daily_quest_date;
      }
      if (typeof parsed.daily_quest_nonce === 'number' && Number.isFinite(parsed.daily_quest_nonce) && parsed.daily_quest_nonce >= 0) {
        dailyQuestNonce = Math.floor(parsed.daily_quest_nonce);
      }
      if (typeof parsed.daily_quest_revealed_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.daily_quest_revealed_date)) {
        dailyQuestRevealedDate = parsed.daily_quest_revealed_date;
      }
      if (typeof parsed.daily_quest_swap_week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.daily_quest_swap_week)) {
        dailyQuestSwapWeek = parsed.daily_quest_swap_week;
      }
      if (typeof parsed.daily_quest_swap_day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.daily_quest_swap_day)) {
        dailyQuestSwapDay = parsed.daily_quest_swap_day;
      }
      if (typeof parsed.daily_quest_swap_target_gross === 'number' && Number.isFinite(parsed.daily_quest_swap_target_gross) && parsed.daily_quest_swap_target_gross >= 0) {
        dailyQuestSwapTargetGross = Math.round(parsed.daily_quest_swap_target_gross);
      }
      if (typeof parsed.daily_quest_swaps_used === 'number' && Number.isFinite(parsed.daily_quest_swaps_used) && parsed.daily_quest_swaps_used >= 0) {
        dailyQuestSwapsUsed = Math.floor(parsed.daily_quest_swaps_used);
      }
      if (parsed.daily_quest_carryover_mode === 'SHAVE_TOMORROW' || parsed.daily_quest_carryover_mode === 'BANK_ALL') {
        dailyQuestCarryoverMode = parsed.daily_quest_carryover_mode;
      }
    }
  } catch (e) {}

  personalCap = lunchAllowance + airtimeAllowance;
  const requiredGrossKes = netFloor + fuelAllowance + personalCap + dailyKodi;
  const resolvedMin = flexGrossMin !== null ? flexGrossMin : DEFAULT_FLEX_MIN_KES;
  const resolvedMax = flexGrossMax !== null && flexGrossMax >= resolvedMin
    ? flexGrossMax
    : Math.max(resolvedMin + 400, DEFAULT_FLEX_MAX_KES);

  return {
    net_floor_kes: netFloor,
    fuel_allowance_kes: fuelAllowance,
    lunch_allowance_kes: lunchAllowance,
    airtime_allowance_kes: airtimeAllowance,
    personal_expense_cap_kes: personalCap,
    daily_kodi_kes: dailyKodi,
    save_unspent_lunch: saveUnspentLunch,
    savings_account_id: savingsAccountId,
    savings_account_name: savingsAccountName,
    starting_savings_balance: startingSavingsBalance,
    work_days_per_week: workDaysPerWeek,
    preferred_off_day: preferredOffDay,
    daily_bonus_target_kes: dailyBonusTarget,
    bonus_mission: bonusMission,
    required_gross_kes: requiredGrossKes,
    target_mode: targetMode,
    flex_gross_min_kes: resolvedMin,
    flex_gross_max_kes: resolvedMax,
    flex_step_kes: flexStep,
    daily_quest_date: dailyQuestDate,
    daily_quest_nonce: dailyQuestNonce,
    daily_quest_revealed_date: dailyQuestRevealedDate,
    daily_quest_swap_week: dailyQuestSwapWeek,
    daily_quest_swap_day: dailyQuestSwapDay,
    daily_quest_swap_target_gross: dailyQuestSwapTargetGross,
    daily_quest_swaps_used: dailyQuestSwapsUsed,
    daily_quest_carryover_mode: dailyQuestCarryoverMode,
  };
}

export function saveStrictSaverConfigCookie(
  c: any,
  cfg: Partial<StrictSaverConfig>
): void {
  try {
    setCookie(c, 'finatrack_strict_saver', encodeURIComponent(JSON.stringify(cfg)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

// ------------------------------------------------------------------------------
// 🛋️ WEEKLY FLEXIBLE REST / OFF DAYS STORAGE
// ------------------------------------------------------------------------------
export function getWeeklyRestDays(c: any): string[] {
  try {
    const raw = getCookie(c, 'finatrack_rest_days');
    if (!raw) return [];
    const parsed = JSON.parse(decodeURIComponent(raw));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (e) {
    return [];
  }
}

export function saveWeeklyRestDaysCookie(c: any, restDays: string[]): void {
  try {
    setCookie(c, 'finatrack_rest_days', encodeURIComponent(JSON.stringify(restDays)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 14,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function toggleRestDay(c: any, dateIsoStr: string): boolean {
  const existing = getWeeklyRestDays(c);
  const updated = existing.includes(dateIsoStr)
    ? existing.filter(d => d !== dateIsoStr)
    : [...existing, dateIsoStr];
  saveWeeklyRestDaysCookie(c, updated);
  return updated.includes(dateIsoStr);
}

// ------------------------------------------------------------------------------
// 🚗 PLATFORM CASH REMITTANCE & LOCKOUT THRESHOLD CONFIG (UBER / BOLT)
// ------------------------------------------------------------------------------
export interface PlatformRemittanceConfig {
  uber_owed: number;
  bolt_owed: number;
  other_owed: number;
  total_owed: number;
  lockout_threshold_kes: number; // default 6000 KES (Uber Kenya lockout threshold)
  last_remitted_date?: string;
  last_remitted_amount?: number;
  last_remitted_platform?: string;
  notes?: string;
}

export function getPlatformRemittanceConfig(c: any): PlatformRemittanceConfig {
  let uberOwed = 0;
  let boltOwed = 0;
  let otherOwed = 0;
  let lockoutThreshold = 6000;
  let lastRemittedDate = '';
  let lastRemittedAmt = 0;
  let lastRemittedPlatform = '';
  let notes = '';

  try {
    const raw = getCookie(c, 'finatrack_platform_remittance') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (typeof parsed.uber_owed === 'number' && !isNaN(parsed.uber_owed)) uberOwed = Math.max(0, parsed.uber_owed);
      if (typeof parsed.bolt_owed === 'number' && !isNaN(parsed.bolt_owed)) boltOwed = Math.max(0, parsed.bolt_owed);
      if (typeof parsed.other_owed === 'number' && !isNaN(parsed.other_owed)) otherOwed = Math.max(0, parsed.other_owed);
      if (typeof parsed.lockout_threshold_kes === 'number' && parsed.lockout_threshold_kes > 0) lockoutThreshold = parsed.lockout_threshold_kes;
      if (parsed.last_remitted_date) lastRemittedDate = String(parsed.last_remitted_date);
      if (typeof parsed.last_remitted_amount === 'number') lastRemittedAmt = parsed.last_remitted_amount;
      if (parsed.last_remitted_platform) lastRemittedPlatform = String(parsed.last_remitted_platform);
      if (parsed.notes) notes = String(parsed.notes);
    }
  } catch (e) {}

  const totalOwed = Math.round((uberOwed + boltOwed + otherOwed) * 100) / 100;
  return {
    uber_owed: uberOwed,
    bolt_owed: boltOwed,
    other_owed: otherOwed,
    total_owed: totalOwed,
    lockout_threshold_kes: lockoutThreshold,
    last_remitted_date: lastRemittedDate,
    last_remitted_amount: lastRemittedAmt,
    last_remitted_platform: lastRemittedPlatform,
    notes,
  };
}

export function savePlatformRemittanceConfigCookie(c: any, cfg: Partial<PlatformRemittanceConfig>): void {
  try {
    setCookie(c, 'finatrack_platform_remittance', encodeURIComponent(JSON.stringify(cfg)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

// ------------------------------------------------------------------------------
// 📦 SUNDAY BATCH WATERFALL HOLDING POT (AVOID DAILY M-PESA CHARGES)
// ------------------------------------------------------------------------------
export interface BatchPotSplitBucket {
  bucket_name: string;
  target_type: string;
  target_id?: string | null;
  percentage: number;
  amount: number;
}

export interface WeeklyBatchPotEntry {
  id: string;
  date: string;
  day_label: string;
  net_amount: number;
  shifts_count?: number;
  km_driven?: number;
  splits: BatchPotSplitBucket[];
}

export function getWeeklyBatchPot(c: any): WeeklyBatchPotEntry[] {
  try {
    const raw = getCookie(c, 'finatrack_batch_pot') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveWeeklyBatchPotCookie(c: any, entries: WeeklyBatchPotEntry[]): void {
  try {
    const trimmed = (entries || []).slice(0, 14);
    setCookie(c, 'finatrack_batch_pot', encodeURIComponent(JSON.stringify(trimmed)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function getHoldingPotConfig(c: any): HoldingPotConfig {
  try {
    const raw = getCookie(c, 'finatrack_holding_pot_cfg') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      return normalizeHoldingPotConfig(parsed);
    }
  } catch (e) {}
  return normalizeHoldingPotConfig(null);
}

export function saveHoldingPotConfigCookie(c: any, cfg: Partial<HoldingPotConfig>): HoldingPotConfig {
  const normalized = normalizeHoldingPotConfig(cfg);
  try {
    setCookie(c, 'finatrack_holding_pot_cfg', encodeURIComponent(JSON.stringify(normalized)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
  return normalized;
}

const HOLDING_POT_DB_PREFIX = 'SYS_HOLDING_POT::';

/**
 * Persists Holding Pot entries + config to Supabase (via reserved budgets row)
 * so Phone and PC stay 100% synchronized.
 */
export async function syncBatchPotStateToDb(
  supabase: any,
  userId: string | null,
  entries: WeeklyBatchPotEntry[],
  cfg: HoldingPotConfig
): Promise<void> {
  if (!supabase || !userId) return;
  try {
    const payload = JSON.stringify({ entries: (entries || []).slice(0, 14), config: cfg, updated_at: Date.now() });
    const categoryKey = `${HOLDING_POT_DB_PREFIX}${payload}`;
    const totalHeld = (entries || []).reduce((s, e) => s + Number(e.net_amount || 0), 0);

    const { data: existingRows } = await supabase
      .from('budgets')
      .select('id, category')
      .eq('user_id', userId);

    const oldPotRows = (existingRows || []).filter((r: any) => String(r.category || '').startsWith(HOLDING_POT_DB_PREFIX));
    for (const r of oldPotRows) {
      await scopeQueryByOwner(supabase.from('budgets').delete().eq('id', r.id), userId);
    }

    await supabase.from('budgets').insert({
      user_id: userId,
      category: categoryKey,
      limit_amount: Math.round(totalHeld * 100) / 100,
    });
  } catch (e) {}
}

/**
 * Resolves Holding Pot state across Supabase DB and Cookie so Phone and PC stay synced.
 */
export async function resolveEffectiveBatchPot(
  c: any,
  supabase?: any,
  userId?: string | null
): Promise<{ entries: WeeklyBatchPotEntry[]; config: HoldingPotConfig }> {
  let cookieEntries = getWeeklyBatchPot(c);
  let cookieCfg = getHoldingPotConfig(c);

  if (supabase && userId) {
    try {
      const { data: rows } = await supabase.from('budgets').select('category, limit_amount').eq('user_id', userId);
      const potRow = (rows || []).find((r: any) => String(r.category || '').startsWith(HOLDING_POT_DB_PREFIX));
      if (potRow) {
        const jsonPart = String(potRow.category).slice(HOLDING_POT_DB_PREFIX.length);
        const parsed = JSON.parse(jsonPart);
        if (Array.isArray(parsed.entries)) {
          // If cookie is empty or DB has entries, sync from DB to cookie
          if (cookieEntries.length === 0 && parsed.entries.length > 0) {
            cookieEntries = parsed.entries;
            saveWeeklyBatchPotCookie(c, cookieEntries);
          }
        }
        if (parsed.config) {
          cookieCfg = normalizeHoldingPotConfig({ ...parsed.config, ...cookieCfg });
          saveHoldingPotConfigCookie(c, cookieCfg);
        }
      } else if (cookieEntries.length > 0) {
        await syncBatchPotStateToDb(supabase, userId, cookieEntries, cookieCfg);
      }
    } catch (e) {}
  }

  return { entries: cookieEntries, config: cookieCfg };
}

export async function queueNetAmountToBatchPot(
  c: any,
  supabase: any,
  userId: string | null,
  dateStr: string,
  netAmount: number,
  options?: { accumulate?: boolean; kmDriven?: number }
): Promise<WeeklyBatchPotEntry | null> {
  if (netAmount <= 0) return null;
  const accumulate = options?.accumulate !== false; // Default true: sum multiple shifts on the same day!
  const kmDriven = Math.max(0, Number(options?.kmDriven || 0));

  let rules: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('split_rules').select('*'), userId).order('percentage', { ascending: false });
    if (Array.isArray(data) && data.length > 0) rules = data;
  } catch (e) {}

  if (rules.length === 0) {
    rules = [
      { id: 'def-mmf', bucket_name: 'Ziidi MMF (Passive Yield)', target_type: 'MMF', percentage: 30 },
      { id: 'def-lock', bucket_name: 'Lock Savings Vault', target_type: 'SAVINGS', percentage: 30 },
      { id: 'def-goals', bucket_name: 'Goals / Sacco Checkoff', target_type: 'GOAL', percentage: 20 },
      { id: 'def-bills', bucket_name: 'Bills & Upkeep Reserve', target_type: 'WALLET', percentage: 20 },
    ];
  }

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dt = new Date(dateStr + 'T12:00:00Z');
  const dayLabel = isNaN(dt.getTime()) ? 'Shift' : dayNames[dt.getUTCDay()];

  const currentPot = getWeeklyBatchPot(c);
  const existingIdx = currentPot.findIndex((e) => e.date === dateStr);
  const prevEntry = existingIdx >= 0 ? currentPot[existingIdx] : null;

  const combinedNetAmount = prevEntry && accumulate
    ? Math.round((Number(prevEntry.net_amount || 0) + netAmount) * 100) / 100
    : Math.round(netAmount * 100) / 100;
  const combinedShiftsCount = prevEntry && accumulate
    ? Math.max(1, Number(prevEntry.shifts_count || 1)) + 1
    : 1;
  const combinedKm = prevEntry && accumulate
    ? Math.round((Number(prevEntry.km_driven || 0) + kmDriven) * 10) / 10
    : Math.round(kmDriven * 10) / 10;

  const allocated = allocateWaterfallSplit(combinedNetAmount, rules);
  const splits: BatchPotSplitBucket[] = allocated.map((s) => ({
    bucket_name: s.bucket_name,
    target_type: s.target_type,
    target_id: s.target_id || null,
    percentage: Number(s.percentage || 0),
    amount: parseFloat(s.allocated_amount) || 0,
  }));

  const entry: WeeklyBatchPotEntry = {
    id: prevEntry ? prevEntry.id : `batch-${Date.now()}`,
    date: dateStr,
    day_label: dayLabel,
    net_amount: combinedNetAmount,
    shifts_count: combinedShiftsCount,
    km_driven: combinedKm,
    splits,
  };

  if (existingIdx >= 0) {
    currentPot[existingIdx] = entry;
  } else {
    currentPot.push(entry);
  }
  currentPot.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  saveWeeklyBatchPotCookie(c, currentPot);

  const cfg = getHoldingPotConfig(c);
  await syncBatchPotStateToDb(supabase, userId, currentPot, cfg);
  return entry;
}



// ------------------------------------------------------------------------------
// TIME INTELLIGENCE HELPERS
// ------------------------------------------------------------------------------
export function classifyShiftWindow(startTime?: string | null, endTime?: string | null): { windowKey: string; windowLabel: string; windowIcon: string } {
  const startMins = parseTimeToMinutes(startTime);
  if (startMins === null) {
    return { windowKey: 'LUNCH', windowLabel: 'Midday & Lunch Rush (11:00 – 14:00)', windowIcon: '🍲' };
  }

  const h = Math.floor(startMins / 60);
  if (h >= 5 && h < 11) {
    return { windowKey: 'MORNING', windowLabel: 'Early Morning Rush (05:00 – 11:00)', windowIcon: '🌅' };
  } else if (h >= 11 && h < 14) {
    return { windowKey: 'LUNCH', windowLabel: 'Midday & Lunch Rush (11:00 – 14:00)', windowIcon: '🍲' };
  } else if (h >= 14 && h < 17) {
    return { windowKey: 'AFTERNOON', windowLabel: 'Afternoon Window (14:00 – 17:00)', windowIcon: '☀️' };
  } else if (h >= 17 && h < 21) {
    return { windowKey: 'EVENING', windowLabel: 'Evening & Dinner Rush (17:00 – 21:00)', windowIcon: '🌆' };
  } else {
    return { windowKey: 'NIGHT', windowLabel: 'Late Night / Graveyard (21:00 – 05:00)', windowIcon: '🌙' };
  }
}

// ------------------------------------------------------------------------------
// SHIFT LOGS CRUD
// ------------------------------------------------------------------------------
riderRoutes.post('/rider/logs', async (c) => {
  const { supabase, userId, username, email, isLoggedIn } = await getRequestContext(c);
  const body = await c.req.parseBody();

  // ----------------------------------------------------------------------------
  // 💳 PAYSTACK SHIFT GATE (Strictly enforced for dex@gmail.com)
  // ----------------------------------------------------------------------------
  const paystackCfg = getPaystackConfig(c);
  const userIdentifier = email || (isLoggedIn ? username : '') || '';
  const isPaywalled = isUserPaywalled(userIdentifier, paystackCfg);
  let paystackToastPrefix = '';
  let paystackRedeemed = false;

  if (isPaywalled) {
    const paystackRef = sanitizeText(body['paystack_reference'] || c.req.query('paystack_reference'), 120);
    const refQuerySuffix = paystackRef ? `&paystack_ref=${encodeURIComponent(paystackRef)}` : '';

    if (!isPaystackServerConfigured(paystackCfg)) {
      return c.redirect(
        `/rider?toast=${encodeURIComponent('⚠️ Paystack Shift Gate Paused: PAYSTACK_SECRET_KEY is not configured on the server yet. Add it in Cloudflare Pages → Settings → Variables and Secrets (Production), then re-submit using your already-paid reference (no need to pay again).')}&paystack_gate=1${refQuerySuffix}`,
        303
      );
    }

    if (!paystackRef) {
      return c.redirect(
        `/rider?toast=${encodeURIComponent(`⚠️ Paystack Shift Gate: ${paystackCfg.paywallEmail} must complete Ksh ${paystackCfg.shiftFeeKes} payment before recording a shift.`)}&paystack_gate=1`,
        303
      );
    }

    const verifyResult = await verifyPaystackPayment(paystackCfg.secretKey, paystackRef, {
      expectedAmountKes: paystackCfg.shiftFeeKes,
    });
    if (!verifyResult.success || !verifyResult.amountKes || verifyResult.amountKes < paystackCfg.shiftFeeKes) {
      return c.redirect(
        `/rider?toast=${encodeURIComponent(`⚠️ Paystack Verification Failed: ${verifyResult.message || 'Payment not completed or amount is less than Ksh ' + paystackCfg.shiftFeeKes}`)}&paystack_gate=1${refQuerySuffix}`,
        303
      );
    }

    paystackRedeemed = true;
    paystackToastPrefix = `⚡ Paystack Verified (Ref: ${paystackRef.slice(-7)}, Ksh ${verifyResult.amountKes || paystackCfg.shiftFeeKes}) • `;
  }

  const rawBikeId = body['bike_id'] ? String(body['bike_id']).trim() : null;
  const bikeId = rawBikeId && !rawBikeId.startsWith('PRESET_') ? rawBikeId : null;
  const channel = body['channel'] ? String(body['channel']).trim() : 'ALL';
  const isEvSelection =
    String(rawBikeId || '').toUpperCase().includes('_EV') ||
    String(channel || '').toUpperCase().includes('_EV');
  const powerType = isEvSelection
    ? 'ELECTRIC'
    : String(body['power_type'] || 'PETROL').toUpperCase();
  const rawLogDate = String(body['date'] || '').trim().slice(0, 10);
  const logDate = /^\d{4}-\d{2}-\d{2}$/.test(rawLogDate) ? rawLogDate : getNairobiTodayIso();
  const startTime = body['start_time'] ? String(body['start_time']).trim() : null;
  const endTime = body['end_time'] ? String(body['end_time']).trim() : null;

  let parsedStints: any[] = [];
  if (body['stints_json']) {
    try {
      const parsed = JSON.parse(String(body['stints_json']));
      if (Array.isArray(parsed) && parsed.length > 1) {
        parsedStints = parsed.filter((s: any) => (parseFloat(String(s.earned || '0')) > 0 || (s.start_time && s.end_time)));
      }
    } catch (e) {}
  }

  const rawShiftHours = parseFloat(String(body['shift_hours'] || '0.0'));
  const shiftHours = (startTime && endTime)
    ? calculateShiftHours(startTime, endTime, 8.0)
    : (rawShiftHours > 0 ? rawShiftHours : 8.0);

  const trips = parseInt(String(body['trips_completed'] || '0'), 10);
  const existingOdoForShift = getOdometerConfig(c, []);
  const startOdoInput = parseFloat(String(body['start_odometer'] || '0.0')) || 0.0;
  const closingOdoInput = parseFloat(String(body['closing_odometer'] || '0.0')) || 0.0;
  const effectiveStartOdo = startOdoInput > 0 ? startOdoInput : existingOdoForShift.current_odometer;
  const rawKmInput = parseFloat(String(body['kilometers'] || '0.0')) || 0.0;
  const km = rawKmInput > 0
    ? rawKmInput
    : (closingOdoInput > effectiveStartOdo && effectiveStartOdo >= 0
        ? Math.round((closingOdoInput - effectiveStartOdo) * 10) / 10
        : 0.0);
  const rawEarned = parseFloat(String(body['total_earned'] || '0.0')) || 0.0;
  const fuelStation = String(body['fuel_station'] || (powerType === 'ELECTRIC' ? 'SPIRO' : 'RUBIS'));
  const fuelLitres = parseFloat(String(body['fuel_litres'] || '0.0')) || 0.0;
  const swapsCount = parseInt(String(body['swaps_count'] || '0'), 10);
  const rawFuelCost = parseFloat(String(body['fuel_cost'] || '0.0')) || 0.0;
  const rawFood = parseFloat(String(body['food_spent'] || '0.0')) || 0.0;
  const rawMaint = parseFloat(String(body['maintenance_cost'] || '0.0')) || 0.0;
  const rawAirtime = parseFloat(String(body['airtime_spent'] || '0.0')) || 0.0;
  const rawMisc = parseFloat(String(body['misc_expenses'] || '0.0')) || 0.0;

  const [cloudPrefs, { config: holdingPotCfg }] = await Promise.all([
    loadUserPreferences(supabase, userId),
    resolveEffectiveBatchPot(c, supabase, userId),
  ]);
  const strictCfg = getStrictSaverConfig(c, undefined, cloudPrefs?.strict_saver_json);
  const rawEarningsAccId = body['earnings_account_id'] !== undefined ? String(body['earnings_account_id']).trim() : null;
  const rawExpenseAccId = body['expense_account_id'] ? String(body['expense_account_id']).trim() : null;
  const userExplicitlySkippedAccount = rawEarningsAccId !== null && rawEarningsAccId.toUpperCase() === 'NONE';
  const verifiedTargetAcc = userExplicitlySkippedAccount
    ? null
    : await resolveVerifiedTargetAccount(supabase, userId, {
        explicitAccId: rawEarningsAccId || rawExpenseAccId,
        strictCfg,
        holdingPotAccId: holdingPotCfg?.source_account_id,
      });
  const earningsAccId = verifiedTargetAcc ? String(verifiedTargetAcc.id) : null;
  const expenseAccId = rawExpenseAccId && verifiedTargetAcc ? earningsAccId : null;

  // Optional Platform Split & Cash-in-Hand vs App Wallet Reconciliation
  const uberEarned = Math.max(0, parseFloat(String(body['uber_earned'] || '0')) || 0);
  const boltEarned = Math.max(0, parseFloat(String(body['bolt_earned'] || '0')) || 0);
  const glovoEarned = Math.max(0, parseFloat(String(body['glovo_earned'] || '0')) || 0);
  const farasEarned = Math.max(0, parseFloat(String(body['faras_earned'] || '0')) || 0);
  const yegoEarned = Math.max(0, parseFloat(String(body['yego_earned'] || '0')) || 0);
  const littleEarned = Math.max(0, parseFloat(String(body['little_earned'] || '0')) || 0);
  const directCashEarned = Math.max(0, parseFloat(String(body['direct_cash_earned'] || '0')) || 0);
  const platformSum = uberEarned + boltEarned + glovoEarned + farasEarned + yegoEarned + littleEarned + directCashEarned;

  const totalEarnedKes = rawEarned > 0 ? rawEarned : platformSum;
  const rawCashInHand = parseFloat(String(body['cash_in_hand'] || '0')) || 0;
  const rawAppWallet = parseFloat(String(body['app_wallet_balance'] || '0')) || 0;
  const cashInHandKes = rawCashInHand > 0 || rawAppWallet > 0 ? rawCashInHand : totalEarnedKes;
  const appWalletKes = rawAppWallet > 0 ? rawAppWallet : Math.max(0, totalEarnedKes - cashInHandKes);

  // Unremitted Cash Commission (e.g. Uber commission on cash trips held by driver)
  const unremittedUber = Math.max(0, parseFloat(String(body['unremitted_uber_commission'] || '0')) || 0);
  const unremittedBolt = Math.max(0, parseFloat(String(body['unremitted_bolt_commission'] || '0')) || 0);
  const totalUnremittedCommission = unremittedUber + unremittedBolt;

  if (totalUnremittedCommission > 0) {
    const curPlat = getPlatformRemittanceConfig(c);
    const updatedPlat: PlatformRemittanceConfig = {
      ...curPlat,
      uber_owed: Math.round((curPlat.uber_owed + unremittedUber) * 100) / 100,
      bolt_owed: Math.round((curPlat.bolt_owed + unremittedBolt) * 100) / 100,
      total_owed: Math.round((curPlat.total_owed + totalUnremittedCommission) * 100) / 100,
    };
    savePlatformRemittanceConfigCookie(c, updatedPlat);
  }

  const platformMeta = {
    channel,
    uber_earned: uberEarned,
    bolt_earned: boltEarned,
    glovo_earned: glovoEarned,
    faras_earned: farasEarned,
    yego_earned: yegoEarned,
    little_earned: littleEarned,
    direct_cash_earned: directCashEarned,
    cash_in_hand: cashInHandKes,
    app_wallet_balance: appWalletKes,
    unremitted_uber_commission: unremittedUber,
    unremitted_bolt_commission: unremittedBolt,
    total_unremitted_commission: totalUnremittedCommission,
  };

  const fuelCostKes = rawFuelCost;
  const foodSpentKes = rawFood;
  const maintCostKes = rawMaint;
  const airtimeSpentKes = rawAirtime;
  const miscExpensesKes = rawMisc;

  const totalExpensesKes = toDecimal(fuelCostKes)
    .plus(foodSpentKes)
    .plus(maintCostKes)
    .plus(airtimeSpentKes)
    .plus(miscExpensesKes)
    .toNumber();

  let primaryLogId: string | null = null;
  let primaryLogRecord: any = null;
  const savedCookieLogs = getSavedRiderLogs(c);

  if (parsedStints.length > 1) {
    // Multi-stint entry: Insert each stint for exact granular time intelligence
    for (let i = 0; i < parsedStints.length; i++) {
      const s = parsedStints[i];
      const sStart = s.start_time || startTime;
      const sEnd = s.end_time || endTime;
      const sHours = calculateShiftHours(sStart, sEnd, 1.0);
      const sEarned = parseFloat(String(s.earned || '0.0')) || 0.0;
      const sTrips = parseInt(String(s.trips || '0'), 10);

      const stintPayload: any = {
        bike_id: bikeId || null,
        power_type: powerType,
        date: logDate,
        start_time: sStart,
        end_time: sEnd,
        shift_hours: sHours,
        trips_completed: sTrips > 0 ? sTrips : Math.round(trips / parsedStints.length),
        kilometers: km > 0 ? (km / parsedStints.length) : 0,
        total_earned: sEarned,
        fuel_station: fuelStation,
        fuel_litres: i === 0 ? fuelLitres : 0,
        swaps_count: i === 0 ? swapsCount : 0,
        fuel_cost: i === 0 ? fuelCostKes : 0,
        food_spent: i === 0 ? foodSpentKes : 0,
        airtime_spent: i === 0 ? airtimeSpentKes : 0,
        maintenance_cost: i === 0 ? maintCostKes : 0,
        misc_expenses: i === 0 ? miscExpensesKes : 0,
        earnings_account_id: earningsAccId || null,
        expense_account_id: expenseAccId || null,
      };
      if (userId) stintPayload.user_id = userId;

      const { data: stintData } = await insertRiderLogResilient(supabase, stintPayload);
      const stintRes = stintData || { id: `shift-${Date.now()}-${i}`, ...stintPayload };
      savedCookieLogs.unshift({ ...stintRes, ...(i === 0 ? platformMeta : { channel }) });
      if (stintRes && !primaryLogId) {
        primaryLogId = stintRes.id;
        primaryLogRecord = stintRes;
      }
    }
  } else {
    // Standard Single Shift Log
    const insertPayload: any = {
      bike_id: bikeId || null,
      power_type: powerType,
      date: logDate,
      start_time: startTime,
      end_time: endTime,
      shift_hours: shiftHours,
      trips_completed: trips,
      kilometers: km,
      total_earned: totalEarnedKes,
      fuel_station: fuelStation,
      fuel_litres: fuelLitres,
      swaps_count: swapsCount,
      fuel_cost: fuelCostKes,
      food_spent: foodSpentKes,
      airtime_spent: airtimeSpentKes,
      maintenance_cost: maintCostKes,
      misc_expenses: miscExpensesKes,
      earnings_account_id: earningsAccId || null,
      expense_account_id: expenseAccId || null,
    };
    if (userId) {
      insertPayload.user_id = userId;
    }

    const { data: insertedLog, error: logInsertErr } = await insertRiderLogResilient(supabase, insertPayload);
    if (logInsertErr) {
      console.error('Failed to insert rider_logs row:', logInsertErr);
    }
    const newLog = insertedLog || { id: `shift-${Date.now()}`, ...insertPayload, power_type: powerType, swaps_count: swapsCount };
    savedCookieLogs.unshift({ ...newLog, ...platformMeta });
    primaryLogId = newLog.id;
    primaryLogRecord = newLog;
  }

  saveRiderLogsCookie(c, savedCookieLogs);

  if (km > 0 || closingOdoInput > 0) {
    const existingOdo = getOdometerConfig(c, []);
    const nextCurrentOdo = closingOdoInput > 0
      ? Math.round(closingOdoInput * 10) / 10
      : Math.round((effectiveStartOdo + km) * 10) / 10;
    saveOdometerConfigCookie(c, {
      base_odometer: nextCurrentOdo,
      current_odometer: nextCurrentOdo,
      last_service_odo: existingOdo.last_service_odo,
      service_interval_km: existingOdo.service_interval_km,
    });
  }

  // Automatic Finance Ledger Integration (Sync Income AND Expenses + Account Balance)
  const channelTag = (channel && channel !== 'ALL') ? ` • ${channel}` : '';
  let syncResult = {
    alreadySynced: false,
    txInserted: false,
    txCount: 0,
    accountUpdated: false,
    targetAcc: verifiedTargetAcc,
    newBalance: verifiedTargetAcc ? Number(verifiedTargetAcc.balance || 0) : null,
    error: null as any,
  };

  if (primaryLogId && primaryLogRecord) {
    syncResult = await syncSingleShiftToFinance({
      supabase,
      userId,
      log: { ...primaryLogRecord, id: primaryLogId },
      targetAcc: verifiedTargetAcc,
      channelTag,
      stintCount: parsedStints.length,
      overrideTotals: {
        total_earned: totalEarnedKes,
        fuel_cost: fuelCostKes,
        food_spent: foodSpentKes,
        airtime_spent: airtimeSpentKes,
        maintenance_cost: maintCostKes,
        misc_expenses: miscExpensesKes,
      },
    });

    if (syncResult.accountUpdated && verifiedTargetAcc && syncResult.newBalance !== null) {
      const nextStrict: StrictSaverConfig = {
        ...strictCfg,
        savings_account_id: String(verifiedTargetAcc.id),
        savings_account_name: verifiedTargetAcc.name || strictCfg.savings_account_name,
        starting_savings_balance: syncResult.newBalance,
      };
      saveStrictSaverConfigCookie(c, nextStrict);
      await saveUserPreferences(supabase, userId, { strict_saver_json: nextStrict });
    }
  }

  const shiftNet = totalEarnedKes - totalExpensesKes;
  const safeShiftNetAfterUber = Math.max(0, shiftNet - totalUnremittedCommission);
  const queueToSundayBatch = body['queue_to_sunday_batch'] === '1' || body['queue_to_sunday_batch'] === 'true';
  let batchToastSuffix = '';
  if (queueToSundayBatch && safeShiftNetAfterUber > 0) {
    const queuedEntry = await queueNetAmountToBatchPot(c, supabase, userId, logDate, safeShiftNetAfterUber, {
      accumulate: true,
      kmDriven: km,
    });
    if (queuedEntry) {
      const shiftTag = (queuedEntry.shifts_count || 1) > 1 ? ` (Shift #${queuedEntry.shifts_count} accumulated today: Ksh ${queuedEntry.net_amount.toLocaleString()})` : '';
      batchToastSuffix = ` • 📦 Queued Ksh ${safeShiftNetAfterUber.toLocaleString()}${shiftTag} to Holding Pot (Synced to Cloud!)`;
    }
  }

  const lunchSavedBonus = strictCfg.save_unspent_lunch ? Math.max(0, strictCfg.lunch_allowance_kes - foodSpentKes) : 0;
  const strictRequiredToday = strictCfg.net_floor_kes + lunchSavedBonus;

  const liveAccBal = syncResult.newBalance !== null ? syncResult.newBalance : strictCfg.starting_savings_balance;
  const accLabel = verifiedTargetAcc?.name || strictCfg.savings_account_name || 'Savings Account';
  const kmToastMsg = km > 0 ? ` (+${km} km Odo)` : '';

  let syncStatusSuffix = '';
  if (syncResult.txInserted && syncResult.accountUpdated && verifiedTargetAcc) {
    syncStatusSuffix = ` • 100% Synced to Finance Hub & ${accLabel} (Now Ksh ${liveAccBal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
  } else if (syncResult.txInserted && !verifiedTargetAcc) {
    syncStatusSuffix = ` • Synced to Finance Ledger (No account selected)`;
  } else {
    syncStatusSuffix = ` • ⚠️ Shift recorded, but Finance/Account sync needs a retry — tap "Sync to Finance" in Shift History`;
  }

  let strictToastMsg = '';
  if (shiftNet >= strictRequiredToday) {
    strictToastMsg = `🎉 Congrats! Target & Profit Hit! You saved Ksh ${shiftNet.toLocaleString()} today${syncStatusSuffix}${kmToastMsg}${batchToastSuffix}`;
  } else {
    const overdueAmt = strictRequiredToday - Math.max(0, shiftNet);
    strictToastMsg = `💪 Let's catch up! Overdue of Ksh ${overdueAmt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} to recover${syncStatusSuffix}${kmToastMsg}${batchToastSuffix}`;
  }

  const redeemedParam = paystackRedeemed ? '&paystack_redeemed=1' : '';
  const { mondayIso: currentEatMondayIso } = getWeekBoundsIso(getNairobiTodayIso());
  const scorecardWeekParam = logDate < currentEatMondayIso ? '&scorecard_week=LAST' : '';
  return c.redirect(`/rider?toast=${encodeURIComponent(paystackToastPrefix + strictToastMsg)}${redeemedParam}${scorecardWeekParam}#shift-briefing-card`, 303);
});

riderRoutes.post('/rider/logs/sync/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = String(c.req.param('id') || '').trim();
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;

  const [cloudPrefs, { config: holdingPotCfg }] = await Promise.all([
    loadUserPreferences(supabase, userId),
    resolveEffectiveBatchPot(c, supabase, userId),
  ]);
  const strictCfg = getStrictSaverConfig(c, undefined, cloudPrefs?.strict_saver_json);

  let targetLog: any = null;
  let fromCookieOnly = false;
  try {
    if (isUuidString(id)) {
      const { data } = await scopeQueryByOwner(supabase.from('rider_logs').select('*').eq('id', id), userId).single();
      if (data) targetLog = data;
    }
  } catch (e) {}

  const cookieLogs = getSavedRiderLogs(c);
  if (!targetLog) {
    const found = cookieLogs.find((l: any) => String(l.id) === id);
    if (found) {
      targetLog = found;
      fromCookieOnly = true;
    }
  }

  if (!targetLog) {
    return c.redirect('/rider?toast=' + encodeURIComponent('⚠️ Shift record not found to sync.') + '#shift-history-card', 303);
  }

  const explicitAccId = body['account_id'] ? String(body['account_id']).trim() : (targetLog.earnings_account_id ? String(targetLog.earnings_account_id).trim() : null);
  const targetAcc = await resolveVerifiedTargetAccount(supabase, userId, {
    explicitAccId,
    strictCfg,
    holdingPotAccId: holdingPotCfg?.source_account_id,
  });

  // Promote cookie-only shift into DB when user is logged in
  if (fromCookieOnly && userId) {
    const promotePayload: Record<string, any> = {
      user_id: userId,
      bike_id: targetLog.bike_id || null,
      power_type: targetLog.power_type || 'PETROL',
      date: targetLog.date || new Date().toISOString().slice(0, 10),
      start_time: targetLog.start_time || null,
      end_time: targetLog.end_time || null,
      shift_hours: Number(targetLog.shift_hours || 8),
      trips_completed: Number(targetLog.trips_completed || 0),
      kilometers: Number(targetLog.kilometers || 0),
      total_earned: Number(targetLog.total_earned || 0),
      fuel_station: targetLog.fuel_station || 'RUBIS',
      fuel_litres: Number(targetLog.fuel_litres || 0),
      swaps_count: Number(targetLog.swaps_count || 0),
      fuel_cost: Number(targetLog.fuel_cost || 0),
      food_spent: Number(targetLog.food_spent || 0),
      airtime_spent: Number(targetLog.airtime_spent || 0),
      maintenance_cost: Number(targetLog.maintenance_cost || 0),
      misc_expenses: Number(targetLog.misc_expenses || 0),
      earnings_account_id: targetAcc ? String(targetAcc.id) : null,
      expense_account_id: targetAcc ? String(targetAcc.id) : null,
    };
    const { data: promoted } = await insertRiderLogResilient(supabase, promotePayload);
    if (promoted && promoted.id) {
      const updatedCookieLogs = cookieLogs.map((l: any) =>
        String(l.id) === id ? { ...l, ...promoted, id: promoted.id } : l
      );
      saveRiderLogsCookie(c, updatedCookieLogs);
      targetLog = { ...targetLog, ...promoted, id: promoted.id };
    }
  } else if (targetAcc && isUuidString(targetLog.id) && String(targetLog.earnings_account_id || '') !== String(targetAcc.id)) {
    try {
      await scopeQueryByOwner(
        supabase.from('rider_logs').update({ earnings_account_id: String(targetAcc.id) }).eq('id', targetLog.id),
        userId
      );
      targetLog.earnings_account_id = String(targetAcc.id);
    } catch (e) {}
  }

  let existingTxs: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(
      supabase.from('transactions').select('id, rider_log_id, date, transaction_type, amount, category, description, account_id'),
      userId
    ).limit(300);
    existingTxs = data || [];
  } catch (e) {}

  const channelTag = targetLog.channel && targetLog.channel !== 'ALL' ? ` • ${targetLog.channel}` : '';
  const res = await syncSingleShiftToFinance({
    supabase,
    userId,
    log: targetLog,
    targetAcc,
    existingTxs,
    channelTag,
  });

  if (res.alreadySynced) {
    return c.redirect('/rider?toast=' + encodeURIComponent('✅ That shift is already synced to Finance Hub.') + '#shift-history-card', 303);
  }

  if (res.accountUpdated && targetAcc && res.newBalance !== null) {
    const nextStrict: StrictSaverConfig = {
      ...strictCfg,
      savings_account_id: String(targetAcc.id),
      savings_account_name: targetAcc.name || strictCfg.savings_account_name,
      starting_savings_balance: res.newBalance,
    };
    saveStrictSaverConfigCookie(c, nextStrict);
    await saveUserPreferences(supabase, userId, { strict_saver_json: nextStrict });
  }

  if (res.txInserted) {
    const accMsg = res.accountUpdated && targetAcc && res.newBalance !== null
      ? ` & ${targetAcc.name} is now Ksh ${res.newBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : '';
    return c.redirect('/rider?toast=' + encodeURIComponent(`✅ Shift (${targetLog.date}) synced to Finance Hub${accMsg}!`) + '#shift-history-card', 303);
  }

  return c.redirect('/rider?toast=' + encodeURIComponent('⚠️ Could not sync shift to Finance Hub yet. Please try again.') + '#shift-history-card', 303);
});

riderRoutes.post('/rider/logs/sync-all', async (c) => {
  const { supabase, userId } = await getRequestContext(c);

  const [cloudPrefs, { config: holdingPotCfg }] = await Promise.all([
    loadUserPreferences(supabase, userId),
    resolveEffectiveBatchPot(c, supabase, userId),
  ]);
  const strictCfg = getStrictSaverConfig(c, undefined, cloudPrefs?.strict_saver_json);

  let dbLogs: any[] = [];
  let existingTxs: any[] = [];
  let allAccs: any[] = [];
  try {
    const [logsRes, txRes, accRes] = await Promise.all([
      scopeQueryByOwner(supabase.from('rider_logs').select('*'), userId).order('date', { ascending: true }),
      scopeQueryByOwner(supabase.from('transactions').select('id, rider_log_id, date, transaction_type, amount, category, description, account_id'), userId).limit(300),
      scopeQueryByOwner(supabase.from('accounts').select('*'), userId).order('created_at', { ascending: true }),
    ]);
    dbLogs = logsRes?.data || [];
    existingTxs = txRes?.data || [];
    allAccs = accRes?.data || [];
  } catch (e) {}

  const effectiveLogs = resolveEffectiveRiderLogs(c, dbLogs).reverse(); // oldest-first
  const defaultTargetAcc = await resolveVerifiedTargetAccount(supabase, userId, {
    strictCfg,
    holdingPotAccId: holdingPotCfg?.source_account_id,
  });

  // Track running balances locally across iterations so multiple shifts accumulate accurately
  const liveBalanceByAccId = new Map<string, number>();
  for (const a of allAccs) {
    liveBalanceByAccId.set(String(a.id), Number(a.balance || 0));
  }

  let syncedCount = 0;
  let failedCount = 0;
  let lastUpdatedAcc: { id: string; name: string; balance: number } | null = null;
  let cookieLogs = getSavedRiderLogs(c);
  let cookieDirty = false;

  for (const log of effectiveLogs) {
    if (!log || !log.id) continue;
    if (doesShiftHaveSyncedTransaction(log, existingTxs)) continue;

    let targetAcc = log.earnings_account_id
      ? allAccs.find((a: any) => String(a.id) === String(log.earnings_account_id)) || defaultTargetAcc
      : defaultTargetAcc;

    if (targetAcc && liveBalanceByAccId.has(String(targetAcc.id))) {
      targetAcc = { ...targetAcc, balance: liveBalanceByAccId.get(String(targetAcc.id)) };
    }

    let currentLog = { ...log };
    if (!isUuidString(currentLog.id) && userId && !dbLogs.some((dl: any) => String(dl.id) === String(currentLog.id))) {
      const { data: promoted } = await insertRiderLogResilient(supabase, {
        user_id: userId,
        bike_id: currentLog.bike_id || null,
        power_type: currentLog.power_type || 'PETROL',
        date: currentLog.date || new Date().toISOString().slice(0, 10),
        start_time: currentLog.start_time || null,
        end_time: currentLog.end_time || null,
        shift_hours: Number(currentLog.shift_hours || 8),
        trips_completed: Number(currentLog.trips_completed || 0),
        kilometers: Number(currentLog.kilometers || 0),
        total_earned: Number(currentLog.total_earned || 0),
        fuel_station: currentLog.fuel_station || 'RUBIS',
        fuel_litres: Number(currentLog.fuel_litres || 0),
        swaps_count: Number(currentLog.swaps_count || 0),
        fuel_cost: Number(currentLog.fuel_cost || 0),
        food_spent: Number(currentLog.food_spent || 0),
        airtime_spent: Number(currentLog.airtime_spent || 0),
        maintenance_cost: Number(currentLog.maintenance_cost || 0),
        misc_expenses: Number(currentLog.misc_expenses || 0),
        earnings_account_id: targetAcc ? String(targetAcc.id) : null,
        expense_account_id: targetAcc ? String(targetAcc.id) : null,
      });
      if (promoted && promoted.id) {
        const oldId = String(currentLog.id);
        currentLog = { ...currentLog, ...promoted, id: promoted.id };
        cookieLogs = cookieLogs.map((cl: any) => String(cl.id) === oldId ? { ...cl, ...promoted, id: promoted.id } : cl);
        cookieDirty = true;
      }
    }

    const channelTag = currentLog.channel && currentLog.channel !== 'ALL' ? ` • ${currentLog.channel}` : '';
    const res = await syncSingleShiftToFinance({
      supabase,
      userId,
      log: currentLog,
      targetAcc,
      existingTxs,
      channelTag,
    });

    if (res.txInserted) {
      syncedCount++;
      existingTxs.push({
        id: `synced-marker-${currentLog.id}`,
        rider_log_id: isUuidString(currentLog.id) ? String(currentLog.id) : null,
        date: currentLog.date,
        transaction_type: 'INCOME',
        amount: Number(currentLog.total_earned || 0),
        category: 'Rider & Boda Deliveries',
        description: `[${currentLog.id}]`,
        account_id: targetAcc ? String(targetAcc.id) : null,
      });
      if (res.accountUpdated && targetAcc && res.newBalance !== null) {
        liveBalanceByAccId.set(String(targetAcc.id), res.newBalance);
        lastUpdatedAcc = { id: String(targetAcc.id), name: String(targetAcc.name || 'Account'), balance: res.newBalance };
      }
    } else if (!res.alreadySynced) {
      failedCount++;
    }
  }

  if (cookieDirty) {
    saveRiderLogsCookie(c, cookieLogs);
  }

  if (lastUpdatedAcc) {
    const nextStrict: StrictSaverConfig = {
      ...strictCfg,
      savings_account_id: lastUpdatedAcc.id,
      savings_account_name: lastUpdatedAcc.name || strictCfg.savings_account_name,
      starting_savings_balance: lastUpdatedAcc.balance,
    };
    saveStrictSaverConfigCookie(c, nextStrict);
    await saveUserPreferences(supabase, userId, { strict_saver_json: nextStrict });
  }

  if (syncedCount === 0 && failedCount === 0) {
    return c.redirect('/rider?toast=' + encodeURIComponent('✅ All logged shifts are already synced with Finance Hub!') + '#shift-history-card', 303);
  }
  const accPart = lastUpdatedAcc
    ? ` • ${lastUpdatedAcc.name} is now Ksh ${lastUpdatedAcc.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '';
  const warnPart = failedCount > 0 ? ` (${failedCount} failed — retry shortly)` : '';
  return c.redirect(
    `/rider?toast=${encodeURIComponent(`✅ Synced ${syncedCount} shift${syncedCount === 1 ? '' : 's'} to Finance Hub${accPart}${warnPart}`)}#shift-history-card`,
    303
  );
});

riderRoutes.post('/rider/logs/update-date/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = String(c.req.param('id') || '').trim();
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const rawDate = String(body['date'] || '').trim().slice(0, 10);

  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    return c.redirect('/rider?toast=' + encodeURIComponent('⚠️ Please select a valid shift date (YYYY-MM-DD).') + '#shift-history-card', 303);
  }

  let updatedAny = false;
  try {
    if (isUuidString(id)) {
      const { data: updatedLog } = await scopeQueryByOwner(
        supabase.from('rider_logs').update({ date: rawDate }).eq('id', id),
        userId
      ).select('id').single();
      if (updatedLog) updatedAny = true;
    }
  } catch (e) {}

  // Update cookie copy so merged logs reflect the new date immediately
  const cookieLogs = getSavedRiderLogs(c);
  const cookieIdx = cookieLogs.findIndex((l: any) => String(l.id) === id);
  if (cookieIdx >= 0) {
    cookieLogs[cookieIdx] = { ...cookieLogs[cookieIdx], date: rawDate };
    saveRiderLogsCookie(c, cookieLogs);
    updatedAny = true;
  }

  if (!updatedAny) {
    return c.redirect('/rider?toast=' + encodeURIComponent('⚠️ Shift record not found.') + '#shift-history-card', 303);
  }

  // Keep linked Finance Hub transactions synced to the corrected shift date
  try {
    let { data: shiftTxs } = await scopeQueryByOwner(
      supabase.from('transactions').select('id, description').eq('rider_log_id', id),
      userId
    );
    let txIdsToUpdate: string[] = (shiftTxs || []).map((t: any) => t.id).filter(Boolean);
    if (txIdsToUpdate.length === 0) {
      const { data: userTxs } = await scopeQueryByOwner(
        supabase.from('transactions').select('id, description'),
        userId
      ).limit(300);
      const bracketTag = `[${id}]`;
      txIdsToUpdate = (userTxs || [])
        .filter((t: any) => String(t.description || '').includes(bracketTag))
        .map((t: any) => t.id)
        .filter(Boolean);
    }
    if (txIdsToUpdate.length > 0) {
      await scopeQueryByOwner(
        supabase.from('transactions').update({ date: rawDate }).in('id', txIdsToUpdate),
        userId
      );
    }
  } catch (e) {}

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`📅 Shift date updated to ${rawDate} (Finance Hub & weekly work-day counter synced!)`)}#shift-history-card`,
    303
  );
});

riderRoutes.post('/rider/logs/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  try {
    let { data: shiftTxs } = await scopeQueryByOwner(supabase.from('transactions').select('*').eq('rider_log_id', id), userId);
    let matchedByDescIds: string[] = [];
    if (!shiftTxs || shiftTxs.length === 0) {
      const { data: userTxs } = await scopeQueryByOwner(
        supabase.from('transactions').select('*'),
        userId
      ).limit(300);
      const bracketTag = `[${id}]`;
      shiftTxs = (userTxs || []).filter((t: any) => String(t.description || '').includes(bracketTag));
      matchedByDescIds = shiftTxs.map((t: any) => t.id).filter(Boolean);
    }
    if (shiftTxs && shiftTxs.length > 0) {
      for (const t of shiftTxs) {
        if (t.account_id) {
          const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', t.account_id), userId).single();
          if (acc) {
            const delta = t.transaction_type === 'INCOME' ? -Number(t.amount || 0) : Number(t.amount || 0);
            const newBal = toDecimal(acc.balance).plus(delta).toDecimalPlaces(2).toNumber();
            await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', t.account_id), userId);
          }
        }
      }
    }
    if (matchedByDescIds.length > 0) {
      await scopeQueryByOwner(supabase.from('transactions').delete().in('id', matchedByDescIds), userId);
    } else {
      await scopeQueryByOwner(supabase.from('transactions').delete().eq('rider_log_id', id), userId);
    }
    await scopeQueryByOwner(supabase.from('rider_logs').delete().eq('id', id), userId);
  } catch (e) {}
  const currentSavedLogs = getSavedRiderLogs(c);
  const deletedShift = currentSavedLogs.find((l: any) => String(l.id) === String(id));
  if (deletedShift && Number(deletedShift.kilometers || 0) > 0) {
    const existingOdo = getOdometerConfig(c, []);
    const nextCurrentOdo = Math.max(0, Math.round((existingOdo.current_odometer - Number(deletedShift.kilometers || 0)) * 10) / 10);
    saveOdometerConfigCookie(c, {
      base_odometer: nextCurrentOdo,
      current_odometer: nextCurrentOdo,
      last_service_odo: existingOdo.last_service_odo,
      service_interval_km: existingOdo.service_interval_km,
    });
  }
  const remainingLogs = currentSavedLogs.filter((l: any) => String(l.id) !== String(id));
  saveRiderLogsCookie(c, remainingLogs);
  return c.redirect('/rider?toast=Shift+log+removed+(Finance+accounts+re-synced)', 303);
});

// ------------------------------------------------------------------------------
// MOTORBIKE & EV FLEET CRUD
// ------------------------------------------------------------------------------
riderRoutes.post('/bikes/create', async (c) => {
  const { supabase, userId, username } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const plate = sanitizeText(body['plate_number'], 30).toUpperCase();
  if (!plate) {
    return c.redirect('/rider?toast=Please+enter+a+valid+number+plate', 303);
  }

  const model = body['model_name'] ? sanitizeText(body['model_name'], 80) : 'Boda Boda';
  const owner = body['owner_name'] ? sanitizeText(body['owner_name'], 80) : (username || 'Member');
  const rawPower = String(body['power_type'] || 'PETROL').toUpperCase();
  const powerType = (['ELECTRIC', 'HYBRID', 'DIESEL', 'PETROL'].includes(rawPower) ? rawPower : 'PETROL') as 'PETROL' | 'ELECTRIC' | 'HYBRID' | 'DIESEL';
  const targetKes = parseSafeAmount(body['daily_target'] ?? 1000, { min: 1, fallback: 1000 });

  // Deactivate existing bikes owned by current user so the new bike becomes active
  try {
    await scopeQueryByOwner(supabase.from('bikes').update({ is_active: 0 }), userId);
  } catch (err) {
    console.warn('Deactivate previous bikes notice:', err);
  }

  const insertPayload: any = {
    plate_number: plate,
    model_name: model,
    owner_name: owner,
    power_type: powerType,
    daily_target: targetKes,
    is_active: 1,
  };
  if (userId) {
    insertPayload.user_id = userId;
  }

  let { data: newBike, error } = await supabase.from('bikes').insert(insertPayload).select().single();

  if (error && error.code === 'PGRST204') {
    delete insertPayload.power_type;
    const retryRes = await supabase.from('bikes').insert(insertPayload).select().single();
    newBike = retryRes.data;
    error = retryRes.error;
  }

  if (error) {
    console.error('Failed to register bike:', error);
    return c.redirect(`/rider?toast=${encodeURIComponent('Failed to register vehicle.')}`, 303);
  }

  const existingStrict = getStrictSaverConfig(c, insertPayload);
  const customFuel = parseFloat(String(body['fuel_allowance'] || '')) || (powerType === 'ELECTRIC' ? 300 : 500);
  const lunchKes = existingStrict.lunch_allowance_kes ?? 150;
  const airtimeKes = existingStrict.airtime_allowance_kes ?? 50;
  saveStrictSaverConfigCookie(c, {
    ...existingStrict,
    net_floor_kes: targetKes,
    fuel_allowance_kes: customFuel,
    lunch_allowance_kes: lunchKes,
    airtime_allowance_kes: airtimeKes,
    personal_expense_cap_kes: lunchKes + airtimeKes,
  });

  const typeLabel = powerType === 'ELECTRIC' ? 'Electric EV' : (powerType === 'HYBRID' ? 'Hybrid Car' : (powerType === 'DIESEL' ? 'Diesel Vehicle' : (model.toLowerCase().includes('car') || model.toLowerCase().includes('vitz') || model.toLowerCase().includes('demio') || model.toLowerCase().includes('alto') ? 'Ride-Hailing Car' : 'Vehicle')));
  return c.redirect(`/rider?toast=${encodeURIComponent(`${typeLabel} [${plate}] registered with Strict Net Floor of Ksh ${targetKes.toLocaleString()}!`)}`, 303);
});

riderRoutes.post('/rider/strict-contract', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const existing = getStrictSaverConfig(c);
  const netFloorKes = Math.max(100, parseFloat(String(body['net_floor_kes'] || '1000')) || 1000);
  const fuelAllowanceKes = Math.max(0, parseFloat(String(body['fuel_allowance_kes'] ?? '500')) || 0);
  const lunchAllowanceKes = Math.max(0, parseFloat(String(body['lunch_allowance_kes'] ?? '150')) || 0);
  const airtimeAllowanceKes = Math.max(0, parseFloat(String(body['airtime_allowance_kes'] ?? '50')) || 0);
  const personalCapKes = lunchAllowanceKes + airtimeAllowanceKes;
  const dailyKodiKes = Math.max(0, parseFloat(String(body['daily_kodi_kes'] || '0')) || 0);
  const saveUnspentLunch = body['save_unspent_lunch'] !== '0';
  const savingsAccountId = body['savings_account_id'] !== undefined ? String(body['savings_account_id']).trim() : existing.savings_account_id;
  let savingsAccountName = body['savings_account_name'] ? String(body['savings_account_name']).trim() : existing.savings_account_name;
  const startingSavingsBalance = body['starting_savings_balance'] !== undefined
    ? Math.max(0, parseFloat(String(body['starting_savings_balance'] || '0')) || 0)
    : existing.starting_savings_balance;
  const workDaysPerWeek = body['work_days_per_week'] !== undefined
    ? Math.min(7, Math.max(1, parseInt(String(body['work_days_per_week'] || '6'), 10) || 6))
    : existing.work_days_per_week;
  const preferredOffDay = body['preferred_off_day'] !== undefined
    ? String(body['preferred_off_day'] || 'TUESDAY').toUpperCase().trim()
    : (existing.preferred_off_day || 'TUESDAY');
  const dailyBonusTargetKes = body['daily_bonus_target_kes'] !== undefined
    ? Math.max(50, parseFloat(String(body['daily_bonus_target_kes'] || '300')) || 300)
    : existing.daily_bonus_target_kes;
  const bonusMission = body['bonus_mission']
    ? String(body['bonus_mission']).trim()
    : existing.bonus_mission;
  const bikeId = body['bike_id'] ? String(body['bike_id']).trim() : '';
  const reqGross = netFloorKes + fuelAllowanceKes + personalCapKes + dailyKodiKes;

  const rawTargetMode = String(body['target_mode'] || existing.target_mode || 'FLEX_RANDOM').toUpperCase();
  const targetMode: DailyTargetMode = rawTargetMode === 'FIXED' ? 'FIXED' : 'FLEX_RANDOM';
  const rawStep = parseInt(String(body['flex_step_kes'] ?? existing.flex_step_kes ?? DEFAULT_FLEX_STEP_KES), 10);
  const flexStepKes = [1, 50, 100, 200, 250, 500].includes(rawStep) ? rawStep : DEFAULT_FLEX_STEP_KES;
  const flexGrossMinKes = body['flex_gross_min_kes'] !== undefined
    ? Math.max(500, Math.round(parseSafeAmount(body['flex_gross_min_kes'], { min: 500, max: 100000, fallback: DEFAULT_FLEX_MIN_KES })))
    : (existing.flex_gross_min_kes || DEFAULT_FLEX_MIN_KES);
  const rawMaxInput = body['flex_gross_max_kes'] !== undefined
    ? Math.round(parseSafeAmount(body['flex_gross_max_kes'], { min: flexGrossMinKes, max: 200000, fallback: Math.max(flexGrossMinKes + 400, DEFAULT_FLEX_MAX_KES) }))
    : (existing.flex_gross_max_kes >= flexGrossMinKes ? existing.flex_gross_max_kes : Math.max(flexGrossMinKes + 400, DEFAULT_FLEX_MAX_KES));
  const flexGrossMaxKes = Math.max(flexGrossMinKes, rawMaxInput);
  const rangeChanged = flexGrossMinKes !== existing.flex_gross_min_kes || flexGrossMaxKes !== existing.flex_gross_max_kes || flexStepKes !== existing.flex_step_kes;
  const dailyQuestDate = rangeChanged ? '' : existing.daily_quest_date;
  const dailyQuestNonce = rangeChanged ? 0 : existing.daily_quest_nonce;
  const dailyQuestSwapDay = rangeChanged ? '' : existing.daily_quest_swap_day;
  const dailyQuestSwapTargetGross = rangeChanged ? 0 : existing.daily_quest_swap_target_gross;

  let resolvedStartingBalance = startingSavingsBalance;
  if (savingsAccountId) {
    try {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('name, balance').eq('id', savingsAccountId), userId).single();
      if (acc) {
        if (acc.name) savingsAccountName = acc.name;
        resolvedStartingBalance = Number(acc.balance || 0);
      }
    } catch (e) {}
  }

  const nextStrictCfg: StrictSaverConfig = {
    net_floor_kes: netFloorKes,
    fuel_allowance_kes: fuelAllowanceKes,
    lunch_allowance_kes: lunchAllowanceKes,
    airtime_allowance_kes: airtimeAllowanceKes,
    personal_expense_cap_kes: personalCapKes,
    daily_kodi_kes: dailyKodiKes,
    save_unspent_lunch: saveUnspentLunch,
    savings_account_id: savingsAccountId,
    savings_account_name: savingsAccountName || 'Strict Savings Account',
    starting_savings_balance: resolvedStartingBalance,
    work_days_per_week: workDaysPerWeek,
    preferred_off_day: preferredOffDay,
    daily_bonus_target_kes: dailyBonusTargetKes,
    bonus_mission: bonusMission,
    required_gross_kes: reqGross,
    target_mode: targetMode,
    flex_gross_min_kes: flexGrossMinKes,
    flex_gross_max_kes: flexGrossMaxKes,
    flex_step_kes: flexStepKes,
    daily_quest_date: dailyQuestDate,
    daily_quest_nonce: dailyQuestNonce,
    daily_quest_revealed_date: existing.daily_quest_revealed_date,
    daily_quest_swap_week: existing.daily_quest_swap_week,
    daily_quest_swap_day: dailyQuestSwapDay,
    daily_quest_swap_target_gross: dailyQuestSwapTargetGross,
    daily_quest_swaps_used: existing.daily_quest_swaps_used,
    daily_quest_carryover_mode: existing.daily_quest_carryover_mode,
  };
  saveStrictSaverConfigCookie(c, nextStrictCfg);
  await saveUserPreferences(supabase, userId, { strict_saver_json: nextStrictCfg });

  try {
    if (bikeId) {
      await scopeQueryByOwner(supabase.from('bikes').update({ daily_target: netFloorKes }).eq('id', bikeId), userId);
    } else if (userId) {
      await supabase.from('bikes').update({ daily_target: netFloorKes }).eq('user_id', userId).eq('is_active', 1);
    }
  } catch (e) {}

  const weeklyExtraPool = dailyBonusTargetKes * workDaysPerWeek;
  const modeToastLabel = targetMode === 'FLEX_RANDOM'
    ? `🎲 Flexible Random Quest: Ksh ${flexGrossMinKes.toLocaleString()}–${flexGrossMaxKes.toLocaleString()} (step ${flexStepKes})`
    : `🔒 Fixed Gross Target: Ksh ${reqGross.toLocaleString()}`;
  return c.redirect(
    `/rider?toast=${encodeURIComponent(`Daily Target Contract updated! ${modeToastLabel} • Sacred Floor: Ksh ${netFloorKes.toLocaleString()} • Extra Pool: Ksh ${weeklyExtraPool.toLocaleString()}/wk`)}#shift-briefing-card`,
    303
  );
});

// 🎲 Smart Mystery Deck actions: reveal / reroll / accept_alt / toggle_carryover / toggle_mode
riderRoutes.post('/rider/daily-quest/reroll', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, any>;
  const action = String(body['action'] || 'reroll').trim().toLowerCase();
  const returnTo = sanitizeRedirectPath(body['redirect_to'] || body['return_to'], '/rider');
  const todayIso = getNairobiTodayIso();
  const thisWeekMon = getMondayIso(todayIso);
  const cloudPrefs = await loadUserPreferences(supabase, userId);
  const existing = getStrictSaverConfig(c, undefined, cloudPrefs?.strict_saver_json);

  let nextMode: DailyTargetMode = existing.target_mode;
  let nextDate = existing.daily_quest_date;
  let nextNonce = existing.daily_quest_nonce;
  let nextRevealedDate = existing.daily_quest_revealed_date;
  let nextSwapWeek = existing.daily_quest_swap_week;
  let nextSwapDay = existing.daily_quest_swap_day;
  let nextSwapTarget = existing.daily_quest_swap_target_gross;
  let nextSwapsUsed = existing.daily_quest_swap_week === thisWeekMon ? existing.daily_quest_swaps_used : 0;
  let nextCarryoverMode: CarryoverMode = existing.daily_quest_carryover_mode;

  if (action === 'toggle_mode') {
    nextMode = existing.target_mode === 'FLEX_RANDOM' ? 'FIXED' : 'FLEX_RANDOM';
  } else if (action === 'reveal') {
    nextMode = 'FLEX_RANDOM';
    nextRevealedDate = todayIso;
  } else if (action === 'toggle_carryover') {
    nextCarryoverMode = existing.daily_quest_carryover_mode === 'SHAVE_TOMORROW' ? 'BANK_ALL' : 'SHAVE_TOMORROW';
  } else if (action === 'accept_alt') {
    const requestedGross = Math.round(parseSafeAmount(body['alt_gross'], {
      min: existing.flex_gross_min_kes,
      max: existing.flex_gross_max_kes,
      fallback: 0,
    }));
    if (requestedGross >= existing.flex_gross_min_kes && requestedGross <= existing.flex_gross_max_kes) {
      nextMode = 'FLEX_RANDOM';
      nextSwapWeek = thisWeekMon;
      nextSwapDay = todayIso;
      nextSwapTarget = requestedGross;
      nextSwapsUsed += 1;
      nextRevealedDate = todayIso;
    }
  } else {
    nextMode = 'FLEX_RANDOM';
    nextNonce = existing.daily_quest_date === todayIso ? existing.daily_quest_nonce + 1 : 1;
    nextDate = todayIso;
    nextRevealedDate = todayIso;
    if (existing.daily_quest_swap_day === todayIso) {
      nextSwapDay = '';
      nextSwapTarget = 0;
    }
  }

  const updatedCfg: StrictSaverConfig = {
    ...existing,
    target_mode: nextMode,
    daily_quest_date: nextDate,
    daily_quest_nonce: nextNonce,
    daily_quest_revealed_date: nextRevealedDate,
    daily_quest_swap_week: nextSwapWeek,
    daily_quest_swap_day: nextSwapDay,
    daily_quest_swap_target_gross: nextSwapTarget,
    daily_quest_swaps_used: nextSwapsUsed,
    daily_quest_carryover_mode: nextCarryoverMode,
  };
  saveStrictSaverConfigCookie(c, updatedCfg);
  await saveUserPreferences(supabase, userId, { strict_saver_json: updatedCfg });

  const fixedExp = existing.fuel_allowance_kes + existing.personal_expense_cap_kes + existing.daily_kodi_kes;
  const userSeed = userId || getCookie(c, 'finatrack_user') || 'guest';
  const rolled = computeDailyQuest({
    todayIso,
    baseNetFloorKes: existing.net_floor_kes,
    fixedExpensesKes: fixedExp,
    mode: nextMode,
    minGrossKes: existing.flex_gross_min_kes,
    maxGrossKes: existing.flex_gross_max_kes,
    stepKes: existing.flex_step_kes,
    userSeed,
    rerollNonce: nextDate === todayIso ? nextNonce : 0,
    workDaysPerWeek: existing.work_days_per_week,
    isRevealedToday: nextRevealedDate === todayIso,
    swappedTodayGrossKes: nextSwapDay === todayIso ? nextSwapTarget : 0,
    swapsUsedThisWeek: nextSwapsUsed,
    carryoverMode: nextCarryoverMode,
  });

  const msg = nextMode === 'FIXED' && action === 'toggle_mode'
    ? `🔒 Switched to Fixed Target mode: Ksh ${rolled.today.grossTargetKes.toLocaleString()}/day`
    : action === 'toggle_mode'
      ? `🎴 Smart Mystery Deck ON! Range: Ksh ${rolled.minGrossKes.toLocaleString()}–${rolled.maxGrossKes.toLocaleString()}`
      : action === 'reveal'
        ? `🎴 Card flipped! Today's Quest: Ksh ${rolled.today.grossTargetKes.toLocaleString()} (${rolled.today.tierIcon} ${rolled.today.tierBadge})`
        : action === 'accept_alt'
          ? `🔄 Swapped! Today's Quest is now Ksh ${rolled.today.grossTargetKes.toLocaleString()} (${rolled.today.tierIcon} ${rolled.today.tierBadge}) — deck rebalanced!`
          : action === 'toggle_carryover'
            ? nextCarryoverMode === 'SHAVE_TOMORROW'
              ? `🛋️ Over-Earn Carryover ON: extra surplus shaves tomorrow's card!`
              : `📈 Wealth Stack ON: 100% of extra surplus goes straight to savings!`
            : `🎲 New Morning Quest rolled: Ksh ${rolled.today.grossTargetKes.toLocaleString()} (${rolled.today.tierIcon} ${rolled.today.tierBadge})!`;

  const sep = returnTo.includes('?') ? '&' : '?';
  const anchor = returnTo === '/rider' ? '#shift-briefing-card' : '';
  return c.redirect(`${returnTo}${sep}toast=${encodeURIComponent(msg)}${anchor}`, 303);
});

// Toggle any day as a flexible Rest / Off Day
riderRoutes.post('/rider/rest-day/toggle', async (c) => {
  const body = await c.req.parseBody();
  const dateStr = String(body['date'] || new Date().toISOString().slice(0, 10));
  const isRest = toggleRestDay(c, dateStr);
  const msg = isRest
    ? `🛋️ Marked ${dateStr} as an Off / Rest Day! Weekly targets & pacing adapted.`
    : `🛵 Cleared off day for ${dateStr}! Active shift mode restored.`;
  return c.redirect(`/rider?toast=${encodeURIComponent(msg)}#shift-briefing-card`, 303);
});

// Download recurring phone alarm / calendar reminders (.ics) with AUDIO + DISPLAY VALARMs
riderRoutes.get('/rider/alarms.ics', async (c) => {
  const strictCfg = getStrictSaverConfig(c);
  const amTime = sanitizeAlarmTime(c.req.query('am'), '07:00');
  const midTime = sanitizeAlarmTime(c.req.query('mid'), '14:00');
  const pmTime = sanitizeAlarmTime(c.req.query('pm'), '20:30');
  const rawOff = c.req.query('off');
  const preferredOffDay = rawOff ? String(rawOff).toUpperCase().trim() : (strictCfg.preferred_off_day || 'TUESDAY');
  const rawTarget = Number(c.req.query('target'));
  const targetKes = Number.isFinite(rawTarget) && rawTarget > 0 ? Math.round(rawTarget) : undefined;

  let baseUrl = 'https://finatrack.pages.dev/rider#morning-quest-card';
  try {
    const reqUrl = new URL(c.req.url);
    baseUrl = `${reqUrl.origin}/rider#morning-quest-card`;
  } catch {
    // keep default
  }

  const icsContent = buildRiderAlarmsIcs({
    amTime,
    midTime,
    pmTime,
    preferredOffDay,
    targetKes,
    baseUrl,
  });

  return c.body(icsContent, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'attachment; filename="finatrack-alarms.ics"',
    'Cache-Control': 'no-store',
  });
});

// ------------------------------------------------------------------------------
// 📦 SMART HOLDING POT ROUTES (QUEUE / CONFIG / INTERACTIVE CHECKLIST / DISBURSE / CLEAR)
// ------------------------------------------------------------------------------
riderRoutes.post('/rider/batch-pot/queue', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const netAmount = Math.max(0, parseFloat(String(body['net_amount'] || '0')) || 0);
  const kmDriven = Math.max(0, parseFloat(String(body['km_driven'] || '0')) || 0);
  const accumulate = String(body['queue_mode'] || 'ACCUMULATE').toUpperCase() !== 'REPLACE';
  const dateStr = String(body['date'] || new Date().toISOString().slice(0, 10));

  if (netAmount <= 0) {
    return c.redirect('/rider?toast=' + encodeURIComponent('Enter a positive net surplus to queue into your Weekly Holding Pot.') + '#sunday-batch-card', 303);
  }

  const entry = await queueNetAmountToBatchPot(c, supabase, userId, dateStr, netAmount, { accumulate, kmDriven });
  const currentPot = getWeeklyBatchPot(c);
  const totalQueued = currentPot.reduce((sum, e) => sum + Number(e.net_amount || 0), 0);
  const shiftInfo = (entry?.shifts_count || 1) > 1
    ? ` (Shift #${entry?.shifts_count} summed for ${entry?.day_label}: Ksh ${entry?.net_amount.toLocaleString()})`
    : ` (${entry?.day_label || dateStr})`;

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`📦 Queued +Ksh ${netAmount.toLocaleString()}${shiftInfo}! Total Ring-Fenced in Holding Pot: Ksh ${totalQueued.toLocaleString()} (Synced to Cloud DB)`)}#sunday-batch-card`,
    303
  );
});

riderRoutes.post('/rider/batch-pot/config', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const existing = getHoldingPotConfig(c);

  const stratRaw = String(body['parking_strategy'] || existing.parking_strategy).toUpperCase();
  const parkingStrategy = (stratRaw === 'MSHWARI' || stratRaw === 'MPESA_WALLET' ? stratRaw : 'ZIIDI_MMF') as HoldingPotConfig['parking_strategy'];
  const defaultApy = parkingStrategy === 'ZIIDI_MMF' ? 13.5 : parkingStrategy === 'MSHWARI' ? 7.5 : 0;
  const apy = body['parking_apy_pct'] !== undefined && body['parking_apy_pct'] !== ''
    ? Math.max(0, parseFloat(String(body['parking_apy_pct'])) || defaultApy)
    : defaultApy;

  const updated = saveHoldingPotConfigCookie(c, {
    ...existing,
    source_account_id: body['source_account_id'] !== undefined ? String(body['source_account_id']).trim() : existing.source_account_id,
    parking_strategy: parkingStrategy,
    parking_apy_pct: apy,
    closeout_day: body['closeout_day'] ? String(body['closeout_day']).toUpperCase().trim() : existing.closeout_day,
    threshold_kes: body['threshold_kes'] ? Math.max(500, parseInt(String(body['threshold_kes']), 10) || 5000) : existing.threshold_kes,
    auto_skim_commission: body['auto_skim_commission'] === '1' || body['auto_skim_commission'] === 'on',
    auto_skim_service: body['auto_skim_service'] === '1' || body['auto_skim_service'] === 'on',
    service_rate_per_km: body['service_rate_per_km'] !== undefined ? Math.max(0, parseFloat(String(body['service_rate_per_km'])) || 2.5) : existing.service_rate_per_km,
    auto_skim_bills: body['auto_skim_bills'] === '1' || body['auto_skim_bills'] === 'on',
  });

  const currentPot = getWeeklyBatchPot(c);
  await syncBatchPotStateToDb(supabase, userId, currentPot, updated);

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`⚙️ Smart Holding Pot Settings saved! Closeout: ${updated.closeout_day} or Ksh ${updated.threshold_kes.toLocaleString()}+ • Parking: ${updated.parking_strategy} (${updated.parking_apy_pct}% p.a.)`)}#sunday-batch-card`,
    303
  );
});

async function executeSingleChecklistTransfer(params: {
  c: any;
  supabase: any;
  userId: string | null;
  sourceAccountId: string | null;
  targetId: string | null;
  targetType: string;
  title: string;
  amount: number;
  stayParked: boolean;
  todayDate: string;
}): Promise<void> {
  const { c, supabase, userId, sourceAccountId, targetId, targetType, title, amount, stayParked, todayDate } = params;
  if (amount <= 0) return;

  try {
    // 1. Subtract from Source Holding Account (unless it stays parked inside the exact same account)
    if (sourceAccountId && (!stayParked || (targetId && targetId !== sourceAccountId))) {
      const { data: srcAcc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', sourceAccountId), userId).single();
      if (srcAcc) {
        const nextBal = Math.max(0, toDecimal(srcAcc.balance || 0).minus(amount).toNumber());
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: nextBal }).eq('id', sourceAccountId), userId);
      }
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: sourceAccountId,
        transaction_type: 'EXPENSE',
        category: 'Internal Transfer: Batch Waterfall',
        amount,
        date: todayDate,
        description: `Transfer to ${title} (Holding Pot Closeout)`,
      });
    }

    // 2. Credit Destination Account, Goal, or settle Platform Commission
    if (targetType === 'COMMISSION') {
      const plat = getPlatformRemittanceConfig(c);
      let rem = amount;
      const uberCut = Math.min(plat.uber_owed, rem);
      rem -= uberCut;
      const boltCut = Math.min(plat.bolt_owed, rem);
      rem -= boltCut;
      const otherCut = Math.min(plat.other_owed, rem);
      const nextUber = Math.max(0, Math.round((plat.uber_owed - uberCut) * 100) / 100);
      const nextBolt = Math.max(0, Math.round((plat.bolt_owed - boltCut) * 100) / 100);
      const nextOther = Math.max(0, Math.round((plat.other_owed - otherCut) * 100) / 100);
      savePlatformRemittanceConfigCookie(c, {
        ...plat,
        uber_owed: nextUber,
        bolt_owed: nextBolt,
        other_owed: nextOther,
        total_owed: nextUber + nextBolt + nextOther,
        last_remitted_date: todayDate,
        last_remitted_amount: amount,
        last_remitted_platform: 'Batch Closeout Auto-Skim',
      });
    } else if (targetId) {
      if (targetType === 'GOAL') {
        const { data: g } = await scopeQueryByOwner(supabase.from('goals').select('*').eq('id', targetId), userId).single();
        if (g) {
          const newCur = toDecimal(g.current_amount || 0).plus(amount).toNumber();
          await scopeQueryByOwner(supabase.from('goals').update({ current_amount: newCur }).eq('id', targetId), userId);
        }
      } else if (!stayParked || targetId !== sourceAccountId) {
        const { data: dstAcc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', targetId), userId).single();
        if (dstAcc) {
          const newBal = toDecimal(dstAcc.balance || 0).plus(amount).toNumber();
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', targetId), userId);
        }
      }

      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: targetId,
        transaction_type: 'INCOME',
        category: 'Internal Transfer: Batch Waterfall',
        amount,
        date: todayDate,
        description: `Transfer from Holding Pot: ${title}`,
      });
    }
  } catch (e) {}
}

// Interactive Closeout Checklist: Mark 1 Single Bucket Sent & Settle via True Internal Transfer
riderRoutes.post('/rider/batch-pot/disburse-item', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const itemKey = String(body['item_key'] || '').trim();
  const title = String(body['title'] || 'Holding Pot Bucket').trim();
  const targetType = String(body['target_type'] || 'ACCOUNT').toUpperCase().trim();
  const targetId = body['target_id'] ? String(body['target_id']).trim() : null;
  const sourceAccountId = body['source_account_id'] ? String(body['source_account_id']).trim() : null;
  const amount = Math.max(0, parseFloat(String(body['amount'] || '0')) || 0);
  const stayParked = body['stay_parked'] === '1' || body['stay_parked'] === 'true';
  const totalChecklistCount = Math.max(1, parseInt(String(body['total_items'] || '1'), 10) || 1);
  const todayDate = new Date().toISOString().slice(0, 10);

  if (!itemKey || amount <= 0) {
    return c.redirect('/rider?toast=' + encodeURIComponent('Invalid checklist item.') + '#sunday-batch-card', 303);
  }

  const cfg = getHoldingPotConfig(c);
  if (cfg.settled_bucket_keys.includes(itemKey)) {
    return c.redirect('/rider?toast=' + encodeURIComponent(`"${title}" is already marked as sent.`) + '#sunday-batch-card', 303);
  }

  await executeSingleChecklistTransfer({
    c,
    supabase,
    userId,
    sourceAccountId: sourceAccountId || cfg.source_account_id || null,
    targetId,
    targetType,
    title,
    amount,
    stayParked,
    todayDate,
  });

  const nextSettled = [...cfg.settled_bucket_keys, itemKey];
  const currentPot = getWeeklyBatchPot(c);

  if (nextSettled.length >= totalChecklistCount) {
    // All checklist items have been sent! Reset Holding Pot for the new week
    saveWeeklyBatchPotCookie(c, []);
    const resetCfg = saveHoldingPotConfigCookie(c, { ...cfg, settled_bucket_keys: [] });
    await syncBatchPotStateToDb(supabase, userId, [], resetCfg);
    return c.redirect(
      `/rider?toast=${encodeURIComponent(`🎉 Final Checklist Item "${title}" (Ksh ${amount.toLocaleString()}) Sent! All buckets settled via Internal Transfers & Holding Pot reset for the new cycle.`)}#sunday-batch-card`,
      303
    );
  }

  const updatedCfg = saveHoldingPotConfigCookie(c, { ...cfg, settled_bucket_keys: nextSettled });
  await syncBatchPotStateToDb(supabase, userId, currentPot, updatedCfg);

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`✅ Marked "${title}" (Ksh ${amount.toLocaleString()}) Sent! (${nextSettled.length}/${totalChecklistCount} done — ${totalChecklistCount - nextSettled.length} remaining in Holding Pot)`)}#sunday-batch-card`,
    303
  );
});

riderRoutes.post('/rider/batch-pot/disburse', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const explicitSourceId = body['source_account_id'] ? String(body['source_account_id']).trim() : '';
  const { entries: currentPot, config: potCfg } = await resolveEffectiveBatchPot(c, supabase, userId);

  if (currentPot.length === 0) {
    return c.redirect('/rider?toast=' + encodeURIComponent('Your Weekly Holding Pot is currently empty.') + '#sunday-batch-card', 303);
  }

  const accQuery = scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
  const rulesQuery = scopeQueryByOwner(supabase.from('split_rules').select('*'), userId).order('percentage', { ascending: false });
  const [{ data: accs }, { data: rules }] = await Promise.all([accQuery, rulesQuery]);
  const platRemit = getPlatformRemittanceConfig(c);
  const todayDate = new Date().toISOString().slice(0, 10);

  const report = computeSmartHoldingPot({
    batchPotEntries: currentPot,
    config: explicitSourceId ? { ...potCfg, source_account_id: explicitSourceId } : potCfg,
    accounts: accs || [],
    allocationRules: rules || [],
    platformOwedKes: platRemit.total_owed,
    todayIso: todayDate,
  });

  const pendingItems = report.checklistItems.filter(i => !i.isSettled && i.amount > 0);
  let totalSettledNow = 0;

  for (const item of pendingItems) {
    totalSettledNow = Math.round((totalSettledNow + item.amount) * 100) / 100;
    await executeSingleChecklistTransfer({
      c,
      supabase,
      userId,
      sourceAccountId: report.sourceAccountId,
      targetId: item.targetId,
      targetType: item.targetType,
      title: item.title,
      amount: item.amount,
      stayParked: item.stayParkedInMmf,
      todayDate,
    });
  }

  const transfersSaved = Math.max(0, (currentPot.length * Math.max(1, pendingItems.length)) - pendingItems.length);
  saveWeeklyBatchPotCookie(c, []);
  const resetCfg = saveHoldingPotConfigCookie(c, { ...potCfg, settled_bucket_keys: [] });
  await syncBatchPotStateToDb(supabase, userId, [], resetCfg);

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`🚀 Holding Pot Closeout Complete! Ksh ${totalSettledNow.toLocaleString()} settled across ${pendingItems.length} priority & profit buckets via clean Internal Transfers (Saved ${transfersSaved} M-Pesa fee transfers!).`)}#sunday-batch-card`,
    303
  );
});

riderRoutes.post('/rider/batch-pot/clear', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  saveWeeklyBatchPotCookie(c, []);
  const cfg = getHoldingPotConfig(c);
  const resetCfg = saveHoldingPotConfigCookie(c, { ...cfg, settled_bucket_keys: [] });
  await syncBatchPotStateToDb(supabase, userId, [], resetCfg);
  return c.redirect('/rider?toast=' + encodeURIComponent('Weekly Batch Holding Pot cleared across device & cloud.') + '#sunday-batch-card', 303);
});

riderRoutes.post('/rider/platform-remittance/remit', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const platform = String(body['platform'] || 'uber').toLowerCase(); // 'uber' | 'bolt' | 'other'
  const amount = Math.max(0, parseFloat(String(body['amount'] || '0')) || 0);
  const payDate = String(body['payment_date'] || new Date().toISOString().slice(0, 10));
  const accountId = body['account_id'] ? String(body['account_id']).trim() : null;
  const syncFinanceLedger = body['sync_finance_ledger'] === '1' || body['sync_finance_ledger'] === 'true' || Boolean(accountId);

  if (amount <= 0) {
    return c.redirect('/rider?toast=' + encodeURIComponent('Please enter a valid remittance amount.') + '#platform-remittance-card', 303);
  }

  const curConfig = getPlatformRemittanceConfig(c);
  let newUber = curConfig.uber_owed;
  let newBolt = curConfig.bolt_owed;
  let newOther = curConfig.other_owed;

  if (platform === 'uber') {
    newUber = Math.max(0, Math.round((newUber - amount) * 100) / 100);
  } else if (platform === 'bolt') {
    newBolt = Math.max(0, Math.round((newBolt - amount) * 100) / 100);
  } else {
    newOther = Math.max(0, Math.round((newOther - amount) * 100) / 100);
  }

  const newTotal = Math.round((newUber + newBolt + newOther) * 100) / 100;

  savePlatformRemittanceConfigCookie(c, {
    ...curConfig,
    uber_owed: newUber,
    bolt_owed: newBolt,
    other_owed: newOther,
    total_owed: newTotal,
    last_remitted_date: payDate,
    last_remitted_amount: amount,
    last_remitted_platform: platform.toUpperCase(),
  });

  // If driver opted to sync to FinanceHub ledger or selected an account (owner-scoped)
  if (syncFinanceLedger && accountId) {
    try {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
      if (acc) {
        const newBal = toDecimal(acc.balance).minus(amount).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
      }
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: accountId,
        transaction_type: 'EXPENSE',
        category: 'Platform Commission Remittance',
        amount: amount,
        date: payDate,
        description: `Platform Remittance: ${platform.toUpperCase()} Commission (Paybill 898998) - Ksh ${amount.toLocaleString()}`,
      });
    } catch (e) {}
  }

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`Remitted Ksh ${amount.toLocaleString()} to ${platform.toUpperCase()}! Remaining balance owed: Ksh ${newTotal.toLocaleString()}.`)}#platform-remittance-card`,
    303
  );
});

riderRoutes.post('/rider/platform-remittance/update', async (c) => {
  const body = await c.req.parseBody();
  const uberOwed = Math.max(0, parseFloat(String(body['uber_owed'] || '0')) || 0);
  const boltOwed = Math.max(0, parseFloat(String(body['bolt_owed'] || '0')) || 0);
  const otherOwed = Math.max(0, parseFloat(String(body['other_owed'] || '0')) || 0);
  const lockoutThreshold = Math.max(500, parseFloat(String(body['lockout_threshold_kes'] || '6000')) || 6000);
  const notes = body['notes'] ? String(body['notes']).trim() : '';

  const totalOwed = Math.round((uberOwed + boltOwed + otherOwed) * 100) / 100;
  const curConfig = getPlatformRemittanceConfig(c);

  savePlatformRemittanceConfigCookie(c, {
    ...curConfig,
    uber_owed: uberOwed,
    bolt_owed: boltOwed,
    other_owed: otherOwed,
    total_owed: totalOwed,
    lockout_threshold_kes: lockoutThreshold,
    notes,
  });

  return c.redirect(
    `/rider?toast=${encodeURIComponent(`Platform balances updated: Total owed Ksh ${totalOwed.toLocaleString()} (Lockout threshold: Ksh ${lockoutThreshold.toLocaleString()})`)}#platform-remittance-card`,
    303
  );
});

riderRoutes.post('/bikes/activate/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  await scopeQueryByOwner(supabase.from('bikes').update({ is_active: 0 }), userId);
  const { error } = await scopeQueryByOwner(supabase.from('bikes').update({ is_active: 1 }).eq('id', id), userId);
  if (error) {
    console.error('Failed to activate bike:', error);
    return c.redirect(`/rider?toast=${encodeURIComponent('Failed to activate vehicle.')}`, 303);
  }
  return c.redirect('/rider?toast=Active+vehicle+switched', 303);
});

riderRoutes.post('/bikes/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const { error } = await scopeQueryByOwner(supabase.from('bikes').delete().eq('id', id), userId);
  if (error) {
    console.error('Failed to delete bike:', error);
    return c.redirect(`/rider?toast=${encodeURIComponent('Failed to delete vehicle.')}`, 303);
  }
  
  // If active bike was deleted, activate any remaining bike owned by this user
  const { data: remaining } = await scopeQueryByOwner(supabase.from('bikes').select('*'), userId).limit(1);
  if (remaining && remaining.length > 0) {
    await scopeQueryByOwner(supabase.from('bikes').update({ is_active: 1 }).eq('id', remaining[0].id), userId);
  }
  return c.redirect('/rider?toast=Vehicle+removed+from+fleet', 303);
});

// ------------------------------------------------------------------------------
// ODOMETER, SERVICE INTERVAL & REAL CPK SYNC
// ------------------------------------------------------------------------------
riderRoutes.post('/rider/odometer/update', async (c) => {
  const body = await c.req.parseBody();
  const rawLastService = parseFloat(String(body['last_service_odo'] ?? '0'));
  const lastServiceOdo = !isNaN(rawLastService) && rawLastService >= 0 ? rawLastService : 0;
  const intervalKm = parseFloat(String(body['service_interval_km'] || '3000')) || 3000;
  const syncMode = String(body['sync_mode'] || '');

  const rawCurrentOdo = parseFloat(String(body['current_odometer'] ?? '0'));
  let currentOdo = !isNaN(rawCurrentOdo) && rawCurrentOdo >= 0 ? rawCurrentOdo : 0;

  if (syncMode === 'FROM_SERVICE') {
    currentOdo = lastServiceOdo;
  }

  const roundedCurrentOdo = Math.round(currentOdo * 10) / 10;

  saveOdometerConfigCookie(c, {
    base_odometer: roundedCurrentOdo,
    current_odometer: roundedCurrentOdo,
    last_service_odo: lastServiceOdo,
    service_interval_km: intervalKm,
  });

  return c.redirect(`/rider?toast=${encodeURIComponent(`Odometer synced at ${roundedCurrentOdo.toLocaleString()} km (Next service at ${(lastServiceOdo + intervalKm).toLocaleString()} km)`)}#odometer-card`, 303);
});

// ------------------------------------------------------------------------------
// MAINTENANCE & COMPLIANCE
// ------------------------------------------------------------------------------
riderRoutes.post('/rider/maintenance/log', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const rawBikeId = body['bike_id'] ? String(body['bike_id']).trim() : '';
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawBikeId);
  const bikeId = isUuid ? rawBikeId : null;
  const serviceType = String(body['service_type'] || 'Oil Change & Brake Service').trim();
  const serviceDate = String(body['service_date'] || new Date().toISOString().slice(0, 10));
  const intervalWeeks = parseInt(String(body['interval_weeks'] || '3'), 10) || 3;
  const serviceOdometer = parseFloat(String(body['service_odometer'] || '0'));

  const oilCost = parseFloat(String(body['oil_cost'] || '0.0')) || 0.0;
  const brakePadCost = parseFloat(String(body['brake_pad_cost'] || '0.0')) || 0.0;
  const sparkPlugCost = parseFloat(String(body['spark_plug_cost'] || '0.0')) || 0.0;
  const laborCost = parseFloat(String(body['labor_cost'] || '0.0')) || 0.0;
  const otherCost = parseFloat(String(body['other_cost'] || '0.0')) || 0.0;
  const rawTotal = parseFloat(String(body['total_cost'] || '0.0')) || 0.0;

  const computedTotal = oilCost + brakePadCost + sparkPlugCost + laborCost + otherCost;
  const finalTotalCost = rawTotal > 0 ? rawTotal : computedTotal;

  const notes = body['notes'] ? String(body['notes']).trim() : '';
  const accountId = body['account_id'] ? String(body['account_id']).trim() : '';

  const parsedDate = new Date(serviceDate);
  const nextDueDate = new Date(parsedDate.getTime() + intervalWeeks * 7 * 86400000).toISOString().slice(0, 10);

  if (serviceOdometer > 0) {
    const existingOdo = getOdometerConfig(c, []);
    const updatedCurrentOdo = Math.round(Math.max(existingOdo.current_odometer, serviceOdometer) * 10) / 10;
    saveOdometerConfigCookie(c, {
      base_odometer: updatedCurrentOdo,
      current_odometer: updatedCurrentOdo,
      last_service_odo: serviceOdometer,
      service_interval_km: existingOdo.service_interval_km || 3000,
    });
  }

  const effectiveNotes = notes || `Service on ${serviceDate}: Oil (Ksh ${oilCost}), Pads (Ksh ${brakePadCost}), Labor (Ksh ${laborCost})` + (finalTotalCost > 0 ? ` • Total: Ksh ${finalTotalCost.toLocaleString()}` : '');

  // Insert or record in maintenance_schedules
  const insertPayload: any = {
    bike_id: bikeId,
    service_type: serviceType,
    interval_weeks: intervalWeeks,
    last_service_date: serviceDate,
    next_due_date: nextDueDate,
    last_brake_pad_date: brakePadCost > 0 ? serviceDate : null,
    brake_pad_cost_last: brakePadCost > 0 ? brakePadCost : finalTotalCost,
    notes: effectiveNotes,
  };
  if (userId) {
    insertPayload.user_id = userId;
  }

  let createdMaint: any = null;
  try {
    const { data, error } = await supabase.from('maintenance_schedules').insert(insertPayload).select().single();
    if (!error && data) {
      createdMaint = data;
    } else if (error) {
      console.error('Failed to log maintenance schedule in DB:', error);
    }
  } catch (e) {}

  const fallbackMaint = {
    id: createdMaint?.id || ('maint_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
    user_id: userId || 'demo',
    bike_id: rawBikeId || null,
    service_type: serviceType,
    interval_weeks: intervalWeeks,
    last_service_date: serviceDate,
    next_due_date: nextDueDate,
    last_brake_pad_date: brakePadCost > 0 ? serviceDate : null,
    brake_pad_cost_last: brakePadCost > 0 ? brakePadCost : finalTotalCost,
    cost_kes: finalTotalCost,
    service_odometer: serviceOdometer > 0 ? serviceOdometer : undefined,
    notes: effectiveNotes,
    created_at: new Date().toISOString(),
  };
  const savedMaintList = getSavedMaintenanceSchedules(c);
  savedMaintList.unshift(fallbackMaint);
  saveMaintenanceSchedulesCookie(c, savedMaintList);

  // Deduct from account & sync to finance ledger automatically (owner-scoped)
  if (finalTotalCost > 0) {
    if (accountId) {
      try {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
        if (acc) {
          const newBal = toDecimal(acc.balance).minus(finalTotalCost).toNumber();
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
        }
      } catch (e) {}
    }

    try {
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: accountId || null,
        transaction_type: 'EXPENSE',
        category: 'Vehicle Maintenance & Repairs',
        amount: finalTotalCost,
        date: serviceDate,
        description: `Vehicle Service: ${serviceType} (${notes || 'Oil, Brake Pads & Labor'})`,
      });
    } catch (e) {}
  }

  return c.redirect('/rider?toast=' + encodeURIComponent(`Service & repair logged (${serviceType}${finalTotalCost > 0 ? ' • Ksh ' + finalTotalCost.toLocaleString() : ''})#maint-card`), 303);
});

riderRoutes.post('/rider/maintenance/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const serviceType = String(body['service_type'] || 'Oil Change & Inspection').trim();
  const intervalWeeks = parseInt(String(body['interval_weeks'] || '3'), 10) || 3;
  const lastDate = body['last_service_date'] ? String(body['last_service_date']) : new Date().toISOString().slice(0, 10);
  const nextDate = new Date(new Date(lastDate).getTime() + intervalWeeks * 7 * 86400000).toISOString().slice(0, 10);
  const notes = body['notes'] ? String(body['notes']).trim() : null;

  let createdMaint: any = null;
  try {
    const { data, error } = await supabase.from('maintenance_schedules').insert({
      ...(userId ? { user_id: userId } : {}),
      service_type: serviceType,
      interval_weeks: intervalWeeks,
      last_service_date: lastDate,
      next_due_date: nextDate,
      notes,
    }).select().single();
    if (!error && data) createdMaint = data;
  } catch (e) {}

  const savedMaintList = getSavedMaintenanceSchedules(c);
  savedMaintList.unshift(createdMaint || {
    id: 'maint_' + Date.now(),
    user_id: userId || 'demo',
    service_type: serviceType,
    interval_weeks: intervalWeeks,
    last_service_date: lastDate,
    next_due_date: nextDate,
    notes,
  });
  saveMaintenanceSchedulesCookie(c, savedMaintList);

  return c.redirect('/rider?toast=Maintenance+schedule+added#maint-card', 303);
});

riderRoutes.post('/rider/maintenance/service/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const todayStr = new Date().toISOString().slice(0, 10);

  const savedMaintList = getSavedMaintenanceSchedules(c);
  let intervalWeeks = 3;
  const targetCookie = savedMaintList.find((m: any) => String(m.id) === String(id));
  if (targetCookie && targetCookie.interval_weeks) {
    intervalWeeks = Number(targetCookie.interval_weeks) || 3;
  } else {
    try {
      const { data: existing } = await scopeQueryByOwner(supabase.from('maintenance_schedules').select('*').eq('id', id), userId).single();
      if (existing && existing.interval_weeks) intervalWeeks = Number(existing.interval_weeks) || 3;
    } catch (e) {}
  }

  const nextDueDate = new Date(Date.now() + intervalWeeks * 7 * 86400000).toISOString().slice(0, 10);

  try {
    await scopeQueryByOwner(supabase.from('maintenance_schedules').update({
      last_service_date: todayStr,
      next_due_date: nextDueDate,
    }).eq('id', id), userId);
  } catch (e) {}

  const updatedCookieList = savedMaintList.map((m: any) =>
    String(m.id) === String(id)
      ? { ...m, last_service_date: todayStr, next_due_date: nextDueDate }
      : m
  );
  saveMaintenanceSchedulesCookie(c, updatedCookieList);

  return c.redirect('/rider?toast=Service+marked+done+today#maint-card', 303);
});

riderRoutes.post('/rider/maintenance/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  try {
    await scopeQueryByOwner(supabase.from('maintenance_schedules').delete().eq('id', id), userId);
  } catch (e) {}

  const savedMaintList = getSavedMaintenanceSchedules(c).filter((m: any) => String(m.id) !== String(id));
  saveMaintenanceSchedulesCookie(c, savedMaintList);

  return c.redirect('/rider?toast=Maintenance+schedule+removed#maint-card', 303);
});

riderRoutes.post('/rider/compliance/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const title = String(body['title'] || 'Certificate of Good Conduct (DCI)').trim();
  const expiryDate = body['expiry_date'] ? String(body['expiry_date']) : null;
  const intervalMonths = parseInt(String(body['interval_months'] || '12'), 10) || 12;
  const lastRenewed = body['last_renewed_date'] ? String(body['last_renewed_date']) : new Date().toISOString().slice(0, 10);
  const notes = body['notes'] ? String(body['notes']).trim() : null;
  const docCost = parseFloat(String(body['renewal_cost'] || '0.0')) || 0.0;
  const accountId = body['account_id'] ? String(body['account_id']).trim() : '';

  let createdDoc: any = null;
  try {
    const { data, error } = await supabase.from('compliance_deadlines').insert({
      ...(userId ? { user_id: userId } : {}),
      title,
      expiry_date: expiryDate,
      interval_months: intervalMonths,
      last_renewed_date: lastRenewed,
      notes,
    }).select().single();
    if (!error && data) {
      createdDoc = data;
    }
  } catch (e) {
    console.warn('Compliance DB insert notice:', e);
  }

  if (!createdDoc) {
    createdDoc = {
      id: `doc-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      title,
      expiry_date: expiryDate,
      interval_months: intervalMonths,
      last_renewed_date: lastRenewed,
      notes,
    };
  }

  const savedDocs = getSavedComplianceDocs(c);
  savedDocs.push(createdDoc);
  saveComplianceDocsCookie(c, savedDocs);

  if (docCost > 0) {
    try {
      if (accountId) {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
        if (acc) {
          const newBal = toDecimal(acc.balance).minus(docCost).toNumber();
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
        }
      }
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: accountId || null,
        transaction_type: 'EXPENSE',
        category: 'Utilities & Bills',
        amount: docCost,
        date: lastRenewed,
        description: `Document / Permit Fee: ${title}`,
      });
    } catch (e) {}
  }

  return c.redirect(`/rider?toast=${encodeURIComponent(`Document "${title}" added!`)}`, 303);
});

riderRoutes.post('/rider/compliance/update/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const titleInput = body['title'] ? String(body['title']).trim() : '';
  const expiryDate = body['expiry_date'] ? String(body['expiry_date']) : null;
  const lastRenewed = body['last_renewed_date'] ? String(body['last_renewed_date']) : new Date().toISOString().slice(0, 10);
  const notes = body['notes'] ? String(body['notes']).trim() : null;
  const renewalCost = parseFloat(String(body['renewal_cost'] || '0.0')) || 0.0;
  const accountId = body['account_id'] ? String(body['account_id']).trim() : '';

  let comp: any = null;
  try {
    const updatePayload: any = {
      expiry_date: expiryDate,
      last_renewed_date: lastRenewed,
      notes,
    };
    if (titleInput) updatePayload.title = titleInput;
    const { data } = await scopeQueryByOwner(supabase.from('compliance_deadlines').update(updatePayload).eq('id', id), userId).select().single();
    if (data) comp = data;
  } catch (e) {}

  const savedDocs = getSavedComplianceDocs(c);
  const updatedDocs = savedDocs.map((d: any) => {
    if (String(d.id) === String(id)) {
      const next = {
        ...d,
        ...(titleInput ? { title: titleInput } : {}),
        expiry_date: expiryDate,
        last_renewed_date: lastRenewed,
        notes,
      };
      if (!comp) comp = next;
      return next;
    }
    return d;
  });
  saveComplianceDocsCookie(c, updatedDocs);

  if (renewalCost > 0) {
    try {
      if (accountId) {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
        if (acc) {
          const newBal = toDecimal(acc.balance).minus(renewalCost).toNumber();
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
        }
      }

      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id: accountId || null,
        transaction_type: 'EXPENSE',
        category: 'Utilities & Bills',
        amount: renewalCost,
        date: lastRenewed,
        description: `Compliance Renewal: ${comp?.title || titleInput || 'Document / Permit'}`,
      });
    } catch (e) {}
  }

  return c.redirect('/rider?toast=Document+record+updated', 303);
});

riderRoutes.post('/rider/compliance/renew/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const today = new Date();
  const nextYear = new Date(today.getTime() + 365 * 86400000);
  const todayStr = today.toISOString().slice(0, 10);
  const nextYearStr = nextYear.toISOString().slice(0, 10);

  try {
    await scopeQueryByOwner(supabase.from('compliance_deadlines').update({
      last_renewed_date: todayStr,
      expiry_date: nextYearStr,
    }).eq('id', id), userId);
  } catch (e) {}

  const savedDocs = getSavedComplianceDocs(c).map((d: any) =>
    String(d.id) === String(id) ? { ...d, last_renewed_date: todayStr, expiry_date: nextYearStr } : d
  );
  saveComplianceDocsCookie(c, savedDocs);

  return c.redirect('/rider?toast=Document+renewed+for+1+year', 303);
});

riderRoutes.post('/rider/compliance/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  try {
    await scopeQueryByOwner(supabase.from('compliance_deadlines').delete().eq('id', id), userId);
  } catch (e) {}

  const savedDocs = getSavedComplianceDocs(c).filter((d: any) => String(d.id) !== String(id));
  saveComplianceDocsCookie(c, savedDocs);

  return c.redirect('/rider?toast=Document+record+deleted', 303);
});

// ------------------------------------------------------------------------------
// OWNER REMITTANCE & VEHICLE LEASE / HIRE-PURCHASE FINANCING CRUD
// ------------------------------------------------------------------------------
riderRoutes.post('/rider/financing/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const bikeId = body['bike_id'] ? String(body['bike_id']) : null;
  const provider = String(body['provider_name'] || 'Vehicle Owner / Lease Provider').trim();
  const dailyAmount = parseFloat(String(body['daily_amount'] || '500.0')) || 500.0;
  const totalCost = parseFloat(String(body['total_cost'] || '180000.0')) || 180000.0;
  const paidAmount = parseFloat(String(body['paid_amount'] || '0.0')) || 0.0;
  const frequency = String(body['frequency'] || 'DAILY').toUpperCase();
  const startDate = String(body['start_date'] || new Date().toISOString().slice(0, 10));
  const notes = body['notes'] ? String(body['notes']).trim() : null;

  const { error } = await supabase.from('bike_financings').insert({
    ...(userId ? { user_id: userId } : {}),
    bike_id: bikeId,
    provider_name: provider,
    daily_amount: dailyAmount,
    total_cost: totalCost,
    paid_amount: paidAmount,
    start_date: startDate,
    frequency: frequency,
    status: paidAmount >= totalCost && totalCost > 0 ? 'COMPLETED' : 'ACTIVE',
    notes,
  });

  if (error) {
    console.error('Failed to create financing:', error);
    return c.redirect(`/rider?toast=${encodeURIComponent('Failed to add lease/financing.')}`, 303);
  }
  return c.redirect('/rider?toast=Owner+remittance+and+lease+tracker+configured', 303);
});

riderRoutes.post('/rider/financing/pay/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const body = await c.req.parseBody();
  const payAmt = parseSafeAmount(body['amount']);
  const payDate = parseSafeDate(body['payment_date']);
  const accountId = body['account_id'] ? sanitizeText(body['account_id'], 80) : null;

  if (payAmt <= 0) {
    return c.redirect('/rider?toast=Please+enter+a+valid+payment+amount', 303);
  }

  const { data: fin } = await scopeQueryByOwner(supabase.from('bike_financings').select('*').eq('id', id), userId).single();
  if (fin) {
    const curPaid = toDecimal(fin.paid_amount || 0);
    const newPaid = curPaid.plus(payAmt).toNumber();
    const isCompleted = newPaid >= Number(fin.total_cost || 0) && Number(fin.total_cost || 0) > 0;

    await scopeQueryByOwner(supabase.from('bike_financings').update({
      paid_amount: newPaid,
      status: isCompleted ? 'COMPLETED' : 'ACTIVE',
    }).eq('id', id), userId);

    // If account linked, deduct balance
    if (accountId) {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
      if (acc) {
        const newBal = toDecimal(acc.balance).minus(payAmt).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', accountId), userId);
      }
    }

    // Insert transaction
    await supabase.from('transactions').insert({
      ...(userId ? { user_id: userId } : {}),
      account_id: accountId || null,
      transaction_type: 'EXPENSE',
      category: 'Vehicle Lease & Remittance',
      amount: payAmt,
      date: payDate,
      description: `Owner Remittance / Kodi: ${fin.provider_name} (Ksh ${payAmt})`,
    });
  }

  return c.redirect('/rider?toast=Remittance+payment+recorded+successfully!', 303);
});

riderRoutes.post('/rider/financing/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const id = c.req.param('id');
  const { error } = await scopeQueryByOwner(supabase.from('bike_financings').delete().eq('id', id), userId);
  if (error) {
    console.error('Failed to delete financing:', error);
    return c.redirect(`/rider?toast=${encodeURIComponent('Failed to delete financing record.')}`, 303);
  }
  return c.redirect('/rider?toast=Lease+record+deleted', 303);
});

// ------------------------------------------------------------------------------
// 🚨 ROADSIDE EMERGENCY, PUNCTURE & FINE LEAK LOGGER
// ------------------------------------------------------------------------------
export interface RoadsideIncidentRecord {
  id: string;
  date: string;
  incident_type: 'PUNCTURE_TIRE' | 'KANJO_POLICE_FINE' | 'BREAKDOWN_TOW' | 'EMERGENCY_RESCUE' | 'OTHER';
  title: string;
  amount: number;
  location?: string;
  bike_plate?: string;
  account_id?: string;
  notes?: string;
}

export function getRoadsideIncidents(c: any): RoadsideIncidentRecord[] {
  try {
    const raw = getCookie(c, 'finatrack_roadside_incidents') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveRoadsideIncidentsCookie(c: any, list: RoadsideIncidentRecord[]): void {
  try {
    const trimmed = (list || []).slice(0, 40);
    setCookie(c, 'finatrack_roadside_incidents', encodeURIComponent(JSON.stringify(trimmed)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

riderRoutes.post('/rider/incidents/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const incident_type = (String(body['incident_type'] || 'PUNCTURE_TIRE').toUpperCase() as RoadsideIncidentRecord['incident_type']);
  const title = sanitizeText(body['title'] || 'Roadside Incident / Repair', 120);
  const amount = parseSafeAmount(body['amount']);
  const date = parseSafeDate(body['date']);
  const location = sanitizeText(body['location'], 120);
  const bike_plate = sanitizeText(body['bike_plate'], 30);
  const account_id = sanitizeText(body['account_id'], 80);
  const notes = sanitizeText(body['notes'], 300);

  if (!title || amount <= 0) {
    return c.redirect('/rider?toast=Please+enter+incident+description+and+valid+amount#roadside-incidents-card', 303);
  }

  const newRecord: RoadsideIncidentRecord = {
    id: 'inc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
    date,
    incident_type,
    title,
    amount,
    location,
    bike_plate,
    account_id: account_id || undefined,
    notes,
  };

  const current = getRoadsideIncidents(c);
  saveRoadsideIncidentsCookie(c, [newRecord, ...current]);

  // Optional Account Deduction & Ledger Sync (owner-scoped)
  if (account_id && amount > 0) {
    try {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', account_id), userId).single();
      if (acc) {
        const newBal = toDecimal(acc.balance).minus(amount).toNumber();
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', account_id), userId);
      }
      await supabase.from('transactions').insert({
        ...(userId ? { user_id: userId } : {}),
        account_id,
        transaction_type: 'EXPENSE',
        category: incident_type === 'KANJO_POLICE_FINE' ? 'Fines & Road Compliance' : 'Bike Maintenance & Repairs',
        amount,
        date,
        description: `Roadside Leak (${incident_type.replace(/_/g, ' ')}): ${title}${location ? ` @ ${location}` : ''}`,
      });
    } catch (e) {}
  }

  return c.redirect(`/rider?toast=${encodeURIComponent(`🚨 Logged roadside leak: ${title} (Ksh ${amount.toLocaleString()})`)}#roadside-incidents-card`, 303);
});

riderRoutes.post('/rider/incidents/delete/:id', async (c) => {
  const id = c.req.param('id');
  const updated = getRoadsideIncidents(c).filter((inc) => String(inc.id) !== String(id));
  saveRoadsideIncidentsCookie(c, updated);
  return c.redirect('/rider?toast=Roadside+incident+record+removed#roadside-incidents-card', 303);
});



