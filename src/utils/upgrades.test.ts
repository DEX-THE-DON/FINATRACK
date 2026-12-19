import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../index';
import { getSupabaseClient } from '../db/supabase';
import { generateWebhookToken } from '../routes/webhook';
import { computeDailyQuest, computeQuestStreakAndChest } from './dailyQuest';
import { loadUserPreferences, saveUserPreferences } from './userPrefs';

process.env.SESSION_SECRET = 'finatrack-upgrades-test-secret-0123456789';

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
  console.log('🚀 RUNNING ALL 6 UPGRADES & AUTOMATIONS TESTS...');
  const supabase = getSupabaseClient();
  const secret = process.env.SESSION_SECRET!;

  // 1. M-Pesa / Bank Auto-Logger Webhook: auth, parsing, balance update, dedup, rotation
  const noTokRes = await app.fetch(
    new Request('http://localhost/api/mpesa/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sms: 'TEST001 Confirmed. You have received Ksh250.00 from JOHN DOE 0712345678 on 20/12/26 at 10:00 AM New M-PESA balance is Ksh500.00.' }),
    })
  );
  assert.strictEqual(noTokRes.status, 403, 'Missing webhook token header must be blocked by CSRF guard (403)');

  const badTokRes = await app.fetch(
    new Request('http://localhost/api/mpesa/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Finatrack-Webhook-Token': 'invalid-token' },
      body: JSON.stringify({ sms: 'hello' }),
    })
  );
  assert.strictEqual(badTokRes.status, 401, 'Invalid webhook token must return 401');

  const whUserId = 'wh-test-user-001';
  await supabase.from('accounts').insert({
    user_id: whUserId,
    name: 'M-Pesa Test Wallet',
    account_type: 'MOBILE',
    balance: 1000,
  });
  await saveUserPreferences(supabase, whUserId, { webhook_nonce: 1 });
  const validToken = await generateWebhookToken(whUserId, 1, secret);
  const sampleSms = 'UHK998877Z Confirmed. You have received Ksh1,250.00 from UBER KENYA on 20/12/26 at 11:30 AM New M-PESA balance is Ksh2,250.00.';

  const okRes = await app.fetch(
    new Request('http://localhost/api/mpesa/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Finatrack-Webhook-Token': validToken },
      body: JSON.stringify({ sms: sampleSms }),
    })
  );
  assert.strictEqual(okRes.status, 200, 'Valid HMAC webhook token must succeed without browser CSRF');
  const okJson = (await okRes.json()) as any;
  assert.strictEqual(okJson.ok, true);
  assert.strictEqual(okJson.imported, 1);

  // Verify account balance updated
  const { data: accRows } = await supabase.from('accounts').select('*').eq('user_id', whUserId);
  const testAcc = (accRows || []).find((a: any) => a.name === 'M-Pesa Test Wallet');
  assert.strictEqual(Number(testAcc?.balance || 0), 2250, 'Account balance must increase by 1250');

  // Dedup retry
  const dupRes = await app.fetch(
    new Request('http://localhost/api/mpesa/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Finatrack-Webhook-Token': validToken },
      body: JSON.stringify({ sms: sampleSms }),
    })
  );
  assert.strictEqual(dupRes.status, 200);
  const dupJson = (await dupRes.json()) as any;
  assert.strictEqual(dupJson.imported, 0);
  assert.strictEqual(dupJson.skipped, 1, 'Duplicate M-Pesa receipt code must be skipped');

  // Rotate nonce -> old token rejected
  await saveUserPreferences(supabase, whUserId, { webhook_nonce: 2 });
  const rotatedRes = await app.fetch(
    new Request('http://localhost/api/mpesa/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Finatrack-Webhook-Token': validToken },
      body: JSON.stringify({ sms: sampleSms }),
    })
  );
  assert.strictEqual(rotatedRes.status, 401, 'Rotated webhook token must be rejected with 401');
  console.log('✅ 1. M-Pesa / Bank Auto-Logger Webhook (401, parse, balance, dedup, rotation) verified');

  // 2. Permissions-Policy + Voice Mic + Live Shift Card + Streak Strip + Pairing Panel
  const homeRes = await app.fetch(new Request('http://localhost/'));
  assert.ok((homeRes.headers.get('permissions-policy') || '').includes('microphone=(self)'), 'Permissions-Policy must allow microphone=(self)');
  const homeHtml = await homeRes.text();
  assert.ok(homeHtml.includes('startVoiceSmartEntry'), 'Home view must include Voice Mic helper');
  assert.ok(homeHtml.includes('id="android-webhook-pair-panel"'), 'Home view must include Android webhook pairing panel');

  const riderRes = await app.fetch(new Request('http://localhost/rider'));
  const riderHtml = await riderRes.text();
  assert.ok(riderHtml.includes('startVoiceSmartEntry'), 'Rider view must include Voice Mic helper');
  assert.ok(riderHtml.includes('id="live-shift-card"'), 'Rider view must include Live On-Road Shift Mode card');
  assert.ok(riderHtml.includes('id="quest-streak-chest-strip"'), 'Rider view must include Streak & Weekly Chest strip');
  assert.ok(riderHtml.includes('Exact Mystery'), 'Rider view must offer Exact Mystery option');

  const traderRes = await app.fetch(new Request('http://localhost/trader'));
  const traderHtml = await traderRes.text();
  assert.ok(traderHtml.includes('startVoiceSmartEntry'), 'Trader view must include Voice Mic helper');
  assert.ok(traderHtml.includes('id="trader-mystery-quest-card"'), 'Trader view must include Mystery Sales Deck card');
  console.log('✅ 2. Permissions-Policy, Voice Mic, Live Shift Mode, Streak Strip & Pairing Panel verified');

  // 3. Service worker nudge handlers
  const swPath = path.resolve(process.cwd(), 'static/sw.js');
  const swContent = fs.readFileSync(swPath, 'utf8');
  assert.ok(swContent.includes('notificationclick'), 'sw.js must listen for notificationclick');
  assert.ok(swContent.includes('SHOW_NUDGE'), 'sw.js must handle SHOW_NUDGE messages');
  console.log('✅ 3. Service worker notificationclick & SHOW_NUDGE verified');

  // 4. computeQuestStreakAndChest (streak, rest-day freeze, chest tiers, 15% treat)
  const todayIso = '2026-12-19'; // Saturday
  const baseQuest = computeDailyQuest({
    todayIso,
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'streak-user-1',
    workDaysPerWeek: 6,
  });
  const hitAllLogs = baseQuest.weekDeck.map((d) => ({
    date: d.dateIso,
    total_earned: d.grossTargetKes + 200,
    fuel_cost: 400,
    food_spent: 150,
    airtime_spent: 50,
  }));
  const goldChest = computeQuestStreakAndChest({
    todayIso,
    riderLogs: hitAllLogs,
    restDays: [],
    dailyQuest: baseQuest,
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'streak-user-1',
  });
  assert.strictEqual(goldChest.chestTier, 'GOLD_LEGEND', 'Hitting all deck cards should unlock GOLD_LEGEND chest');
  assert.ok(goldChest.currentStreakDays >= 6, `Expected streak >= 6, got ${goldChest.currentStreakDays}`);
  assert.ok(goldChest.bonusCreditsEarned >= 1, 'Expected Boss/Jackpot bonus credit');
  assert.ok(goldChest.guiltFreeTreatKes > 0, 'Expected 15% guilt-free treat budget > 0');
  assert.strictEqual(goldChest.guiltFreeTreatKes + goldChest.wealthLockKes, goldChest.weeklySurplusAboveBaseKes);

  // Bronze & rest-day freeze check
  const twoHitLogs = [
    { date: baseQuest.weekDeck[5].dateIso, total_earned: baseQuest.weekDeck[5].grossTargetKes + 50, fuel_cost: 400, food_spent: 150, airtime_spent: 50 },
    { date: baseQuest.weekDeck[3].dateIso, total_earned: baseQuest.weekDeck[3].grossTargetKes + 50, fuel_cost: 400, food_spent: 150, airtime_spent: 50 },
  ];
  const frozenBronze = computeQuestStreakAndChest({
    todayIso,
    riderLogs: twoHitLogs,
    restDays: [baseQuest.weekDeck[4].dateIso],
    dailyQuest: baseQuest,
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'streak-user-1',
  });
  assert.strictEqual(frozenBronze.chestTier, 'BRONZE', '2 cards hit should unlock BRONZE chest');
  assert.strictEqual(frozenBronze.frozenRestDaysCount, 1, 'Rest day must freeze streak instead of breaking it');
  assert.strictEqual(frozenBronze.currentStreakDays, 2, 'Streak across 1 frozen rest day should be 2');

  const lockedChest = computeQuestStreakAndChest({
    todayIso,
    riderLogs: [],
    restDays: [],
    dailyQuest: baseQuest,
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'streak-user-1',
  });
  assert.strictEqual(lockedChest.chestTier, 'LOCKED');
  assert.strictEqual(lockedChest.guiltFreeTreatKes, 0);

  const silverLogs = baseQuest.weekDeck.slice(0, 4).map((d) => ({
    date: d.dateIso,
    total_earned: d.grossTargetKes + 10,
    fuel_cost: 400,
    food_spent: 150,
    airtime_spent: 50,
  }));
  const silverChest = computeQuestStreakAndChest({
    todayIso,
    riderLogs: silverLogs,
    restDays: [],
    dailyQuest: baseQuest,
    baseNetFloorKes: 1000,
    fixedExpensesKes: 700,
    userSeed: 'streak-user-1',
  });
  assert.strictEqual(silverChest.chestTier, 'SILVER', '4 of 6 cards hit should unlock SILVER chest');
  console.log('✅ 4. Streak, rest-day freeze, chest tiers (LOCKED/BRONZE/SILVER/GOLD_LEGEND) & 15% treat verified');

  // 5. Supabase schema RLS + user_preferences persistence & isolation
  const schemaPath = path.resolve(process.cwd(), 'supabase/schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  assert.ok(
    schemaSql.includes('ALTER TABLE user_preferences FORCE ROW LEVEL SECURITY;'),
    'schema.sql must enforce FORCE ROW LEVEL SECURITY on user_preferences'
  );
  await saveUserPreferences(supabase, 'pref-user-a', { strict_saver_json: { net_floor_kes: 1400 } });
  await saveUserPreferences(supabase, 'pref-user-b', { strict_saver_json: { net_floor_kes: 2200 } });
  const prefA = await loadUserPreferences(supabase, 'pref-user-a');
  const prefB = await loadUserPreferences(supabase, 'pref-user-b');
  assert.strictEqual(prefA?.strict_saver_json?.net_floor_kes, 1400);
  assert.strictEqual(prefB?.strict_saver_json?.net_floor_kes, 2200);
  console.log('✅ 5. user_preferences FORCE ROW LEVEL SECURITY & tenant isolation verified');

  // 6. Trader Mystery Sales Deck CSRF & exact-shilling reveal/reroll
  const traderSess = mergeCookies(getSetCookies(traderRes));
  const traderCsrf = traderSess.jar.finatrack_csrf;
  assert.ok(traderCsrf, 'Expected CSRF cookie from GET /trader');

  const traderBadCsrf = await app.fetch(
    new Request('http://localhost/trader/daily-quest/reroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: traderSess.header,
        Origin: 'http://localhost',
      },
      body: 'action=reveal&redirect_to=/trader',
    })
  );
  assert.strictEqual(traderBadCsrf.status, 403, 'Missing CSRF on /trader/daily-quest/reroll must return 403');

  const traderReveal = await app.fetch(
    new Request('http://localhost/trader/daily-quest/reroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: traderSess.header,
        Origin: 'http://localhost',
      },
      body: new URLSearchParams({ action: 'reveal', redirect_to: '/trader', _csrf: traderCsrf }).toString(),
    })
  );
  assert.strictEqual(traderReveal.status, 303);
  const revealLoc = decodeURIComponent(traderReveal.headers.get('location') || '');
  const revealedMatch = revealLoc.match(/Ksh ([\d,]+)/);
  assert.ok(revealedMatch, `Expected revealed Trader amount in redirect toast, got: ${revealLoc}`);
  const revealedVal = parseInt(revealedMatch![1].replace(/,/g, ''), 10);
  assert.notStrictEqual(revealedVal % 5, 0, `Trader mystery target ${revealedVal} should not end in 0 or 5`);

  const traderSess2 = mergeCookies(getSetCookies(traderReveal), traderSess.jar);
  const traderReroll = await app.fetch(
    new Request('http://localhost/trader/daily-quest/reroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: traderSess2.header,
        Origin: 'http://localhost',
      },
      body: new URLSearchParams({ action: 'reroll', redirect_to: '/trader', _csrf: traderCsrf }).toString(),
    })
  );
  assert.strictEqual(traderReroll.status, 303);
  const rerollLoc = decodeURIComponent(traderReroll.headers.get('location') || '');
  const rerollMatch = rerollLoc.match(/Ksh ([\d,]+)/);
  assert.ok(rerollMatch, `Expected rerolled Trader amount in redirect toast, got: ${rerollLoc}`);
  const rerollVal = parseInt(rerollMatch![1].replace(/,/g, ''), 10);
  assert.notStrictEqual(rerollVal, revealedVal, 'Trader reroll must pick a different sales target');
  assert.notStrictEqual(rerollVal % 5, 0, `Trader reroll target ${rerollVal} should not end in 0 or 5`);
  console.log(`✅ 6. Trader Mystery Sales Deck (CSRF + exact-shilling reveal Ksh ${revealedVal} → reroll Ksh ${rerollVal}) verified`);

  console.log('🎉 ALL 6 UPGRADES & AUTOMATIONS TESTS PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ Upgrades test failed:', err);
  process.exit(1);
});
