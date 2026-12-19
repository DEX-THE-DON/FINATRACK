import { parseMultipleMpesaMessages } from './mpesa';
import { parseMultipleBankMessages } from './bankSms';
import { allocateWaterfallSplit, calculateBankMmfYieldBreakdown, inferKenyanInstitutionRate, isTransferTransaction } from './math';

export interface ParsedSmartEntry {
  transaction_type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
  amount: number;
  category: string;
  description: string;
  date: string;
  account_id: string | null;
  account_name: string | null;
  to_account_id?: string | null;
  to_account_name?: string | null;
  ref_code?: string | null;
  reported_balance?: number | null;
  source: 'SHORTHAND' | 'MPESA_SMS' | 'BANK_SMS';
  confidence: 'HIGH' | 'MEDIUM';
}

export interface DiscoveredRecurringBill {
  name: string;
  category: string;
  icon: string;
  avgAmount: number;
  dueDay: number;
  occurrences: number;
  monthsCount: number;
}

export interface SmartShiftDefaults {
  fuelCost: number;
  foodSpent: number;
  airtimeSpent: number;
  platform: string;
  avgKm: number;
  avgGross: number;
  startTime: string;
  endTime: string;
  sampleSize: number;
}

export interface SmartInsight {
  id: string;
  icon: string;
  title: string;
  message: string;
  badge: string;
  tone: 'emerald' | 'amber' | 'rose' | 'cyan' | 'indigo';
  actionLabel?: string;
  actionHref?: string;
}

export interface SystemIntelligenceReport {
  headline: string;
  projectedMonthEndNet: number;
  projectedMonthEndIncome: number;
  projectedMonthEndExpenses: number;
  idleCashKes: number;
  missedMonthlyInterestKes: number;
  upcoming7DayObligationsKes: number;
  insights: SmartInsight[];
  discoveredRecurringBills: DiscoveredRecurringBill[];
}

const INCOME_KEYWORDS = [
  { pattern: /\b(uber|bolt|little|glovo|boda|rider|delivery|deliveries|trip|trips|errand|errands|shift|fare|fares|gig)\b/i, category: 'Rider & Boda Deliveries' },
  { pattern: /\b(salary|payroll|wages|payday|stipend|commission|bonus|allowance)\b/i, category: 'Salary & Wages' },
  { pattern: /\b(sale|sales|sold|customer|shop|kiosk|mboga|produce|revenue|profit|stock\s*sale)\b/i, category: 'Business Sales' },
  { pattern: /\b(interest|dividend|yield|mmf\s*profit|ziidi\s*profit|britam\s*profit)\b/i, category: 'Investment & Interest' },
  { pattern: /\b(received|earned|income|paid\s*me|client|freelance|tip|tips|deposit|inflow)\b/i, category: 'General Income' },
];

const EXPENSE_KEYWORDS = [
  { pattern: /\b(ev|swap|battery|spiro|roam|ampersand|charge|charging)\b/i, category: 'EV Battery Swap & Charging' },
  { pattern: /\b(fuel|petrol|diesel|gas|rubis|total|shell|ola|kobil|oil\s*libya|stabex)\b/i, category: 'Fuel & Petrol' },
  { pattern: /\b(service|oil|tyre|tire|puncture|brake|chain|sprocket|mechanic|spare|spares|repair|wash|bike\s*wash)\b/i, category: 'Bike Maintenance' },
  { pattern: /\b(lunch|dinner|breakfast|food|chapati|mandazi|chai|tea|coffee|supper|grocer|groceries|naivas|quickmart|carrefour|supermarket|water|milk|bread|nyama|mboga|mama\s*mboga|snack|snacks|soda)\b/i, category: 'Food & Groceries' },
  { pattern: /\b(kplc|token|tokens|electric|electricity|power|wifi|internet|zuku|safaricom\s*home|airtime|bundles|data|credo|bill|bills|water\s*bill|garbage)\b/i, category: 'Utilities & Bills' },
  { pattern: /\b(stock|restock|wholesale|inventory|supplier|supplies|marikiti|wakulima)\b/i, category: 'Business Stock & Supplies' },
  { pattern: /\b(loan|debt|fuliza|mshwari|kcb\s*mpesa|tala|branch|hustler|repay|repayment|kodi|installment)\b/i, category: 'Debt Repayment' },
  { pattern: /\b(rent|house|home|barber|salon|clothes|shoes|shoe|transport|matatu|fare|hospital|chemist|medicine|clinic|school|fees|family|mum|dad|wife|kids|living)\b/i, category: 'Living Expenses' },
];

/**
 * Matches a hint word in user input against the user's real accounts.
 */
function matchAccountFromText(
  text: string,
  accounts: any[],
  opts?: { excludeId?: string | null; preferType?: 'LIQUID' | 'SAVINGS_MMF' }
): { id: string | null; name: string | null } {
  const rawList = Array.isArray(accounts) ? accounts : [];
  const list = opts?.excludeId
    ? rawList.filter(a => String(a.id) !== String(opts.excludeId))
    : rawList;
  if (list.length === 0) return { id: null, name: null };

  const lower = text.toLowerCase();
  // 1. Direct account name match or token match
  for (const acc of list) {
    const accName = String(acc.name || '').toLowerCase();
    if (!accName) continue;
    if (lower.includes(accName)) {
      return { id: String(acc.id), name: String(acc.name) };
    }
    const tokens = accName.split(/[\s\-_/]+/).filter(t => t.length >= 3);
    for (const tok of tokens) {
      const re = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(lower)) {
        return { id: String(acc.id), name: String(acc.name) };
      }
    }
  }

  // 2. Common Kenyan wallet & savings/MMF aliases
  if (/\bm-?pesa\b/i.test(lower)) {
    const mpesa = list.find(a =>
      (/m-?pesa/i.test(String(a.name || '')) && !/lock|save|mmf/i.test(String(a.name || ''))) ||
      ['MOBILE', 'MOBILE_MONEY'].includes(String(a.account_type || '').toUpperCase())
    );
    if (mpesa) return { id: String(mpesa.id), name: String(mpesa.name) };
  }
  if (/\bcash\b/i.test(lower)) {
    const cash = list.find(a => /cash|wallet|pocket/i.test(String(a.name || '')) || String(a.account_type || '').toUpperCase() === 'CASH');
    if (cash) return { id: String(cash.id), name: String(cash.name) };
  }
  if (/\b(ziidi|britam|mmf|sanlam|cic|etica|cytonn)\b/i.test(lower)) {
    const mmf = list.find(a => /ziidi|britam|mmf|sanlam|cic|etica|cytonn/i.test(String(a.name || '')) || String(a.account_type || '').toUpperCase() === 'MMF');
    if (mmf) return { id: String(mmf.id), name: String(mmf.name) };
  }
  if (/\b(lock|save|saving|savings|sacco|m-?shwari)\b/i.test(lower)) {
    const sav = list.find(a =>
      /lock|save|sacco|m-?shwari/i.test(String(a.name || '')) ||
      ['SAVINGS', 'MMF', 'INVESTMENT'].includes(String(a.account_type || '').toUpperCase())
    );
    if (sav) return { id: String(sav.id), name: String(sav.name) };
  }

  if (opts?.preferType === 'SAVINGS_MMF') {
    const savPref =
      list.find(a => ['MMF', 'SAVINGS', 'INVESTMENT'].includes(String(a.account_type || '').toUpperCase())) ||
      list.find(a => /ziidi|britam|mmf|lock|sacco|save/i.test(String(a.name || ''))) ||
      list[0];
    return savPref ? { id: String(savPref.id), name: String(savPref.name) } : { id: null, name: null };
  }

  // 3. Default to primary liquid account (M-Pesa -> Cash -> Bank -> first account)
  const preferred =
    list.find(a => /m-?pesa/i.test(String(a.name || '')) && !/lock|save|mmf/i.test(String(a.name || ''))) ||
    list.find(a => ['MOBILE', 'MOBILE_MONEY', 'CASH'].includes(String(a.account_type || '').toUpperCase())) ||
    list.find(a => String(a.account_type || '').toUpperCase() === 'BANK') ||
    list[0];

  return preferred ? { id: String(preferred.id), name: String(preferred.name) } : { id: null, name: null };
}

/**
 * Extracts an M-Pesa / Kenyan Bank alphanumeric transaction reference code (e.g. QA12345678).
 */
export function extractRefCodeFromText(text?: string | null): string | null {
  const s = String(text || '').trim();
  if (!s) return null;
  // Matches "(QA12345678)", "#QA12345678", or leading/standalone 8-12 char ref codes containing letters+digits
  const parenOrHash = s.match(/(?:\(|#)([A-Z0-9]{7,14})(?:\)|\b)/i);
  if (parenOrHash && /\d/.test(parenOrHash[1]) && /[A-Z]/i.test(parenOrHash[1])) {
    return parenOrHash[1].toUpperCase();
  }
  const standalone = s.match(/\b([A-Z]{2,4}[A-Z0-9]{5,10})\b/);
  if (standalone && /\d/.test(standalone[1])) {
    return standalone[1].toUpperCase();
  }
  return null;
}

/**
 * Filters out SMS transactions whose reference code already exists in the user's ledger
 * or appears twice in the same pasted batch.
 */
export function filterDuplicateSmsEntries<T extends { ref_code?: string | null; code?: string | null }>(
  entries: T[],
  existingTransactions: Array<{ description?: string | null }> = []
): { unique: T[]; skippedCount: number; skippedCodes: string[] } {
  const existingCodes = new Set<string>();
  for (const t of existingTransactions) {
    const code = extractRefCodeFromText(t?.description);
    if (code) existingCodes.add(code);
  }

  const seenInBatch = new Set<string>();
  const unique: T[] = [];
  const skippedCodes: string[] = [];

  for (const entry of entries) {
    const rawCode = entry?.ref_code || entry?.code || '';
    const normCode = rawCode ? String(rawCode).trim().toUpperCase() : '';
    if (normCode) {
      if (existingCodes.has(normCode) || seenInBatch.has(normCode)) {
        skippedCodes.push(normCode);
        continue;
      }
      seenInBatch.add(normCode);
    }
    unique.push(entry);
  }

  return {
    unique,
    skippedCount: skippedCodes.length,
    skippedCodes,
  };
}

/**
 * Parses a natural-language shorthand command OR raw M-Pesa / Bank SMS into structured entries.
 * Examples:
 *  - "fuel 500"
 *  - "uber 2.5k, lunch 150, airtime 50"
 *  - "+3200 bolt mpesa"
 *  - "QA12345678 Confirmed. You have received Ksh1,500.00 from..."
 */
export function parseSmartCommand(
  rawInput: string,
  accounts: any[] = [],
  defaultDate?: string
): ParsedSmartEntry[] {
  const input = String(rawInput || '').trim();
  if (!input) return [];

  const todayIso = defaultDate || new Date().toISOString().slice(0, 10);

  // 1. Auto-detect M-Pesa SMS
  if (/\bConfirmed\b/i.test(input) && /\b(Ksh|KES)\s*[\d,]+/i.test(input)) {
    const mpesaParsed = parseMultipleMpesaMessages(input);
    if (mpesaParsed.length > 0) {
      const mpesaAcc = matchAccountFromText('mpesa', accounts);
      return mpesaParsed.map(m => ({
        transaction_type: m.type,
        amount: m.amount_kes,
        category: m.suggested_category,
        description: `${m.party}${m.code ? ` (${m.code})` : ''}`,
        date: m.date || todayIso,
        account_id: mpesaAcc.id,
        account_name: mpesaAcc.name,
        ref_code: m.code || null,
        reported_balance: typeof m.balance_kes === 'number' ? m.balance_kes : null,
        source: 'MPESA_SMS',
        confidence: 'HIGH',
      }));
    }
  }

  // 2. Auto-detect Kenyan Bank SMS
  if (/\b(credited|debited|A\/C|account|Equity|KCB|Co-op|NCBA|ABSA|Stanbic)\b/i.test(input) && /\b(Ksh|KES)\s*[\d,]+/i.test(input)) {
    const bankParsed = parseMultipleBankMessages(input);
    if (bankParsed.length > 0) {
      return bankParsed.map(b => {
        const bankAcc = matchAccountFromText(b.bank_name || input, accounts);
        return {
          transaction_type: b.type,
          amount: b.amount_kes,
          category: b.suggested_category,
          description: `${b.bank_name}: ${b.party}${b.code ? ` (${b.code})` : ''}`,
          date: b.date || todayIso,
          account_id: bankAcc.id,
          account_name: bankAcc.name,
          ref_code: b.code || null,
          reported_balance: typeof b.balance_kes === 'number' ? b.balance_kes : null,
          source: 'BANK_SMS',
          confidence: 'HIGH',
        };
      });
    }
  }

  // 3. Natural-language / shorthand multi-entry parser (split by newline, semicolon, or comma between entries)
  const segments = input
    .split(/[\n;]+|,(?=\s*[+\-a-zA-Z])/)
    .map(s => s.trim())
    .filter(Boolean);

  const results: ParsedSmartEntry[] = [];

  for (const seg of segments) {
    // Support "yesterday" relative date
    let entryDate = todayIso;
    let working = seg;
    if (/\byesterday\b/i.test(working)) {
      const dt = new Date(`${todayIso}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() - 1);
      entryDate = dt.toISOString().slice(0, 10);
      working = working.replace(/\byesterday\b/gi, '').trim();
    }

    // Extract amount (supports 2.5k, 1,500, Ksh 500, +2400, -150)
    const amtMatch = working.match(/(?:^|[\s(])([+\-])?\s*(?:ksh\.?|kes\.?)?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k)?\b/i);
    if (!amtMatch) continue;

    const explicitSign = amtMatch[1] || '';
    const rawNum = parseFloat(amtMatch[2].replace(/,/g, ''));
    const multiplier = amtMatch[3] ? 1000 : 1;
    const amount = Math.round(rawNum * multiplier * 100) / 100;
    if (!isFinite(amount) || amount <= 0) continue;

    // 3a. Smart 1-Line Transfers & Savings Commands
    const isExplicitTransfer = /\b(transfer|move|send)\b.*\bto\b/i.test(working);
    const isWithdrawSavings = /\b(withdraw|pull)\b/i.test(working) && (/\bfrom\b/i.test(working) || /\b(ziidi|britam|mmf|lock|sacco|saving|savings|m-?shwari)\b/i.test(working));
    const isSavePark = !isExplicitTransfer && !isWithdrawSavings && /\b(save|park|deposit|top\s*up)\b/i.test(working) && (/\bto\b/i.test(working) || /\b(ziidi|britam|mmf|lock|sacco|saving|savings|m-?shwari)\b/i.test(working));

    if (isExplicitTransfer || isSavePark || isWithdrawSavings) {
      let srcAcc = { id: null as string | null, name: null as string | null };
      let dstAcc = { id: null as string | null, name: null as string | null };

      if (isWithdrawSavings) {
        const fromToParts = working.split(/\bto\b/i);
        srcAcc = matchAccountFromText(fromToParts[0] || working, accounts, { preferType: 'SAVINGS_MMF' });
        dstAcc = matchAccountFromText(fromToParts[1] || 'mpesa', accounts, { excludeId: srcAcc.id, preferType: 'LIQUID' });
      } else if (/\bto\b/i.test(working)) {
        const toParts = working.split(/\bto\b/i);
        const leftText = (toParts[0] || '').replace(amtMatch[0], ' ');
        const rightText = toParts.slice(1).join(' ');
        const fromMatch = leftText.match(/\bfrom\b\s+(.+)$/i);
        const rawSrcHint = fromMatch ? fromMatch[1] : leftText;
        const srcHint = rawSrcHint.replace(/\b(transfer|move|send|save|park|deposit|top\s*up|from|ksh|kes)\b/gi, ' ').trim();
        dstAcc = matchAccountFromText(rightText, accounts, { preferType: isSavePark ? 'SAVINGS_MMF' : undefined });
        srcAcc = matchAccountFromText(srcHint || 'mpesa', accounts, { excludeId: dstAcc.id, preferType: 'LIQUID' });
      } else {
        dstAcc = matchAccountFromText(working, accounts, { preferType: 'SAVINGS_MMF' });
        srcAcc = matchAccountFromText('mpesa', accounts, { excludeId: dstAcc.id, preferType: 'LIQUID' });
      }

      const destLabel = dstAcc.name || 'Savings';
      const srcLabel = srcAcc.name || 'Wallet';
      results.push({
        transaction_type: 'TRANSFER',
        amount,
        category: 'Internal Transfer',
        description: `Transfer to ${destLabel} (from ${srcLabel})`,
        date: entryDate,
        account_id: srcAcc.id,
        account_name: srcAcc.name,
        to_account_id: dstAcc.id,
        to_account_name: dstAcc.name,
        source: 'SHORTHAND',
        confidence: 'HIGH',
      });
      continue;
    }

    // 3b. Regular Income / Expense classification
    let txType: 'INCOME' | 'EXPENSE' = 'EXPENSE';
    let category = 'Living Expenses';
    let confidence: 'HIGH' | 'MEDIUM' = 'MEDIUM';

    let matched = false;
    for (const rule of EXPENSE_KEYWORDS) {
      if (rule.pattern.test(working)) {
        txType = 'EXPENSE';
        category = rule.category;
        confidence = 'HIGH';
        matched = true;
        break;
      }
    }

    if (!matched || explicitSign === '+') {
      for (const rule of INCOME_KEYWORDS) {
        if (rule.pattern.test(working)) {
          txType = 'INCOME';
          category = rule.category;
          confidence = 'HIGH';
          matched = true;
          break;
        }
      }
    }

    if (explicitSign === '+') {
      txType = 'INCOME';
      if (!matched) category = 'General Income';
      confidence = 'HIGH';
    } else if (explicitSign === '-') {
      txType = 'EXPENSE';
      confidence = 'HIGH';
    }

    // Build clean human-readable description
    const cleanedDesc = working
      .replace(amtMatch[0], ' ')
      .replace(/\b(ksh|kes|mpesa|m-pesa|cash|kcb|equity|today)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const description = cleanedDesc
      ? cleanedDesc.charAt(0).toUpperCase() + cleanedDesc.slice(1)
      : category;

    const matchedAcc = matchAccountFromText(working, accounts);

    results.push({
      transaction_type: txType,
      amount,
      category,
      description,
      date: entryDate,
      account_id: matchedAcc.id,
      account_name: matchedAcc.name,
      source: 'SHORTHAND',
      confidence,
    });
  }

  return results;
}

/**
 * Learns typical daily rider shift values from recent logs + strict saver config
 * so the rider can close a shift with just 1 number (Gross Earned).
 */
export function inferSmartShiftDefaults(
  riderLogs: any[] = [],
  strictSaverConfig: any = null,
  activeBike: any = null,
  todayGrossTargetKes?: number
): SmartShiftDefaults {
  const isEv = String(activeBike?.power_type || '').toUpperCase() === 'ELECTRIC';
  const fallbackFuel = Number(strictSaverConfig?.fuel_allowance_kes ?? (isEv ? 300 : 500));
  const fallbackFood = Number(strictSaverConfig?.lunch_allowance_kes ?? 150);
  const fallbackAirtime = Number(strictSaverConfig?.airtime_allowance_kes ?? 50);
  const fallbackGross = Number(todayGrossTargetKes || strictSaverConfig?.today_gross_target_kes || strictSaverConfig?.required_gross_kes || 1700);

  const recent = (Array.isArray(riderLogs) ? riderLogs : []).slice(0, 7);
  if (recent.length === 0) {
    return {
      fuelCost: fallbackFuel,
      foodSpent: fallbackFood,
      airtimeSpent: fallbackAirtime,
      platform: 'Uber',
      avgKm: 110,
      avgGross: fallbackGross,
      startTime: '08:00',
      endTime: '19:00',
      sampleSize: 0,
    };
  }

  const avg = (vals: number[], fallback: number) => {
    const valid = vals.filter(v => isFinite(v) && v >= 0);
    if (valid.length === 0) return fallback;
    return Math.round(valid.reduce((s, v) => s + v, 0) / valid.length);
  };

  const fuelCost = avg(recent.map(r => Number(r.fuel_cost || 0)), fallbackFuel);
  const foodSpent = avg(recent.map(r => Number(r.food_spent || 0)), fallbackFood);
  const airtimeSpent = avg(recent.map(r => Number(r.airtime_spent || 0)), fallbackAirtime);
  const avgKm = avg(recent.map(r => Number(r.km_driven || 0)).filter(k => k > 0), 110);
  const avgGross = avg(recent.map(r => Number(r.total_earned || 0)).filter(g => g > 0), fallbackGross);

  // Most common platform
  const platCounts: Record<string, number> = {};
  for (const r of recent) {
    const p = String(r.platform || '').trim();
    if (p) platCounts[p] = (platCounts[p] || 0) + 1;
  }
  const topPlatform = Object.entries(platCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Uber';

  const latestStart = recent.find(r => r.start_time)?.start_time || '08:00';
  const latestEnd = recent.find(r => r.end_time)?.end_time || '19:00';

  return {
    fuelCost,
    foodSpent,
    airtimeSpent,
    platform: topPlatform,
    avgKm,
    avgGross,
    startTime: String(latestStart),
    endTime: String(latestEnd),
    sampleSize: recent.length,
  };
}

/**
 * Cross-Hub Autopilot Intelligence Engine:
 * Forecasts month-end net cashflow, detects idle 0%-yield cash, spots 7-day bill/debt collisions,
 * flags category spending spikes, and highlights fastest goal acceleration.
 */
export function computeSystemIntelligence(params: {
  accounts: any[];
  transactions: any[];
  recurringBills?: any[];
  debts?: any[];
  goals?: any[];
  monthlyIncome: number;
  monthlyExpenses: number;
  currentDay: number;
  daysInMonth: number;
  todayIso: string;
}): SystemIntelligenceReport {
  const {
    accounts = [],
    transactions = [],
    recurringBills = [],
    debts = [],
    goals = [],
    monthlyIncome = 0,
    monthlyExpenses = 0,
    currentDay = 1,
    daysInMonth = 30,
    todayIso,
  } = params;

  const elapsed = Math.max(1, currentDay);
  const projectedMonthEndIncome = Math.round((monthlyIncome / elapsed) * daysInMonth);
  const projectedMonthEndExpenses = Math.round((monthlyExpenses / elapsed) * daysInMonth);
  const projectedMonthEndNet = projectedMonthEndIncome - projectedMonthEndExpenses;

  const insights: SmartInsight[] = [];

  // 1. 7-Day Bill & Debt Collision Radar
  const currentMonth = todayIso.slice(0, 7);
  const todayMs = new Date(`${todayIso}T00:00:00Z`).getTime();
  let upcoming7DayObligationsKes = 0;
  let upcomingCount = 0;

  for (const b of recurringBills) {
    if (b.is_paid_this_month || b.last_paid_month === currentMonth) continue;
    const dueDay = Number(b.due_day || 1);
    const diff = dueDay - currentDay;
    if (diff >= -2 && diff <= 7) {
      upcoming7DayObligationsKes += Number(b.amount || 0);
      upcomingCount++;
    }
  }
  for (const d of debts) {
    const rem = Math.max(0, Number(d.total_amount || 0) - Number(d.paid_amount || 0));
    if (rem <= 0 || String(d.status || '').toUpperCase() === 'PAID') continue;
    if (d.due_at) {
      const dueMs = new Date(String(d.due_at).slice(0, 10) + 'T00:00:00Z').getTime();
      const diffDays = Math.ceil((dueMs - todayMs) / 86400000);
      if (diffDays <= 7) {
        upcoming7DayObligationsKes += rem;
        upcomingCount++;
      }
    }
  }

  const liquidZeroYieldCash = accounts
    .filter(a => {
      const rate = Number(a.interest_rate_p_a || 0);
      const t = String(a.account_type || '').toUpperCase();
      return rate <= 0 && ['MOBILE_MONEY', 'CASH'].includes(t) && !/mmf|ziidi|britam|sacco|lock/i.test(String(a.name || ''));
    })
    .reduce((s, a) => s + Math.max(0, Number(a.balance || 0)), 0);

  const totalLiquidBalance = accounts
    .filter(a => ['MOBILE_MONEY', 'CASH', 'BANK'].includes(String(a.account_type || '').toUpperCase()))
    .reduce((s, a) => s + Math.max(0, Number(a.balance || 0)), 0);

  if (upcoming7DayObligationsKes > 0) {
    const shortfall = Math.max(0, upcoming7DayObligationsKes - totalLiquidBalance);
    if (shortfall > 0) {
      insights.push({
        id: 'bill-collision',
        icon: '🚨',
        title: `7-Day Obligation Alert (${upcomingCount} due)`,
        message: `Ksh ${upcoming7DayObligationsKes.toLocaleString()} is due within 7 days. Set aside Ksh ${Math.ceil(shortfall / 7).toLocaleString()}/day to cover the Ksh ${shortfall.toLocaleString()} gap cleanly.`,
        badge: 'Action Needed',
        tone: 'rose',
        actionLabel: 'View Bills',
        actionHref: '#recurring-bills-card',
      });
    } else {
      insights.push({
        id: 'bill-covered',
        icon: '🛡️',
        title: `Next 7 Days Covered (${upcomingCount} due)`,
        message: `Ksh ${upcoming7DayObligationsKes.toLocaleString()} in upcoming bills/debts is 100% covered by your Ksh ${totalLiquidBalance.toLocaleString()} liquid cash.`,
        badge: 'Safe',
        tone: 'emerald',
        actionLabel: 'Review Bills',
        actionHref: '#recurring-bills-card',
      });
    }
  }

  // 2. Idle Cash -> MMF Yield Optimizer
  const safeBuffer = Math.max(5000, upcoming7DayObligationsKes * 1.5);
  const idleCashKes = Math.max(0, Math.round(liquidZeroYieldCash - safeBuffer));
  let missedMonthlyInterestKes = 0;

  if (idleCashKes >= 2000) {
    const bestYieldAcc = accounts
      .map(a => ({ acc: a, info: inferKenyanInstitutionRate(a.name, a.account_type, a.interest_rate_p_a) }))
      .filter(x => x.info.isMmfOrYieldAccount && x.info.ratePa > 0)
      .sort((a, b) => b.info.ratePa - a.info.ratePa)[0];

    const targetRate = bestYieldAcc ? bestYieldAcc.info.ratePa : 13.5;
    const targetName = bestYieldAcc ? String(bestYieldAcc.acc.name) : 'Ziidi / Britam MMF';
    const yieldCalc = calculateBankMmfYieldBreakdown(idleCashKes, targetRate, true, 30);
    missedMonthlyInterestKes = Math.round(yieldCalc.monthlyNetCompounded);

    if (missedMonthlyInterestKes >= 20) {
      insights.push({
        id: 'idle-cash-yield',
        icon: '📈',
        title: `Ksh ${idleCashKes.toLocaleString()} Idle Cash Detected`,
        message: `Moving excess wallet cash above your buffer into ${targetName} (${targetRate}% p.a.) earns ~Ksh ${missedMonthlyInterestKes.toLocaleString()}/month net passive income automatically.`,
        badge: `+Ksh ${missedMonthlyInterestKes}/mo`,
        tone: 'cyan',
        actionLabel: 'Auto-Split Now',
        actionHref: '#pay-yourself-card',
      });
    }
  }

  // 3. Spending Spike / Leak Detector (last 7 days vs previous 28 days weekly avg)
  const sevenDaysMs = 7 * 86400000;
  const thirtyFiveDaysMs = 35 * 86400000;
  const recent7ByCat: Record<string, number> = {};
  const prior28ByCat: Record<string, number> = {};

  for (const t of transactions) {
    if (isTransferTransaction(t) || t.transaction_type !== 'EXPENSE') continue;
    const dStr = String(t.date || '').slice(0, 10);
    if (!dStr) continue;
    const tMs = new Date(`${dStr}T00:00:00Z`).getTime();
    if (isNaN(tMs)) continue;
    const age = todayMs - tMs;
    const cat = String(t.category || 'Living Expenses');
    const amt = Number(t.amount || 0);
    if (age >= 0 && age <= sevenDaysMs) {
      recent7ByCat[cat] = (recent7ByCat[cat] || 0) + amt;
    } else if (age > sevenDaysMs && age <= thirtyFiveDaysMs) {
      prior28ByCat[cat] = (prior28ByCat[cat] || 0) + amt;
    }
  }

  let topSpike: { cat: string; recent: number; avg: number; pct: number } | null = null;
  for (const [cat, recentAmt] of Object.entries(recent7ByCat)) {
    const priorAvgWeekly = (prior28ByCat[cat] || 0) / 4;
    if (priorAvgWeekly >= 500 && recentAmt > priorAvgWeekly * 1.25) {
      const pct = Math.round(((recentAmt - priorAvgWeekly) / priorAvgWeekly) * 100);
      if (!topSpike || pct > topSpike.pct) {
        topSpike = { cat, recent: Math.round(recentAmt), avg: Math.round(priorAvgWeekly), pct };
      }
    }
  }
  if (topSpike) {
    insights.push({
      id: 'spend-spike',
      icon: '🔍',
      title: `${topSpike.cat} Up +${topSpike.pct}% This Week`,
      message: `You spent Ksh ${topSpike.recent.toLocaleString()} vs your Ksh ${topSpike.avg.toLocaleString()}/wk average. Trimming this leak saves ~Ksh ${((topSpike.recent - topSpike.avg) * 4).toLocaleString()}/month.`,
      badge: `+${topSpike.pct}% Spike`,
      tone: 'amber',
      actionLabel: 'Inspect Ledger',
      actionHref: '#transactions-card',
    });
  }

  // 4. Month-End Net Cashflow Forecast
  if (monthlyIncome > 0 || monthlyExpenses > 0) {
    if (projectedMonthEndNet >= 0) {
      insights.push({
        id: 'month-forecast',
        icon: '🔮',
        title: `Month-End Forecast: +Ksh ${projectedMonthEndNet.toLocaleString()} Net`,
        message: `At your current daily pace, you are projected to earn Ksh ${projectedMonthEndIncome.toLocaleString()} and retain Ksh ${projectedMonthEndNet.toLocaleString()} by month-end.`,
        badge: 'Projected Surplus',
        tone: 'emerald',
      });
    } else {
      insights.push({
        id: 'month-forecast-warn',
        icon: '⚠️',
        title: `Projected Deficit: Ksh ${Math.abs(projectedMonthEndNet).toLocaleString()}`,
        message: `Expenses are pacing ahead of income. Adding Ksh ${Math.ceil(Math.abs(projectedMonthEndNet) / Math.max(1, daysInMonth - currentDay + 1)).toLocaleString()}/day or trimming spend flips you back to surplus.`,
        badge: 'Pace Warning',
        tone: 'amber',
      });
    }
  }

  // 5. Closest Savings Goal Accelerator
  const activeGoals = goals
    .map(g => {
      const tgt = Number(g.target_amount || 0);
      const cur = Number(g.current_amount || 0);
      const rem = Math.max(0, tgt - cur);
      const pct = tgt > 0 ? Math.round((cur / tgt) * 100) : 0;
      return { title: String(g.title || 'Goal'), rem, pct, tgt };
    })
    .filter(g => g.tgt > 0 && g.rem > 0)
    .sort((a, b) => b.pct - a.pct);

  if (activeGoals.length > 0 && insights.length < 4) {
    const top = activeGoals[0];
    const dailySurplus = Math.max(200, Math.round(Math.max(0, projectedMonthEndNet) / daysInMonth));
    const estDays = Math.ceil(top.rem / dailySurplus);
    insights.push({
      id: 'goal-accel',
      icon: '🎯',
      title: `Closest Goal: ${top.title} (${top.pct}%)`,
      message: `Only Ksh ${top.rem.toLocaleString()} left! At Ksh ${dailySurplus.toLocaleString()}/day surplus, you will unlock this goal in ~${estDays} days.`,
      badge: `${top.pct}% Done`,
      tone: 'indigo',
      actionLabel: 'Top Up Goal',
      actionHref: '#goals-card',
    });
  }

  const discoveredRecurringBills = discoverUnlistedRecurringBills(transactions, recurringBills);

  const headline =
    insights.length > 0
      ? insights[0].title
      : '✨ Clean Slate Ready — Type any 1-line command like "uber 2500" or "fuel 500" above!';

  return {
    headline,
    projectedMonthEndNet,
    projectedMonthEndIncome,
    projectedMonthEndExpenses,
    idleCashKes,
    missedMonthlyInterestKes,
    upcoming7DayObligationsKes,
    insights: insights.slice(0, 4),
    discoveredRecurringBills,
  };
}

const GENERIC_EXPENSE_KEYS = new Set([
  'living expenses',
  'food & groceries',
  'fuel & petrol',
  'utilities & bills',
  'expense',
  'expenses',
  'transfer',
  'general',
  'other',
  'daily upkeep',
  'daily upkeep & misc',
  'rider shift',
]);

/**
 * Scans transaction history for expense merchants/labels that repeat across 2+ calendar months
 * with consistent amounts and are not yet tracked in Monthly Recurring Bills.
 */
export function discoverUnlistedRecurringBills(
  transactions: any[],
  existingRecurringBills: Array<{ name?: string; id?: string }> = []
): DiscoveredRecurringBill[] {
  if (!Array.isArray(transactions) || transactions.length === 0) return [];

  const existingNames = existingRecurringBills
    .map(b => String(b.name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(n => n.length >= 3);

  const groups = new Map<string, {
    displayName: string;
    months: Set<string>;
    amounts: number[];
    days: number[];
  }>();

  for (const t of transactions) {
    if (!t || isTransferTransaction(t) || t.transaction_type !== 'EXPENSE') continue;
    const amt = Number(t.amount || 0);
    const dStr = String(t.date || '').slice(0, 10);
    if (amt < 200 || !/^\d{4}-\d{2}-\d{2}$/.test(dStr)) continue;

    let rawDesc = String(t.description || '').trim();
    if (!rawDesc) continue;
    // Strip bill tags, ref codes like (QA12345678), Bank prefixes, leading emojis/symbols
    rawDesc = rawDesc
      .replace(/\(Monthly Bill[^)]*\)/gi, '')
      .replace(/\([A-Z0-9]{6,14}\)/gi, '')
      .replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF\s•\-:]+/gu, '')
      .replace(/\s+/g, ' ')
      .trim();

    const normKey = rawDesc.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!normKey || normKey.length < 3 || GENERIC_EXPENSE_KEYS.has(normKey)) continue;
    // Skip rider shift auto-entries
    if (normKey.startsWith('rider shift') || normKey.startsWith('m-pesa / bank transaction fees')) continue;

    // Exclude already-tracked recurring bills
    const alreadyTracked = existingNames.some(ex =>
      ex === normKey || ex.includes(normKey) || normKey.includes(ex)
    );
    if (alreadyTracked) continue;

    const month = dStr.slice(0, 7);
    const day = Math.min(31, Math.max(1, parseInt(dStr.slice(8, 10), 10) || 1));

    const prev = groups.get(normKey);
    if (prev) {
      prev.months.add(month);
      prev.amounts.push(amt);
      prev.days.push(day);
    } else {
      groups.set(normKey, {
        displayName: rawDesc.slice(0, 45),
        months: new Set([month]),
        amounts: [amt],
        days: [day],
      });
    }
  }

  const candidates: DiscoveredRecurringBill[] = [];
  for (const g of groups.values()) {
    if (g.months.size < 2) continue;
    const minAmt = Math.min(...g.amounts);
    const maxAmt = Math.max(...g.amounts);
    if (minAmt <= 0) continue;
    // Consistent recurring cadence (<= 1.5x variance or 3+ months)
    if (maxAmt > minAmt * 1.5 && g.months.size < 3) continue;

    const avgAmount = Math.round(g.amounts.reduce((s, v) => s + v, 0) / g.amounts.length);
    const sortedDays = [...g.days].sort((a, b) => a - b);
    const dueDay = sortedDays[Math.floor(sortedDays.length / 2)] || 5;
    const resolved = inferSmartBillCategory(g.displayName, 'AUTO');

    candidates.push({
      name: g.displayName,
      category: resolved.category,
      icon: resolved.icon,
      avgAmount,
      dueDay,
      occurrences: g.amounts.length,
      monthsCount: g.months.size,
    });
  }

  return candidates
    .sort((a, b) => (b.monthsCount - a.monthsCount) || (b.avgAmount - a.avgAmount))
    .slice(0, 3);
}

// ------------------------------------------------------------------------------
// 📦 SMART HOLDING POT ENGINE (7-POINT KENYAN WATERFALL & RING-FENCE UPGRADE)
// ------------------------------------------------------------------------------
export interface HoldingPotConfig {
  source_account_id: string;
  parking_strategy: 'ZIIDI_MMF' | 'MSHWARI' | 'MPESA_WALLET';
  parking_apy_pct: number;
  closeout_day: string; // 'SUNDAY' | 'TUESDAY' | etc.
  threshold_kes: number; // default 5000
  auto_skim_commission: boolean;
  auto_skim_service: boolean;
  service_rate_per_km: number; // default 2.5 KES/km
  auto_skim_bills: boolean;
  settled_bucket_keys: string[];
}

export interface CloseoutChecklistItem {
  key: string;
  stepNumber: 1 | 2 | 3 | 4;
  stepBadge: string;
  title: string;
  subtitle: string;
  destinationLabel: string;
  targetType: 'COMMISSION' | 'SERVICE_RESERVE' | 'BILLS_RESERVE' | 'ACCOUNT' | 'GOAL' | 'MMF' | 'SAVINGS' | 'WALLET';
  targetId: string | null;
  percentage?: number;
  amount: number;
  isSettled: boolean;
  stayParkedInMmf: boolean;
}

export interface SmartHoldingPotReport {
  config: HoldingPotConfig;
  // 1. Ring-Fenced Cash
  sourceAccountId: string | null;
  sourceAccountName: string;
  walletTotalBalanceKes: number;
  grossPotTotalKes: number;
  settledPotKes: number;
  ringFencedPotKes: number; // Active unsettled holding pot locked in wallet
  trueFreeSpendableKes: number;
  isRingFenceBreached: boolean;
  ringFenceShortfallKes: number;
  // 2. Zero-Fee Interest Parking (Ziidi / M-Shwari Hack)
  parkingLabel: string;
  parkingApyPct: number;
  dailyParkedInterestNetKes: number;
  weeklyParkedInterestNetKes: number;
  annualParkedInterestNetKes: number;
  stayParkedInMmfKes: number;
  withdrawOnCloseoutKes: number;
  // 3. Priority-First Auto-Skims Before % Splits
  weeklyKmDriven: number;
  skimCommissionKes: number;
  skimServiceReserveKes: number;
  skimBillsReserveKes: number;
  totalPrioritySkimsKes: number;
  cleanProfitForSplitsKes: number;
  // 4. Interactive Closeout Checklist
  checklistItems: CloseoutChecklistItem[];
  pendingItemsCount: number;
  settledItemsCount: number;
  // 5. Flexible Trigger (Closeout Day OR Threshold Trigger)
  isCloseoutDayToday: boolean;
  isThresholdReached: boolean;
  shouldPromptCloseout: boolean;
  triggerHeadline: string;
  triggerReason: 'THRESHOLD_AND_DAY' | 'THRESHOLD' | 'CLOSEOUT_DAY' | 'ACCUMULATING';
  // 6. Multi-Shift Accumulation Stats
  daysQueuedCount: number;
  totalShiftsAccumulated: number;
}

export const DEFAULT_HOLDING_POT_CONFIG: HoldingPotConfig = {
  source_account_id: '',
  parking_strategy: 'ZIIDI_MMF',
  parking_apy_pct: 13.5,
  closeout_day: 'SUNDAY',
  threshold_kes: 5000,
  auto_skim_commission: true,
  auto_skim_service: true,
  service_rate_per_km: 2.5,
  auto_skim_bills: true,
  settled_bucket_keys: [],
};

export function normalizeHoldingPotConfig(raw?: Partial<HoldingPotConfig> | null): HoldingPotConfig {
  const strat = raw?.parking_strategy === 'MSHWARI' || raw?.parking_strategy === 'MPESA_WALLET' ? raw.parking_strategy : 'ZIIDI_MMF';
  const defaultApy = strat === 'ZIIDI_MMF' ? 13.5 : strat === 'MSHWARI' ? 7.5 : 0;
  return {
    source_account_id: typeof raw?.source_account_id === 'string' ? raw.source_account_id : '',
    parking_strategy: strat,
    parking_apy_pct: typeof raw?.parking_apy_pct === 'number' && raw.parking_apy_pct >= 0 ? raw.parking_apy_pct : defaultApy,
    closeout_day: typeof raw?.closeout_day === 'string' && raw.closeout_day.trim() ? raw.closeout_day.trim().toUpperCase() : 'SUNDAY',
    threshold_kes: typeof raw?.threshold_kes === 'number' && raw.threshold_kes >= 500 ? Math.round(raw.threshold_kes) : 5000,
    auto_skim_commission: raw?.auto_skim_commission !== false,
    auto_skim_service: raw?.auto_skim_service !== false,
    service_rate_per_km: typeof raw?.service_rate_per_km === 'number' && raw.service_rate_per_km >= 0 ? raw.service_rate_per_km : 2.5,
    auto_skim_bills: raw?.auto_skim_bills !== false,
    settled_bucket_keys: Array.isArray(raw?.settled_bucket_keys) ? raw!.settled_bucket_keys.map(String) : [],
  };
}

export function computeSmartHoldingPot(params: {
  batchPotEntries: any[];
  config?: Partial<HoldingPotConfig> | null;
  accounts?: any[];
  allocationRules?: any[];
  platformOwedKes?: number;
  weeklyKmDriven?: number;
  upcoming7DayBillsKes?: number;
  todayIso?: string;
}): SmartHoldingPotReport {
  const cfg = normalizeHoldingPotConfig(params.config);
  const entries = Array.isArray(params.batchPotEntries) ? params.batchPotEntries : [];
  const accounts = Array.isArray(params.accounts) ? params.accounts : [];
  const todayIso = params.todayIso || new Date().toISOString().slice(0, 10);

  // 1. Identify Source Holding Account (explicit or auto-detect M-Pesa / primary wallet)
  let sourceAcc = cfg.source_account_id
    ? accounts.find(a => String(a.id) === String(cfg.source_account_id))
    : null;
  if (!sourceAcc && accounts.length > 0) {
    sourceAcc =
      accounts.find(a => /m-?pesa/i.test(String(a.name || '')) && !/lock|mmf|ziidi/i.test(String(a.name || ''))) ||
      accounts.find(a => String(a.account_type || '').toUpperCase() === 'MOBILE_MONEY') ||
      accounts[0];
  }
  const sourceAccountId = sourceAcc ? String(sourceAcc.id) : (cfg.source_account_id || null);
  const sourceAccountName = sourceAcc ? String(sourceAcc.name) : 'M-Pesa Wallet';
  const walletTotalBalanceKes = sourceAcc ? Math.max(0, Number(sourceAcc.balance || 0)) : 0;

  // Gross pot total & multi-shift accumulation stats
  const grossPotTotalKes = Math.round(entries.reduce((s, e) => s + Math.max(0, Number(e.net_amount || 0)), 0) * 100) / 100;
  const daysQueuedCount = entries.length;
  const totalShiftsAccumulated = entries.reduce((s, e) => s + Math.max(1, Number(e.shifts_count || 1)), 0);
  const potKm = entries.reduce((s, e) => s + Math.max(0, Number(e.km_driven || 0)), 0);
  const weeklyKmDriven = Math.max(Number(params.weeklyKmDriven || 0), potKm);

  // 2. Priority-First Auto-Skim Before Percentage Splits
  let remainingToAllocate = grossPotTotalKes;

  const rawCommissionOwed = Math.max(0, Number(params.platformOwedKes || 0));
  const skimCommissionKes = cfg.auto_skim_commission && rawCommissionOwed > 0
    ? Math.round(Math.min(remainingToAllocate, rawCommissionOwed) * 100) / 100
    : 0;
  remainingToAllocate = Math.max(0, Math.round((remainingToAllocate - skimCommissionKes) * 100) / 100);

  const rawServiceReserve = Math.round(weeklyKmDriven * cfg.service_rate_per_km);
  const skimServiceReserveKes = cfg.auto_skim_service && rawServiceReserve > 0
    ? Math.round(Math.min(remainingToAllocate, rawServiceReserve) * 100) / 100
    : 0;
  remainingToAllocate = Math.max(0, Math.round((remainingToAllocate - skimServiceReserveKes) * 100) / 100);

  const rawBillsReserve = Math.max(0, Math.round(Number(params.upcoming7DayBillsKes || 0)));
  const skimBillsReserveKes = cfg.auto_skim_bills && rawBillsReserve > 0
    ? Math.round(Math.min(remainingToAllocate, rawBillsReserve) * 100) / 100
    : 0;
  remainingToAllocate = Math.max(0, Math.round((remainingToAllocate - skimBillsReserveKes) * 100) / 100);

  const totalPrioritySkimsKes = Math.round((skimCommissionKes + skimServiceReserveKes + skimBillsReserveKes) * 100) / 100;
  const cleanProfitForSplitsKes = remainingToAllocate;

  // 3. Build Percentage Splits on Clean Profit
  let rules = Array.isArray(params.allocationRules) && params.allocationRules.length > 0
    ? params.allocationRules
    : [];
  if (rules.length === 0) {
    rules = [
      { id: 'def-mmf', bucket_name: 'Ziidi MMF (Passive Yield)', target_type: 'MMF', percentage: 30 },
      { id: 'def-lock', bucket_name: 'Lock Savings Vault', target_type: 'SAVINGS', percentage: 30 },
      { id: 'def-goals', bucket_name: 'Goals / Sacco Checkoff', target_type: 'GOAL', percentage: 20 },
      { id: 'def-bills', bucket_name: 'Off-Day & Living Reward', target_type: 'WALLET', percentage: 20 },
    ];
  }

  // try to auto-match destination accounts if rule has no target_id
  const resolveTargetAccount = (bucketName: string, targetType: string, explicitId?: string | null) => {
    if (explicitId) {
      const found = accounts.find(a => String(a.id) === String(explicitId));
      return { id: String(explicitId), label: found ? `${found.name}${found.account_number ? ` (${found.account_number})` : ''}` : bucketName };
    }
    const lower = bucketName.toLowerCase();
    const match =
      accounts.find(a => lower.includes(String(a.name || '').toLowerCase())) ||
      (targetType === 'MMF' || /ziidi|britam|mmf/i.test(lower)
        ? accounts.find(a => /ziidi|britam|mmf|cic|sanlam/i.test(String(a.name || '')) || String(a.account_type || '').toUpperCase() === 'MMF')
        : null) ||
      (targetType === 'SAVINGS' || /lock|sacco|save/i.test(lower)
        ? accounts.find(a => /lock|sacco|saving|m-?shwari/i.test(String(a.name || '')) || String(a.account_type || '').toUpperCase() === 'SAVINGS')
        : null);
    return match
      ? { id: String(match.id), label: `${match.name}${match.account_number ? ` (${match.account_number})` : ''}` }
      : { id: null, label: bucketName };
  };

  const settledSet = new Set(cfg.settled_bucket_keys);
  const checklistItems: CloseoutChecklistItem[] = [];

  if (skimCommissionKes > 0) {
    const key = 'SKIM_COMMISSION';
    checklistItems.push({
      key,
      stepNumber: 1,
      stepBadge: 'Step 1 • Priority Skim',
      title: '🚗 Uber / Bolt Platform Commission',
      subtitle: 'Prevents driver app lockout before splitting profit',
      destinationLabel: 'Uber / Bolt App Remittance',
      targetType: 'COMMISSION',
      targetId: null,
      amount: skimCommissionKes,
      isSettled: settledSet.has(key),
      stayParkedInMmf: false,
    });
  }

  if (skimServiceReserveKes > 0) {
    const key = 'SKIM_SERVICE';
    const maintAcc = resolveTargetAccount('Lock Savings', 'SAVINGS', null);
    checklistItems.push({
      key,
      stepNumber: 2,
      stepBadge: 'Step 2 • Priority Skim',
      title: `🔧 Bike Service & Tyre Reserve (${weeklyKmDriven} km × Ksh ${cfg.service_rate_per_km}/km)`,
      subtitle: 'Auto-ring-fenced wear & tear fund from km driven this week',
      destinationLabel: maintAcc.label,
      targetType: 'SERVICE_RESERVE',
      targetId: maintAcc.id,
      amount: skimServiceReserveKes,
      isSettled: settledSet.has(key),
      stayParkedInMmf: false,
    });
  }

  if (skimBillsReserveKes > 0) {
    const key = 'SKIM_BILLS';
    const billsAcc = resolveTargetAccount('Bills Reserve', 'SAVINGS', null);
    checklistItems.push({
      key,
      stepNumber: 3,
      stepBadge: 'Step 3 • Priority Skim',
      title: '⚡ 7-Day Upcoming Bills Reserve',
      subtitle: 'Covers recurring bills falling due in the next 7 days',
      destinationLabel: billsAcc.label,
      targetType: 'BILLS_RESERVE',
      targetId: billsAcc.id,
      amount: skimBillsReserveKes,
      isSettled: settledSet.has(key),
      stayParkedInMmf: false,
    });
  }

  const allocatedSplits = cleanProfitForSplitsKes > 0 ? allocateWaterfallSplit(cleanProfitForSplitsKes, rules) : [];
  let stayParkedInMmfKes = 0;

  for (const sp of allocatedSplits) {
    const amt = Math.round((parseFloat(sp.allocated_amount) || 0) * 100) / 100;
    if (amt <= 0) continue;
    const bName = String(sp.bucket_name || 'Savings Bucket');
    const tType = String(sp.target_type || 'ACCOUNT').toUpperCase() as CloseoutChecklistItem['targetType'];
    const key = `BUCKET_${bName}`;
    const resolved = resolveTargetAccount(bName, tType, sp.target_id);
    const isMmfBucket =
      tType === 'MMF' ||
      /ziidi|mmf|britam|sanlam|cic/i.test(bName) ||
      /ziidi|mmf|britam|sanlam|cic/i.test(resolved.label);
    const staysParked = cfg.parking_strategy === 'ZIIDI_MMF' && isMmfBucket;
    if (staysParked) {
      stayParkedInMmfKes = Math.round((stayParkedInMmfKes + amt) * 100) / 100;
    }

    checklistItems.push({
      key,
      stepNumber: 4,
      stepBadge: `Step 4 • ${Number(sp.percentage || 0)}% Clean Profit`,
      title: bName,
      subtitle: staysParked
        ? '✨ Already parked in Ziidi MMF — leave in place to keep compounding!'
        : `Transfer from ${sourceAccountName} → ${resolved.label}`,
      destinationLabel: resolved.label,
      targetType: tType,
      targetId: resolved.id,
      percentage: Number(sp.percentage || 0),
      amount: amt,
      isSettled: settledSet.has(key),
      stayParkedInMmf: staysParked,
    });
  }

  const settledPotKes = Math.round(
    checklistItems.filter(i => i.isSettled).reduce((s, i) => s + i.amount, 0) * 100
  ) / 100;
  const ringFencedPotKes = Math.max(0, Math.round((grossPotTotalKes - settledPotKes) * 100) / 100);
  const trueFreeSpendableKes = Math.max(0, Math.round((walletTotalBalanceKes - ringFencedPotKes) * 100) / 100);
  const isRingFenceBreached = walletTotalBalanceKes > 0 && walletTotalBalanceKes < ringFencedPotKes;
  const ringFenceShortfallKes = isRingFenceBreached
    ? Math.round((ringFencedPotKes - walletTotalBalanceKes) * 100) / 100
    : 0;

  // 4. Zero-Fee Interest Parking Calculation (Ziidi 13.5% / M-Shwari 7.5% vs 0% M-Pesa)
  const parkingLabel =
    cfg.parking_strategy === 'ZIIDI_MMF'
      ? 'Safaricom Ziidi MMF (Zero-Fee Nightly Parking)'
      : cfg.parking_strategy === 'MSHWARI'
        ? 'M-Shwari Lock/Save (Zero-Fee Nightly Parking)'
        : 'Standard M-Pesa Wallet (0% Idle)';
  const effectiveParkBasis = Math.max(ringFencedPotKes, grossPotTotalKes, 6000);
  const yieldBreakdown = calculateBankMmfYieldBreakdown(effectiveParkBasis, cfg.parking_apy_pct, true, 30);
  const dailyParkedInterestNetKes = yieldBreakdown.dailyNet;
  const weeklyParkedInterestNetKes = yieldBreakdown.weeklyNetCompounded;
  const annualParkedInterestNetKes = yieldBreakdown.annualNetCompounded;
  const withdrawOnCloseoutKes = Math.max(0, Math.round((grossPotTotalKes - stayParkedInMmfKes) * 100) / 100);

  // 5. Flexible Closeout Trigger (Closeout Day OR Threshold Trigger)
  const weekdays = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;
  const dt = new Date(`${todayIso}T12:00:00Z`);
  const dow = isNaN(dt.getTime()) ? 6 : (dt.getUTCDay() + 6) % 7;
  const todayWeekday = weekdays[dow];

  const isCloseoutDayToday = todayWeekday === cfg.closeout_day;
  const isThresholdReached = ringFencedPotKes >= cfg.threshold_kes && cfg.threshold_kes > 0;
  const shouldPromptCloseout = ringFencedPotKes > 0 && (isCloseoutDayToday || isThresholdReached);

  let triggerReason: SmartHoldingPotReport['triggerReason'] = 'ACCUMULATING';
  let triggerHeadline = `📦 Accumulating (${Math.min(100, Math.round((ringFencedPotKes / Math.max(1, cfg.threshold_kes)) * 100))}% of Ksh ${cfg.threshold_kes.toLocaleString()} threshold)`;

  if (ringFencedPotKes > 0) {
    if (isThresholdReached && isCloseoutDayToday) {
      triggerReason = 'THRESHOLD_AND_DAY';
      triggerHeadline = `🚀 Closeout Day (${cfg.closeout_day}) + Ksh ${cfg.threshold_kes.toLocaleString()} Threshold Hit! Execute checklist below.`;
    } else if (isThresholdReached) {
      triggerReason = 'THRESHOLD';
      triggerHeadline = `🎯 Threshold Trigger Hit! Holding Pot reached Ksh ${ringFencedPotKes.toLocaleString()} (Target: Ksh ${cfg.threshold_kes.toLocaleString()}) — Ready for early closeout!`;
    } else if (isCloseoutDayToday) {
      triggerReason = 'CLOSEOUT_DAY';
      triggerHeadline = `🗓️ Today is Closeout Day (${cfg.closeout_day})! Disburse your Ksh ${ringFencedPotKes.toLocaleString()} pot step-by-step below.`;
    }
  }

  const pendingItemsCount = checklistItems.filter(i => !i.isSettled).length;
  const settledItemsCount = checklistItems.filter(i => i.isSettled).length;

  return {
    config: cfg,
    sourceAccountId,
    sourceAccountName,
    walletTotalBalanceKes,
    grossPotTotalKes,
    settledPotKes,
    ringFencedPotKes,
    trueFreeSpendableKes,
    isRingFenceBreached,
    ringFenceShortfallKes,
    parkingLabel,
    parkingApyPct: cfg.parking_apy_pct,
    dailyParkedInterestNetKes,
    weeklyParkedInterestNetKes,
    annualParkedInterestNetKes,
    stayParkedInMmfKes,
    withdrawOnCloseoutKes,
    weeklyKmDriven,
    skimCommissionKes,
    skimServiceReserveKes,
    skimBillsReserveKes,
    totalPrioritySkimsKes,
    cleanProfitForSplitsKes,
    checklistItems,
    pendingItemsCount,
    settledItemsCount,
    isCloseoutDayToday,
    isThresholdReached,
    shouldPromptCloseout,
    triggerHeadline,
    triggerReason,
    daysQueuedCount,
    totalShiftsAccumulated,
  };
}

// ------------------------------------------------------------------------------
// 🔁 SMART RECURRING BILL & TARGET CHECKER CATEGORY RESOLVERS
// ------------------------------------------------------------------------------
export type TargetExpenseBucket =
  | 'Living Expenses'
  | 'Food & Groceries'
  | 'Fuel & Petrol / EV Swaps'
  | 'Utilities & Bills';

const BILL_CATEGORY_RULES: Array<{ pattern: RegExp; category: string; icon: string }> = [
  {
    pattern: /\b(food|grocer|groceries|supermarket|naivas|quickmart|carrefour|chandarana|cleanshelf|milk|mama\s*mboga|mboga|veggies|vegetables|fruits|butchery|nyama|meat|bread|lunch|dinner|breakfast|supper|meal|meals|pantry|cooking\s*gas|gas\s*refill|progas|k-?gas|total\s*gas)\b/i,
    category: 'Food & Groceries',
    icon: '🛒',
  },
  {
    pattern: /\b(fuel|petrol|diesel|gasoline|rubis|shell|total\s*energies|ola|kobil|stabex|ev\s*swap|battery\s*swap|spiro|roam|ampersand|ev\s*charge|charging)\b/i,
    category: 'Fuel & Petrol / EV Swaps',
    icon: '⛽',
  },
  {
    pattern: /\b(rent|landlord|house|housing|apartment|bedsitter|room|domestic|househelp|nanny|school|tuition|fees|uniform|medical|hospital|clinic|chemist|nhif|sha|shif|health|insurance|family|mum|dad|parents|kids|childcare|upkeep|personal|salon|barber|gym|clothes|laundry|transport|matatu|commute|fare)\b/i,
    category: 'Living Expenses',
    icon: '🏠',
  },
  {
    pattern: /\b(loan|debt|fuliza|m-?shwari\s*loan|kcb\s*m-?pesa|tala|branch|hustler|helb|mortgage|kodi|installment|repayment|credit\s*card)\b/i,
    category: 'Debt & Loan Repayments',
    icon: '💳',
  },
  {
    pattern: /\b(kplc|k\.p\.l\.c|token|tokens|prepaid|electric|electricity|power|water|sewerage|garbage|trash|waste|wifi|wi-fi|internet|zuku|safaricom\s*home|faiba|starlink|airtime|bundles|data|dstv|gotv|netflix|showmax|spotify|youtube|subscription|icloud|google\s*one)\b/i,
    category: 'Utilities & Bills',
    icon: '⚡',
  },
];

const EXPLICIT_CATEGORY_ICONS: Record<string, string> = {
  'Living Expenses': '🏠',
  'Food & Groceries': '🛒',
  'Fuel & Petrol / EV Swaps': '⛽',
  'Fuel & Petrol': '⛽',
  'EV Battery Swap & Charging': '⛽',
  'Debt & Loan Repayments': '💳',
};

/**
 * Infers the exact canonical category and icon for a recurring bill.
 * Honors explicit non-default categories; otherwise inspects the bill name so
 * Rent -> Living Expenses, Food/Groceries -> Food & Groceries, Fuel/EV -> Fuel & Petrol / EV Swaps, etc.
 */
export function inferSmartBillCategory(
  billName: string,
  requestedCategory?: string
): { category: string; icon: string } {
  const req = String(requestedCategory || '').trim();
  if (req && Object.prototype.hasOwnProperty.call(EXPLICIT_CATEGORY_ICONS, req)) {
    return {
      category: req,
      icon: EXPLICIT_CATEGORY_ICONS[req],
    };
  }

  // Empty, 'AUTO', 'UTILITY', 'Utilities & Bills', or 'Utility:...' -> inspect billName
  const text = String(billName || '').trim();
  if (text) {
    for (const rule of BILL_CATEGORY_RULES) {
      if (rule.pattern.test(text)) {
        return { category: rule.category, icon: rule.icon };
      }
    }
  }

  return { category: 'Utilities & Bills', icon: '⚡' };
}

function toTargetBucket(cat: string): TargetExpenseBucket | null {
  if (cat === 'Living Expenses') return 'Living Expenses';
  if (cat === 'Food & Groceries') return 'Food & Groceries';
  if (cat === 'Fuel & Petrol / EV Swaps' || cat === 'Fuel & Petrol' || cat === 'EV Battery Swap & Charging') {
    return 'Fuel & Petrol / EV Swaps';
  }
  if (cat === 'Utilities & Bills') return 'Utilities & Bills';
  return null;
}

/**
 * Maps an expense transaction (and optional matched recurring bill) to at most ONE
 * of the 4 Target Checker buckets, preventing Rent/Food misrouting or double-counting.
 */
export function mapExpenseToTargetBucket(
  tx: { category?: string; description?: string },
  matchedBill?: { name?: string; category?: string } | null
): TargetExpenseBucket | null {
  const rawCat = String(tx?.category || '').trim();
  const lowerCat = rawCat.toLowerCase();
  const desc = String(tx?.description || '').trim();

  if (lowerCat === 'living expenses') return 'Living Expenses';
  if (lowerCat === 'food & groceries') return 'Food & Groceries';
  if (lowerCat.includes('fuel') || lowerCat.includes('petrol') || lowerCat.includes('battery') || lowerCat.includes('ev swap')) {
    return 'Fuel & Petrol / EV Swaps';
  }
  if (lowerCat.includes('debt') || lowerCat.includes('loan')) {
    return null;
  }

  if (matchedBill) {
    const billCat = inferSmartBillCategory(String(matchedBill.name || ''), matchedBill.category).category;
    if (billCat === 'Debt & Loan Repayments') return null;
    const mapped = toTargetBucket(billCat);
    if (mapped) return mapped;
  }

  if (
    rawCat === '' ||
    lowerCat === 'utilities & bills' ||
    lowerCat.startsWith('utility:') ||
    lowerCat.includes('utilities') ||
    lowerCat.includes('bill')
  ) {
    const inferred = inferSmartBillCategory(desc || rawCat, 'AUTO').category;
    if (inferred === 'Debt & Loan Repayments') return null;
    return toTargetBucket(inferred);
  }

  // Other category (e.g. 'Daily Upkeep & Misc', 'Housing', 'Medical', 'Bike Maintenance & Repairs')
  const combined = `${rawCat} ${desc}`.trim();
  if (combined) {
    for (const rule of BILL_CATEGORY_RULES) {
      if (rule.pattern.test(combined)) {
        if (rule.category === 'Debt & Loan Repayments') return null;
        return toTargetBucket(rule.category);
      }
    }
  }

  return null;
}

