import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../index';
import {
  sanitizeAlarmTime,
  buildRiderAlarmsIcs,
  parseEarningsScreenshotText,
  computeRemainingAfterScan,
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
  assert.ok(swContent.includes('finatrack-v25'), 'sw.js cache version should be bumped to finatrack-v25');
  console.log('✅ 9. Rendered /rider HTML + static/sw.js alarm checks passed');

  console.log('🎉 ALL RIDER PWA ALARM & TEMPORARY OCR SCANNER TESTS PASSED 100%!');
}

runTests().catch((err) => {
  console.error('❌ RiderTools Test Failed:', err);
  process.exit(1);
});
