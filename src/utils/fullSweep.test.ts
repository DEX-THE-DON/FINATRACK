import assert from 'node:assert';
import vm from 'node:vm';
import { app } from '../index';
import { inMemoryStore } from '../db/supabase';

function getSetCookies(res: Response): string[] {
  const hdrs = res.headers as any;
  if (typeof hdrs.getSetCookie === 'function') return hdrs.getSetCookie() as string[];
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function mergeJar(setCookies: string[], existing: Record<string, string> = {}) {
  const jar = { ...existing };
  for (const line of setCookies) {
    const pair = line.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (/Max-Age=0/i.test(line) || val === '') delete jar[name];
    else jar[name] = val;
  }
  return jar;
}

function cookieHeader(jar: Record<string, string>) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function postForm(urlPath: string, fields: Record<string, string>, jar: Record<string, string>) {
  const csrf = jar.finatrack_csrf || '';
  return app.fetch(
    new Request(`http://localhost${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(jar),
        Origin: 'http://localhost',
        'X-CSRF-Token': csrf,
      },
      body: new URLSearchParams({ ...fields, _csrf: csrf }).toString(),
    })
  );
}

async function runTests() {
  console.log('🧹 RUNNING FULL-HOUSE SWEEP & LOAN BUTTON AUDIT TESTS...');
  const mountedRoutes = app.routes.map((r: any) => ({ method: r.method, path: r.path }));
  const views = ['/', '/rider', '/trader', '/salaried', '/login', '/signup'];

  let homeHtml = '';
  let salariedHtml = '';

  for (const route of views) {
    const res = await app.fetch(new Request(`http://localhost${route}`));
    assert.strictEqual(res.status, 200, `Route ${route} must return HTTP 200`);
    const html = await res.text();
    if (route === '/') homeHtml = html;
    if (route === '/salaried') salariedHtml = html;

    // 1. Every inline <script> must parse with zero syntax errors
    const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m: RegExpExecArray | null;
    let scriptCount = 0;
    while ((m = scriptRe.exec(html)) !== null) {
      scriptCount++;
      try {
        new vm.Script(m[1], { filename: `${route}#script-${scriptCount}` });
      } catch (err: any) {
        assert.fail(`JS syntax error in ${route} script #${scriptCount}: ${err.message}`);
      }
    }
    assert.ok(scriptCount > 0, `Expected inline scripts on ${route}`);

    // 2. Zero duplicate DOM IDs
    const idRe = /\bid="([^"]+)"/g;
    const seenIds = new Set<string>();
    const dupIds: string[] = [];
    while ((m = idRe.exec(html)) !== null) {
      if (seenIds.has(m[1])) dupIds.push(m[1]);
      seenIds.add(m[1]);
    }
    assert.strictEqual(dupIds.length, 0, `Duplicate DOM IDs on ${route}: ${dupIds.join(', ')}`);

    // 3. Every <form action="..." method="..."> must match a mounted route
    const formRe = /<form\b([^>]*)>/gi;
    while ((m = formRe.exec(html)) !== null) {
      const attrs = m[1];
      const actM = attrs.match(/\baction="([^"]+)"/i);
      const metM = attrs.match(/\bmethod="([^"]+)"/i);
      if (!actM) continue;
      const action = actM[1].split('?')[0];
      const method = (metM ? metM[1] : 'GET').toUpperCase();
      const ok = mountedRoutes.some((rt: any) => {
        if (rt.method !== method && rt.method !== 'ALL') return false;
        const rx = new RegExp('^' + rt.path.replace(/:[^/]+/g, '[^/]+') + '$');
        return rx.test(action);
      });
      assert.ok(ok, `Unmatched form on ${route}: ${method} ${action}`);
    }

    // 4. Every internal link /... and hash link #... must resolve
    const aRe = /<a\b[^>]*href="(\/[^"#?]*)"[^>]*>/gi;
    while ((m = aRe.exec(html)) !== null) {
      const p = m[1];
      if (p.startsWith('/static/') || p.startsWith('/icons/') || p === '/manifest.json' || p === '/favicon.ico' || p === '/apple-touch-icon.png') continue;
      const ok = mountedRoutes.some((rt: any) => {
        if (rt.method !== 'GET' && rt.method !== 'ALL') return false;
        const rx = new RegExp('^' + rt.path.replace(/:[^/]+/g, '[^/]+') + '$');
        return rx.test(p);
      });
      assert.ok(ok, `Broken internal link on ${route}: ${p}`);
    }

    const hashRe = /href="#([a-zA-Z0-9_-]+)"/g;
    while ((m = hashRe.exec(html)) !== null) {
      const id = m[1];
      assert.ok(html.includes(`id="${id}"`) || html.includes(`id='${id}'`), `Broken #anchor on ${route}: #${id}`);
    }

    console.log(`✅ Sweep passed on ${route} (${scriptCount} scripts, 0 dup IDs, all forms & links valid)`);
  }

  // 5. Verify Finance Hub & Salaried Hub Loan button fixes + drawer placement
  assert.ok(homeHtml.includes('window.openNewDebtForm = openNewDebtForm'), 'window.openNewDebtForm missing on /');
  assert.ok(homeHtml.includes('window.toggleDebtForm = toggleDebtForm'), 'window.toggleDebtForm missing on /');
  assert.ok(homeHtml.includes('window.switchDebtTab = switchDebtTab'), 'window.switchDebtTab missing on /');
  assert.ok(homeHtml.includes("openNewDebtForm('I_OWE')"), '+ Add Upcoming Loan / Empty button must call openNewDebtForm');
  assert.ok(homeHtml.indexOf('id="new-debt-form-container"') < homeHtml.indexOf('Money Borrowed (I Owe)'), 'Finance loan drawer must appear above KPI strip');
  assert.ok(homeHtml.includes("syncBillToTransaction(\\\\'' + safeId") || homeHtml.includes("syncBillToTransaction(\\'' + safeId"), 'Finance bill chip escaped onclick must be valid inside JS template string');
  assert.ok(salariedHtml.indexOf('id="salaried-loan-form-drawer"') < salariedHtml.indexOf('Total Loans Borrowed (I Owe)'), 'Salaried loan drawer must appear above KPI strip');
  console.log('✅ Loan drawer placement, window exports & inline onclick escaping verified');

  // 5b. Verify Global Search & Quick-Jump button + modal across all 4 hubs
  for (const hubPath of ['/', '/rider', '/trader', '/salaried']) {
    const hubHtml = await (await app.fetch(new Request(`http://localhost${hubPath}`))).text();
    assert.ok(hubHtml.includes('id="global-search-trigger-btn"'), `Global Search button missing on ${hubPath}`);
    assert.ok(hubHtml.includes('id="global-search-modal"'), `Global Search modal missing on ${hubPath}`);
    assert.ok(hubHtml.includes('id="global-search-input"'), `Global Search input missing on ${hubPath}`);
    assert.ok(hubHtml.includes('#accounts-card'), `Accounts quick-jump missing in search index on ${hubPath}`);
    assert.ok(hubHtml.includes('#open-pin-modal'), `PIN & Fingerprint quick-jump missing in search index on ${hubPath}`);
    assert.ok(hubHtml.includes('overflow-x-auto sm:overflow-visible'), `Mobile scrollable header missing on ${hubPath}`);
  }
  assert.ok(homeHtml.includes('<span>🏦 Accounts</span>'), 'Finance Hub quick bar missing 1-tap Accounts jump button');
  console.log('✅ Global Search (🔍 Ctrl+K) & 1-tap Accounts quick-jump verified across all 4 hubs');

  // 6. End-to-end Loan CRUD + validation + .ics alarm due_at integration
  const initRes = await app.fetch(new Request('http://localhost/'));
  let jar = mergeJar(getSetCookies(initRes));
  const debtsBefore = inMemoryStore.debts.length;

  // Reject 0 amount loan
  const zeroRes = await postForm('/debts/create', { debt_type: 'I_OWE', person_name: 'Ghost Loan', total_amount: '0', due_at: '2026-12-30' }, jar);
  assert.strictEqual(zeroRes.status, 303);
  assert.strictEqual(inMemoryStore.debts.length, debtsBefore, 'Zero-amount loan must NOT be created');

  // Create real loan
  const createRes = await postForm(
    '/debts/create',
    { debt_type: 'I_OWE', person_name: 'Hustler Fund Test', total_amount: '3000', paid_amount: '500', due_at: '2026-12-30' },
    jar
  );
  assert.strictEqual(createRes.status, 303);
  jar = mergeJar(getSetCookies(createRes), jar);

  const createdDebt = inMemoryStore.debts.find((d: any) => d.person_name === 'Hustler Fund Test');
  assert.ok(createdDebt, 'Loan must be saved in store');

  // Verify loan renders on / and inside /finance/alarms.ics with due_at mapped
  const afterHtml = await (await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookieHeader(jar) } }))).text();
  assert.ok(afterHtml.includes('Hustler Fund Test'), 'Created loan must render on /');
  assert.ok(afterHtml.includes(`id="debt-repay-${createdDebt.id}"`), 'Repay drawer ID must match loan ID');

  const finIcs = await (await app.fetch(new Request('http://localhost/finance/alarms.ics', { headers: { Cookie: cookieHeader(jar) } }))).text();
  assert.ok(finIcs.includes('Hustler Fund Test') && finIcs.includes('20261230T080000'), 'Finance alarms.ics must include loan due_at date');

  // Repay including interest/fee (> remaining 2500)
  const repayRes = await postForm(`/debts/repay/${createdDebt.id}`, { amount: '2650', payment_date: '2026-12-22' }, jar);
  assert.strictEqual(repayRes.status, 303);
  jar = mergeJar(getSetCookies(repayRes), jar);

  // Toggle status & Delete
  const toggleRes = await postForm(`/debts/toggle-status/${createdDebt.id}`, {}, jar);
  assert.strictEqual(toggleRes.status, 303);
  const delRes = await postForm(`/debts/delete/${createdDebt.id}`, {}, jar);
  assert.strictEqual(delRes.status, 303);

  // Salaried loan + alarms.ics due_at mapping
  const salCreate = await postForm(
    '/salaried/loans/create',
    { debt_type: 'I_OWE', loan_category: 'SACCO Loan', person_name: 'Stima SACCO Test', total_amount: '20000', paid_amount: '2000', monthly_installment: '3000', due_at: '2026-12-31' },
    jar
  );
  assert.strictEqual(salCreate.status, 303);
  jar = mergeJar(getSetCookies(salCreate), jar);
  const salIcs = await (await app.fetch(new Request('http://localhost/salaried/alarms.ics', { headers: { Cookie: cookieHeader(jar) } }))).text();
  assert.ok(salIcs.includes('Stima SACCO Test') && salIcs.includes('20261231T080000'), 'Salaried alarms.ics must include loan due_at date');

  console.log('✅ End-to-end Loan CRUD, fee-inclusive repay & .ics due_at alarm mapping passed');

  // 7. End-to-end Rider Shift -> Finance Hub & Synced I&M Bank Account Regression Suite
  const signupInit = await app.fetch(new Request('http://localhost/signup'));
  let riderJar = mergeJar(getSetCookies(signupInit));
  const riderEmail = `im-rider-${Date.now()}@example.com`;
  const signupRes = await postForm(
    '/auth/signup',
    { full_name: 'IM Rider', email: riderEmail, password: 'StrongPassword123!' },
    riderJar
  );
  assert.strictEqual(signupRes.status, 303, 'Rider signup must redirect');
  riderJar = mergeJar(getSetCookies(signupRes), riderJar);
  const riderUser = inMemoryStore.users.find((u: any) => u.email === riderEmail);
  assert.ok(riderUser, 'Rider user must exist in store');
  const riderUid = riderUser.id;

  // Create I&M Bank account with Ksh 10,000 balance
  const accRes = await postForm(
    '/accounts/create',
    { name: 'I&M Bank', account_type: 'BANK', balance: '10000', interest_rate_p_a: '0' },
    riderJar
  );
  assert.strictEqual(accRes.status, 303, 'Create I&M Bank account must redirect');
  riderJar = mergeJar(getSetCookies(accRes), riderJar);
  const imAcc = inMemoryStore.accounts.find((a: any) => a.user_id === riderUid && a.name === 'I&M Bank');
  assert.ok(imAcc, 'I&M Bank account must exist');

  // Sync I&M Bank in Strict Saver Contract (persists cookie AND user_preferences)
  const scRes = await postForm(
    '/rider/strict-contract',
    {
      net_floor_kes: '1000',
      fuel_allowance_kes: '500',
      lunch_allowance_kes: '150',
      airtime_allowance_kes: '50',
      savings_account_id: String(imAcc.id),
      savings_account_name: 'I&M Bank',
      starting_savings_balance: '10000',
    },
    riderJar
  );
  assert.strictEqual(scRes.status, 303, 'Strict contract save must redirect');
  riderJar = mergeJar(getSetCookies(scRes), riderJar);

  // (a) Standard shift log with explicit I&M Bank target (+3200 - 500 - 150 - 50 = +2500 -> 12500)
  const shift1Res = await postForm(
    '/rider/logs',
    {
      date: '2026-12-22',
      start_time: '08:00',
      end_time: '16:00',
      total_earned: '3200',
      fuel_cost: '500',
      food_spent: '150',
      airtime_spent: '50',
      earnings_account_id: String(imAcc.id),
    },
    riderJar
  );
  assert.strictEqual(shift1Res.status, 303, 'Shift 1 POST must redirect');
  riderJar = mergeJar(getSetCookies(shift1Res), riderJar);
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    12500,
    'I&M Bank balance must increase to 12,500 after Shift 1'
  );
  const financeAfterShift1 = await (await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookieHeader(riderJar) } }))).text();
  assert.ok(financeAfterShift1.includes('Rider &amp; Boda Deliveries') || financeAfterShift1.includes('Rider & Boda Deliveries'), 'Finance Hub must render shift income category');
  assert.ok(financeAfterShift1.includes('12,500'), 'Finance Hub must render updated I&M Bank balance 12,500');
  assert.ok(financeAfterShift1.includes('3,200'), 'Finance Hub must render shift gross 3,200');
  const riderAfterShift1 = await (await app.fetch(new Request('http://localhost/rider', { headers: { Cookie: cookieHeader(riderJar) } }))).text();
  assert.ok(riderAfterShift1.includes('✅ Synced'), 'Rider Hub must show Synced badge on Shift 1');

  // (b) Cloud-only prefs fallback: clear finatrack_strict_saver cookie and omit earnings_account_id (+2000 - 300 = +1700 -> 14200)
  const jarWithoutStrictCookie = { ...riderJar };
  delete jarWithoutStrictCookie.finatrack_strict_saver;
  const shift2Res = await postForm(
    '/rider/logs',
    {
      date: '2026-12-23',
      start_time: '09:00',
      end_time: '15:00',
      total_earned: '2000',
      fuel_cost: '300',
      food_spent: '0',
      airtime_spent: '0',
    },
    jarWithoutStrictCookie
  );
  assert.strictEqual(shift2Res.status, 303, 'Shift 2 POST (cloud-prefs fallback) must redirect');
  riderJar = mergeJar(getSetCookies(shift2Res), jarWithoutStrictCookie);
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    14200,
    'I&M Bank balance must increase to 14,200 via cloudPrefs fallback'
  );

  // (c) Stale UUID resilience: bogus earnings_account_id must still resolve to owned I&M Bank (+1000 - 200 = +800 -> 15000)
  const shift3Res = await postForm(
    '/rider/logs',
    {
      date: '2026-12-24',
      start_time: '10:00',
      end_time: '14:00',
      total_earned: '1000',
      fuel_cost: '200',
      food_spent: '0',
      airtime_spent: '0',
      earnings_account_id: '00000000-0000-4000-8000-00000000dead',
    },
    riderJar
  );
  assert.strictEqual(shift3Res.status, 303, 'Shift 3 POST (stale UUID) must redirect');
  riderJar = mergeJar(getSetCookies(shift3Res), riderJar);
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    15000,
    'I&M Bank balance must increase to 15,000 even when submitted with stale UUID'
  );

  // (d) Seed unsynced shift in DB (no transactions row) -> verify banner -> sync-all -> verify idempotent (+1500 - 300 = +1200 -> 16200)
  const unsyncedId = '11111111-1111-4111-8111-111111111111';
  inMemoryStore.rider_logs.push({
    id: unsyncedId,
    user_id: riderUid,
    date: '2026-12-25',
    start_time: '08:00',
    end_time: '14:00',
    shift_hours: 6,
    total_earned: 1500,
    fuel_cost: 300,
    food_spent: 0,
    airtime_spent: 0,
    maintenance_cost: 0,
    misc_expenses: 0,
    earnings_account_id: String(imAcc.id),
    power_type: 'PETROL',
    fuel_station: 'RUBIS',
    created_at: new Date().toISOString(),
  });

  const riderWithUnsynced = await (await app.fetch(new Request('http://localhost/rider', { headers: { Cookie: cookieHeader(riderJar) } }))).text();
  assert.ok(riderWithUnsynced.includes('/rider/logs/sync-all'), 'Rider Hub must show Sync All form when unsynced shifts exist');
  assert.ok(riderWithUnsynced.includes(`/rider/logs/sync/${unsyncedId}`), 'Rider Hub must show per-shift Sync button');

  const syncAll1 = await postForm('/rider/logs/sync-all', {}, riderJar);
  assert.strictEqual(syncAll1.status, 303, 'sync-all must redirect');
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    16200,
    'sync-all must credit I&M Bank to 16,200'
  );
  const financeAfterSyncAll = await (await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookieHeader(riderJar) } }))).text();
  assert.ok(financeAfterSyncAll.includes('1,500') && financeAfterSyncAll.includes('16,200'), 'Finance Hub must show synced shift tx and 16,200 balance');

  // Calling sync-all again must be strictly idempotent (NO double-credit!)
  const syncAll2 = await postForm('/rider/logs/sync-all', {}, riderJar);
  assert.strictEqual(syncAll2.status, 303);
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    16200,
    'Second sync-all must NOT double-credit I&M Bank'
  );

  // (e) Single-shift 1-tap re-sync (/rider/logs/sync/:id) (+900 - 100 = +800 -> 17000) and idempotency
  const singleUnsyncedId = '22222222-2222-4222-8222-222222222222';
  inMemoryStore.rider_logs.push({
    id: singleUnsyncedId,
    user_id: riderUid,
    date: '2026-12-26',
    start_time: '09:00',
    end_time: '13:00',
    shift_hours: 4,
    total_earned: 900,
    fuel_cost: 100,
    food_spent: 0,
    airtime_spent: 0,
    maintenance_cost: 0,
    misc_expenses: 0,
    earnings_account_id: String(imAcc.id),
    power_type: 'PETROL',
    fuel_station: 'SHELL',
    created_at: new Date().toISOString(),
  });
  const syncOne1 = await postForm(`/rider/logs/sync/${singleUnsyncedId}`, {}, riderJar);
  assert.strictEqual(syncOne1.status, 303);
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    17000,
    'Single shift sync must credit I&M Bank to 17,000'
  );
  const syncOne2 = await postForm(`/rider/logs/sync/${singleUnsyncedId}`, {}, riderJar);
  assert.strictEqual(syncOne2.status, 303);
  assert.strictEqual(
    inMemoryStore.accounts.find((a: any) => a.id === imAcc.id)?.balance,
    17000,
    'Second single shift sync must NOT double-credit I&M Bank'
  );

  console.log('✅ Rider Shift -> Finance Hub & I&M Bank sync, cloud prefs fallback, stale UUID resilience & idempotent re-sync passed');

  // Verify Paystack guard flags & manual ref redemption render safely on /rider
  assert.ok(riderAfterShift1.includes('PAYSTACK_SERVER_CONFIGURED'), 'Rider Hub must expose PAYSTACK_SERVER_CONFIGURED guard');
  assert.ok(riderAfterShift1.includes('PENDING_PAYSTACK_REF_KEY'), 'Rider Hub must persist pending Paystack ref in localStorage');
  const dexInit = await app.fetch(new Request('http://localhost/signup'));
  let dexJar = mergeJar(getSetCookies(dexInit));
  const dexRes = await postForm('/auth/signup', { full_name: 'Dex', email: 'dex@gmail.com', password: 'StrongPassword123!' }, dexJar);
  dexJar = mergeJar(getSetCookies(dexRes), dexJar);
  const dexRiderHtml = await (await app.fetch(new Request('http://localhost/rider', { headers: { Cookie: cookieHeader(dexJar) } }))).text();
  assert.ok(dexRiderHtml.includes('id="paystack-manual-ref-input"'), 'Paywalled Rider Hub must render manual Paystack ref redemption input');
  assert.ok(dexRiderHtml.includes('Checkout Paused'), 'Paywalled Rider Hub must pause checkout when PAYSTACK_SECRET_KEY is not configured');
  console.log('✅ Paystack checkout pause guard & manual reference redemption verified');

  // 8. End-to-end Loan Editing, Partial Payments & Automatic Account Debit/Credit Sync (Finance + Salaried)
  const loanInit = await app.fetch(new Request('http://localhost/signup'));
  let loanJar = mergeJar(getSetCookies(loanInit));
  const loanEmail = `loan-sync-${Date.now()}@example.com`;
  const loanSignup = await postForm(
    '/auth/signup',
    { full_name: 'Loan Tester', email: loanEmail, password: 'StrongPassword123!' },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(loanSignup), loanJar);
  const loanUser = inMemoryStore.users.find((u: any) => u.email === loanEmail);
  assert.ok(loanUser, 'Loan test user must exist');

  // Seed linked bank account with Ksh 20,000
  const loanAccRes = await postForm(
    '/accounts/create',
    { name: 'IM Loan Sync Bank', account_type: 'BANK', balance: '20000', interest_rate_p_a: '0' },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(loanAccRes), loanJar);
  const loanAcc = inMemoryStore.accounts.find((a: any) => a.user_id === loanUser.id && a.name === 'IM Loan Sync Bank');
  assert.ok(loanAcc, 'Synced bank account must exist');

  // (a) Finance Hub I_OWE (borrowed 5,000 without initial disbursement link, just linked account)
  const c1 = await postForm(
    '/debts/create',
    {
      debt_type: 'I_OWE',
      person_name: 'Tala Partial Test',
      total_amount: '5000',
      paid_amount: '0',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(c1), loanJar);
  const talaDebt = inMemoryStore.debts.find((d: any) => d.user_id === loanUser.id && d.person_name === 'Tala Partial Test');
  assert.ok(talaDebt, 'Tala debt must exist');

  // Verify Finance Hub UI shows Edit button, synced badge & preview strip
  const finLoanHtml = await (await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookieHeader(loanJar) } }))).text();
  assert.ok(finLoanHtml.includes('window.toggleDebtEditForm = toggleDebtEditForm'), 'window.toggleDebtEditForm missing on /');
  assert.ok(finLoanHtml.includes(`id="debt-edit-${talaDebt.id}"`), 'Edit drawer missing for loan on /');
  assert.ok(finLoanHtml.includes(`id="debt-repay-preview-${talaDebt.id}"`), 'Live Debit/Credit preview strip missing on /');
  assert.ok(finLoanHtml.includes('Synced: IM Loan Sync Bank'), 'Synced account badge missing on loan card');

  // Partial repay 1,000 -> account DEBITED to 19,000
  const r1 = await postForm(`/debts/repay/${talaDebt.id}`, { amount: '1000', payment_date: '2026-12-22' }, loanJar);
  loanJar = mergeJar(getSetCookies(r1), loanJar);
  assert.strictEqual(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance, 19000, 'I_OWE partial repay must DEBIT synced account to 19,000');
  assert.strictEqual(inMemoryStore.debts.find((d: any) => d.id === talaDebt.id)?.paid_amount, 1000, 'Tala paid_amount must be 1,000');

  // Edit upward 1,000 -> 2,500 (delta +1,500) -> DEBITED to 17,500
  const e1 = await postForm(
    `/debts/edit/${talaDebt.id}`,
    {
      person_name: 'Tala Partial Test',
      debt_type: 'I_OWE',
      total_amount: '5000',
      paid_amount: '2500',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
      sync_account: '1',
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(e1), loanJar);
  assert.strictEqual(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance, 17500, 'I_OWE edit upward must DEBIT delta 1,500 to 17,500');

  // Edit downward 2,500 -> 2,000 (delta -500) -> CREDITED back to 18,000 & cookie merge must NOT revert to 2,500
  const e2 = await postForm(
    `/debts/edit/${talaDebt.id}`,
    {
      person_name: 'Tala Partial Test',
      debt_type: 'I_OWE',
      total_amount: '5000',
      paid_amount: '2000',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
      sync_account: '1',
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(e2), loanJar);
  assert.strictEqual(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance, 18000, 'I_OWE edit downward must CREDIT back +500 to 18,000');
  assert.strictEqual(inMemoryStore.debts.find((d: any) => d.id === talaDebt.id)?.paid_amount, 2000, 'DB paid_amount must stay corrected at 2,000');
  const afterDownEditHtml = await (await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookieHeader(loanJar) } }))).text();
  assert.ok(afterDownEditHtml.includes('value="2000"'), 'Corrected paid_amount 2000 must render in edit form (no cookie clobber)');

  // (b) Finance Hub OWED_TO_ME (borrower owes 4,000)
  const c2 = await postForm(
    '/debts/create',
    {
      debt_type: 'OWED_TO_ME',
      person_name: 'Brian Borrower Test',
      total_amount: '4000',
      paid_amount: '0',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(c2), loanJar);
  const brianDebt = inMemoryStore.debts.find((d: any) => d.user_id === loanUser.id && d.person_name === 'Brian Borrower Test');
  assert.ok(brianDebt, 'Brian borrower debt must exist');

  // Borrower pays a little (1,200) -> CREDITED to 19,200
  const r2 = await postForm(`/debts/repay/${brianDebt.id}`, { amount: '1200', payment_date: '2026-12-22' }, loanJar);
  loanJar = mergeJar(getSetCookies(r2), loanJar);
  assert.strictEqual(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance, 19200, 'OWED_TO_ME partial collection must CREDIT synced account to 19,200');

  // Edit borrower paid 1,200 -> 2,000 (delta +800) -> CREDITED to 20,000
  const e3 = await postForm(
    `/debts/edit/${brianDebt.id}`,
    {
      person_name: 'Brian Borrower Test',
      debt_type: 'OWED_TO_ME',
      total_amount: '4000',
      paid_amount: '2000',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
      sync_account: '1',
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(e3), loanJar);
  assert.strictEqual(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance, 20000, 'OWED_TO_ME edit upward must CREDIT +800 to 20,000');

  // (c) Salaried Hub loan create, edit & partial repay debit/credit
  const sc = await postForm(
    '/salaried/loans/create',
    {
      debt_type: 'OWED_TO_ME',
      loan_category: 'Friend Credit',
      person_name: 'Salaried Borrower Test',
      total_amount: '3000',
      paid_amount: '0',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(sc), loanJar);
  const salLoan = inMemoryStore.debts.find((d: any) => d.user_id === loanUser.id && d.person_name === 'Salaried Borrower Test');
  assert.ok(salLoan, 'Salaried loan must exist');
  const salLoanHtml = await (await app.fetch(new Request('http://localhost/salaried', { headers: { Cookie: cookieHeader(loanJar) } }))).text();
  assert.ok(salLoanHtml.includes(`id="sal-edit-drawer-${String(salLoan.id).replace(/[^a-zA-Z0-9_-]/g, '')}"`), 'Salaried edit drawer missing');

  const sr = await postForm(`/salaried/loans/repay/${salLoan.id}`, { repayment_amount: '750', payment_date: '2026-12-22' }, loanJar);
  loanJar = mergeJar(getSetCookies(sr), loanJar);
  assert.strictEqual(Number(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance), 20750, 'Salaried borrower partial payment must CREDIT to 20,750');

  const se = await postForm(
    `/salaried/loans/edit/${salLoan.id}`,
    {
      person_name: 'Salaried Borrower Test',
      debt_type: 'OWED_TO_ME',
      loan_category: 'Friend Credit',
      total_amount: '3000',
      paid_amount: '1000',
      due_at: '2026-12-30',
      account_id: String(loanAcc.id),
      sync_account: '1',
    },
    loanJar
  );
  loanJar = mergeJar(getSetCookies(se), loanJar);
  assert.strictEqual(Number(inMemoryStore.accounts.find((a: any) => a.id === loanAcc.id)?.balance), 21000, 'Salaried loan edit delta must CREDIT +250 to 21,000');

  console.log('✅ Loan edit, partial payments & synced account Debit/Credit verified across Finance + Salaried hubs');

  // 9. Weekly Work-Day Counter, Duplicate-Date Warning & Shift Date Editor (/rider/logs/update-date/:id)
  const { getNairobiTodayIso, getWeekBoundsIso } = await import('./math');
  const wkInit = await app.fetch(new Request('http://localhost/signup'));
  let wkJar = mergeJar(getSetCookies(wkInit));
  const wkEmail = `week-fix-${Date.now()}@example.com`;
  const wkSignup = await postForm(
    '/auth/signup',
    { full_name: 'Week Fix Rider', email: wkEmail, password: 'StrongPassword123!' },
    wkJar
  );
  wkJar = mergeJar(getSetCookies(wkSignup), wkJar);
  const wkUser = inMemoryStore.users.find((u: any) => u.email === wkEmail);
  assert.ok(wkUser, 'Week test user must exist');

  const todayEat = getNairobiTodayIso();
  const { mondayIso: wkMon } = getWeekBoundsIso(todayEat);
  const addDays = (iso: string, delta: number) => {
    const dt = new Date(`${iso}T12:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + delta);
    return dt.toISOString().slice(0, 10);
  };
  const dMon = wkMon;
  const dTue = addDays(wkMon, 1);
  const dWed = addDays(wkMon, 2);

  // Log 3 shifts: Mon, Wed, and a duplicate Wed (simulating Tue entered late with Wed's date!)
  const shA = await postForm('/rider/logs', { date: dMon, start_time: '08:00', end_time: '16:00', total_earned: '2000', fuel_cost: '300' }, wkJar);
  wkJar = mergeJar(getSetCookies(shA), wkJar);
  const shB = await postForm('/rider/logs', { date: dWed, start_time: '08:00', end_time: '16:00', total_earned: '2100', fuel_cost: '300' }, wkJar);
  wkJar = mergeJar(getSetCookies(shB), wkJar);
  const shC = await postForm('/rider/logs', { date: dWed, start_time: '10:00', end_time: '18:00', total_earned: '2200', fuel_cost: '300' }, wkJar);
  wkJar = mergeJar(getSetCookies(shC), wkJar);

  // Verify quick date chips & duplicate-date warning show 2/6 Work Days Done (3 shifts on 2 dates)
  const wkRiderDup = await (await app.fetch(new Request('http://localhost/rider', { headers: { Cookie: cookieHeader(wkJar) } }))).text();
  assert.ok(wkRiderDup.includes('2/6 Work Days Done'), 'Duplicate Wed dates must show 2/6 Work Days Done');
  assert.ok(wkRiderDup.includes('3 shifts on 2 dates'), 'Rider Hub must warn when 3 shifts share 2 dates');
  assert.ok(wkRiderDup.includes('Yesterday ('), 'Shift Date picker must render 1-tap Yesterday chip');

  // Move the duplicate Wed shift (2100) to Tue via /rider/logs/update-date/:id
  const dupShift = inMemoryStore.rider_logs.find((l: any) => l.user_id === wkUser.id && Number(l.total_earned) === 2100);
  assert.ok(dupShift, 'Duplicate shift row must exist');
  const mvRes = await postForm(`/rider/logs/update-date/${dupShift.id}`, { date: dTue }, wkJar);
  assert.strictEqual(mvRes.status, 303, 'update-date must redirect');
  wkJar = mergeJar(getSetCookies(mvRes), wkJar);

  // Linked Finance Hub transaction date must also move to Tue
  const linkedTxAfter = inMemoryStore.transactions.find(
    (t: any) => t.user_id === wkUser.id && (String(t.rider_log_id || '') === String(dupShift.id) || String(t.description || '').includes(`[${dupShift.id}]`))
  );
  assert.ok(linkedTxAfter && linkedTxAfter.date === dTue, `Linked tx date must move to ${dTue}, got ${linkedTxAfter?.date}`);

  // BOTH Rider Hub AND Finance Hub must now show 3/6 Work Days Done!
  const wkRiderFixed = await (await app.fetch(new Request('http://localhost/rider', { headers: { Cookie: cookieHeader(wkJar) } }))).text();
  const wkHomeFixed = await (await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookieHeader(wkJar) } }))).text();
  assert.ok(wkRiderFixed.includes('3/6 Work Days Done'), 'Rider Hub must update to 3/6 Work Days Done after date fix');
  assert.ok(!wkRiderFixed.includes('shifts on '), 'Duplicate date warning must clear once dates are unique');
  assert.ok(wkHomeFixed.includes('3/6 Work Days Done'), 'Finance Hub must match Rider Hub at 3/6 Work Days Done');

  console.log('✅ Weekly work-day counter, EAT quick date chips, duplicate-date warning & shift date editor passed');
  console.log('🎉 FULL-HOUSE SWEEP PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ Full-House Sweep Failed:', err);
  process.exit(1);
});
