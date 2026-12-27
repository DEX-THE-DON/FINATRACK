import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../index';
import {
  sanitizeAlarmTime,
  buildRiderAlarmsIcs,
  parseEarningsScreenshotText,
  computeRemainingAfterScan,
  computeBestHoursAndDays,
  computeFuelEfficiencyDrift,
  buildObligationsAlarmsIcs,
  buildWeeklyHustleScorecard,
  formatScorecardWeekLabel,
} from './riderTools';

async function runTests() {
  console.log('🧪 RUNNING RIDER PWA ALARM & TEMPORARY OCR SCANNER TESTS...');

  // 1. Time sanitization
  assert.strictEqual(sanitizeAlarmTime('06:30', '07:00'), '06:30');
  assert.strictEqual(sanitizeAlarmTime('7:05', '07:00'), '07:05');
  assert.strictEqual(sanitizeAlarmTime('25:99', '07:00'), '07:00');
  assert.strictEqual(sanitizeAlarmTime('07:00\r\nEvil:1', '07:00'), '07:00');
  console.log('✅ 1. sanitizeAlarmTime passed');

  // 2. OCR Parser: Uber Driver multi-number screenshot (must pick Today's Earnings over Cash Collected / Wallet / Owed)
  const uberText = `
    Uber Driver
    Today's earnings
    KES 1,450.00
    6 trips completed
    Cash collected: KES 900.00
    Wallet Balance: KES 3,200.00
    Commission owed: KES 350.00
    Daily limit: KES 4,000.00
    21/12/26 14:35
  `;
  const uberRes = parseEarningsScreenshotText(uberText);
  assert.strictEqual(uberRes.platform, 'Uber', `Expected Uber, got ${uberRes.platform}`);
  assert.strictEqual(uberRes.grossKes, 1450, `Expected 1450, got ${uberRes.grossKes}`);
  assert.strictEqual(uberRes.tripsCount, 6, `Expected 6 trips, got ${uberRes.tripsCount}`);
  assert.strictEqual(uberRes.confidence, 'HIGH', `Expected HIGH confidence, got ${uberRes.confidence}`);
  console.log('✅ 2. Uber Driver OCR parsed accurately:', { platform: uberRes.platform, gross: uberRes.grossKes, trips: uberRes.tripsCount });

  // 3. OCR Parser: Bolt Driver with multi-line label & value + OCR quirk
  const boltText = `
    Bolt Driver
    Earnings today
    K5h 2,180.50
    8 rides
    Fee -KES 310.00
    Payout KES 1,800.00
    0712345678
  `;
  const boltRes = parseEarningsScreenshotText(boltText);
  assert.strictEqual(boltRes.platform, 'Bolt', `Expected Bolt, got ${boltRes.platform}`);
  assert.strictEqual(boltRes.grossKes, 2180.5, `Expected 2180.5, got ${boltRes.grossKes}`);
  assert.strictEqual(boltRes.tripsCount, 8, `Expected 8 rides, got ${boltRes.tripsCount}`);
  console.log('✅ 3. Bolt Driver OCR (K5h quirk + negative fee ignored) passed:', boltRes.grossKes);

  // 4. OCR Parser: Glovo courier screenshot
  const glovoText = `
    Glovo Courier
    Total Shift Earnings: Ksh 980
    4 deliveries
    Balance: Ksh 5,400
  `;
  const glovoRes = parseEarningsScreenshotText(glovoText);
  assert.strictEqual(glovoRes.platform, 'Glovo');
  assert.strictEqual(glovoRes.grossKes, 980);
  assert.strictEqual(glovoRes.tripsCount, 4);
  console.log('✅ 4. Glovo OCR parsed accurately:', glovoRes.grossKes);

  // 5. OCR Parser: M-Pesa received message
  const mpesaText = `
    UHK1234567 Confirmed. You have received Ksh1,200.00 from BOLT OPERATIONS on 21/12/26 at 2:10 PM.
    New M-PESA balance is Ksh6,540.00. Transaction cost, Ksh0.00.
  `;
  const mpesaRes = parseEarningsScreenshotText(mpesaText);
  assert.strictEqual(mpesaRes.platform, 'M-Pesa');
  assert.strictEqual(mpesaRes.grossKes, 1200, `Expected 1200 over balance 6540, got ${mpesaRes.grossKes}`);
  console.log('✅ 5. M-Pesa OCR preferred received amount over balance:', mpesaRes.grossKes);

  // 6. computeRemainingAfterScan (REPLACE & ADD + crushed surplus)
  const rep = computeRemainingAfterScan(1450, 1870, 500, 'REPLACE');
  assert.strictEqual(rep.newGrossKes, 1450);
  assert.strictEqual(rep.remainingKes, 420);
  assert.strictEqual(rep.isCrushed, false);

  const add = computeRemainingAfterScan(600, 1870, 1450, 'ADD');
  assert.strictEqual(add.newGrossKes, 2050);
  assert.strictEqual(add.remainingKes, 0);
  assert.strictEqual(add.surplusKes, 180);
  assert.strictEqual(add.isCrushed, true);
  assert.strictEqual(add.progressPct, 100);
  console.log('✅ 6. computeRemainingAfterScan REPLACE/ADD passed');

  // 7. ICS Alarm generator + CRLF sanitization + off-day exclusion
  const ics = buildRiderAlarmsIcs({
    amTime: '06:30',
    midTime: '13:30',
    pmTime: '21:00',
    preferredOffDay: 'TUESDAY',
    targetKes: 1950,
    baseUrl: 'https://finatrack.pages.dev/rider#morning-quest-card\r\nINJECTED:BAD',
  });
  assert.ok(ics.includes('BEGIN:VCALENDAR'), 'Must start VCALENDAR');
  assert.ok(ics.includes('ACTION:AUDIO'), 'Must include AUDIO VALARM');
  assert.ok(ics.includes('ACTION:DISPLAY'), 'Must include DISPLAY VALARM');
  assert.ok(ics.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,TH,FR,SA,SU'), 'TUESDAY must be excluded from BYDAY');
  assert.ok(ics.includes('T063000'), 'AM time 06:30 missing');
  assert.ok(ics.includes('T133000'), 'Mid time 13:30 missing');
  assert.ok(ics.includes('T210000'), 'PM time 21:00 missing');
  assert.ok(!ics.includes('\r\nINJECTED:BAD'), 'CRLF injection must be stripped');
  console.log('✅ 7. buildRiderAlarmsIcs RFC 5545 + off-day + CRLF safety passed');

  // 8. Route test: GET /rider/alarms.ics
  const icsRes = await app.fetch(new Request('http://localhost/rider/alarms.ics?am=06:30&mid=13:30&pm=21:00&off=TUESDAY&target=2100'));
  assert.strictEqual(icsRes.status, 200, 'GET /rider/alarms.ics must return 200');
  assert.ok((icsRes.headers.get('content-type') || '').includes('text/calendar'), 'Content-Type must be text/calendar');
  assert.ok((icsRes.headers.get('content-disposition') || '').includes('finatrack-alarms.ics'), 'Attachment filename missing');
  const icsBody = await icsRes.text();
  assert.ok(icsBody.includes('BEGIN:VALARM'), 'Route ICS body must contain VALARM');
  assert.ok(icsBody.includes('BYDAY=MO,WE,TH,FR,SA,SU'), 'Route ICS must exclude TUESDAY');
  console.log('✅ 8. GET /rider/alarms.ics route passed');

  // 9. Rendered /rider HTML check + sw.js alarm options check
  const riderRes = await app.fetch(new Request('http://localhost/rider'));
  assert.strictEqual(riderRes.status, 200, 'GET /rider must return 200');
  const riderHtml = await riderRes.text();
  assert.ok(riderHtml.includes('id="rider-alarm-panel"'), 'Alarm panel missing on /rider');
  assert.ok(riderHtml.includes('id="alarm-ics-download-link"'), 'ICS download link missing on /rider');
  assert.ok(riderHtml.includes('id="rider-alarm-ring-modal"'), 'In-page alarm ring modal missing on /rider');
  assert.ok(riderHtml.includes('id="live-shift-ocr-file"'), 'Temporary screenshot file input missing on /rider');
  assert.ok(riderHtml.includes('id="live-shift-ocr-camera"'), 'Temporary camera input missing on /rider');
  assert.ok(riderHtml.includes('handleLiveShiftScanFile'), 'handleLiveShiftScanFile missing on /rider');

  const swPath = path.resolve(process.cwd(), 'static/sw.js');
  const swContent = fs.readFileSync(swPath, 'utf8');
  assert.ok(swContent.includes('requireInteraction: true'), 'sw.js must set requireInteraction: true');
  assert.ok(swContent.includes('vibrate:'), 'sw.js must include vibrate pattern');
  assert.ok(swContent.includes("action: 'snooze'"), 'sw.js must include snooze action');
  assert.ok(swContent.includes('finatrack-v26'), 'sw.js cache version should be bumped to finatrack-v26');
  assert.ok(swContent.includes('/share-target') && swContent.includes('/_share_tmp/latest'), 'sw.js must handle Share Target ephemerally');
  console.log('✅ 9. Rendered /rider HTML + static/sw.js alarm & share checks passed');

  // 10. Best Hours & Best Days Intelligence
  const histShifts = [
    { date: '2026-12-15', start_time: '11:00', end_time: '15:00', total_earned: 800, fuel_cost: 150, food_spent: 50, airtime_spent: 0, platform: 'Uber', kilometers: 40 }, // Tue Midday: net 600 / 4h = 150/hr
    { date: '2026-12-18', start_time: '16:00', end_time: '20:00', total_earned: 1800, fuel_cost: 300, food_spent: 100, airtime_spent: 0, platform: 'Bolt', kilometers: 50 }, // Fri Evening: net 1400 / 4h = 350/hr
    { date: '2026-12-19', start_time: '17:00', end_time: '21:00', total_earned: 1700, fuel_cost: 280, food_spent: 100, airtime_spent: 20, platform: 'Bolt', kilometers: 45 }, // Sat Evening: net 1300 / 4h = 325/hr
  ];
  const bestRep = computeBestHoursAndDays(histShifts);
  assert.strictEqual(bestRep.bestDay?.day, 'Friday');
  assert.strictEqual(bestRep.slowestDay?.day, 'Tuesday');
  assert.strictEqual(bestRep.bestWindow?.window, 'Evening Peak (4pm–9pm)');
  assert.strictEqual(bestRep.topPlatformByHr?.platform, 'Bolt');
  assert.strictEqual(bestRep.topPlatformByKm?.platform, 'Bolt');
  console.log('✅ 10. computeBestHoursAndDays passed:', bestRep.bestDay?.day, bestRep.bestWindow?.window, bestRep.topPlatformByHr?.platform);

  // 11. Fuel / Battery Efficiency Drift Alert
  const alertLogs = [
    { date: '2026-12-01', kilometers: 100, fuel_cost: 400 }, // 4.00
    { date: '2026-12-02', kilometers: 100, fuel_cost: 410 }, // 4.10
    { date: '2026-12-03', kilometers: 100, fuel_cost: 390 }, // 3.90
    { date: '2026-12-04', kilometers: 100, fuel_cost: 520 }, // 5.20
    { date: '2026-12-05', kilometers: 100, fuel_cost: 540 }, // 5.40
    { date: '2026-12-06', kilometers: 100, fuel_cost: 530 }, // 5.30
  ];
  const driftAlert = computeFuelEfficiencyDrift(alertLogs, 'PETROL');
  assert.strictEqual(driftAlert.status, 'ALERT', `Expected ALERT, got ${driftAlert.status}`);
  assert.ok(driftAlert.driftPct >= 25, `Expected drift >= 25%, got ${driftAlert.driftPct}`);

  const improvedLogs = [
    { date: '2026-12-01', kilometers: 100, fuel_cost: 520 },
    { date: '2026-12-02', kilometers: 100, fuel_cost: 500 },
    { date: '2026-12-03', kilometers: 100, fuel_cost: 410 },
    { date: '2026-12-04', kilometers: 100, fuel_cost: 390 },
  ];
  const driftImp = computeFuelEfficiencyDrift(improvedLogs, 'ELECTRIC');
  assert.strictEqual(driftImp.status, 'IMPROVED', `Expected IMPROVED, got ${driftImp.status}`);
  assert.strictEqual(computeFuelEfficiencyDrift([{ date: '2026-12-01', kilometers: 50, fuel_cost: 200 }]).status, 'INSUFFICIENT_DATA');
  console.log('✅ 11. computeFuelEfficiencyDrift (ALERT / IMPROVED / INSUFFICIENT_DATA) passed');

  // 12. Obligations Alarms .ics (Bills, Loans, Payday, Trader + CRLF safety)
  const obIcs = buildObligationsAlarmsIcs({
    bills: [{ name: 'House Rent\r\nBAD:1', amount: 12000, due_day: 5 }],
    loans: [{ name: 'Stima SACCO', remaining: 5000, due_date: '2026-12-28', debt_type: 'I_OWE' }],
    paydayDay: 25,
    traderMode: true,
    baseUrl: 'https://finatrack.pages.dev/',
  });
  assert.ok(obIcs.includes('RRULE:FREQ=MONTHLY;BYMONTHDAY=5'), 'Bill BYMONTHDAY=5 missing');
  assert.ok(obIcs.includes('TRIGGER:-P2D'), '2-day early warning VALARM missing');
  assert.ok(obIcs.includes('Payday Waterfall Ritual'), 'Payday ritual event missing');
  assert.ok(obIcs.includes('Marikiti Restock Prep'), 'Trader restock alarm missing');
  assert.ok(!obIcs.includes('\r\nBAD:1'), 'CRLF injection must be stripped');
  console.log('✅ 12. buildObligationsAlarmsIcs passed');

  // 13. Weekly Hustle Scorecard (Full & Privacy-Safe) + ISO Week Label + Uber Eats channel detection
  assert.strictEqual(formatScorecardWeekLabel('2026-12-21'), 'Week 52 • Dec 21–27, 2026');
  assert.strictEqual(formatScorecardWeekLabel('2026-12-28'), 'Week 53 • Dec 28–Jan 3, 2027');

  const uberEatsBest = computeBestHoursAndDays([
    { date: '2026-12-21', start_time: '08:00', end_time: '16:00', total_earned: 2500, fuel_cost: 400, food_spent: 150, airtime_spent: 50, kilometers: 90, channel: 'UBER_DELIVERY' },
    { date: '2026-12-22', start_time: '08:00', end_time: '16:00', total_earned: 2800, fuel_cost: 400, food_spent: 150, airtime_spent: 50, kilometers: 95, channel: 'UBER_DELIVERY_EV' },
  ]);
  assert.strictEqual(uberEatsBest.topPlatformByHr?.platform, 'Uber Eats', `Expected Uber Eats from channel, got ${uberEatsBest.topPlatformByHr?.platform}`);

  const sc = buildWeeklyHustleScorecard({
    weekLabel: formatScorecardWeekLabel('2026-12-21'),
    shiftsCount: 5,
    workDaysPerWeek: 6,
    daysWorkedIn7: 5,
    totalGrossKes: 11200,
    totalNetKes: 7400,
    todayGrossKes: 3645,
    todayNetKes: 2595,
    totalKm: 420,
    avgNetPerHr: 290,
    bestDayLabel: 'Fri',
    bestDayNetKes: 2100,
    topPlatform: uberEatsBest.topPlatformByHr?.platform || 'Uber Eats',
    streakDays: 5,
    chestLabel: 'Silver Chest',
    chestIcon: '🥈',
    cardsHit: 5,
    totalCards: 6,
  });
  assert.ok(sc.fullText.includes('Week 52 • Dec 21–27, 2026'));
  assert.ok(sc.fullText.includes('Ksh 11,200') && sc.fullText.includes('Today: Ksh 3,645'));
  assert.ok(sc.fullText.includes('Ksh 7,400') && sc.fullText.includes('Today: Ksh 2,595'));
  assert.ok(sc.fullText.includes('Uber Eats') && sc.fullText.includes('5/6 work days (5/7)'));
  assert.ok(sc.privacyText.includes('[Hidden]') && !sc.privacyText.includes('11,200') && !sc.privacyText.includes('7,400'));
  assert.ok(sc.privacyText.includes('Silver Chest') && sc.privacyText.includes('5d streak'));
  console.log('✅ 13. buildWeeklyHustleScorecard (ISO week, today/week, Uber Eats & privacy) passed');

  // 14. New HTTP Routes, Manifest & Cross-Hub HTML Checks
  for (const ep of ['/finance/alarms.ics', '/salaried/alarms.ics', '/trader/alarms.ics']) {
    const r = await app.fetch(new Request(`http://localhost${ep}`));
    assert.strictEqual(r.status, 200, `${ep} must return 200`);
    assert.ok((r.headers.get('content-type') || '').includes('text/calendar'), `${ep} must return text/calendar`);
    const body = await r.text();
    assert.ok(body.includes('BEGIN:VCALENDAR') && body.includes('BEGIN:VALARM'), `${ep} must emit valid VCALENDAR/VALARM`);
  }

  const shareRes = await app.fetch(new Request('http://localhost/share-target?text=fuel+500'));
  assert.strictEqual(shareRes.status, 303);
  assert.ok((shareRes.headers.get('location') || '').includes('shared_text=fuel%20500'), 'GET /share-target must forward shared_text');

  const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'static/manifest.json'), 'utf8'));
  assert.ok(manifest.share_target && manifest.share_target.action === '/share-target', 'manifest share_target missing');
  assert.strictEqual(manifest.shortcuts.length, 4, 'manifest should expose 4 home screen shortcuts');

  const homeHtml = await (await app.fetch(new Request('http://localhost/'))).text();
  assert.ok(homeHtml.includes('id="finance-alarms-ics-btn"'), 'Finance alarms.ics button missing');
  const salHtml = await (await app.fetch(new Request('http://localhost/salaried'))).text();
  assert.ok(salHtml.includes('id="salaried-alarms-ics-btn"'), 'Salaried alarms.ics button missing');
  const trdHtml = await (await app.fetch(new Request('http://localhost/trader'))).text();
  assert.ok(trdHtml.includes('id="trader-alarms-ics-btn"') && trdHtml.includes('id="trader-ocr-file"'), 'Trader alarms.ics or OCR scanner missing');
  assert.ok(riderHtml.includes('id="rider-road-intelligence-card"') && riderHtml.includes('id="weekly-scorecard-preview"'), 'Rider intelligence/scorecard card missing');
  console.log('✅ 14. Cross-hub alarms.ics routes, Share Target, 4 shortcuts & HTML checks passed');

  console.log('🎉 ALL RIDER PWA ALARM & TEMPORARY OCR SCANNER TESTS PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ RiderTools Test Failed:', err);
  process.exit(1);
});
