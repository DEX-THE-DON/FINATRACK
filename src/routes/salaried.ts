import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv, getRequestContext, scopeQueryByOwner } from '../db/supabase';
import { toDecimal, allocateWaterfallSplit } from '../utils/math';
import { resolveEffectiveAllocationRules, getRecurringBills } from './finance';
import { buildObligationsAlarmsIcs } from '../utils/riderTools';
import { buildCookieOptions, parseSafeAmount, parseSafeDate, parseSafeInt, sanitizeText } from '../utils/security';

export const salariedRoutes = new Hono<{ Bindings: AppEnv }>();

export interface SalariedConfig {
  monthly_net_salary: number;
  monthly_gross_salary?: number;
  payday_day: number; // e.g. 25, 28, 30
  side_hustle_estimate: number;
  employer_name: string;
  living_budget_monthly: number;
}

export interface KenyanPayslipBreakdown {
  gross_salary: number;
  nssf: number;
  shif: number;
  housing_levy: number;
  taxable_pay: number;
  paye_before_relief: number;
  personal_relief: number;
  paye_net: number;
  total_statutory: number;
  net_before_checkoff: number;
  checkoff_deductions: number;
  net_take_home: number;
}

export function calculateKenyanPayslip(grossKes: number, checkoffDeductionKes: number = 0): KenyanPayslipBreakdown {
  const gross = Math.max(0, Number(grossKes) || 0);
  const checkoffs = Math.max(0, Number(checkoffDeductionKes) || 0);

  if (gross <= 0) {
    return {
      gross_salary: 0,
      nssf: 0,
      shif: 0,
      housing_levy: 0,
      taxable_pay: 0,
      paye_before_relief: 0,
      personal_relief: 0,
      paye_net: 0,
      total_statutory: 0,
      net_before_checkoff: 0,
      checkoff_deductions: checkoffs,
      net_take_home: 0,
    };
  }

  // 1. NSSF (6% of pensionable pay, Tier I + Tier II capped at Ksh 72,000 upper limit => max Ksh 4,320)
  const nssf = Math.min(4320, Math.round(gross * 0.06 * 100) / 100);

  // 2. SHIF (Social Health Insurance Fund: 2.75% of Gross, min Ksh 300)
  const shif = Math.max(300, Math.round(gross * 0.0275 * 100) / 100);

  // 3. Affordable Housing Levy (1.5% of Gross)
  const housingLevy = Math.round(gross * 0.015 * 100) / 100;

  // 4. Taxable Income (NSSF, SHIF, and Housing Levy are allowable tax deductions in Kenya)
  const taxablePay = Math.max(0, Math.round((gross - nssf - shif - housingLevy) * 100) / 100);

  // 5. PAYE Monthly Tax Bands (KRA)
  let grossTax = 0;
  if (taxablePay > 24000) {
    let rem = taxablePay;
    // Band 1: First 24,000 @ 10%
    const b1 = Math.min(rem, 24000);
    grossTax += b1 * 0.10;
    rem -= b1;

    // Band 2: Next 8,333 @ 25%
    if (rem > 0) {
      const b2 = Math.min(rem, 8333);
      grossTax += b2 * 0.25;
      rem -= b2;
    }

    // Band 3: Next 467,667 @ 30%
    if (rem > 0) {
      const b3 = Math.min(rem, 467667);
      grossTax += b3 * 0.30;
      rem -= b3;
    }

    // Band 4: Next 300,000 @ 32.5%
    if (rem > 0) {
      const b4 = Math.min(rem, 300000);
      grossTax += b4 * 0.325;
      rem -= b4;
    }

    // Band 5: Above 800,000 @ 35%
    if (rem > 0) {
      grossTax += rem * 0.35;
    }
  }

  grossTax = Math.round(grossTax * 100) / 100;
  const personalRelief = taxablePay > 24000 ? 2400 : 0;
  const payeNet = Math.max(0, Math.round((grossTax - personalRelief) * 100) / 100);

  const totalStatutory = Math.round((nssf + shif + housingLevy + payeNet) * 100) / 100;
  const netBeforeCheckoff = Math.max(0, Math.round((gross - totalStatutory) * 100) / 100);
  const netTakeHome = Math.max(0, Math.round((netBeforeCheckoff - checkoffs) * 100) / 100);

  return {
    gross_salary: gross,
    nssf,
    shif,
    housing_levy: housingLevy,
    taxable_pay: taxablePay,
    paye_before_relief: grossTax,
    personal_relief: personalRelief,
    paye_net: payeNet,
    total_statutory: totalStatutory,
    net_before_checkoff: netBeforeCheckoff,
    checkoff_deductions: checkoffs,
    net_take_home: netTakeHome,
  };
}

export interface SalariedLoanRecord {
  id: string;
  user_id?: string;
  person_name: string;
  debt_type: 'I_OWE' | 'OWED_TO_ME'; // I_OWE = Loan Borrowed, OWED_TO_ME = Money Credited / Lent Out
  loan_category?: string; // e.g. 'SACCO Loan', 'Salary Advance', 'Bank Checkoff Loan', 'HELB', 'Mobile Loan', 'Personal Credit / Lent'
  account_id?: string | null;
  total_amount: number;
  paid_amount: number;
  monthly_installment?: number;
  issued_at: string;
  due_at: string;
  status: 'ACTIVE' | 'PAID';
  description?: string;
  created_at?: string;
}

export function extractLoanDescriptionMeta(rawDesc?: string | null): {
  category: string | null;
  accountId: string | null;
  cleanDescription: string;
} {
  let rest = String(rawDesc || '').trim();
  let accountId: string | null = null;
  let category: string | null = null;

  const accMatch = rest.match(/\[acc:([^\]]+)\]/i);
  if (accMatch) {
    const rawAcc = accMatch[1].trim();
    if (rawAcc && rawAcc.toUpperCase() !== 'NONE') accountId = rawAcc;
    rest = rest.replace(accMatch[0], '').trim();
  }

  const catMatch = rest.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (catMatch) {
    const maybeCat = catMatch[1].trim();
    if (maybeCat && !maybeCat.toLowerCase().startsWith('acc:')) {
      category = maybeCat;
      rest = catMatch[2].trim();
    }
  }

  return { category, accountId, cleanDescription: rest };
}

export function encodeLoanDescriptionMeta(opts: {
  category?: string | null;
  accountId?: string | null;
  notes?: string | null;
}): string {
  const parts: string[] = [];
  const cat = String(opts.category || '').trim();
  const acc = String(opts.accountId || '').trim();
  const notes = extractLoanDescriptionMeta(opts.notes || '').cleanDescription;

  if (cat) parts.push(`[${cat}]`);
  if (acc && acc.toUpperCase() !== 'NONE') parts.push(`[acc:${acc}]`);
  if (notes) parts.push(notes);
  return parts.join(' ').trim();
}

export async function applyLoanAccountDelta(params: {
  supabase: any;
  userId: string | null;
  accountId: string | null | undefined;
  debtType: 'I_OWE' | 'OWED_TO_ME';
  paidDelta: number;
  personName: string;
  paymentDate: string;
  reasonTag?: string;
}): Promise<{
  synced: boolean;
  accountName: string;
  action: 'DEBITED' | 'CREDITED' | '';
  amount: number;
  newBalance: number | null;
}> {
  const { supabase, userId, accountId, debtType, paidDelta, personName, paymentDate, reasonTag = '' } = params;
  const cleanAccId = String(accountId || '').trim();
  const roundedDelta = toDecimal(paidDelta || 0).toDecimalPlaces(2).toNumber();
  if (!cleanAccId || cleanAccId.toUpperCase() === 'NONE' || roundedDelta === 0) {
    return { synced: false, accountName: '', action: '', amount: 0, newBalance: null };
  }

  try {
    const { data: acc } = await scopeQueryByOwner(
      supabase.from('accounts').select('*').eq('id', cleanAccId),
      userId
    ).single();
    if (!acc) {
      return { synced: false, accountName: '', action: '', amount: 0, newBalance: null };
    }

    const absAmt = Math.abs(roundedDelta);
    // I_OWE: paying more (+delta) DEBITS account; reducing paid (-delta) CREDITS back.
    // OWED_TO_ME: borrower paying more (+delta) CREDITS account; reducing paid (-delta) DEBITS back.
    const isDebit = debtType === 'I_OWE' ? roundedDelta > 0 : roundedDelta < 0;
    const newBal = isDebit
      ? toDecimal(acc.balance || 0).minus(absAmt).toDecimalPlaces(2).toNumber()
      : toDecimal(acc.balance || 0).plus(absAmt).toDecimalPlaces(2).toNumber();

    const { error: accErr } = await scopeQueryByOwner(
      supabase.from('accounts').update({ balance: newBal }).eq('id', cleanAccId),
      userId
    );
    if (accErr) {
      return { synced: false, accountName: String(acc.name || ''), action: '', amount: 0, newBalance: null };
    }

    const suffix = reasonTag ? ` (${reasonTag})` : '';
    const isAdjustment = roundedDelta < 0;
    const txType = isDebit ? 'EXPENSE' : 'INCOME';
    const txCategory = isAdjustment
      ? 'Debt & Loan Adjustment'
      : (debtType === 'I_OWE' ? 'Debt & Loan Repayments' : 'Debt Collections');
    const txDescription = isAdjustment
      ? `Loan Adjustment (${debtType === 'I_OWE' ? 'Reversed Repayment' : 'Reversed Collection'}): ${personName}${suffix}`
      : (debtType === 'I_OWE'
          ? `Loan Repayment: ${personName}${suffix}`
          : `Debt Recovery from: ${personName}${suffix}`);

    await supabase.from('transactions').insert({
      ...(userId ? { user_id: userId } : {}),
      account_id: cleanAccId,
      transaction_type: txType,
      category: txCategory,
      amount: absAmt,
      date: paymentDate,
      description: txDescription,
    });

    return {
      synced: true,
      accountName: String(acc.name || 'Account'),
      action: isDebit ? 'DEBITED' : 'CREDITED',
      amount: absAmt,
      newBalance: newBal,
    };
  } catch (e) {
    return { synced: false, accountName: '', action: '', amount: 0, newBalance: null };
  }
}

export function getSavedSalariedLoans(c: any): SalariedLoanRecord[] {
  try {
    const raw = getCookie(c, 'finatrack_salaried_loans') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveSalariedLoansCookie(c: any, loans: SalariedLoanRecord[]): void {
  try {
    const compact = (loans || []).slice(0, 20).map((l: any) => ({
      id: l.id,
      ...(l.user_id ? { user_id: l.user_id } : {}),
      person_name: String(l.person_name || 'Counterparty').slice(0, 80),
      debt_type: l.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
      ...(l.loan_category ? { loan_category: String(l.loan_category).slice(0, 50) } : {}),
      ...(l.account_id ? { account_id: String(l.account_id) } : {}),
      total_amount: Number(l.total_amount || 0),
      paid_amount: Number(l.paid_amount || 0),
      ...(Number(l.monthly_installment || 0) > 0 ? { monthly_installment: Number(l.monthly_installment) } : {}),
      issued_at: String(l.issued_at || '').slice(0, 10),
      due_at: String(l.due_at || '').slice(0, 10),
      status: l.status === 'PAID' ? 'PAID' : 'ACTIVE',
      ...(l.description ? { description: String(l.description).slice(0, 120) } : {}),
    }));
    while (compact.length > 0 && encodeURIComponent(JSON.stringify(compact)).length > 3200) {
      compact.pop();
    }
    setCookie(c, 'finatrack_salaried_loans', encodeURIComponent(JSON.stringify(compact)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function resolveEffectiveSalariedLoans(c: any, dbDebts: any[] = []): SalariedLoanRecord[] {
  const cookieLoans = getSavedSalariedLoans(c);
  const byId = new Map<string, SalariedLoanRecord>();

  // Load DB debts first (authoritative for core financial fields)
  for (const d of (dbDebts || [])) {
    if (!d || !d.id) continue;
    const meta = extractLoanDescriptionMeta(d.description);
    const defaultCategory = d.debt_type === 'OWED_TO_ME' ? 'Personal Credit / Lent' : 'Personal / Checkoff Loan';
    byId.set(String(d.id), {
      id: String(d.id),
      user_id: d.user_id,
      person_name: String(d.person_name || 'Counterparty'),
      debt_type: d.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
      loan_category: d.loan_category || meta.category || defaultCategory,
      account_id: meta.accountId || d.account_id || null,
      total_amount: Number(d.total_amount) || 0,
      paid_amount: Number(d.paid_amount) || 0,
      monthly_installment: Number(d.monthly_installment) || 0,
      issued_at: String(d.issued_at || new Date().toISOString().slice(0, 10)),
      due_at: String(d.due_at || new Date().toISOString().slice(0, 10)),
      status: d.status === 'PAID' ? 'PAID' : 'ACTIVE',
      description: meta.cleanDescription,
      created_at: d.created_at,
    });
  }

  // Merge cookie records: only supplement metadata (account_id, loan_category, monthly_installment)
  // when DB row exists so edits downward or reopenings in DB are never overwritten by stale cookie values.
  for (const cl of cookieLoans) {
    if (!cl || !cl.id) continue;
    const existing = byId.get(String(cl.id));
    if (existing) {
      byId.set(String(cl.id), {
        ...existing,
        account_id: existing.account_id || cl.account_id || null,
        loan_category: existing.loan_category || cl.loan_category,
        monthly_installment: existing.monthly_installment || cl.monthly_installment,
      });
    } else {
      const meta = extractLoanDescriptionMeta(cl.description);
      byId.set(String(cl.id), {
        ...cl,
        account_id: cl.account_id || meta.accountId || null,
        description: meta.cleanDescription,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
    return String(a.due_at || '').localeCompare(String(b.due_at || ''));
  });
}

export function getSalariedConfig(c: any): SalariedConfig {
  const defaults: SalariedConfig = {
    monthly_net_salary: 0,
    monthly_gross_salary: 0,
    payday_day: 28,
    side_hustle_estimate: 0,
    employer_name: '',
    living_budget_monthly: 0,
  };
  try {
    const raw = getCookie(c, 'finatrack_salaried_config') || '';
    if (raw) {
      const parsed = JSON.parse(decodeURIComponent(raw));
      return { ...defaults, ...parsed };
    }
  } catch (e) {}
  return defaults;
}

export function saveSalariedConfigCookie(c: any, config: SalariedConfig): void {
  try {
    setCookie(c, 'finatrack_salaried_config', encodeURIComponent(JSON.stringify(config)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function calculateDaysUntilPayday(paydayDay: number): { daysRemaining: number; nextPaydayDate: string } {
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth(); // 0-indexed
  const currentDay = today.getDate();

  let targetDate = new Date(currentYear, currentMonth, paydayDay);
  if (currentDay > paydayDay) {
    // Payday already passed this month, target next month
    targetDate = new Date(currentYear, currentMonth + 1, paydayDay);
  }

  const diffTime = targetDate.getTime() - today.getTime();
  const diffDays = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
  return {
    daysRemaining: diffDays,
    nextPaydayDate: targetDate.toISOString().slice(0, 10),
  };
}

// ------------------------------------------------------------------------------
// 1. UPDATE SALARIED CONFIG & APPLY PAYSLIP CALCULATOR
// ------------------------------------------------------------------------------
salariedRoutes.post('/salaried/config', async (c) => {
  const body = await c.req.parseBody();
  const current = getSalariedConfig(c);

  const updated: SalariedConfig = {
    monthly_net_salary: parseSafeAmount(body['monthly_net_salary'], { fallback: current.monthly_net_salary }) || current.monthly_net_salary,
    monthly_gross_salary: body['monthly_gross_salary'] !== undefined
      ? parseSafeAmount(body['monthly_gross_salary'])
      : current.monthly_gross_salary,
    payday_day: parseSafeInt(body['payday_day'], { min: 1, max: 31, fallback: current.payday_day }),
    side_hustle_estimate: parseSafeAmount(body['side_hustle_estimate']),
    employer_name: sanitizeText(body['employer_name'] || current.employer_name, 120),
    living_budget_monthly: parseSafeAmount(body['living_budget_monthly'], { fallback: current.living_budget_monthly }) || current.living_budget_monthly,
  };

  saveSalariedConfigCookie(c, updated);
  return c.redirect('/salaried?toast=Payday+and+salary+settings+updated+successfully', 303);
});

salariedRoutes.post('/salaried/payslip/apply', async (c) => {
  const body = await c.req.parseBody();
  const current = getSalariedConfig(c);

  const grossSalary = parseSafeAmount(body['gross_salary']);
  const checkoffDeductions = parseSafeAmount(body['checkoff_deductions']);

  if (grossSalary <= 0) {
    return c.redirect('/salaried?toast=Please+enter+a+valid+Gross+Salary#payslip-calculator-card', 303);
  }

  const breakdown = calculateKenyanPayslip(grossSalary, checkoffDeductions);
  const updated: SalariedConfig = {
    ...current,
    monthly_gross_salary: grossSalary,
    monthly_net_salary: breakdown.net_take_home,
  };
  saveSalariedConfigCookie(c, updated);

  return c.redirect(
    `/salaried?toast=${encodeURIComponent(`✅ Kenyan Payslip Applied! Gross: Ksh ${grossSalary.toLocaleString()} → Net Take-Home: Ksh ${breakdown.net_take_home.toLocaleString()} (PAYE: Ksh ${breakdown.paye_net.toLocaleString()}, SHIF: Ksh ${breakdown.shif.toLocaleString()}, NSSF: Ksh ${breakdown.nssf.toLocaleString()}, Housing: Ksh ${breakdown.housing_levy.toLocaleString()})`)}#payslip-calculator-card`,
    303
  );
});

// ------------------------------------------------------------------------------
// 2. RUN MONTHLY PAYDAY WATERFALL SPLIT (+ OPTIONAL CHECKOFF AUTO-DEDUCTION)
// ------------------------------------------------------------------------------
salariedRoutes.post('/salaried/payday/split', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();
  const config = getSalariedConfig(c);

  const salaryAmount = parseSafeAmount(body['salary_amount'] ?? config.monthly_net_salary, { fallback: config.monthly_net_salary });
  if (salaryAmount <= 0) {
    return c.redirect('/salaried?toast=Please+enter+a+valid+salary+amount', 303);
  }

  const autoDeductCheckoffs = body['auto_deduct_checkoffs'] === '1' || body['auto_deduct_checkoffs'] === 'on' || body['auto_deduct_checkoffs'] === 'true';

  // Use effective allocation rules
  const { data: dbRules } = await scopeQueryByOwner(supabase.from('allocation_rules').select('*'), userId);
  const rules = resolveEffectiveAllocationRules(c, dbRules || []);

  const splitResults = allocateWaterfallSplit(
    salaryAmount,
    rules.map((r: any) => ({
      id: r.id,
      bucket_name: r.bucket_name,
      target_type: r.target_type,
      target_id: r.target_id,
      percentage: Number(r.percentage),
    }))
  );

  const today = new Date().toISOString().slice(0, 10);
  let accounts: any[] = [];
  try {
    const accQuery = scopeQueryByOwner(supabase.from('accounts').select('*'), userId);
    const { data: accData } = await accQuery.order('created_at', { ascending: true });
    accounts = (accData && accData.length > 0) ? accData : [];
  } catch (e) {
    accounts = [];
  }
  const userAccs = accounts;

  for (const res of splitResults) {
    const splitAmt = parseFloat(res.allocated_amount);
    if (splitAmt <= 0) continue;

    // Route to appropriate account
    let targetAcc = userAccs.find(a => String(a.id) === String(res.target_id));
    if (!targetAcc) {
      const bName = res.bucket_name.toLowerCase();
      if (bName.includes('mmf') || bName.includes('ziidi') || bName.includes('britam')) {
        targetAcc = userAccs.find(a => a.account_type === 'MMF' || a.name.toLowerCase().includes('mmf'));
      } else if (bName.includes('sacco') || bName.includes('lock') || bName.includes('save')) {
        targetAcc = userAccs.find(a => a.account_type === 'SAVINGS' || a.name.toLowerCase().includes('sacco'));
      } else if (bName.includes('bill') || bName.includes('rent')) {
        targetAcc = userAccs.find(a => a.account_type === 'BANK' || a.account_type === 'MOBILE');
      }
    }

    if (targetAcc) {
      const newBal = toDecimal(targetAcc.balance).plus(splitAmt).toNumber();
      try {
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: newBal }).eq('id', targetAcc.id), userId);
        await supabase.from('transactions').insert({
          ...(userId ? { user_id: userId } : {}),
          account_id: targetAcc.id,
          transaction_type: 'INCOME',
          category: 'Salary & Employment',
          amount: splitAmt,
          description: `Payday Waterfall: ${res.bucket_name} (${res.percentage}%)`,
          date: today,
        });
      } catch (e) {}
    }
  }

  // Optional 1-Tap Checkoff Loan Installment Auto-Deduction
  let checkoffDeductedTotal = 0;
  let checkoffLoansCount = 0;
  if (autoDeductCheckoffs) {
    try {
      let dbDebts: any[] = [];
      try {
        const { data: dData } = await scopeQueryByOwner(supabase.from('debts').select('*'), userId);
        dbDebts = dData || [];
      } catch (e) {}

      const effectiveLoans = resolveEffectiveSalariedLoans(c, dbDebts);
      const cookieLoans = getSavedSalariedLoans(c);
      const cookieMap = new Map<string, SalariedLoanRecord>();
      for (const cl of cookieLoans) {
        if (cl && cl.id) cookieMap.set(String(cl.id), cl);
      }

      for (const loan of effectiveLoans) {
        if (loan.debt_type === 'I_OWE' && loan.status === 'ACTIVE' && Number(loan.monthly_installment || 0) > 0) {
          const remaining = Math.max(0, Number(loan.total_amount) - Number(loan.paid_amount));
          if (remaining <= 0) continue;
          const installment = Math.min(remaining, Number(loan.monthly_installment));
          const newPaid = toDecimal(loan.paid_amount).plus(installment);
          const isFullyPaid = newPaid.greaterThanOrEqualTo(toDecimal(loan.total_amount));
          const newStatus: 'ACTIVE' | 'PAID' = isFullyPaid ? 'PAID' : 'ACTIVE';

          checkoffDeductedTotal += installment;
          checkoffLoansCount += 1;

          // Update Supabase debt if present
          try {
            await scopeQueryByOwner(
              supabase
                .from('debts')
                .update({ paid_amount: newPaid.toFixed(2), status: newStatus })
                .eq('id', loan.id),
              userId
            );
          } catch (e) {}

          // Update cookie loan
          cookieMap.set(String(loan.id), {
            ...loan,
            paid_amount: Number(newPaid.toFixed(2)),
            status: newStatus,
          });
        }
      }

      if (checkoffLoansCount > 0) {
        saveSalariedLoansCookie(c, Array.from(cookieMap.values()));
      }
    } catch (e) {}
  }

  const checkoffNote = checkoffLoansCount > 0
    ? ` • Auto-deducted Ksh ${checkoffDeductedTotal.toLocaleString()} across ${checkoffLoansCount} checkoff loan(s)!`
    : '';

  return c.redirect(`/salaried?toast=${encodeURIComponent(`🎉 Payday Waterfall Executed! Ksh ${salaryAmount.toLocaleString()} distributed across your wealth, goals, obligations, and living buckets${checkoffNote}`)}`, 303);
});

// ------------------------------------------------------------------------------
// 3. SALARIED LOANS BORROWED (I_OWE) & CREDITED / LENT OUT (OWED_TO_ME)
// ------------------------------------------------------------------------------

// 3a. Create a Loan Borrowed or Money Credited / Lent Out Record
salariedRoutes.post('/salaried/loans/create', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const body = await c.req.parseBody();

  const person_name = sanitizeText(body['person_name'], 120);
  const debt_type: 'I_OWE' | 'OWED_TO_ME' = String(body['debt_type'] || 'I_OWE') === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE';
  const loan_category = sanitizeText(body['loan_category'] || (debt_type === 'I_OWE' ? 'SACCO / Checkoff Loan' : 'Personal Credit / Lent'), 80);
  const total_amount = parseSafeAmount(body['total_amount']);
  const paid_amount = parseSafeAmount(body['paid_amount']);
  const monthly_installment = parseSafeAmount(body['monthly_installment']);
  const issued_at = parseSafeDate(body['issued_at']);
  const due_at = parseSafeDate(body['due_at'], new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  const description = sanitizeText(body['description'], 300);
  const link_account = body['link_account'] === 'on' || body['link_account'] === 'true';
  const account_id = sanitizeText(body['account_id'], 80);

  if (!person_name || total_amount <= 0) {
    return c.redirect('/salaried?toast=Please+provide+counterparty+name+and+valid+loan+amount#salaried-loans-card', 303);
  }

  const status: 'ACTIVE' | 'PAID' = paid_amount >= total_amount ? 'PAID' : 'ACTIVE';
  const taggedDescription = encodeLoanDescriptionMeta({
    category: loan_category,
    accountId: account_id || null,
    notes: description,
  });
  let newRecordId = 'salloan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  // Save to Supabase debts table if available
  try {
    const { data: inserted } = await supabase
      .from('debts')
      .insert([
        {
          ...(userId ? { user_id: userId } : {}),
          person_name,
          debt_type,
          total_amount: toDecimal(total_amount).toFixed(2),
          paid_amount: toDecimal(paid_amount).toFixed(2),
          issued_at,
          due_at,
          status,
          description: taggedDescription,
        },
      ])
      .select('*')
      .single();

    if (inserted && inserted.id) {
      newRecordId = String(inserted.id);
    }
  } catch (e) {}

  // Also persist in cookie so guest mode & extra metadata (loan_category, monthly_installment) always work
  const currentCookieLoans = getSavedSalariedLoans(c);
  const newLoanRecord: SalariedLoanRecord = {
    id: newRecordId,
    ...(userId ? { user_id: userId } : {}),
    person_name,
    debt_type,
    loan_category,
    account_id: account_id || null,
    total_amount: Number(toDecimal(total_amount).toFixed(2)),
    paid_amount: Number(toDecimal(paid_amount).toFixed(2)),
    monthly_installment: Number(toDecimal(monthly_installment).toFixed(2)),
    issued_at,
    due_at,
    status,
    description,
    created_at: new Date().toISOString(),
  };
  saveSalariedLoansCookie(c, [newLoanRecord, ...currentCookieLoans]);

  // Optional Account Balance & Ledger Sync
  if (link_account && account_id) {
    try {
      const netCashAmount = Math.max(0, total_amount - paid_amount);
      if (netCashAmount > 0) {
        const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', account_id), userId).single();
        if (acc) {
          // I_OWE = borrowed cash received (+balance), OWED_TO_ME = money lent out from account (-balance)
          const currentBal = toDecimal(acc.balance);
          const updatedBal = debt_type === 'I_OWE' ? currentBal.plus(netCashAmount) : currentBal.minus(netCashAmount);
          await scopeQueryByOwner(supabase.from('accounts').update({ balance: updatedBal.toFixed(2) }).eq('id', account_id), userId);

          await supabase.from('transactions').insert([
            {
              ...(userId ? { user_id: userId } : {}),
              account_id,
              transaction_type: debt_type === 'I_OWE' ? 'INCOME' : 'EXPENSE',
              category: debt_type === 'I_OWE' ? `Loan Borrowed (${loan_category})` : `Money Credited / Lent (${loan_category})`,
              amount: toDecimal(netCashAmount).toFixed(2),
              description:
                debt_type === 'I_OWE'
                  ? `Loan disbursement from ${person_name} (${loan_category})`
                  : `Money credited / lent to ${person_name} (${loan_category})`,
              date: issued_at,
            },
          ]);
        }
      }
    } catch (e) {}
  }

  const label = debt_type === 'I_OWE' ? `Loan Borrowed from ${person_name}` : `Credit / Money Lent to ${person_name}`;
  return c.redirect(`/salaried?toast=${encodeURIComponent(`✅ Logged ${label} (Ksh ${total_amount.toLocaleString()})`)}#salaried-loans-card`, 303);
});

// 3b. Record a Loan Repayment (I_OWE) or Credit Collection (OWED_TO_ME)
salariedRoutes.post('/salaried/loans/repay/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const loanId = c.req.param('id');
  const body = await c.req.parseBody();

  const repayAmount = parseSafeAmount(body['repayment_amount']);
  const rawAccInput = body['account_id'] !== undefined ? sanitizeText(body['account_id'], 80) : '';
  const paymentDate = parseSafeDate(body['payment_date']);

  if (repayAmount <= 0) {
    return c.redirect('/salaried?toast=Enter+a+valid+repayment+or+collection+amount#salaried-loans-card', 303);
  }

  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(loanId));

  let targetLoan: SalariedLoanRecord | null = cookieIdx >= 0 ? cookieLoans[cookieIdx] : null;

  // Also check Supabase debts table
  try {
    const { data: dbDebt } = await scopeQueryByOwner(supabase.from('debts').select('*').eq('id', loanId), userId).single();
    if (dbDebt) {
      const meta = extractLoanDescriptionMeta(dbDebt.description);
      targetLoan = {
        id: String(dbDebt.id),
        person_name: dbDebt.person_name,
        debt_type: dbDebt.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
        loan_category: meta.category || targetLoan?.loan_category || 'Loan / Credit',
        account_id: meta.accountId || targetLoan?.account_id || null,
        total_amount: Number(dbDebt.total_amount) || 0,
        paid_amount: Number(dbDebt.paid_amount) || 0,
        monthly_installment: targetLoan?.monthly_installment || 0,
        issued_at: dbDebt.issued_at,
        due_at: dbDebt.due_at,
        status: dbDebt.status === 'PAID' ? 'PAID' : 'ACTIVE',
        description: meta.cleanDescription,
      };
    }
  } catch (e) {}

  if (!targetLoan) {
    return c.redirect('/salaried?toast=Loan+record+not+found#salaried-loans-card', 303);
  }

  const skipAccount = rawAccInput.toUpperCase() === 'NONE';
  const accountId = skipAccount ? null : (rawAccInput || targetLoan.account_id || null);

  const newPaid = toDecimal(targetLoan.paid_amount).plus(repayAmount);
  const totalDec = toDecimal(targetLoan.total_amount);
  const remainingAfter = Math.max(0, totalDec.minus(newPaid).toDecimalPlaces(2).toNumber());
  const isFullyPaid = newPaid.greaterThanOrEqualTo(totalDec);
  const newStatus: 'ACTIVE' | 'PAID' = isFullyPaid ? 'PAID' : 'ACTIVE';
  const nextDbDesc = encodeLoanDescriptionMeta({
    category: targetLoan.loan_category,
    accountId: accountId || targetLoan.account_id || null,
    notes: targetLoan.description,
  });

  // Update Supabase if present
  try {
    await scopeQueryByOwner(
      supabase
        .from('debts')
        .update({
          paid_amount: newPaid.toFixed(2),
          status: newStatus,
          description: nextDbDesc,
        })
        .eq('id', loanId),
      userId
    );
  } catch (e) {}

  // Update Cookie
  if (cookieIdx >= 0) {
    cookieLoans[cookieIdx] = {
      ...cookieLoans[cookieIdx],
      paid_amount: Number(newPaid.toFixed(2)),
      status: newStatus,
      account_id: accountId || cookieLoans[cookieIdx].account_id || null,
    };
    saveSalariedLoansCookie(c, cookieLoans);
  } else {
    saveSalariedLoansCookie(c, [
      {
        ...targetLoan,
        paid_amount: Number(newPaid.toFixed(2)),
        status: newStatus,
        account_id: accountId || targetLoan.account_id || null,
      },
      ...cookieLoans,
    ]);
  }

  // Sync account balance (debit if I_OWE, credit if OWED_TO_ME) or log cash-only transaction
  let syncSummary = '';
  if (accountId) {
    const res = await applyLoanAccountDelta({
      supabase,
      userId,
      accountId,
      debtType: targetLoan.debt_type,
      paidDelta: repayAmount,
      personName: targetLoan.person_name,
      paymentDate,
      reasonTag: isFullyPaid ? 'Final Payment' : 'Partial Payment',
    });
    if (res.synced && res.newBalance !== null) {
      syncSummary = ` • ${res.action === 'DEBITED' ? '🔴 Debited' : '🟢 Credited'} ${res.accountName} (Now Ksh ${res.newBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
    }
  } else {
    try {
      await supabase.from('transactions').insert([
        {
          ...(userId ? { user_id: userId } : {}),
          transaction_type: targetLoan.debt_type === 'I_OWE' ? 'EXPENSE' : 'INCOME',
          category: targetLoan.debt_type === 'I_OWE' ? 'Debt & Loan Repayments' : 'Debt Collections',
          amount: toDecimal(repayAmount).toFixed(2),
          description:
            targetLoan.debt_type === 'I_OWE'
              ? `Loan Repayment: ${targetLoan.person_name}`
              : `Debt Recovery from: ${targetLoan.person_name}`,
          date: paymentDate,
        },
      ]);
    } catch (e) {}
  }

  const actionVerb = targetLoan.debt_type === 'I_OWE' ? 'Repaid' : 'Collected';
  const remMsg = isFullyPaid ? ' • Fully Settled! 🎉' : ` • Remaining: Ksh ${remainingAfter.toLocaleString()}`;
  return c.redirect(
    `/salaried?toast=${encodeURIComponent(`💸 ${actionVerb} Ksh ${repayAmount.toLocaleString()} for ${targetLoan.person_name}${remMsg}${syncSummary}`)}#salaried-loans-card`,
    303
  );
});

// 3b-ii. Edit Loan / Credit Record (with automatic Debit/Credit delta sync on paid_amount change)
salariedRoutes.post('/salaried/loans/edit/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const loanId = c.req.param('id');
  const body = await c.req.parseBody();

  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(loanId));
  let existing: SalariedLoanRecord | null = cookieIdx >= 0 ? cookieLoans[cookieIdx] : null;

  try {
    const { data: dbDebt } = await scopeQueryByOwner(supabase.from('debts').select('*').eq('id', loanId), userId).single();
    if (dbDebt) {
      const meta = extractLoanDescriptionMeta(dbDebt.description);
      existing = {
        id: String(dbDebt.id),
        user_id: dbDebt.user_id,
        person_name: String(dbDebt.person_name || 'Counterparty'),
        debt_type: dbDebt.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
        loan_category: meta.category || existing?.loan_category || 'Loan / Credit',
        account_id: meta.accountId || existing?.account_id || null,
        total_amount: Number(dbDebt.total_amount) || 0,
        paid_amount: Number(dbDebt.paid_amount) || 0,
        monthly_installment: existing?.monthly_installment || 0,
        issued_at: String(dbDebt.issued_at || new Date().toISOString().slice(0, 10)),
        due_at: String(dbDebt.due_at || new Date().toISOString().slice(0, 10)),
        status: dbDebt.status === 'PAID' ? 'PAID' : 'ACTIVE',
        description: meta.cleanDescription,
      };
    }
  } catch (e) {}

  if (!existing) {
    return c.redirect('/salaried?toast=Loan+record+not+found#salaried-loans-card', 303);
  }

  const personName = sanitizeText(body['person_name'] ?? existing.person_name, 120);
  const debtType: 'I_OWE' | 'OWED_TO_ME' = String(body['debt_type'] || existing.debt_type) === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE';
  const loanCategory = sanitizeText(body['loan_category'] ?? existing.loan_category ?? '', 80);
  const totalAmount = parseSafeAmount(body['total_amount'] ?? existing.total_amount);
  const paidAmount = Math.max(0, parseSafeAmount(body['paid_amount'] ?? existing.paid_amount));
  const monthlyInstallment = parseSafeAmount(body['monthly_installment'] ?? existing.monthly_installment ?? 0);
  const dueAt = parseSafeDate(body['due_at'], String(existing.due_at || '').slice(0, 10));
  const rawDesc = body['description'] !== undefined ? sanitizeText(body['description'], 300) : String(existing.description || '');
  const rawAcc = body['account_id'] !== undefined ? sanitizeText(body['account_id'], 80) : String(existing.account_id || '');
  const accountId = rawAcc && rawAcc.toUpperCase() !== 'NONE' ? rawAcc : null;
  const syncAccount = body['sync_account'] === '1' || body['sync_account'] === 'on' || body['sync_account'] === 'true';

  if (!personName || totalAmount <= 0) {
    return c.redirect('/salaried?toast=Please+enter+a+valid+name+and+principal+amount#salaried-loans-card', 303);
  }

  const oldPaid = Number(existing.paid_amount || 0);
  const paidDelta = toDecimal(paidAmount).minus(oldPaid).toDecimalPlaces(2).toNumber();
  const newStatus: 'ACTIVE' | 'PAID' = paidAmount >= totalAmount ? 'PAID' : 'ACTIVE';
  const encodedDesc = encodeLoanDescriptionMeta({
    category: loanCategory,
    accountId,
    notes: rawDesc,
  });

  try {
    await scopeQueryByOwner(
      supabase
        .from('debts')
        .update({
          person_name: personName,
          debt_type: debtType,
          total_amount: toDecimal(totalAmount).toFixed(2),
          paid_amount: toDecimal(paidAmount).toFixed(2),
          due_at: dueAt,
          status: newStatus,
          description: encodedDesc,
        })
        .eq('id', loanId),
      userId
    );
  } catch (e) {}

  const updatedLoan: SalariedLoanRecord = {
    ...existing,
    person_name: personName,
    debt_type: debtType,
    loan_category: loanCategory,
    account_id: accountId,
    total_amount: Number(toDecimal(totalAmount).toFixed(2)),
    paid_amount: Number(toDecimal(paidAmount).toFixed(2)),
    monthly_installment: Number(toDecimal(monthlyInstallment).toFixed(2)),
    due_at: dueAt,
    status: newStatus,
    description: extractLoanDescriptionMeta(rawDesc).cleanDescription,
  };
  if (cookieIdx >= 0) {
    cookieLoans[cookieIdx] = updatedLoan;
    saveSalariedLoansCookie(c, cookieLoans);
  } else {
    saveSalariedLoansCookie(c, [updatedLoan, ...cookieLoans]);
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
    `/salaried?toast=${encodeURIComponent(`✏️ Updated ${personName} (Paid: Ksh ${paidAmount.toLocaleString()} • Remaining: Ksh ${remaining.toLocaleString()})${syncSummary}`)}#salaried-loans-card`,
    303
  );
});

// 3c. Toggle Status (ACTIVE <-> PAID)
salariedRoutes.post('/salaried/loans/toggle-status/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const loanId = c.req.param('id');

  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(loanId));
  let existing: SalariedLoanRecord | null = cookieIdx >= 0 ? cookieLoans[cookieIdx] : null;

  try {
    const { data: dbDebt } = await scopeQueryByOwner(
      supabase.from('debts').select('*').eq('id', loanId),
      userId
    ).single();
    if (dbDebt) {
      const meta = extractLoanDescriptionMeta(dbDebt.description);
      existing = {
        id: String(dbDebt.id),
        person_name: String(dbDebt.person_name || 'Counterparty'),
        debt_type: dbDebt.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
        loan_category: meta.category || existing?.loan_category || 'Loan / Credit',
        account_id: meta.accountId || existing?.account_id || null,
        total_amount: Number(dbDebt.total_amount) || 0,
        paid_amount: Number(dbDebt.paid_amount) || 0,
        issued_at: String(dbDebt.issued_at || ''),
        due_at: String(dbDebt.due_at || ''),
        status: dbDebt.status === 'PAID' ? 'PAID' : 'ACTIVE',
        description: meta.cleanDescription,
      };
    }
  } catch (e) {}

  let newStatus: 'ACTIVE' | 'PAID' = 'PAID';
  let syncSummary = '';
  if (existing) {
    newStatus = existing.status === 'PAID' ? 'ACTIVE' : 'PAID';
    const prevPaid = Number(existing.paid_amount || 0);
    const totalAmt = Number(existing.total_amount || 0);
    const updatedPaid = newStatus === 'PAID' ? totalAmt : 0;
    const settledDelta = Math.max(0, toDecimal(totalAmt).minus(prevPaid).toDecimalPlaces(2).toNumber());

    try {
      await scopeQueryByOwner(
        supabase.from('debts').update({ status: newStatus, paid_amount: toDecimal(updatedPaid).toFixed(2) }).eq('id', loanId),
        userId
      );
    } catch (e) {}

    if (cookieIdx >= 0) {
      cookieLoans[cookieIdx] = { ...cookieLoans[cookieIdx], status: newStatus, paid_amount: updatedPaid };
      saveSalariedLoansCookie(c, cookieLoans);
    }

    if (newStatus === 'PAID' && settledDelta > 0) {
      if (existing.account_id) {
        const res = await applyLoanAccountDelta({
          supabase,
          userId,
          accountId: existing.account_id,
          debtType: existing.debt_type,
          paidDelta: settledDelta,
          personName: existing.person_name,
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
            transaction_type: existing.debt_type === 'I_OWE' ? 'EXPENSE' : 'INCOME',
            category: existing.debt_type === 'I_OWE' ? 'Debt & Loan Repayments' : 'Debt Collections',
            amount: settledDelta,
            date: new Date().toISOString().slice(0, 10),
            description: existing.debt_type === 'I_OWE'
              ? `Loan Repayment: ${existing.person_name} (Marked Settled)`
              : `Debt Recovery from: ${existing.person_name} (Marked Settled)`,
          });
        } catch (e) {}
      }
    }
  }

  return c.redirect(`/salaried?toast=${encodeURIComponent(`Loan/Credit marked as ${newStatus}${syncSummary}`)}#salaried-loans-card`, 303);
});

// 3d. Delete Loan / Credit Record
salariedRoutes.post('/salaried/loans/delete/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const loanId = c.req.param('id');

  try {
    await scopeQueryByOwner(supabase.from('debts').delete().eq('id', loanId), userId);
  } catch (e) {}

  const cookieLoans = getSavedSalariedLoans(c).filter((l) => String(l.id) !== String(loanId));
  saveSalariedLoansCookie(c, cookieLoans);

  return c.redirect('/salaried?toast=Loan+or+credit+record+deleted#salaried-loans-card', 303);
});

// Download recurring Payday, Bills & Loans phone alarms (.ics)
salariedRoutes.get('/salaried/alarms.ics', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const cfg = getSalariedConfig(c);
  const bills = getRecurringBills(c).filter((b: any) => !b.is_paid_this_month);
  let dbLoans: any[] = [];
  try {
    const { data } = await scopeQueryByOwner(supabase.from('debts').select('*'), userId);
    if (Array.isArray(data)) dbLoans = data;
  } catch (e) {}
  const activeLoans = resolveEffectiveSalariedLoans(c, dbLoans)
    .filter((l: any) => String(l.status || '').toUpperCase() !== 'PAID')
    .map((l: any) => ({
      name: l.person_name ? (l.loan_category ? `${l.person_name} (${l.loan_category})` : l.person_name) : (l.loan_category || 'Loan'),
      person_name: l.person_name,
      remaining: Math.max(0, Number(l.total_amount || 0) - Number(l.paid_amount || 0)),
      due_date: String(l.due_at || l.due_date || '').slice(0, 10),
      debt_type: l.debt_type,
    }));

  let baseUrl = 'https://finatrack.pages.dev/salaried';
  try {
    baseUrl = `${new URL(c.req.url).origin}/salaried`;
  } catch {}

  const ics = buildObligationsAlarmsIcs({
    bills,
    loans: activeLoans,
    paydayDay: Number(cfg.payday_day || 28),
    baseUrl,
  });

  return c.body(ics, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'attachment; filename="finatrack-payday-alarms.ics"',
    'Cache-Control': 'no-store',
  });
});


