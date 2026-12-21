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
  console.log('🎉 FULL-HOUSE SWEEP PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ Full-House Sweep Failed:', err);
  process.exit(1);
});
