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
  total_amount: number;
  paid_amount: number;
  monthly_installment?: number;
  issued_at: string;
  due_at: string;
  status: 'ACTIVE' | 'PAID';
  description?: string;
  created_at?: string;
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
    const trimmed = loans.slice(0, 40);
    setCookie(c, 'finatrack_salaried_loans', encodeURIComponent(JSON.stringify(trimmed)), buildCookieOptions(c, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
    }));
  } catch (e) {}
}

export function resolveEffectiveSalariedLoans(c: any, dbDebts: any[] = []): SalariedLoanRecord[] {
  const cookieLoans = getSavedSalariedLoans(c);
  const byId = new Map<string, SalariedLoanRecord>();

  // Load DB debts first
  for (const d of (dbDebts || [])) {
    if (!d || !d.id) continue;
    const rawDesc = String(d.description || '');
    // Extract optional category prefix "[Category] notes"
    let category = d.debt_type === 'OWED_TO_ME' ? 'Personal Credit / Lent' : 'Personal / Checkoff Loan';
    let cleanDesc = rawDesc;
    const catMatch = rawDesc.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (catMatch) {
      category = catMatch[1];
      cleanDesc = catMatch[2];
    }
    byId.set(String(d.id), {
      id: String(d.id),
      user_id: d.user_id,
      person_name: String(d.person_name || 'Counterparty'),
      debt_type: d.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
      loan_category: d.loan_category || category,
      total_amount: Number(d.total_amount) || 0,
      paid_amount: Number(d.paid_amount) || 0,
      monthly_installment: Number(d.monthly_installment) || 0,
      issued_at: String(d.issued_at || new Date().toISOString().slice(0, 10)),
      due_at: String(d.due_at || new Date().toISOString().slice(0, 10)),
      status: d.status === 'PAID' ? 'PAID' : 'ACTIVE',
      description: cleanDesc,
      created_at: d.created_at,
    });
  }

  // Merge cookie records (override or supplement for guest mode / extra fields)
  for (const cl of cookieLoans) {
    if (!cl || !cl.id) continue;
    const existing = byId.get(String(cl.id));
    if (existing) {
      const mergedPaid = Math.max(Number(existing.paid_amount) || 0, Number(cl.paid_amount) || 0);
      const mergedTotal = Number(existing.total_amount) || Number(cl.total_amount) || 0;
      const mergedStatus =
        existing.status === 'PAID' || cl.status === 'PAID' || (mergedTotal > 0 && mergedPaid >= mergedTotal)
          ? 'PAID'
          : 'ACTIVE';
      byId.set(String(cl.id), {
        ...existing,
        paid_amount: mergedPaid,
        status: mergedStatus,
        loan_category: cl.loan_category || existing.loan_category,
        monthly_installment: cl.monthly_installment || existing.monthly_installment,
      });
    } else {
      byId.set(String(cl.id), cl);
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
  const taggedDescription = loan_category ? `[${loan_category}] ${description}`.trim() : description;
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
  const accountId = sanitizeText(body['account_id'], 80);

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
      targetLoan = {
        id: String(dbDebt.id),
        person_name: dbDebt.person_name,
        debt_type: dbDebt.debt_type === 'OWED_TO_ME' ? 'OWED_TO_ME' : 'I_OWE',
        loan_category: targetLoan?.loan_category || 'Loan / Credit',
        total_amount: Number(dbDebt.total_amount) || 0,
        paid_amount: Number(dbDebt.paid_amount) || 0,
        issued_at: dbDebt.issued_at,
        due_at: dbDebt.due_at,
        status: dbDebt.status,
        description: dbDebt.description,
      };
    }
  } catch (e) {}

  if (!targetLoan) {
    return c.redirect('/salaried?toast=Loan+record+not+found#salaried-loans-card', 303);
  }

  const newPaid = toDecimal(targetLoan.paid_amount).plus(repayAmount);
  const totalDec = toDecimal(targetLoan.total_amount);
  const isFullyPaid = newPaid.greaterThanOrEqualTo(totalDec);
  const newStatus: 'ACTIVE' | 'PAID' = isFullyPaid ? 'PAID' : 'ACTIVE';

  // Update Supabase if present
  try {
    await scopeQueryByOwner(
      supabase
        .from('debts')
        .update({
          paid_amount: newPaid.toFixed(2),
          status: newStatus,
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
    };
    saveSalariedLoansCookie(c, cookieLoans);
  } else {
    saveSalariedLoansCookie(c, [
      {
        ...targetLoan,
        paid_amount: Number(newPaid.toFixed(2)),
        status: newStatus,
      },
      ...cookieLoans,
    ]);
  }

  // Always record transaction in ledger (and update account balance if an account was selected)
  try {
    if (accountId) {
      const { data: acc } = await scopeQueryByOwner(supabase.from('accounts').select('*').eq('id', accountId), userId).single();
      if (acc) {
        const currentBal = toDecimal(acc.balance);
        const updatedBal =
          targetLoan.debt_type === 'I_OWE' ? currentBal.minus(repayAmount) : currentBal.plus(repayAmount);
        await scopeQueryByOwner(supabase.from('accounts').update({ balance: updatedBal.toFixed(2) }).eq('id', accountId), userId);
      }
    }

    await supabase.from('transactions').insert([
      {
        ...(userId ? { user_id: userId } : {}),
        ...(accountId ? { account_id: accountId } : {}),
        transaction_type: targetLoan.debt_type === 'I_OWE' ? 'EXPENSE' : 'INCOME',
        category: targetLoan.debt_type === 'I_OWE' ? 'Debt & Loan Repayments' : 'Debt Collections',
        amount: toDecimal(repayAmount).toFixed(2),
        description:
          targetLoan.debt_type === 'I_OWE'
            ? `Loan Repayment: ${targetLoan.person_name}`
            : `Debt Recovery from: ${targetLoan.person_name}`,
        date: new Date().toISOString().slice(0, 10),
      },
    ]);
  } catch (e) {}

  const actionVerb = targetLoan.debt_type === 'I_OWE' ? 'Repaid' : 'Collected';
  return c.redirect(
    `/salaried?toast=${encodeURIComponent(`💸 ${actionVerb} Ksh ${repayAmount.toLocaleString()} for ${targetLoan.person_name}${isFullyPaid ? ' (Fully Settled! 🎉)' : ''}`)}#salaried-loans-card`,
    303
  );
});

// 3c. Toggle Status (ACTIVE <-> PAID)
salariedRoutes.post('/salaried/loans/toggle-status/:id', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  const loanId = c.req.param('id');

  const cookieLoans = getSavedSalariedLoans(c);
  const cookieIdx = cookieLoans.findIndex((l) => String(l.id) === String(loanId));
  let newStatus: 'ACTIVE' | 'PAID' = 'PAID';

  try {
    const { data: existing } = await scopeQueryByOwner(
      supabase.from('debts').select('status, total_amount, paid_amount').eq('id', loanId),
      userId
    ).single();
    if (existing) {
      newStatus = existing.status === 'ACTIVE' ? 'PAID' : 'ACTIVE';
      const updatedPaid = newStatus === 'PAID' ? existing.total_amount : existing.paid_amount;
      await scopeQueryByOwner(
        supabase.from('debts').update({ status: newStatus, paid_amount: updatedPaid }).eq('id', loanId),
        userId
      );
    } else if (cookieIdx >= 0) {
      newStatus = cookieLoans[cookieIdx].status === 'ACTIVE' ? 'PAID' : 'ACTIVE';
    }
  } catch (e) {
    if (cookieIdx >= 0) {
      newStatus = cookieLoans[cookieIdx].status === 'ACTIVE' ? 'PAID' : 'ACTIVE';
    }
  }

  if (cookieIdx >= 0) {
    cookieLoans[cookieIdx].status = newStatus;
    if (newStatus === 'PAID') {
      cookieLoans[cookieIdx].paid_amount = cookieLoans[cookieIdx].total_amount;
    }
    saveSalariedLoansCookie(c, cookieLoans);
  }

  return c.redirect(`/salaried?toast=${encodeURIComponent(`Loan/Credit marked as ${newStatus}`)}#salaried-loans-card`, 303);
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


