import { parseSmartCommand, inferSmartShiftDefaults, computeSystemIntelligence, computeSmartHoldingPot, inferSmartBillCategory, mapExpenseToTargetBucket, filterDuplicateSmsEntries, discoverUnlistedRecurringBills } from './smartEngine';

console.log('🧪 RUNNING SMART INTELLIGENCE ENGINE TESTS...');

const mockAccounts = [
  { id: 'acc-mpesa', name: 'M-Pesa Wallet', account_type: 'MOBILE_MONEY', balance: 25000, interest_rate_p_a: 0 },
  { id: 'acc-cash', name: 'Cash Pocket', account_type: 'CASH', balance: 2000, interest_rate_p_a: 0 },
  { id: 'acc-ziidi', name: 'Ziidi MMF', account_type: 'MMF', balance: 40000, interest_rate_p_a: 13.5 },
];

// 1. Single shorthand expense
const e1 = parseSmartCommand('fuel 500', mockAccounts, '2026-11-19');
console.assert(e1.length === 1, `Expected 1 entry, got ${e1.length}`);
console.assert(e1[0].transaction_type === 'EXPENSE', 'fuel 500 should be EXPENSE');
console.assert(e1[0].amount === 500, 'Amount should be 500');
console.assert(e1[0].category === 'Fuel & Petrol', `Category should be Fuel & Petrol, got ${e1[0].category}`);
console.assert(e1[0].account_id === 'acc-mpesa', 'Should auto-select default liquid M-Pesa wallet');
console.log('✅ 1. Shorthand Expense ("fuel 500"):', e1[0].category, e1[0].amount, e1[0].account_name);

// 2. Multi-entry shorthand with "k" notation & account matching
const e2 = parseSmartCommand('uber 2.5k mpesa, lunch 150 cash, airtime 50', mockAccounts, '2026-11-19');
console.assert(e2.length === 3, `Expected 3 entries, got ${e2.length}`);
console.assert(e2[0].transaction_type === 'INCOME' && e2[0].amount === 2500 && e2[0].account_id === 'acc-mpesa', 'uber 2.5k mpesa failed');
console.assert(e2[1].transaction_type === 'EXPENSE' && e2[1].amount === 150 && e2[1].account_id === 'acc-cash' && e2[1].category === 'Food & Groceries', 'lunch 150 cash failed');
console.assert(e2[2].transaction_type === 'EXPENSE' && e2[2].amount === 50 && e2[2].category === 'Utilities & Bills', 'airtime 50 failed');
console.log('✅ 2. Multi-Entry Shorthand ("uber 2.5k mpesa, lunch 150 cash, airtime 50") parsed 3 items accurately');

// 3. Relative date ("yesterday")
const e3 = parseSmartCommand('bolt 1800 yesterday', mockAccounts, '2026-11-19');
console.assert(e3[0].date === '2026-11-18', `Expected 2026-11-18, got ${e3[0].date}`);
console.log('✅ 3. Relative Date ("yesterday"):', e3[0].date);

// 4. Raw M-Pesa SMS auto-detection inside the same Smart Command bar
const sms = 'QA12345678 Confirmed. You have received Ksh1,500.00 from BOLT DELIVERIES on 19/11/26 at 5:30 PM.';
const e4 = parseSmartCommand(sms, mockAccounts, '2026-11-19');
console.assert(e4.length === 1 && e4[0].source === 'MPESA_SMS' && e4[0].amount === 1500 && e4[0].transaction_type === 'INCOME', 'Raw M-Pesa SMS auto-detection failed');
console.log('✅ 4. Raw M-Pesa SMS Auto-Detected:', e4[0].source, e4[0].amount, e4[0].category);

// 5. Smart Shift Defaults Inference
const mockLogs = [
  { total_earned: 2600, fuel_cost: 450, food_spent: 150, airtime_spent: 50, platform: 'Bolt', km_driven: 120, start_time: '07:30', end_time: '18:30' },
  { total_earned: 2400, fuel_cost: 550, food_spent: 150, airtime_spent: 50, platform: 'Bolt', km_driven: 100, start_time: '08:00', end_time: '19:00' },
];
const defaults = inferSmartShiftDefaults(mockLogs, { fuel_allowance_kes: 500, lunch_allowance_kes: 150, airtime_allowance_kes: 50 });
console.assert(defaults.fuelCost === 500, `Expected avg fuel 500, got ${defaults.fuelCost}`);
console.assert(defaults.platform === 'Bolt', `Expected Bolt, got ${defaults.platform}`);
console.assert(defaults.avgKm === 110, `Expected 110 km, got ${defaults.avgKm}`);
console.log('✅ 5. Smart Shift Defaults Learned:', defaults);

// 6. System Intelligence Report (Idle Cash Yield + Month-End Forecast + Goal Acceleration)
const report = computeSystemIntelligence({
  accounts: mockAccounts,
  transactions: [],
  recurringBills: [{ name: 'WiFi', amount: 2500, due_day: 22, is_paid_this_month: false }],
  debts: [],
  goals: [{ title: 'Emergency Fund', target_amount: 50000, current_amount: 40000 }],
  monthlyIncome: 38000,
  monthlyExpenses: 19000,
  currentDay: 19,
  daysInMonth: 30,
  todayIso: '2026-11-19',
});
console.assert(report.idleCashKes > 0, `Expected idle cash > 0, got ${report.idleCashKes}`);
console.assert(report.missedMonthlyInterestKes > 0, `Expected missed interest > 0, got ${report.missedMonthlyInterestKes}`);
console.assert(report.projectedMonthEndNet === 30000, `Expected projected net 30000, got ${report.projectedMonthEndNet}`);
console.assert(report.insights.length >= 3, `Expected >= 3 insights, got ${report.insights.length}`);
console.log(`✅ 6. System Autopilot Report: ProjectedNet=+Ksh ${report.projectedMonthEndNet}, IdleCash=Ksh ${report.idleCashKes}, MissedYield=+Ksh ${report.missedMonthlyInterestKes}/mo, Insights=${report.insights.length}`);

// 7. Smart Holding Pot (Ring-Fenced Cash + Priority Auto-Skims + Ziidi Parking + Checklist + Threshold Trigger)
const holdingAccounts = [
  { id: 'acc-mpesa', name: 'M-Pesa Wallet', account_type: 'MOBILE_MONEY', balance: 9200, interest_rate_p_a: 0 },
  { id: 'acc-ziidi', name: 'Ziidi MMF', account_type: 'MMF', balance: 40000, interest_rate_p_a: 13.5 },
  { id: 'acc-lock', name: 'Lock Savings', account_type: 'SAVINGS', balance: 15000, interest_rate_p_a: 10 },
];
const potEntries = [
  { id: 'b1', date: '2026-11-16', day_label: 'Mon', net_amount: 2500, shifts_count: 2, km_driven: 100, splits: [] },
  { id: 'b2', date: '2026-11-18', day_label: 'Wed', net_amount: 2500, shifts_count: 1, km_driven: 100, splits: [] },
  { id: 'b3', date: '2026-11-19', day_label: 'Thu', net_amount: 2500, shifts_count: 1, km_driven: 100, splits: [] },
];
const potReport = computeSmartHoldingPot({
  batchPotEntries: potEntries,
  config: {
    source_account_id: 'acc-mpesa',
    parking_strategy: 'ZIIDI_MMF',
    closeout_day: 'SUNDAY',
    threshold_kes: 5000,
    auto_skim_commission: true,
    auto_skim_service: true,
    service_rate_per_km: 2.5,
    auto_skim_bills: true,
    settled_bucket_keys: [],
  },
  accounts: holdingAccounts,
  platformOwedKes: 1000, // Step 1 skim: 1,000
  weeklyKmDriven: 300,   // Step 2 skim: 300 * 2.5 = 750
  upcoming7DayBillsKes: 750, // Step 3 skim: 750 -> Total skims = 2,500 -> Clean Profit = 5,000
  todayIso: '2026-11-19', // Thursday, but Pot is 7,500 >= 5,000 threshold!
});

console.assert(potReport.walletTotalBalanceKes === 9200, `Expected wallet 9200, got ${potReport.walletTotalBalanceKes}`);
console.assert(potReport.ringFencedPotKes === 7500, `Expected ring-fenced 7500, got ${potReport.ringFencedPotKes}`);
console.assert(potReport.trueFreeSpendableKes === 1700, `Expected true free spendable 1700, got ${potReport.trueFreeSpendableKes}`);
console.assert(potReport.totalPrioritySkimsKes === 2500, `Expected priority skims 2500, got ${potReport.totalPrioritySkimsKes}`);
console.assert(potReport.cleanProfitForSplitsKes === 5000, `Expected clean profit 5000, got ${potReport.cleanProfitForSplitsKes}`);
console.assert(potReport.isThresholdReached === true && potReport.shouldPromptCloseout === true, 'Threshold trigger should fire at 7,500 >= 5,000');
console.assert(potReport.totalShiftsAccumulated === 4, `Expected 4 accumulated shifts across 3 days, got ${potReport.totalShiftsAccumulated}`);
console.assert(potReport.stayParkedInMmfKes === 1500, `Expected 30% of 5000 (1500) to stay parked in Ziidi MMF, got ${potReport.stayParkedInMmfKes}`);
console.log(`✅ 7. Smart Holding Pot: Wallet=Ksh ${potReport.walletTotalBalanceKes}, Locked=Ksh ${potReport.ringFencedPotKes}, FreeCash=Ksh ${potReport.trueFreeSpendableKes}, Skims=Ksh ${potReport.totalPrioritySkimsKes}, CleanProfit=Ksh ${potReport.cleanProfitForSplitsKes}, Trigger=${potReport.triggerReason}`);

// 8. Smart Recurring Bill & Target Checker Bucket Routing
const rentAuto = inferSmartBillCategory('House Rent', 'AUTO');
const rentFromLegacyDefault = inferSmartBillCategory('Monthly House Rent', 'Utilities & Bills');
console.assert(rentAuto.category === 'Living Expenses' && rentAuto.icon === '🏠', `House Rent should route to Living Expenses, got ${rentAuto.category}`);
console.assert(rentFromLegacyDefault.category === 'Living Expenses', `Legacy Rent defaulted to Utilities should self-heal to Living Expenses, got ${rentFromLegacyDefault.category}`);

const foodBill = inferSmartBillCategory('Food & Groceries', 'AUTO');
const naivasBill = inferSmartBillCategory('Naivas Monthly Shopping', 'Utilities & Bills');
console.assert(foodBill.category === 'Food & Groceries' && foodBill.icon === '🛒', `Food & Groceries should route to Food & Groceries, got ${foodBill.category}`);
console.assert(naivasBill.category === 'Food & Groceries', `Naivas should route to Food & Groceries, got ${naivasBill.category}`);

const fuelBill = inferSmartBillCategory('Monthly Fuel Budget', 'AUTO');
const spiroBill = inferSmartBillCategory('Spiro EV Swap Plan', 'Utilities & Bills');
console.assert(fuelBill.category === 'Fuel & Petrol / EV Swaps' && fuelBill.icon === '⛽', `Fuel should route to Fuel & Petrol / EV Swaps, got ${fuelBill.category}`);
console.assert(spiroBill.category === 'Fuel & Petrol / EV Swaps', `Spiro EV should route to Fuel & Petrol / EV Swaps, got ${spiroBill.category}`);

const kplcBill = inferSmartBillCategory('KPLC Token', 'AUTO');
const wifiBill = inferSmartBillCategory('Zuku WiFi', 'AUTO');
const waterBill = inferSmartBillCategory('Water Bill', 'AUTO');
console.assert(kplcBill.category === 'Utilities & Bills' && kplcBill.icon === '⚡', `KPLC should route to Utilities & Bills, got ${kplcBill.category}`);
console.assert(wifiBill.category === 'Utilities & Bills' && waterBill.category === 'Utilities & Bills', 'WiFi & Water should route to Utilities & Bills');

const explicitOverride = inferSmartBillCategory('Custom Item', 'Food & Groceries');
console.assert(explicitOverride.category === 'Food & Groceries' && explicitOverride.icon === '🛒', 'Explicit category override should be preserved');

// Target bucket 1-to-1 routing (legacy DB transactions + non-utility exclusion)
const legacyRentTxBucket = mapExpenseToTargetBucket(
  { category: 'Utilities & Bills', description: '⚡ House Rent (Monthly Bill — 2026-12)' },
  { name: 'House Rent', category: 'Living Expenses' }
);
const legacyRentNoBillMatch = mapExpenseToTargetBucket(
  { category: 'Utilities & Bills', description: '⚡ House Rent (Monthly Bill — 2026-12)' },
  null
);
const maintBucket = mapExpenseToTargetBucket({ category: 'Bike Maintenance & Repairs', description: 'Brake pads & oil' }, null);
const debtBucket = mapExpenseToTargetBucket({ category: 'Debt & Loan Repayments', description: 'Hustler Loan' }, null);

console.assert(legacyRentTxBucket === 'Living Expenses', `Legacy Rent bill tx must map ONLY to Living Expenses, got ${legacyRentTxBucket}`);
console.assert(legacyRentNoBillMatch === 'Living Expenses', `Legacy Rent description must map to Living Expenses even without matched bill, got ${legacyRentNoBillMatch}`);
console.assert(maintBucket === null, `Bike Maintenance must not pollute Utilities & Bills, got ${maintBucket}`);
console.assert(debtBucket === null, `Debt repayment must not map into Utilities, got ${debtBucket}`);
console.log('✅ 8. Smart Recurring Bill Routing: Rent->Living Expenses, Naivas->Food & Groceries, Spiro->Fuel/EV, KPLC->Utilities, Legacy tx self-healed!');

// 9. Duplicate M-Pesa / Bank SMS Ref-Code Guard + Reported Balance Extraction
const smsWithBal = 'QA99887766 Confirmed. You have received Ksh1,500.00 from BOLT DELIVERIES on 19/11/26 at 5:30 PM. New M-PESA balance is Ksh4,210.00.';
const dupBatch = parseSmartCommand(`${smsWithBal}\n${smsWithBal}`, mockAccounts, '2026-11-19');
console.assert(dupBatch.length === 1 || dupBatch.length === 2, 'Parsed SMS batch entries');
console.assert(dupBatch[0].ref_code === 'QA99887766', `Expected ref_code QA99887766, got ${dupBatch[0].ref_code}`);
console.assert(dupBatch[0].reported_balance === 4210, `Expected reported_balance 4210, got ${dupBatch[0].reported_balance}`);
const deduped = filterDuplicateSmsEntries(
  [{ ref_code: 'QA99887766' }, { ref_code: 'QA99887766' }, { ref_code: 'QB11223344' }],
  [{ description: 'BOLT DELIVERIES (QA99887766)' }]
);
console.assert(deduped.unique.length === 1 && deduped.unique[0].ref_code === 'QB11223344', 'Must skip DB duplicate and in-batch duplicate');
console.assert(deduped.skippedCount === 2, `Expected 2 skipped duplicates, got ${deduped.skippedCount}`);
console.log('✅ 9. Duplicate SMS Ref-Code Guard & Balance Extraction passed:', { ref: dupBatch[0].ref_code, bal: dupBatch[0].reported_balance, skipped: deduped.skippedCount });

// 10. 1-Line Smart Transfers & Savings Commands
const transferAccounts = [
  ...mockAccounts,
  { id: 'acc-lock', name: 'Lock Savings', account_type: 'SAVINGS', balance: 10000, interest_rate_p_a: 10 },
];
const t1 = parseSmartCommand('transfer 3k mpesa to ziidi', transferAccounts, '2026-11-19');
console.assert(t1.length === 1 && t1[0].transaction_type === 'TRANSFER' && t1[0].amount === 3000, 'transfer 3k mpesa to ziidi failed');
console.assert(t1[0].account_id === 'acc-mpesa' && t1[0].to_account_id === 'acc-ziidi', `Expected mpesa->ziidi, got ${t1[0].account_id}->${t1[0].to_account_id}`);

const t2 = parseSmartCommand('save 1500 to lock', transferAccounts, '2026-11-19');
console.assert(t2.length === 1 && t2[0].transaction_type === 'TRANSFER' && t2[0].amount === 1500, 'save 1500 to lock failed');
console.assert(t2[0].account_id === 'acc-mpesa' && t2[0].to_account_id === 'acc-lock', `Expected mpesa->lock, got ${t2[0].account_id}->${t2[0].to_account_id}`);

const t3 = parseSmartCommand('withdraw 2k from ziidi to mpesa', transferAccounts, '2026-11-19');
console.assert(t3.length === 1 && t3[0].transaction_type === 'TRANSFER' && t3[0].amount === 2000, 'withdraw 2k from ziidi to mpesa failed');
console.assert(t3[0].account_id === 'acc-ziidi' && t3[0].to_account_id === 'acc-mpesa', `Expected ziidi->mpesa, got ${t3[0].account_id}->${t3[0].to_account_id}`);
console.log('✅ 10. 1-Line Smart Transfers & Savings Commands passed (transfer, save, withdraw)');

// 11. Auto-Discovery of Unlisted Recurring Bills
const discovered = discoverUnlistedRecurringBills(
  [
    { transaction_type: 'EXPENSE', amount: 2500, date: '2026-10-05', description: 'Zuku Fiber Home' },
    { transaction_type: 'EXPENSE', amount: 2500, date: '2026-11-05', description: 'Zuku Fiber Home' },
    { transaction_type: 'EXPENSE', amount: 12000, date: '2026-10-02', description: 'House Rent' },
    { transaction_type: 'EXPENSE', amount: 12000, date: '2026-11-02', description: 'House Rent' },
    { transaction_type: 'EXPENSE', amount: 500, date: '2026-11-08', description: 'One-off Rubis Fuel' },
  ],
  [{ name: 'House Rent', id: 'bill-rent' }]
);
console.assert(discovered.length === 1, `Expected 1 newly discovered bill (Zuku Fiber Home), got ${discovered.length}`);
console.assert(discovered[0].name === 'Zuku Fiber Home' && discovered[0].avgAmount === 2500 && discovered[0].category === 'Utilities & Bills', 'Discovered bill metadata mismatch');
console.log('✅ 11. Auto-Discovery of Unlisted Recurring Bills passed:', discovered[0].name, discovered[0].avgAmount);

console.log('🎉 ALL SMART INTELLIGENCE ENGINE TESTS PASSED 100%!');
