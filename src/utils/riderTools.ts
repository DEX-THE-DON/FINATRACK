// ==============================================================================
// FINATRACK — RIDER PWA ALARM & TEMPORARY SCREENSHOT OCR UTILITIES
// 1. Pure RFC 5545 .ics phone alarm/reminder generator (with AUDIO + DISPLAY VALARM)
// 2. Pure on-device earnings screenshot OCR parser (Uber/Bolt/Glovo/Little/M-Pesa)
// 3. Remaining target calculator after a scanned gross total
// ==============================================================================

export interface ScreenshotAmountCandidate {
  amount: number;
  label: string;
  score: number;
}

export interface ScreenshotScanResult {
  platform: 'Uber' | 'Bolt' | 'Glovo' | 'Little' | 'M-Pesa' | 'Detected';
  grossKes: number | null;
  tripsCount: number | null;
  candidates: ScreenshotAmountCandidate[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface RiderAlarmsIcsOptions {
  amTime?: string;
  midTime?: string;
  pmTime?: string;
  preferredOffDay?: string;
  targetKes?: number;
  baseUrl?: string;
}

export interface RemainingAfterScanResult {
  newGrossKes: number;
  remainingKes: number;
  surplusKes: number;
  isCrushed: boolean;
  progressPct: number;
}

const WEEKDAY_TO_BYDAY: Array<{ key: string; code: string }> = [
  { key: 'MONDAY', code: 'MO' },
  { key: 'TUESDAY', code: 'TU' },
  { key: 'WEDNESDAY', code: 'WE' },
  { key: 'THURSDAY', code: 'TH' },
  { key: 'FRIDAY', code: 'FR' },
  { key: 'SATURDAY', code: 'SA' },
  { key: 'SUNDAY', code: 'SU' },
];

/**
 * Strictly validates 24-hour HH:MM alarm time strings; falls back cleanly otherwise.
 */
export function sanitizeAlarmTime(raw: string | undefined, fallback: string): string {
  const s = String(raw || '').trim();
  const match = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallback;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function escapeIcsText(raw: string): string {
  return String(raw || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .trim();
}

function sanitizeSafeUrl(raw: string | undefined): string {
  const fallback = 'https://finatrack.pages.dev/rider#morning-quest-card';
  const s = String(raw || '').replace(/[\r\n]+/g, '').trim();
  if (!s) return fallback;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // fall through
  }
  return fallback;
}

function buildByDayList(preferredOffDay?: string): string {
  const off = String(preferredOffDay || '').trim().toUpperCase();
  const validOff = WEEKDAY_TO_BYDAY.some((d) => d.key === off);
  const active = validOff ? WEEKDAY_TO_BYDAY.filter((d) => d.key !== off) : WEEKDAY_TO_BYDAY;
  return active.map((d) => d.code).join(',');
}

function formatIcsLocalDateTime(baseDate: Date, hhmm: string): string {
  const [hh, mm] = hhmm.split(':');
  const y = baseDate.getFullYear();
  const m = String(baseDate.getMonth() + 1).padStart(2, '0');
  const d = String(baseDate.getDate()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}00`;
}

function formatIcsUtcStamp(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  const ss = String(now.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

/**
 * Generates an RFC 5545 .ics calendar file containing 3 recurring rider alarm reminders
 * with both AUDIO and DISPLAY VALARM entries so phones ring offline even when the PWA is closed.
 */
export function buildRiderAlarmsIcs(opts: RiderAlarmsIcsOptions = {}): string {
  const amTime = sanitizeAlarmTime(opts.amTime, '07:00');
  const midTime = sanitizeAlarmTime(opts.midTime, '14:00');
  const pmTime = sanitizeAlarmTime(opts.pmTime, '20:30');
  const byDay = buildByDayList(opts.preferredOffDay);
  const safeBaseUrl = sanitizeSafeUrl(opts.baseUrl);
  const targetNum = Number(opts.targetKes);
  const targetNote = Number.isFinite(targetNum) && targetNum > 0
    ? ` Today's reference target: Ksh ${Math.round(targetNum).toLocaleString()}.`
    : '';

  const now = new Date();
  const dtStamp = formatIcsUtcStamp(now);
  const events = [
    {
      uid: `finatrack-am-${amTime.replace(':', '')}@finatrack.app`,
      time: amTime,
      summary: 'FinaTrack: Flip Morning Mystery Card',
      description: `Open FinaTrack to flip today's Morning Mystery Card and start your shift.${targetNote} ${safeBaseUrl}`,
    },
    {
      uid: `finatrack-mid-${midTime.replace(':', '')}@finatrack.app`,
      time: midTime,
      summary: 'FinaTrack: Mid-Shift Pace & Target Check',
      description: `Take a quick earnings screenshot or tap your progress to see how much is left today.${targetNote} ${safeBaseUrl}`,
    },
    {
      uid: `finatrack-pm-${pmTime.replace(':', '')}@finatrack.app`,
      time: pmTime,
      summary: 'FinaTrack: Evening Shift Closeout & Log',
      description: `Scan your final earnings screenshot or close out your shift to protect your streak.${targetNote} ${safeBaseUrl}`,
    },
  ];

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FinaTrack//Rider Alarms//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:FinaTrack Rider Alarms',
  ];

  for (const ev of events) {
    const dtStart = formatIcsLocalDateTime(now, ev.time);
    const safeSummary = escapeIcsText(ev.summary);
    const safeDesc = escapeIcsText(ev.description);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeIcsText(ev.uid)}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      'DURATION:PT15M',
      `RRULE:FREQ=WEEKLY;BYDAY=${byDay}`,
      `SUMMARY:${safeSummary}`,
      `DESCRIPTION:${safeDesc}`,
      `URL:${safeBaseUrl}`,
      'BEGIN:VALARM',
      'ACTION:AUDIO',
      'TRIGGER:PT0M',
      'END:VALARM',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:PT0M',
      `DESCRIPTION:${safeSummary}`,
      'END:VALARM',
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

function detectPlatform(text: string): ScreenshotScanResult['platform'] {
  const lower = text.toLowerCase();
  if (/\bm-?pesa\b|\bsafaricom\b/.test(lower)) return 'M-Pesa';
  if (/\buber\b/.test(lower)) return 'Uber';
  if (/\bbolt\b/.test(lower)) return 'Bolt';
  if (/\bglovo\b/.test(lower)) return 'Glovo';
  if (/\blittle\b/.test(lower)) return 'Little';
  return 'Detected';
}

function extractTripsCount(text: string): number | null {
  const patterns = [
    /\b(\d{1,3})\s*(?:trips?|rides?|deliveries|orders?|completed)\b/i,
    /\b(?:trips?|rides?|deliveries|orders?)\s*[:\-]?\s*(\d{1,3})\b/i,
  ];
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 1 && n <= 200) {
        return n;
      }
    }
  }
  return null;
}

function parseAmountNumber(raw: string): number {
  let clean = raw.replace(/\s+/g, '');
  // Handle OCR confusion like "1,450.00" or "1.450,00" or "1,450"
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(clean)) {
    clean = clean.replace(/,/g, '');
  } else if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(clean)) {
    clean = clean.replace(/\./g, '').replace(',', '.');
  } else {
    clean = clean.replace(/,/g, '');
  }
  const n = parseFloat(clean);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function isLikelyDateTimeOrPhone(line: string, matchStart: number, rawToken: string): boolean {
  const trimmed = rawToken.trim();
  // Pure 4-digit year 2020-2035 without currency
  const before = line.slice(Math.max(0, matchStart - 10), matchStart);
  const after = line.slice(matchStart + rawToken.length, matchStart + rawToken.length + 6);
  // Date / time delimiters around token
  if (/[\/:]\s*$/.test(before) || /^\s*[\/:]/.test(after)) return true;
  // Phone numbers starting with 07, 01, +254, 2547
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (/^(07|01|254)\d{6,}$/.test(digitsOnly)) return true;
  if (/^20[2-3]\d$/.test(digitsOnly) && !/ksh|kes|k5h|ke5|sh/i.test(before)) return true;
  return false;
}

function scoreContext(contextText: string, hasCurrencyPrefix: boolean, isNegative: boolean): number {
  const lower = contextText.toLowerCase();
  let score = 0;

  // Boosts
  if (/\btoday(?:'s|s)?\b/.test(lower)) score += 45;
  if (/\bearnings?\b|\bearned\b/.test(lower)) score += 50;
  if (/\btotal\b/.test(lower)) score += 20;
  if (/\bgross\b|\bfare(?:s)?\b|\brevenue\b|\bincome\b|\bshift\b/.test(lower)) score += 25;
  if (/\bnet\b/.test(lower)) score += 15;
  if (/\breceived\b/.test(lower)) score += 20;
  if (hasCurrencyPrefix) score += 15;

  // Penalties
  if (/cash\s+collected/.test(lower)) score -= 35;
  else if (/\bcash\b/.test(lower) && !/\bearnings?\b/.test(lower)) score -= 35;
  if (/m-?pesa\s+balance|\bbalance\b|\bwallet\b/.test(lower)) score -= 55;
  if (/\bowed\b|\bdebt\b|\bcommission\b|\bfee(?:s)?\b|transaction\s+cost|\bdeduction\b|\bservice\s+fee\b/.test(lower)) score -= 60;
  if (/\btarget\b|\bgoal\b|\bquest\b|daily\s+limit|\blimit\b|\bwithdraw(?:al)?\b|\bpayout\b|\bpromotion\b|\bpromo\b/.test(lower)) score -= 50;
  if (isNegative) score -= 70;

  return score;
}

/**
 * Parses raw OCR text extracted from a temporary Uber / Bolt / Glovo / Little / M-Pesa screenshot.
 * Uses line-level + previous-line context scoring to pick Today's Gross Earnings over cash/balance/fees.
 */
export function parseEarningsScreenshotText(rawOcrText: string): ScreenshotScanResult {
  const text = String(rawOcrText || '');
  const platform = detectPlatform(text);
  const tripsCount = extractTripsCount(text);

  const lines = text
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const bestByAmount = new Map<number, ScreenshotAmountCandidate>();

  const currencyRegex = /(-)?\s*(?:K(?:sh|ES|Sh|5h|E5)|Sh)\.?\s*([0-9]{1,3}(?:[,.][0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi;
  const standaloneRegex = /(-)?\b([0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?|[0-9]{2,6}(?:\.[0-9]{1,2})?)\b/g;
  const earnKeywordRegex = /\b(today|earnings?|earned|total|gross|fare|revenue|income|shift|net|received)\b/i;

  const considerCandidate = (amt: number, label: string, score: number) => {
    if (!Number.isFinite(amt) || amt < 20 || amt > 100000) return;
    const key = Math.round(amt);
    const existing = bestByAmount.get(key);
    if (!existing || score > existing.score) {
      bestByAmount.set(key, {
        amount: amt,
        label: label.slice(0, 60),
        score,
      });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prevLine = i > 0 ? lines[i - 1] : '';
    const lineHasEarn = earnKeywordRegex.test(line);
    const prevHasEarn = earnKeywordRegex.test(prevLine);
    // Avoid pulling a previous line's "earnings" keyword onto an obviously unrelated line that has its own strong label
    const lineHasNegativeLabel = /\b(balance|wallet|owed|debt|commission|fee|target|goal|quest|withdraw|payout|cash\s+collected|transaction\s+cost)\b/i.test(line);
    const context = lineHasNegativeLabel ? line : `${prevLine} ${line}`.trim();

    let foundCurrencyOnLine = false;
    currencyRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = currencyRegex.exec(line)) !== null) {
      foundCurrencyOnLine = true;
      const isNeg = Boolean(m[1]);
      const rawNum = m[2];
      const amt = parseAmountNumber(rawNum);
      if (amt >= 20 && amt <= 100000) {
        // Prefer line label if descriptive, else combine prevLine + line
        const score = scoreContext(context, true, isNeg);
        considerCandidate(amt, context.replace(/\s+/g, ' ').trim(), score);
      }
    }

    // Fallback for standalone numbers on lines with earnings context (or right below an earnings header)
    if (!foundCurrencyOnLine && (lineHasEarn || (prevHasEarn && !lineHasNegativeLabel))) {
      standaloneRegex.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = standaloneRegex.exec(line)) !== null) {
        const isNeg = Boolean(sm[1]);
        const rawNum = sm[2];
        if (isLikelyDateTimeOrPhone(line, sm.index, rawNum)) continue;
        // Skip small integer numbers likely representing trip counts (e.g. "6 trips")
        const afterTok = line.slice(sm.index + sm[0].length, sm.index + sm[0].length + 14).toLowerCase();
        if (/^\s*(?:trips?|rides?|deliveries|orders?|hrs?|hours?|mins?|min|km|kms|%)\b/.test(afterTok)) continue;
        const amt = parseAmountNumber(rawNum);
        const score = scoreContext(context, false, isNeg);
        considerCandidate(amt, context.replace(/\s+/g, ' ').trim(), score);
      }
    }
  }

  const sorted = Array.from(bestByAmount.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.amount - a.amount;
  });

  const candidates = sorted.slice(0, 4);
  const topQualified = sorted.find((c) => c.score >= 10) || sorted[0] || null;
  const grossKes = topQualified ? topQualified.amount : null;
  const topScore = topQualified ? topQualified.score : -999;

  const confidence: ScreenshotScanResult['confidence'] =
    topQualified && topScore >= 55
      ? 'HIGH'
      : topQualified && topScore >= 20
        ? 'MEDIUM'
        : 'LOW';

  return {
    platform,
    grossKes,
    tripsCount,
    candidates,
    confidence,
  };
}

/**
 * Computes the updated gross total and remaining amount toward today's Mystery Card target.
 */
export function computeRemainingAfterScan(
  scannedGrossKes: number,
  targetGrossKes: number,
  currentGrossKes: number,
  mode: 'REPLACE' | 'ADD'
): RemainingAfterScanResult {
  const safeScanned = Math.max(0, Number.isFinite(Number(scannedGrossKes)) ? Number(scannedGrossKes) : 0);
  const safeTarget = Math.max(0, Number.isFinite(Number(targetGrossKes)) ? Number(targetGrossKes) : 0);
  const safeCurrent = Math.max(0, Number.isFinite(Number(currentGrossKes)) ? Number(currentGrossKes) : 0);

  const newGrossKes = Math.round((mode === 'ADD' ? safeCurrent + safeScanned : safeScanned) * 100) / 100;
  const remainingKes = Math.max(0, Math.round((safeTarget - newGrossKes) * 100) / 100);
  const surplusKes = Math.max(0, Math.round((newGrossKes - safeTarget) * 100) / 100);
  const isCrushed = safeTarget > 0 && newGrossKes >= safeTarget;
  const progressPct = safeTarget > 0 ? Math.min(100, Math.round((newGrossKes / safeTarget) * 100)) : 0;

  return {
    newGrossKes,
    remainingKes,
    surplusKes,
    isCrushed,
    progressPct,
  };
}

// ==============================================================================
// 4. PERSONAL "BEST HOURS & BEST DAYS" EARNINGS INTELLIGENCE
// ==============================================================================

export interface DayYieldStat {
  day: string;
  shortDay: string;
  shiftsCount: number;
  avgGross: number;
  avgNet: number;
  avgNetPerHr: number;
}

export interface WindowYieldStat {
  window: string;
  shiftsCount: number;
  avgNetPerHr: number;
}

export interface PlatformYieldStat {
  platform: string;
  shiftsCount: number;
  avgNetPerHr: number;
  avgNetPerKm: number;
}

export interface BestHoursAndDaysReport {
  sampleSize: number;
  bestDay: DayYieldStat | null;
  slowestDay: DayYieldStat | null;
  bestWindow: WindowYieldStat | null;
  topPlatformByHr: PlatformYieldStat | null;
  topPlatformByKm: PlatformYieldStat | null;
  dayBreakdown: DayYieldStat[];
  windowBreakdown: WindowYieldStat[];
  advice: string;
}

const JS_DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseClockMinutes(raw?: string | null): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m24 = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = Number(m24[1]);
    const mm = Number(m24[2]);
    if (h >= 0 && h <= 23 && mm >= 0 && mm <= 59) return h * 60 + mm;
  }
  const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const mm = Number(m12[2]);
    const isPm = m12[3].toLowerCase() === 'pm';
    if (isPm && h < 12) h += 12;
    if (!isPm && h === 12) h = 0;
    if (h >= 0 && h <= 23 && mm >= 0 && mm <= 59) return h * 60 + mm;
  }
  return null;
}

function resolveShiftHoursAndMidHour(log: any): { hours: number; midHour: number } {
  const startM = parseClockMinutes(log?.start_time);
  const endM = parseClockMinutes(log?.end_time);
  if (startM !== null && endM !== null) {
    let diff = endM - startM;
    if (diff <= 0) diff += 24 * 60;
    const hours = Math.max(0.5, Math.min(20, diff / 60));
    const midMins = (startM + diff / 2) % (24 * 60);
    return { hours, midHour: midMins / 60 };
  }
  const explicitHrs = Number(log?.shift_hours ?? log?.hours_worked ?? log?.duration_hours ?? 0);
  if (Number.isFinite(explicitHrs) && explicitHrs > 0 && explicitHrs <= 20) {
    return { hours: explicitHrs, midHour: 13 };
  }
  return { hours: 8, midHour: 13 };
}

function classifyWindowLabel(midHour: number): string {
  if (midHour >= 5 && midHour < 11) return 'Morning (5am–11am)';
  if (midHour >= 11 && midHour < 16) return 'Midday (11am–4pm)';
  if (midHour >= 16 && midHour < 21) return 'Evening Peak (4pm–9pm)';
  return 'Night Owl (9pm–5am)';
}

function normalizePlatformName(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s || s.toUpperCase() === 'ALL') return 'General';
  if (/uber.*(delivery|eats)/i.test(s)) return 'Uber Eats';
  if (/uber/i.test(s)) return 'Uber';
  if (/bolt.*(delivery|food)/i.test(s)) return 'Bolt Food';
  if (/bolt/i.test(s)) return 'Bolt';
  if (/glovo/i.test(s)) return 'Glovo';
  if (/faras/i.test(s)) return 'Faras';
  if (/yego/i.test(s)) return 'Yego';
  if (/indrive/i.test(s)) return 'inDrive';
  if (/little/i.test(s)) return 'Little';
  if (/private|errand|boda/i.test(s)) return 'Private / Boda';
  return s.slice(0, 24);
}

function resolveShiftPlatform(log: any): string {
  const rawChannel = String(log?.channel || '').trim();
  if (rawChannel && rawChannel.toUpperCase() !== 'ALL') {
    return normalizePlatformName(rawChannel);
  }
  const rawPlat = String(log?.platform || log?.primary_platform || '').trim();
  if (rawPlat && rawPlat.toUpperCase() !== 'ALL') {
    return normalizePlatformName(rawPlat);
  }
  const splits: Array<[string, number]> = [
    ['Uber', Number(log?.uber_earned || 0)],
    ['Bolt', Number(log?.bolt_earned || 0)],
    ['Glovo', Number(log?.glovo_earned || 0)],
    ['Faras', Number(log?.faras_earned || 0)],
    ['Yego', Number(log?.yego_earned || 0)],
    ['Little', Number(log?.little_earned || 0)],
    ['Private / Boda', Number(log?.direct_cash_earned || 0)],
  ];
  splits.sort((a, b) => b[1] - a[1]);
  if (splits[0][1] > 0) return splits[0][0];
  return 'General';
}

export function getIsoWeekNumber(dateIso: string): number {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(dateIso || '').slice(0, 10))
    ? String(dateIso).slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const dt = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return 1;
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  return Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

export function formatScorecardWeekLabel(mondayIso: string): string {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(mondayIso || '').slice(0, 10))
    ? String(mondayIso).slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const mon = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(mon.getTime())) return `Week of ${clean}`;
  const sun = new Date(mon);
  sun.setUTCDate(mon.getUTCDate() + 6);
  const wkNum = getIsoWeekNumber(clean);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monM = months[mon.getUTCMonth()];
  const sunM = months[sun.getUTCMonth()];
  const monD = mon.getUTCDate();
  const sunD = sun.getUTCDate();
  const sunY = sun.getUTCFullYear();
  const rangeStr = mon.getUTCMonth() === sun.getUTCMonth()
    ? `${monM} ${monD}–${sunD}, ${sunY}`
    : `${monM} ${monD}–${sunM} ${sunD}, ${sunY}`;
  return `Week ${wkNum} • ${rangeStr}`;
}

/**
 * Mines historical rider shifts to identify the best/slowest days, peak time window,
 * and highest-yielding platforms by net KES/hr and net KES/km.
 */
export function computeBestHoursAndDays(shiftLogs: any[]): BestHoursAndDaysReport {
  const logs = Array.isArray(shiftLogs) ? shiftLogs : [];
  const validLogs = logs.filter((l) => Number(l?.total_earned ?? l?.gross_earnings ?? 0) > 0);

  if (validLogs.length < 2) {
    return {
      sampleSize: validLogs.length,
      bestDay: null,
      slowestDay: null,
      bestWindow: null,
      topPlatformByHr: null,
      topPlatformByKm: null,
      dayBreakdown: [],
      windowBreakdown: [],
      advice: 'Log at least 2 shifts to unlock your personal Best Hours, Best Days & Top Platform insights.',
    };
  }

  const dayMap = new Map<string, { gross: number; net: number; hrs: number; count: number }>();
  const winMap = new Map<string, { net: number; hrs: number; count: number }>();
  const platMap = new Map<string, { net: number; hrs: number; km: number; count: number }>();

  for (const log of validLogs) {
    const gross = Number(log.total_earned ?? log.gross_earnings ?? 0) || 0;
    const fuel = Number(log.fuel_cost ?? 0) || 0;
    const food = Number(log.food_spent ?? 0) || 0;
    const air = Number(log.airtime_spent ?? 0) || 0;
    const maint = Number(log.maintenance_cost ?? 0) || 0;
    const misc = Number(log.misc_expenses ?? 0) || 0;
    const net = gross - fuel - food - air - maint - misc;
    const km = Math.max(0, Number(log.kilometers ?? log.km_driven ?? 0) || 0);
    const { hours, midHour } = resolveShiftHoursAndMidHour(log);

    const dateStr = String(log.date || '');
    const dt = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? new Date(`${dateStr}T12:00:00Z`) : null;
    const dayName = dt && !Number.isNaN(dt.getTime()) ? JS_DAY_NAMES[dt.getUTCDay()] : 'Monday';
    const curD = dayMap.get(dayName) || { gross: 0, net: 0, hrs: 0, count: 0 };
    curD.gross += gross;
    curD.net += net;
    curD.hrs += hours;
    curD.count += 1;
    dayMap.set(dayName, curD);

    const winLabel = classifyWindowLabel(midHour);
    const curW = winMap.get(winLabel) || { net: 0, hrs: 0, count: 0 };
    curW.net += net;
    curW.hrs += hours;
    curW.count += 1;
    winMap.set(winLabel, curW);

    const plat = resolveShiftPlatform(log);
    const curP = platMap.get(plat) || { net: 0, hrs: 0, km: 0, count: 0 };
    curP.net += net;
    curP.hrs += hours;
    curP.km += km;
    curP.count += 1;
    platMap.set(plat, curP);
  }

  const dayBreakdown: DayYieldStat[] = Array.from(dayMap.entries())
    .map(([day, v]) => ({
      day,
      shortDay: day.slice(0, 3),
      shiftsCount: v.count,
      avgGross: Math.round(v.gross / v.count),
      avgNet: Math.round(v.net / v.count),
      avgNetPerHr: v.hrs > 0 ? Math.round(v.net / v.hrs) : 0,
    }))
    .sort((a, b) => b.avgNetPerHr - a.avgNetPerHr);

  const windowBreakdown: WindowYieldStat[] = Array.from(winMap.entries())
    .map(([win, v]) => ({
      window: win,
      shiftsCount: v.count,
      avgNetPerHr: v.hrs > 0 ? Math.round(v.net / v.hrs) : 0,
    }))
    .sort((a, b) => b.avgNetPerHr - a.avgNetPerHr);

  const platStats: PlatformYieldStat[] = Array.from(platMap.entries()).map(([platform, v]) => ({
    platform,
    shiftsCount: v.count,
    avgNetPerHr: v.hrs > 0 ? Math.round(v.net / v.hrs) : 0,
    avgNetPerKm: v.km > 0 ? Math.round((v.net / v.km) * 10) / 10 : 0,
  }));

  const bestDay = dayBreakdown[0] || null;
  const slowestDay = dayBreakdown.length >= 2 ? dayBreakdown[dayBreakdown.length - 1] : null;
  const bestWindow = windowBreakdown[0] || null;
  const topPlatformByHr = [...platStats].sort((a, b) => b.avgNetPerHr - a.avgNetPerHr)[0] || null;
  const kmPlats = platStats.filter((p) => p.avgNetPerKm > 0);
  const topPlatformByKm = kmPlats.length > 0 ? kmPlats.sort((a, b) => b.avgNetPerKm - a.avgNetPerKm)[0] : null;

  const parts: string[] = [];
  if (bestDay) {
    parts.push(`Best yield: ${bestDay.day} (Ksh ${bestDay.avgNetPerHr.toLocaleString()}/hr net)`);
  }
  if (bestWindow) {
    parts.push(`peak window: ${bestWindow.window}`);
  }
  if (topPlatformByHr) {
    parts.push(`top app: ${topPlatformByHr.platform}`);
  }
  if (slowestDay && slowestDay.day !== bestDay?.day) {
    parts.push(`${slowestDay.day} averages Ksh ${slowestDay.avgNetPerHr.toLocaleString()}/hr — ideal rest or bike service day`);
  }

  return {
    sampleSize: validLogs.length,
    bestDay,
    slowestDay,
    bestWindow,
    topPlatformByHr,
    topPlatformByKm,
    dayBreakdown,
    windowBreakdown,
    advice: parts.length > 0 ? `${parts.join(' • ')}.` : 'Keep logging shifts to refine your best hours.',
  };
}

// ==============================================================================
// 5. FUEL / BATTERY EFFICIENCY & BIKE HEALTH DRIFT ALERT
// ==============================================================================

export interface FuelEfficiencyDriftReport {
  sampleSize: number;
  status: 'ALERT' | 'IMPROVED' | 'STABLE' | 'INSUFFICIENT_DATA';
  baselineKesPerKm: number;
  recentKesPerKm: number;
  avgKesPerKm: number;
  kmPer500Kes: number;
  driftPct: number;
  headline: string;
  advice: string;
}

/**
 * Tracks rolling fuel/swap KES/km and km per Ksh 500 fill to detect bike efficiency drops early.
 */
export function computeFuelEfficiencyDrift(shiftLogs: any[], powerType: string = 'PETROL'): FuelEfficiencyDriftReport {
  const isEv = String(powerType || '').toUpperCase() === 'ELECTRIC';
  const valid = (Array.isArray(shiftLogs) ? shiftLogs : [])
    .map((l) => ({
      date: String(l?.date || ''),
      km: Number(l?.kilometers ?? l?.km_driven ?? 0) || 0,
      cost: Number(l?.fuel_cost ?? 0) || 0,
    }))
    .filter((x) => x.km > 0 && x.cost > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (valid.length < 2) {
    return {
      sampleSize: valid.length,
      status: 'INSUFFICIENT_DATA',
      baselineKesPerKm: 0,
      recentKesPerKm: 0,
      avgKesPerKm: 0,
      kmPer500Kes: 0,
      driftPct: 0,
      headline: isEv ? '🔋 Tracking EV swap efficiency' : '⛽ Tracking fuel efficiency',
      advice: 'Log at least 2 shifts with km & fuel/swap cost to monitor KES/km health drift.',
    };
  }

  const totalKm = valid.reduce((s, x) => s + x.km, 0);
  const totalCost = valid.reduce((s, x) => s + x.cost, 0);
  const avgKesPerKm = totalKm > 0 ? Math.round((totalCost / totalKm) * 100) / 100 : 0;

  // Compare earlier baseline vs latest 3 shifts (when >= 4 shifts exist)
  const splitIdx = valid.length >= 4 ? Math.max(1, valid.length - Math.min(3, Math.floor(valid.length / 2))) : Math.floor(valid.length / 2);
  const baselineSlice = valid.slice(0, splitIdx);
  const recentSlice = valid.slice(splitIdx);

  const bKm = baselineSlice.reduce((s, x) => s + x.km, 0);
  const bCost = baselineSlice.reduce((s, x) => s + x.cost, 0);
  const rKm = recentSlice.reduce((s, x) => s + x.km, 0);
  const rCost = recentSlice.reduce((s, x) => s + x.cost, 0);

  const baselineKesPerKm = bKm > 0 ? Math.round((bCost / bKm) * 100) / 100 : avgKesPerKm;
  const recentKesPerKm = rKm > 0 ? Math.round((rCost / rKm) * 100) / 100 : avgKesPerKm;
  const kmPer500Kes = recentKesPerKm > 0 ? Math.round((500 / recentKesPerKm) * 10) / 10 : 0;
  const driftPct = baselineKesPerKm > 0 ? Math.round(((recentKesPerKm - baselineKesPerKm) / baselineKesPerKm) * 100) : 0;

  let status: FuelEfficiencyDriftReport['status'] = 'STABLE';
  if (valid.length >= 4 && driftPct >= 18) status = 'ALERT';
  else if (valid.length >= 4 && driftPct <= -10) status = 'IMPROVED';

  let headline = isEv ? '🔋 EV swap cost steady' : '⛽ Fuel burn steady';
  let advice = `Averaging Ksh ${recentKesPerKm.toFixed(2)}/km (~${kmPer500Kes} km per Ksh 500).`;

  if (status === 'ALERT') {
    headline = `🚨 ${isEv ? 'Swap' : 'Fuel'} cost jumped +${driftPct}% recently`;
    advice = isEv
      ? `Recent ${recentKesPerKm.toFixed(2)} Ksh/km vs ${baselineKesPerKm.toFixed(2)} Ksh/km baseline. Check tyre pressure, brakes dragging, or heavy hill routes.`
      : `Recent ${recentKesPerKm.toFixed(2)} Ksh/km vs ${baselineKesPerKm.toFixed(2)} Ksh/km baseline. Check tyre pressure, chain tension, air filter & spark plug before it drains profit.`;
  } else if (status === 'IMPROVED') {
    headline = `🟢 Efficiency improved ${Math.abs(driftPct)}%`;
    advice = `Down to Ksh ${recentKesPerKm.toFixed(2)}/km (~${kmPer500Kes} km per Ksh 500) vs Ksh ${baselineKesPerKm.toFixed(2)}/km baseline. Keep riding smooth!`;
  }

  return {
    sampleSize: valid.length,
    status,
    baselineKesPerKm,
    recentKesPerKm,
    avgKesPerKm,
    kmPer500Kes,
    driftPct,
    headline,
    advice,
  };
}

// ==============================================================================
// 6. OBLIGATIONS (BILLS, LOANS, PAYDAY & TRADER) .ICS PHONE ALARM GENERATOR
// ==============================================================================

export interface ObligationsAlarmsIcsOptions {
  bills?: Array<{ name?: string; amount?: number; due_day?: number }>;
  loans?: Array<{ name?: string; person_name?: string; amount?: number; remaining?: number; due_date?: string; debt_type?: string }>;
  paydayDay?: number;
  traderMode?: boolean;
  baseUrl?: string;
}

/**
 * Generates an RFC 5545 .ics calendar file for monthly bills, loans, payday, or trader stall routines.
 * Each obligation includes a 2-day early DISPLAY warning and a morning-of AUDIO alarm.
 */
export function buildObligationsAlarmsIcs(opts: ObligationsAlarmsIcsOptions = {}): string {
  const safeBaseUrl = sanitizeSafeUrl(opts.baseUrl);
  const now = new Date();
  const dtStamp = formatIcsUtcStamp(now);
  const events: string[][] = [];

  const pushEvent = (uid: string, dtStart: string, summary: string, description: string, rrule?: string, earlyWarning: boolean = true) => {
    const safeSum = escapeIcsText(summary);
    const safeDesc = escapeIcsText(description);
    const block: string[] = [
      'BEGIN:VEVENT',
      `UID:${escapeIcsText(uid)}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      'DURATION:PT15M',
    ];
    if (rrule) block.push(`RRULE:${rrule}`);
    block.push(`SUMMARY:${safeSum}`, `DESCRIPTION:${safeDesc}`, `URL:${safeBaseUrl}`);
    if (earlyWarning) {
      block.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P2D', `DESCRIPTION:Upcoming in 2 days: ${safeSum}`, 'END:VALARM');
    }
    block.push('BEGIN:VALARM', 'ACTION:AUDIO', 'TRIGGER:PT0M', 'END:VALARM');
    block.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0M', `DESCRIPTION:${safeSum}`, 'END:VALARM');
    block.push('END:VEVENT');
    events.push(block);
  };

  // Monthly recurring bills
  const bills = Array.isArray(opts.bills) ? opts.bills : [];
  bills.forEach((b, idx) => {
    const name = String(b?.name || '').trim();
    if (!name) return;
    const dueDayRaw = Number(b?.due_day || 1);
    const dueDay = Number.isFinite(dueDayRaw) ? Math.max(1, Math.min(28, Math.round(dueDayRaw))) : 1;
    const amt = Number(b?.amount || 0);
    const amtNote = amt > 0 ? ` Amount: Ksh ${Math.round(amt).toLocaleString()}.` : '';
    const d = new Date(now.getFullYear(), now.getMonth(), dueDay);
    const dtStart = formatIcsLocalDateTime(d, '08:00');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24) || `bill-${idx}`;
    pushEvent(
      `finatrack-bill-${slug}-${dueDay}@finatrack.app`,
      dtStart,
      `FinaTrack Bill Due: ${name}`,
      `Monthly recurring bill due on day ${dueDay}.${amtNote} Open ${safeBaseUrl}`,
      `FREQ=MONTHLY;BYMONTHDAY=${dueDay}`,
      true
    );
  });

  // Active loan due dates
  const loans = Array.isArray(opts.loans) ? opts.loans : [];
  loans.forEach((l, idx) => {
    const due = String(l?.due_date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return;
    const [yy, mm, dd] = due.split('-').map(Number);
    const d = new Date(yy, mm - 1, dd);
    if (Number.isNaN(d.getTime())) return;
    const label = String(l?.name || l?.person_name || 'Loan').trim();
    const amt = Number(l?.remaining ?? l?.amount ?? 0);
    const isOwedToMe = String(l?.debt_type || '').toUpperCase() === 'OWED_TO_ME';
    const amtNote = amt > 0 ? ` Amount: Ksh ${Math.round(amt).toLocaleString()}.` : '';
    pushEvent(
      `finatrack-loan-${due.replace(/-/g, '')}-${idx}@finatrack.app`,
      formatIcsLocalDateTime(d, '08:00'),
      isOwedToMe ? `FinaTrack Follow-Up: ${label} owes you` : `FinaTrack Loan Due: ${label}`,
      `${isOwedToMe ? 'Expected repayment follow-up.' : 'Avoid penalties & Fuliza by paying on time.'}${amtNote} Open ${safeBaseUrl}`,
      undefined,
      true
    );
  });

  // Monthly Payday Waterfall Ritual
  const rawPayday = Number(opts.paydayDay || 0);
  if (Number.isFinite(rawPayday) && rawPayday >= 1 && rawPayday <= 31) {
    const safeDay = Math.min(28, Math.round(rawPayday));
    const d = new Date(now.getFullYear(), now.getMonth(), safeDay);
    pushEvent(
      `finatrack-payday-${safeDay}@finatrack.app`,
      formatIcsLocalDateTime(d, '08:00'),
      'FinaTrack: Payday Waterfall Ritual',
      `Pay yourself first! Run your salary split into MMF, Savings, Bills & Living before spending. ${safeBaseUrl}`,
      `FREQ=MONTHLY;BYMONTHDAY=${safeDay}`,
      false
    );
  }

  // Trader stall daily alarms
  if (opts.traderMode) {
    pushEvent(
      'finatrack-trader-restock-0600@finatrack.app',
      formatIcsLocalDateTime(now, '06:00'),
      'FinaTrack Trader: Marikiti Restock Prep',
      `Lock today's restock capital before heading to the market. ${safeBaseUrl}`,
      'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA',
      false
    );
    pushEvent(
      'finatrack-trader-closeout-1930@finatrack.app',
      formatIcsLocalDateTime(now, '19:30'),
      'FinaTrack Trader: Stall Closeout & Profit Lock',
      `Scan your receipt/sales book or close out today's stall sales to lock net profit. ${safeBaseUrl}`,
      'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA',
      false
    );
  }

  // Fallback check-in event so the .ics is always valid and importable
  if (events.length === 0) {
    pushEvent(
      'finatrack-weekly-checkin@finatrack.app',
      formatIcsLocalDateTime(now, '19:00'),
      'FinaTrack: Weekly Finance & Bill Check-In',
      `Review upcoming bills, loans, and savings progress in FinaTrack. ${safeBaseUrl}`,
      'FREQ=WEEKLY;BYDAY=SU',
      false
    );
  }

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FinaTrack//Obligations Alarms//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:FinaTrack Bills & Payday Alarms',
  ];
  for (const ev of events) {
    lines.push(...ev);
  }
  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

// ==============================================================================
// 7. WEEKLY HUSTLE SCORECARD (FULL + PRIVACY-SAFE COPY/SHARE)
// ==============================================================================

export interface WeeklyScorecardOptions {
  weekLabel: string;
  shiftsCount: number;
  workDaysPerWeek: number;
  daysWorkedIn7?: number;
  totalGrossKes: number;
  totalNetKes: number;
  todayGrossKes?: number;
  todayNetKes?: number;
  totalKm: number;
  avgNetPerHr: number;
  bestDayLabel: string;
  bestDayNetKes: number;
  topPlatform: string;
  streakDays: number;
  chestLabel: string;
  chestIcon: string;
  cardsHit: number;
  totalCards: number;
}

export function buildWeeklyHustleScorecard(opts: WeeklyScorecardOptions): { fullText: string; privacyText: string } {
  const gross = Math.round(Number(opts.totalGrossKes) || 0).toLocaleString();
  const net = Math.round(Number(opts.totalNetKes) || 0).toLocaleString();
  const hasToday = opts.todayGrossKes !== undefined || opts.todayNetKes !== undefined;
  const todayGross = Math.round(Number(opts.todayGrossKes) || 0).toLocaleString();
  const todayNet = Math.round(Number(opts.todayNetKes) || 0).toLocaleString();
  const km = Math.round(Number(opts.totalKm) || 0).toLocaleString();
  const perHr = Math.round(Number(opts.avgNetPerHr) || 0).toLocaleString();
  const bestNet = Math.round(Number(opts.bestDayNetKes) || 0).toLocaleString();
  const wkLabel = opts.weekLabel || 'This Week';
  const bestDay = opts.bestDayLabel || '—';
  const topApp = opts.topPlatform || '—';
  const chest = `${opts.chestIcon || '🎁'} ${opts.chestLabel || 'Locked'}`;
  const streak = Math.max(0, Math.round(Number(opts.streakDays) || 0));
  const cardsHit = Math.max(0, Math.round(Number(opts.cardsHit) || 0));
  const totalCards = Math.max(1, Math.round(Number(opts.totalCards) || 6));
  const daysIn7 = opts.daysWorkedIn7 !== undefined ? Math.max(0, Math.round(Number(opts.daysWorkedIn7) || 0)) : opts.shiftsCount;

  const fullText = [
    `🏆 FinaTrack Weekly Hustle Scorecard (${wkLabel})`,
    `━━━━━━━━━━━━━━━━━━`,
    hasToday ? `💰 Gross: Ksh ${gross} (Today: Ksh ${todayGross})` : `💰 Gross Earned: Ksh ${gross}`,
    hasToday ? `🏦 Net Saved: Ksh ${net} (Today: Ksh ${todayNet})` : `🏦 Net Saved: Ksh ${net}`,
    `⚡ Avg Yield: Ksh ${perHr}/hr • ${km} km`,
    `🛵 Shifts: ${opts.shiftsCount}/${opts.workDaysPerWeek} work days (${daysIn7}/7)`,
    `🔥 Best Day: ${bestDay} (Ksh ${bestNet} net)`,
    `📱 Top App: ${topApp}`,
    `🎯 Quest Cards: ${cardsHit}/${totalCards} crushed • ${streak}d streak`,
    `🎁 Weekly Chest: ${chest}`,
  ].join('\n');

  const privacyText = [
    `🏆 FinaTrack Weekly Hustle Scorecard (${wkLabel})`,
    `━━━━━━━━━━━━━━━━━━`,
    `💰 Gross Earned: [Hidden]`,
    `🏦 Net Saved: [Hidden]`,
    `⚡ Distance Logged: ${km} km`,
    `🛵 Shifts: ${opts.shiftsCount}/${opts.workDaysPerWeek} work days (${daysIn7}/7)`,
    `🔥 Best Day: ${bestDay}`,
    `📱 Top App: ${topApp}`,
    `🎯 Quest Cards: ${cardsHit}/${totalCards} crushed • ${streak}d streak`,
    `🎁 Weekly Chest: ${chest}`,
  ].join('\n');

  return { fullText, privacyText };
}

