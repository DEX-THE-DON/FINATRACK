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
