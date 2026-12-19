import assert from 'node:assert';
import { buildWeeklyBalancedDeck, computeDailyQuest } from './dailyQuest';
import { app } from '../index';

process.env.SESSION_SECRET = 'finatrack-daily-quest-test-secret-0123456789';

function getSetCookies(res: Response): string[] {
  const hdrs = res.headers as any;
  if (typeof hdrs.getSetCookie === 'function') {
    return hdrs.getSetCookie() as string[];
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function mergeCookies(setCookies: string[], existing: Record<string, string> = {}) {
  const jar = { ...existing };
  for (const line of setCookies) {
    const pair = line.split(';')[0];
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (/Max-Age=0/i.test(line) || val === '') delete jar[name];
    else jar[name] = val;
  }
  const header = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  return { jar, header };
}

async function runTests() {
  console.log('🎴 RUNNING SMART MYSTERY DECK (1,500–2,500) TESTS...');

  // 1. Default range is 1500-2500 (exact mysterious step 1, non-round % 5 !== 0) with honest netTargetKes = gross - fixedExpenses
  const defQ = computeDailyQuest({
    todayIso: '2026-12-20',
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'rider-deck-1',
    workDaysPerWeek: 6,
  });
  assert.strictEqual(defQ.minGrossKes, 1500, 'Default minGrossKes must be 1500');
  assert.strictEqual(defQ.maxGrossKes, 2500, 'Default maxGrossKes must be 2500');
  assert.strictEqual(defQ.stepKes, 1, 'Default stepKes must be 1 (exact mysterious shillings)');
  assert.notStrictEqual(defQ.today.grossTargetKes % 5, 0, `Today target ${defQ.today.grossTargetKes} should not end in 0 or 5`);
  assert.strictEqual(
    defQ.today.netTargetKes,
    Math.max(0, defQ.today.grossTargetKes - 700),
    'netTargetKes must honestly equal gross minus fixed expenses'
  );
  console.log(`✅ 1. Defaults 1500–2500 (Exact Mystery) & honest net math: Today=Ksh ${defQ.today.grossTargetKes} (Net Ksh ${defQ.today.netTargetKes}, ${defQ.today.tierIcon} ${defQ.today.tierBadge})`);

  // 2. Balanced Weekly Deck: step 100 keeps classic exact spacing, step 1 produces organic distinct non-round cards near 12,000
  const deck = buildWeeklyBalancedDeck(1500, 2500, 100, 6);
  assert.deepStrictEqual(deck, [1500, 1700, 1900, 2100, 2300, 2500], '6-day step-100 deck should evenly span 1500..2500');
  assert.strictEqual(deck.reduce((a, b) => a + b, 0), 12000, '6-day balanced deck sum should be 12,000');

  const mysteryDeck = buildWeeklyBalancedDeck(1500, 2500, 1, 6, 'rider-deck-1|2026-12-14|deck');
  assert.strictEqual(mysteryDeck.length, 6, 'Mystery deck should have 6 cards');
  assert.strictEqual(new Set(mysteryDeck).size, 6, 'All 6 mystery cards should be distinct');
  for (const val of mysteryDeck) {
    assert.ok(val >= 1500 && val <= 2500, `Mystery card ${val} out of bounds`);
    assert.notStrictEqual(val % 5, 0, `Mystery card ${val} must not end in 0 or 5`);
  }
  const mysterySum = mysteryDeck.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(mysterySum - 12000) <= 30, `Mystery deck sum ${mysterySum} should rebalance near 12000`);

  assert.ok(defQ.weekDeck.some((d) => d.isToday), 'Today must always appear in weekDeck (including Sunday)');
  const wedQ = computeDailyQuest({
    todayIso: '2026-12-16',
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'rider-deck-1',
    workDaysPerWeek: 6,
  });
  assert.strictEqual(wedQ.weekDeck.length, 6, 'Weekday 6-day deck should contain 6 cards');
  assert.ok(wedQ.weeklyDeckTotalKes >= 6 * 1500 && wedQ.weeklyDeckTotalKes <= 6 * 2500);
  console.log(`✅ 2. Balanced weekly decks verified: classic=[${deck.join(', ')}] | mystery=[${mysteryDeck.join(', ')}] (Sum=${mysterySum})`);

  // 3. Determinism & anti-repeat across consecutive days
  const defQ2 = computeDailyQuest({
    todayIso: '2026-12-20',
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'rider-deck-1',
    workDaysPerWeek: 6,
  });
  assert.strictEqual(defQ.today.grossTargetKes, defQ2.today.grossTargetKes, 'Deck draw must be deterministic');
  const strip = [defQ.today, ...defQ.upcoming];
  for (let i = 1; i < strip.length; i++) {
    assert.notStrictEqual(strip[i].grossTargetKes, strip[i - 1].grossTargetKes, 'Consecutive days must not repeat');
  }
  console.log(`✅ 3. Determinism & anti-repeat verified: ${strip.map((d) => `${d.relativeLabel}:${d.grossTargetKes}`).join(' → ')}`);

  // 4. Re-roll nonce strictly changes target across 5 rolls
  let prevGross = defQ.today.grossTargetKes;
  for (let nonce = 1; nonce <= 5; nonce++) {
    const rolled = computeDailyQuest({
      todayIso: '2026-12-20',
      baseNetFloorKes: 1000,
      fixedExpensesKes: 700,
      userSeed: 'rider-deck-1',
      rerollNonce: nonce,
    });
    assert.ok(rolled.today.grossTargetKes >= 1500 && rolled.today.grossTargetKes <= 2500);
    assert.notStrictEqual(rolled.today.grossTargetKes % 5, 0, `Re-roll nonce ${nonce} target ${rolled.today.grossTargetKes} must not end in 0 or 5`);
    assert.notStrictEqual(rolled.today.grossTargetKes, prevGross, `Re-roll nonce ${nonce} must differ from ${prevGross}`);
    prevGross = rolled.today.grossTargetKes;
  }
  console.log('✅ 4. Re-roll nonce strictly changes card to fresh mysterious values within [1500, 2500]');

  // 5. Alternate card offer (Choice of 2) differs from today & respects bounds
  assert.ok(defQ.alternateOffer, 'FLEX_RANDOM must include an alternateOffer card');
  assert.notStrictEqual(defQ.alternateOffer!.grossTargetKes, defQ.today.grossTargetKes, 'Alternate offer must differ from today');
  assert.ok(defQ.alternateOffer!.offerType === 'BOSS_PUSH' || defQ.alternateOffer!.offerType === 'CHILL_SWAP');
  console.log(`✅ 5. Choice-of-2 offer verified: ${defQ.alternateOffer!.offerType} → Ksh ${defQ.alternateOffer!.grossTargetKes}`);

  // 6. Over-earn carryover discount (SHAVE_TOMORROW) applies when yesterdaySurplusKes > 0
  const baseMid = computeDailyQuest({
    todayIso: '2026-12-18',
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'rider-shave-test',
    carryoverMode: 'BANK_ALL',
    yesterdaySurplusKes: 350,
  });
  const shaved = computeDailyQuest({
    todayIso: '2026-12-18',
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'rider-shave-test',
    carryoverMode: 'SHAVE_TOMORROW',
    yesterdaySurplusKes: 350,
  });
  assert.ok(shaved.carryoverDiscountKes > 0, `Expected carryover discount > 0, got ${shaved.carryoverDiscountKes}`);
  assert.strictEqual(shaved.today.grossTargetKes, baseMid.today.grossTargetKes - shaved.carryoverDiscountKes);
  console.log(`✅ 6. Over-earn carryover discount verified: Ksh ${baseMid.today.grossTargetKes} → Ksh ${shaved.today.grossTargetKes} (-${shaved.carryoverDiscountKes})`);

  // 7. FIXED mode returns exact baseGrossKes every day
  const fixedQ = computeDailyQuest({
    todayIso: '2026-12-20',
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    mode: 'FIXED',
    workDaysPerWeek: 6,
  });
  assert.strictEqual(fixedQ.today.grossTargetKes, 1700);
  assert.strictEqual(fixedQ.alternateOffer, null);
  assert.strictEqual(fixedQ.expectedWeeklyGrossKes, 1700 * 6);
  console.log('✅ 7. FIXED mode verified');

  // 8. Full Route Integration: Face-down → Flip (reveal) → Swap (accept_alt) → Re-roll + CSRF check
  const getRider1 = await app.fetch(new Request('http://localhost/rider'));
  const html1 = await getRider1.text();
  assert.ok(html1.includes("Flip Today's Quest"), 'Initial morning state should show face-down Mystery Card');
  assert.ok(html1.includes('1,500') && html1.includes('2,500'), 'Rider view should show 1,500–2,500 range');

  const sess1 = mergeCookies(getSetCookies(getRider1));
  const csrf = sess1.jar.finatrack_csrf;
  assert.ok(csrf, 'Expected CSRF cookie from GET /rider');

  // Missing CSRF blocked
  const badCsrf = await app.fetch(
    new Request('http://localhost/rider/daily-quest/reroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: sess1.header,
        Origin: 'http://localhost',
      },
      body: 'action=reveal&redirect_to=/rider',
    })
  );
  assert.strictEqual(badCsrf.status, 403, 'Missing CSRF must return 403');

  // Flip (reveal) on /rider
  const revealRes = await app.fetch(
    new Request('http://localhost/rider/daily-quest/reroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: sess1.header,
        Origin: 'http://localhost',
      },
      body: new URLSearchParams({ action: 'reveal', redirect_to: '/rider', _csrf: csrf }).toString(),
    })
  );
  assert.strictEqual(revealRes.status, 303);
  assert.ok(decodeURIComponent(revealRes.headers.get('location') || '').includes('Card flipped!'));
  const sess2 = mergeCookies(getSetCookies(revealRes), sess1.jar);

  const getRider2 = await app.fetch(new Request('http://localhost/rider', { headers: { Cookie: sess2.header } }));
  const html2 = await getRider2.text();
  assert.ok(html2.includes('Peek Weekly Deck'), 'Revealed card should display weekly deck toggle');

  // Accept alternate swap with exact-shilling mysterious value
  const altRes = await app.fetch(
    new Request('http://localhost/rider/daily-quest/reroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: sess2.header,
        Origin: 'http://localhost',
      },
      body: new URLSearchParams({ action: 'accept_alt', alt_gross: '2347', redirect_to: '/rider', _csrf: csrf }).toString(),
    })
  );
  assert.strictEqual(altRes.status, 303);
  assert.ok(decodeURIComponent(altRes.headers.get('location') || '').includes('Swapped!'));
  const sess3 = mergeCookies(getSetCookies(altRes), sess2.jar);

  // Home dashboard reflects revealed exact-shilling target
  const getHome = await app.fetch(new Request('http://localhost/', { headers: { Cookie: sess3.header } }));
  const homeHtml = await getHome.text();
  assert.ok(homeHtml.includes('id="home-morning-quest-banner"') && homeHtml.includes('2,347'), 'Home banner should show swapped Ksh 2,347 target');

  console.log('✅ 8. Route integration (face-down → flip → swap → home banner + CSRF) verified');
  console.log('🎉 ALL SMART MYSTERY DECK TESTS PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ Smart Mystery Deck test failed:', err);
  process.exit(1);
});
