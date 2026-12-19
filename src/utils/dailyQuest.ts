// ==============================================================================
// FINATRACK — SMART MYSTERY DECK ("MORNING QUEST" V2)
// Combines a balanced, demand-weighted weekly card deck (default Ksh 1,500–2,500)
// with a daily Tap-to-Reveal ritual, Choice of 2 Cards swap, and Over-Earn Carryover.
// ==============================================================================

export type DailyTargetMode = 'FLEX_RANDOM' | 'FIXED';
export type DailyQuestTier = 'CRUISE' | 'HUSTLE' | 'BOSS' | 'JACKPOT' | 'FIXED';
export type CarryoverMode = 'BANK_ALL' | 'SHAVE_TOMORROW';

export const DEFAULT_FLEX_MIN_KES = 1500;
export const DEFAULT_FLEX_MAX_KES = 2500;
export const DEFAULT_FLEX_STEP_KES = 1;

export interface DailyQuestDay {
  dateIso: string;
  dayLabel: string;
  relativeLabel: string;
  grossTargetKes: number;
  netTargetKes: number;
  deltaVsBaseKes: number;
  tier: DailyQuestTier;
  tierBadge: string;
  tierIcon: string;
  tierColorClass: string;
  hypeLine: string;
}

export interface DailyQuestDeckDay extends DailyQuestDay {
  isToday: boolean;
  isPast: boolean;
  isSwapped?: boolean;
}

export interface AlternateQuestOffer extends DailyQuestDay {
  offerType: 'BOSS_PUSH' | 'CHILL_SWAP';
  offerLabel: string;
  streakMultiplier: number;
  swapDateIso: string;
}

export interface DailyQuestSummary {
  mode: DailyTargetMode;
  today: DailyQuestDay;
  upcoming: DailyQuestDay[];
  weekDeck: DailyQuestDeckDay[];
  alternateOffer: AlternateQuestOffer | null;
  isRevealedToday: boolean;
  swapsUsedThisWeek: number;
  carryoverMode: CarryoverMode;
  carryoverDiscountKes: number;
  weeklyDeckTotalKes: number;
  minGrossKes: number;
  maxGrossKes: number;
  stepKes: number;
  baseGrossKes: number;
  expectedWeeklyGrossKes: number;
  rerollNonce: number;
}

export interface ComputeDailyQuestOptions {
  todayIso: string;
  baseNetFloorKes: number;
  fixedExpensesKes: number;
  mode?: DailyTargetMode;
  minGrossKes?: number;
  maxGrossKes?: number;
  stepKes?: number;
  userSeed?: string;
  rerollNonce?: number;
  workDaysPerWeek?: number;
  learnedPeakDay?: string | null;
  isRevealedToday?: boolean;
  swappedTodayGrossKes?: number;
  swapsUsedThisWeek?: number;
  carryoverMode?: CarryoverMode;
  yesterdaySurplusKes?: number;
}

const ALLOWED_STEPS = [1, 50, 100, 200, 250, 500];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_PEAK_DAYS = new Set(['FRIDAY', 'SATURDAY', 'SUNDAY']);

function fnv1aHash(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  const rng = mulberry32(fnv1aHash(seedStr));
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function normalizeStep(rawStep?: number): number {
  const s = Number(rawStep || DEFAULT_FLEX_STEP_KES);
  return ALLOWED_STEPS.includes(s) ? s : DEFAULT_FLEX_STEP_KES;
}

export function addDaysIso(baseIso: string, deltaDays: number): string {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(baseIso) ? baseIso : new Date().toISOString().slice(0, 10);
  const d = new Date(`${clean}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function getMondayIso(dateIso: string): string {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(dateIso) ? dateIso : new Date().toISOString().slice(0, 10);
  const d = new Date(`${clean}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = Mon, 6 = Sun
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

function getWeekdayLabel(dateIso: string): string {
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateIso;
  return WEEKDAY_NAMES[d.getUTCDay()];
}

function snapToStep(val: number, min: number, max: number, step: number): number {
  const snapped = min + Math.round((val - min) / step) * step;
  return Math.min(max, Math.max(min, snapped));
}

function buildCandidates(minGrossKes: number, maxGrossKes: number, stepKes: number): number[] {
  const out: number[] = [];
  for (let v = minGrossKes; v <= maxGrossKes; v += stepKes) {
    out.push(v);
  }
  if (out.length === 0) {
    out.push(minGrossKes);
  }
  return out;
}

function nudgeNonRound(
  val: number,
  min: number,
  max: number,
  rng: () => number
): number {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  const clamped = Math.min(hi, Math.max(lo, Math.round(val)));
  if (hi - lo < 20 || clamped % 5 !== 0) return clamped;

  const offsets = [-4, -3, -2, -1, 1, 2, 3, 4].filter((off) => {
    const cand = clamped + off;
    return cand >= lo && cand <= hi && cand % 5 !== 0;
  });
  if (offsets.length === 0) return clamped;
  const pick = offsets[Math.floor(rng() * offsets.length)];
  return clamped + pick;
}

function pickMysteriousValue(
  min: number,
  max: number,
  seedStr: string,
  excludeValues: number[] = [],
  minGapFromLast = 37
): number {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  if (hi <= lo) return lo;

  const rng = mulberry32(fnv1aHash(seedStr));
  const exclSet = new Set(excludeValues.map((v) => Math.round(v)));
  const lastExcl = excludeValues.length > 0 ? Math.round(excludeValues[excludeValues.length - 1]) : null;
  const enforceGap = hi - lo >= 200 && lastExcl !== null && minGapFromLast > 0;

  for (let attempt = 0; attempt < 40; attempt++) {
    const raw = lo + Math.floor(rng() * (hi - lo + 1));
    const cand = nudgeNonRound(raw, lo, hi, rng);
    if (exclSet.has(cand)) continue;
    if (enforceGap && Math.abs(cand - (lastExcl as number)) < minGapFromLast) continue;
    return cand;
  }

  for (let attempt = 0; attempt < 40; attempt++) {
    const raw = lo + Math.floor(rng() * (hi - lo + 1));
    const cand = nudgeNonRound(raw, lo, hi, rng);
    if (!exclSet.has(cand)) return cand;
  }

  for (let v = lo; v <= hi; v++) {
    if (!exclSet.has(v) && (hi - lo < 20 || v % 5 !== 0)) return v;
  }
  for (let v = lo; v <= hi; v++) {
    if (!exclSet.has(v)) return v;
  }
  return lo;
}

function pickFromCandidates(
  candidates: number[],
  seedStr: string,
  excludeValues: number[] = []
): number {
  if (candidates.length === 1) return candidates[0];
  let pool = candidates.filter((v) => !excludeValues.includes(v));
  if (pool.length === 0) {
    const lastExcl = excludeValues[excludeValues.length - 1];
    pool = candidates.filter((v) => v !== lastExcl);
  }
  if (pool.length === 0) pool = candidates;

  const rng = mulberry32(fnv1aHash(seedStr));
  const idx = Math.floor(rng() * pool.length);
  return pool[Math.min(pool.length - 1, Math.max(0, idx))];
}

/**
 * Generates a balanced deck of `count` cards evenly spanning [minGrossKes, maxGrossKes].
 * - When `stepKes > 1`, snaps deterministically to `stepKes` (e.g. 1500..2500 step 100 count 6 -> [1500, 1700, 1900, 2100, 2300, 2500]).
 * - When `stepKes === 1`, picks organic exact-shilling mysterious cards (never ending in 0 or 5) across stratified bands and rebalances near target sum.
 */
export function buildWeeklyBalancedDeck(
  minGrossKes: number,
  maxGrossKes: number,
  stepKes: number,
  count: number,
  seedStr = 'default'
): number[] {
  const n = Math.max(1, Math.min(7, Math.round(count)));
  if (n === 1 || maxGrossKes <= minGrossKes) {
    return Array.from({ length: n }, () => Math.round((minGrossKes + maxGrossKes) / 2));
  }

  if (stepKes === 1) {
    const span = maxGrossKes - minGrossKes;
    const deck: number[] = [];
    const used = new Set<number>();
    const enforceNonRound = span >= 20;

    for (let i = 0; i < n; i++) {
      const bandLow = Math.round(minGrossKes + (span * i) / n);
      const bandHigh = Math.max(bandLow, Math.round(minGrossKes + (span * (i + 1)) / n));
      const rng = mulberry32(fnv1aHash(`${seedStr}|band|${i}`));

      let picked = nudgeNonRound(
        bandLow + Math.floor(rng() * (bandHigh - bandLow + 1)),
        bandLow,
        bandHigh,
        rng
      );
      let attempts = 0;
      while (used.has(picked) && attempts < 20) {
        picked = nudgeNonRound(
          bandLow + Math.floor(rng() * (bandHigh - bandLow + 1)),
          bandLow,
          bandHigh,
          rng
        );
        attempts++;
      }
      if (used.has(picked)) {
        picked = pickMysteriousValue(minGrossKes, maxGrossKes, `${seedStr}|band-fb|${i}`, Array.from(used), 0);
      }
      deck.push(picked);
      used.add(picked);
    }

    // Gentle zero-sum rebalance toward targetSum while keeping values in bounds, unique, and non-round (% 5 !== 0)
    const targetSum = Math.round(((minGrossKes + maxGrossKes) / 2) * n);
    let currentSum = deck.reduce((a, b) => a + b, 0);
    let diff = targetSum - currentSum;
    const rebalRng = mulberry32(fnv1aHash(`${seedStr}|rebalance`));

    let guard = 0;
    while (Math.abs(diff) > 0 && guard < 200) {
      guard++;
      const dir = diff > 0 ? 1 : -1;
      const startIdx = Math.floor(rebalRng() * n);
      let adjusted = false;

      for (let k = 0; k < n; k++) {
        const idx = (startIdx + k) % n;
        const cur = deck[idx];
        const maxDelta = Math.min(Math.abs(diff), Math.max(1, Math.ceil(Math.abs(diff) / Math.max(1, n - k))));
        for (let stepMag = maxDelta; stepMag >= 1; stepMag--) {
          const cand = cur + dir * stepMag;
          if (cand < minGrossKes || cand > maxGrossKes) continue;
          if (enforceNonRound && cand % 5 === 0) continue;
          if (deck.some((v, j) => j !== idx && v === cand)) continue;
          deck[idx] = cand;
          diff -= dir * stepMag;
          adjusted = true;
          break;
        }
        if (adjusted) break;
      }

      if (!adjusted) break;
    }

    return deck.sort((a, b) => a - b);
  }

  const deck: number[] = [];
  for (let i = 0; i < n; i++) {
    const raw = minGrossKes + ((maxGrossKes - minGrossKes) * i) / (n - 1);
    deck.push(snapToStep(raw, minGrossKes, maxGrossKes, stepKes));
  }
  return deck.sort((a, b) => a - b);
}

/**
 * Assigns a balanced deck across the week's dates (starting on mondayIso) with
 * gentle demand weighting so peak days (Fri/Sat/Sun + learnedPeakDay) lean higher
 * and midweek days lean lighter, while preserving exact deck membership and avoiding
 * adjacent repeats whenever possible.
 */
function assignWeekDeck(
  mondayIso: string,
  count: number,
  minGrossKes: number,
  maxGrossKes: number,
  stepKes: number,
  userSeed: string,
  learnedPeakDay?: string | null
): Map<string, number> {
  const weekDates = Array.from({ length: 7 }, (_, i) => addDaysIso(mondayIso, i));
  const baseDeck = buildWeeklyBalancedDeck(
    minGrossKes,
    maxGrossKes,
    stepKes,
    Math.max(1, Math.min(7, count)),
    `${userSeed}|${mondayIso}|deck`
  );

  const peakSet = new Set(DEFAULT_PEAK_DAYS);
  if (learnedPeakDay && typeof learnedPeakDay === 'string') {
    peakSet.add(learnedPeakDay.trim().toUpperCase());
  }

  // Fill 7 calendar days (if count < 7, add a mid-range card for the 7th slot so every calendar date maps cleanly)
  const fullDeck = [...baseDeck];
  if (fullDeck.length < 7) {
    if (stepKes === 1) {
      while (fullDeck.length < 7) {
        const extra = pickMysteriousValue(
          Math.round(minGrossKes + (maxGrossKes - minGrossKes) * 0.35),
          Math.round(minGrossKes + (maxGrossKes - minGrossKes) * 0.65),
          `${userSeed}|${mondayIso}|extra${fullDeck.length + 1}`,
          fullDeck,
          17
        );
        fullDeck.push(extra);
      }
    } else {
      const mid = snapToStep((minGrossKes + maxGrossKes) / 2, minGrossKes, maxGrossKes, stepKes);
      while (fullDeck.length < 7) {
        fullDeck.push(mid);
      }
    }
    fullDeck.sort((a, b) => a - b);
  }

  const splitIdx = Math.floor(fullDeck.length / 2);
  const lowerHalf = deterministicShuffle(fullDeck.slice(0, splitIdx), `${userSeed}|${mondayIso}|low`);
  const upperHalf = deterministicShuffle(fullDeck.slice(splitIdx), `${userSeed}|${mondayIso}|high`);

  const peakDates = weekDates.filter((d) => peakSet.has(getWeekdayLabel(d).toUpperCase()));
  const regularDates = weekDates.filter((d) => !peakSet.has(getWeekdayLabel(d).toUpperCase()));

  const result = new Map<string, number>();
  // Preferentially deal higher cards to peak days, lighter cards to regular days
  const combinedPool = [...upperHalf, ...lowerHalf];
  let cursor = 0;
  for (const d of deterministicShuffle(peakDates, `${userSeed}|${mondayIso}|peak-order`)) {
    result.set(d, combinedPool[cursor++]);
  }
  const restPool = deterministicShuffle(combinedPool.slice(cursor), `${userSeed}|${mondayIso}|rest-values`);
  let rCursor = 0;
  for (const d of regularDates) {
    result.set(d, restPool[rCursor++]);
  }

  // Soft anti-repeat pass: swap any adjacent duplicate with a non-adjacent differing day in the same week
  for (let i = 1; i < weekDates.length; i++) {
    const prevVal = result.get(weekDates[i - 1])!;
    const curVal = result.get(weekDates[i])!;
    if (curVal === prevVal) {
      const swapIdx = weekDates.findIndex(
        (d, j) => j > i && result.get(d)! !== prevVal && result.get(d)! !== curVal
      );
      if (swapIdx !== -1) {
        const tmp = result.get(weekDates[swapIdx])!;
        result.set(weekDates[swapIdx], curVal);
        result.set(weekDates[i], tmp);
      }
    }
  }

  return result;
}

function classifyTier(
  grossKes: number,
  minGrossKes: number,
  maxGrossKes: number,
  mode: DailyTargetMode
): Pick<DailyQuestDay, 'tier' | 'tierBadge' | 'tierIcon' | 'tierColorClass' | 'hypeLine'> {
  if (mode === 'FIXED' || maxGrossKes <= minGrossKes) {
    return {
      tier: 'FIXED',
      tierBadge: 'Fixed Contract',
      tierIcon: '🔒',
      tierColorClass: 'bg-slate-700/80 text-slate-200 border-slate-500/60',
      hypeLine: 'Steady locked daily target — switch to Mystery Deck anytime for variety.',
    };
  }

  const ratio = (grossKes - minGrossKes) / Math.max(1, maxGrossKes - minGrossKes);
  if (ratio <= 0.2) {
    return {
      tier: 'CRUISE',
      tierBadge: 'Cruise Day',
      tierIcon: '🌿',
      tierColorClass: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50',
      hypeLine: 'Chill card — knock it out early or stack bonus cash!',
    };
  }
  if (ratio <= 0.55) {
    return {
      tier: 'HUSTLE',
      tierBadge: 'Hustle Quest',
      tierIcon: '⚡',
      tierColorClass: 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50',
      hypeLine: 'Sweet spot! Solid morning mission.',
    };
  }
  if (ratio <= 0.85) {
    return {
      tier: 'BOSS',
      tierBadge: 'Boss Shift',
      tierIcon: '🔥',
      tierColorClass: 'bg-amber-500/20 text-amber-200 border-amber-400/50',
      hypeLine: 'High-energy push — big extra savings today!',
    };
  }
  return {
    tier: 'JACKPOT',
    tierBadge: 'Jackpot Quest',
    tierIcon: '👑',
    tierColorClass: 'bg-purple-500/25 text-purple-200 border-purple-400/60',
    hypeLine: 'Legend mode! Crush today for massive surplus!',
  };
}

function buildDay(
  dateIso: string,
  relativeLabel: string,
  grossTargetKes: number,
  fixedExpensesKes: number,
  baseGrossKes: number,
  minGrossKes: number,
  maxGrossKes: number,
  mode: DailyTargetMode
): DailyQuestDay {
  // Honest net math: Gross target minus fixed shift expenses budget
  const netTargetKes = Math.max(0, Math.round(grossTargetKes - fixedExpensesKes));
  const tierInfo = classifyTier(grossTargetKes, minGrossKes, maxGrossKes, mode);
  return {
    dateIso,
    dayLabel: getWeekdayLabel(dateIso),
    relativeLabel,
    grossTargetKes: Math.round(grossTargetKes),
    netTargetKes,
    deltaVsBaseKes: Math.round(grossTargetKes - baseGrossKes),
    ...tierInfo,
  };
}

export function computeDailyQuest(opts: ComputeDailyQuestOptions): DailyQuestSummary {
  const todayIso = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.todayIso || ''))
    ? String(opts.todayIso)
    : new Date().toISOString().slice(0, 10);
  const baseNetFloorKes = Math.max(100, Math.round(Number(opts.baseNetFloorKes) || 1000));
  const fixedExpensesKes = Math.max(0, Math.round(Number(opts.fixedExpensesKes) || 0));
  const baseGrossKes = Math.max(100, Math.round(baseNetFloorKes + fixedExpensesKes));
  const mode: DailyTargetMode = opts.mode === 'FIXED' ? 'FIXED' : 'FLEX_RANDOM';
  const stepKes = normalizeStep(opts.stepKes);
  const userSeed = String(opts.userSeed || 'guest').trim() || 'guest';
  const rerollNonce = Math.max(0, Math.floor(Number(opts.rerollNonce) || 0));
  const workDaysPerWeek = Math.min(7, Math.max(1, Math.round(Number(opts.workDaysPerWeek) || 6)));
  const isRevealedToday = opts.isRevealedToday !== undefined ? Boolean(opts.isRevealedToday) : true;
  const swapsUsedThisWeek = Math.max(0, Math.floor(Number(opts.swapsUsedThisWeek) || 0));
  const carryoverMode: CarryoverMode = opts.carryoverMode === 'SHAVE_TOMORROW' ? 'SHAVE_TOMORROW' : 'BANK_ALL';
  const yesterdaySurplusKes = Math.max(0, Math.round(Number(opts.yesterdaySurplusKes) || 0));

  const rawMin = Number(opts.minGrossKes);
  const minGrossKes = Number.isFinite(rawMin) && rawMin >= 500 ? Math.round(rawMin) : DEFAULT_FLEX_MIN_KES;
  const rawMax = Number(opts.maxGrossKes);
  const maxGrossKes = Number.isFinite(rawMax) && rawMax >= minGrossKes
    ? Math.round(rawMax)
    : Math.max(minGrossKes + 400, DEFAULT_FLEX_MAX_KES);

  const mondayIso = getMondayIso(todayIso);
  const weekDates = Array.from({ length: 7 }, (_, i) => addDaysIso(mondayIso, i));

  if (mode === 'FIXED') {
    const today = buildDay(todayIso, 'Today', baseGrossKes, fixedExpensesKes, baseGrossKes, minGrossKes, maxGrossKes, 'FIXED');
    const upcoming: DailyQuestDay[] = [1, 2, 3].map((offset) => {
      const iso = addDaysIso(todayIso, offset);
      const rel = offset === 1 ? 'Kesho' : offset === 2 ? 'Keshokutwa' : getWeekdayLabel(iso);
      return buildDay(iso, rel, baseGrossKes, fixedExpensesKes, baseGrossKes, minGrossKes, maxGrossKes, 'FIXED');
    });
    const weekDeck: DailyQuestDeckDay[] = weekDates.slice(0, workDaysPerWeek).map((iso) => ({
      ...buildDay(iso, iso === todayIso ? 'Today' : getWeekdayLabel(iso), baseGrossKes, fixedExpensesKes, baseGrossKes, minGrossKes, maxGrossKes, 'FIXED'),
      isToday: iso === todayIso,
      isPast: iso < todayIso,
    }));
    const weeklyTotal = baseGrossKes * workDaysPerWeek;
    return {
      mode,
      today,
      upcoming,
      weekDeck,
      alternateOffer: null,
      isRevealedToday: true,
      swapsUsedThisWeek: 0,
      carryoverMode,
      carryoverDiscountKes: 0,
      weeklyDeckTotalKes: weeklyTotal,
      minGrossKes,
      maxGrossKes,
      stepKes,
      baseGrossKes,
      expectedWeeklyGrossKes: weeklyTotal,
      rerollNonce,
    };
  }

  // Assign balanced, demand-weighted weekly deck for current week & next week (for seamless Sunday->Monday previews)
  const deckMap = assignWeekDeck(mondayIso, workDaysPerWeek, minGrossKes, maxGrossKes, stepKes, userSeed, opts.learnedPeakDay);
  const nextMondayIso = addDaysIso(mondayIso, 7);
  const nextWeekMap = assignWeekDeck(nextMondayIso, workDaysPerWeek, minGrossKes, maxGrossKes, stepKes, userSeed, opts.learnedPeakDay);

  const candidates = stepKes === 1 ? [] : buildCandidates(minGrossKes, maxGrossKes, stepKes);
  const pickOne = (seedStr: string, excludeValues: number[] = []): number => {
    if (stepKes === 1) {
      return pickMysteriousValue(minGrossKes, maxGrossKes, seedStr, excludeValues);
    }
    return pickFromCandidates(candidates, seedStr, excludeValues);
  };
  const hasMultipleChoices = stepKes === 1 ? maxGrossKes > minGrossKes : candidates.length >= 2;

  const getRawDeckGross = (iso: string): number => {
    if (deckMap.has(iso)) return deckMap.get(iso)!;
    if (nextWeekMap.has(iso)) return nextWeekMap.get(iso)!;
    return pickOne(`${userSeed}|${iso}|0`);
  };

  const yesterdayIso = addDaysIso(todayIso, -1);
  const yesterdayGross = deckMap.get(yesterdayIso) ?? pickOne(`${userSeed}|${yesterdayIso}|0`);

  let todayGross = getRawDeckGross(todayIso);
  let wasSwapped = false;

  // Apply explicit alternate card swap from remaining week deck (keeps weekly sum balanced!)
  const requestedSwap = Number(opts.swappedTodayGrossKes || 0);
  if (requestedSwap >= minGrossKes && requestedSwap <= maxGrossKes && requestedSwap !== todayGross) {
    const futureMatchIso = weekDates.find((d) => d > todayIso && deckMap.get(d) === requestedSwap);
    if (futureMatchIso) {
      deckMap.set(futureMatchIso, todayGross);
    }
    todayGross = requestedSwap;
    deckMap.set(todayIso, requestedSwap);
    wasSwapped = true;
  } else if (rerollNonce > 0) {
    // Re-roll cycles deterministically through strictly distinct values so each press visibly changes the card
    let prev = todayGross;
    for (let n = 1; n <= rerollNonce; n++) {
      prev = pickOne(`${userSeed}|${todayIso}|${n}`, [prev, yesterdayGross]);
    }
    todayGross = prev;
    deckMap.set(todayIso, todayGross);
  } else if (todayGross === yesterdayGross && hasMultipleChoices) {
    todayGross = pickOne(`${userSeed}|${todayIso}|anti-repeat`, [yesterdayGross]);
    deckMap.set(todayIso, todayGross);
  }

  // Apply over-earn carryover discount earned from yesterday's surplus (when enabled)
  let carryoverDiscountKes = 0;
  if (carryoverMode === 'SHAVE_TOMORROW' && yesterdaySurplusKes > 0) {
    const unshavedGross = todayGross;
    const maxShave = Math.min(400, Math.max(0, unshavedGross - Math.max(minGrossKes - 200, fixedExpensesKes + 300)));
    if (stepKes === 1) {
      carryoverDiscountKes = Math.min(yesterdaySurplusKes, maxShave);
      if (carryoverDiscountKes > 0) {
        let shaved = Math.max(500, unshavedGross - carryoverDiscountKes);
        if (shaved % 5 === 0 && maxGrossKes - minGrossKes >= 20) {
          if (carryoverDiscountKes + 1 <= maxShave && unshavedGross - (carryoverDiscountKes + 1) >= 500) {
            carryoverDiscountKes += 1;
            shaved = unshavedGross - carryoverDiscountKes;
          } else if (carryoverDiscountKes > 1) {
            carryoverDiscountKes -= 1;
            shaved = unshavedGross - carryoverDiscountKes;
          }
        }
        todayGross = shaved;
      }
    } else {
      const steppedShave = Math.floor(yesterdaySurplusKes / 50) * 50;
      carryoverDiscountKes = Math.min(steppedShave, maxShave);
      if (carryoverDiscountKes > 0) {
        todayGross = Math.max(500, unshavedGross - carryoverDiscountKes);
      }
    }
  }

  const today = buildDay(todayIso, 'Today', todayGross, fixedExpensesKes, baseGrossKes, minGrossKes, maxGrossKes, 'FLEX_RANDOM');

  // Build Choice of 2 Alternate Card offer pulled from remaining deck (or candidates)
  const midpoint = (minGrossKes + maxGrossKes) / 2;
  const wantHigher = todayGross <= midpoint;
  const futureDates = weekDates.filter((d) => d > todayIso);
  let altGross = 0;
  let swapDateIso = '';

  const eligibleFuture = futureDates
    .map((d) => ({ iso: d, gross: deckMap.get(d)! }))
    .filter((x) => (wantHigher ? x.gross > todayGross : x.gross < todayGross));

  if (eligibleFuture.length > 0) {
    eligibleFuture.sort((a, b) => (wantHigher ? b.gross - a.gross : a.gross - b.gross));
    const chosen = eligibleFuture[0];
    altGross = chosen.gross;
    swapDateIso = chosen.iso;
  } else if (stepKes === 1) {
    if (wantHigher && todayGross < maxGrossKes) {
      altGross = pickMysteriousValue(todayGross + 1, maxGrossKes, `${userSeed}|${todayIso}|alt-hi`, [todayGross], 17);
    } else if (!wantHigher && todayGross > minGrossKes) {
      altGross = pickMysteriousValue(minGrossKes, todayGross - 1, `${userSeed}|${todayIso}|alt-lo`, [todayGross], 17);
    } else if (hasMultipleChoices) {
      altGross = pickMysteriousValue(minGrossKes, maxGrossKes, `${userSeed}|${todayIso}|alt`, [todayGross], 17);
    }
  } else {
    const altPool = candidates.filter((v) => (wantHigher ? v > todayGross : v < todayGross));
    if (altPool.length > 0) {
      altGross = wantHigher ? altPool[altPool.length - 1] : altPool[0];
    } else if (hasMultipleChoices) {
      altGross = pickFromCandidates(candidates, `${userSeed}|${todayIso}|alt`, [todayGross]);
    }
  }

  const alternateOffer: AlternateQuestOffer | null = altGross > 0 && altGross !== todayGross
    ? {
        ...buildDay(todayIso, 'Alternate', altGross, fixedExpensesKes, baseGrossKes, minGrossKes, maxGrossKes, 'FLEX_RANDOM'),
        offerType: wantHigher ? 'BOSS_PUSH' : 'CHILL_SWAP',
        offerLabel: wantHigher ? 'Boss Push • 2× Streak' : 'Chill Swap • Lighter Day',
        streakMultiplier: wantHigher ? 2 : 1,
        swapDateIso,
      }
    : null;

  // Build 3 upcoming days from the deck (rolling into next week if needed) with anti-repeat
  const upcoming: DailyQuestDay[] = [];
  let prevDayGross = todayGross;
  for (let offset = 1; offset <= 3; offset++) {
    const iso = addDaysIso(todayIso, offset);
    const rel = offset === 1 ? 'Kesho' : offset === 2 ? 'Keshokutwa' : getWeekdayLabel(iso);
    let nextGross = getRawDeckGross(iso);
    if (nextGross === prevDayGross && hasMultipleChoices) {
      nextGross = pickOne(`${userSeed}|${iso}|anti-repeat`, [prevDayGross]);
    }
    upcoming.push(
      buildDay(iso, rel, nextGross, fixedExpensesKes, baseGrossKes, minGrossKes, maxGrossKes, 'FLEX_RANDOM')
    );
    prevDayGross = nextGross;
  }

  const activeDeckDates = weekDates.includes(todayIso) && weekDates.indexOf(todayIso) >= workDaysPerWeek
    ? weekDates
    : weekDates.slice(0, workDaysPerWeek);

  const weekDeck: DailyQuestDeckDay[] = activeDeckDates.map((iso) => ({
    ...buildDay(
      iso,
      iso === todayIso ? 'Today' : getWeekdayLabel(iso),
      iso === todayIso ? todayGross : (deckMap.get(iso) ?? getRawDeckGross(iso)),
      fixedExpensesKes,
      baseGrossKes,
      minGrossKes,
      maxGrossKes,
      'FLEX_RANDOM'
    ),
    isToday: iso === todayIso,
    isPast: iso < todayIso,
    isSwapped: iso === todayIso && wasSwapped,
  }));

  const weeklyDeckTotalKes = weekDeck.reduce((sum, d) => sum + d.grossTargetKes, 0);
  const expectedWeeklyGrossKes = Math.round(((minGrossKes + maxGrossKes) / 2) * workDaysPerWeek);

  return {
    mode,
    today,
    upcoming,
    weekDeck,
    alternateOffer,
    isRevealedToday,
    swapsUsedThisWeek,
    carryoverMode,
    carryoverDiscountKes,
    weeklyDeckTotalKes,
    minGrossKes,
    maxGrossKes,
    stepKes,
    baseGrossKes,
    expectedWeeklyGrossKes,
    rerollNonce,
  };
}

// ------------------------------------------------------------------------------
// 🏆 STREAK, WEEKLY MYSTERY CHEST & GUILT-FREE TREAT UNLOCK
// ------------------------------------------------------------------------------
export type ChestTier = 'LOCKED' | 'BRONZE' | 'SILVER' | 'GOLD_LEGEND';

export interface QuestStreakSummary {
  currentStreakDays: number;
  bonusCreditsEarned: number;
  frozenRestDaysCount: number;
  cardsHitThisWeek: number;
  totalDeckCards: number;
  weeklyGrossEarned: number;
  weeklyNetEarned: number;
  weeklySurplusAboveBaseKes: number;
  chestTier: ChestTier;
  chestLabel: string;
  chestIcon: string;
  chestColorClass: string;
  guiltFreeTreatKes: number;
  wealthLockKes: number;
}

export interface ComputeQuestStreakOptions {
  todayIso: string;
  riderLogs: any[];
  restDays: string[];
  dailyQuest: DailyQuestSummary;
  baseNetFloorKes: number;
  fixedExpensesKes: number;
  userSeed?: string;
  learnedPeakDay?: string | null;
}

export function computeQuestStreakAndChest(opts: ComputeQuestStreakOptions): QuestStreakSummary {
  const todayIso = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.todayIso || ''))
    ? String(opts.todayIso)
    : new Date().toISOString().slice(0, 10);
  const restSet = new Set((opts.restDays || []).map((d) => String(d).slice(0, 10)));
  const dailyQuest = opts.dailyQuest;
  const userSeed = String(opts.userSeed || 'guest').trim() || 'guest';

  const grossByDate = new Map<string, number>();
  const netByDate = new Map<string, number>();
  for (const l of opts.riderLogs || []) {
    const dStr = String(l.date || '').slice(0, 10);
    if (!dStr) continue;
    const gross = Number(l.total_earned || 0);
    const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
    grossByDate.set(dStr, (grossByDate.get(dStr) || 0) + gross);
    netByDate.set(dStr, (netByDate.get(dStr) || 0) + Math.max(0, gross - exp));
  }

  const getTargetDayForIso = (iso: string): DailyQuestDay => {
    const fromDeck = dailyQuest.weekDeck.find((d) => d.dateIso === iso);
    if (fromDeck) return fromDeck;
    if (iso === todayIso) return dailyQuest.today;
    return computeDailyQuest({
      todayIso: iso,
      baseNetFloorKes: opts.baseNetFloorKes,
      fixedExpensesKes: opts.fixedExpensesKes,
      mode: dailyQuest.mode,
      minGrossKes: dailyQuest.minGrossKes,
      maxGrossKes: dailyQuest.maxGrossKes,
      stepKes: dailyQuest.stepKes,
      userSeed,
      workDaysPerWeek: Math.min(7, dailyQuest.weekDeck.length || 6),
      learnedPeakDay: opts.learnedPeakDay,
    }).today;
  };

  let currentStreakDays = 0;
  let bonusCreditsEarned = 0;
  let frozenRestDaysCount = 0;

  // Walk backward up to 30 days; if today has no log yet, start checking from yesterday without breaking streak
  const startOffset = (grossByDate.get(todayIso) || 0) > 0 ? 0 : 1;
  for (let offset = startOffset; offset < startOffset + 30; offset++) {
    const dIso = addDaysIso(todayIso, -offset);
    const loggedGross = grossByDate.get(dIso) || 0;
    if (restSet.has(dIso) && loggedGross <= 0) {
      frozenRestDaysCount += 1;
      continue;
    }
    const dayObj = getTargetDayForIso(dIso);
    if (loggedGross >= dayObj.grossTargetKes && dayObj.grossTargetKes > 0) {
      currentStreakDays += 1;
      if (dayObj.tier === 'BOSS' || dayObj.tier === 'JACKPOT') {
        bonusCreditsEarned += 1;
      }
    } else {
      break;
    }
  }

  let cardsHitThisWeek = 0;
  let weeklyGrossEarned = 0;
  let weeklyNetEarned = 0;
  let activeWorkedDays = 0;
  const seenWeekDates = new Set<string>();

  for (const d of dailyQuest.weekDeck) {
    seenWeekDates.add(d.dateIso);
    const g = grossByDate.get(d.dateIso) || 0;
    const n = netByDate.get(d.dateIso) || 0;
    weeklyGrossEarned += g;
    weeklyNetEarned += n;
    if (g > 0) activeWorkedDays += 1;
    if (g >= d.grossTargetKes && d.grossTargetKes > 0) {
      cardsHitThisWeek += 1;
    }
  }

  // Also include Sunday / extra day logs from same Monday-based week if outside weekDeck
  const mondayIso = getMondayIso(todayIso);
  for (let i = 0; i < 7; i++) {
    const iso = addDaysIso(mondayIso, i);
    if (seenWeekDates.has(iso)) continue;
    const g = grossByDate.get(iso) || 0;
    const n = netByDate.get(iso) || 0;
    if (g > 0) {
      weeklyGrossEarned += g;
      weeklyNetEarned += n;
      activeWorkedDays += 1;
    }
  }

  const totalDeckCards = dailyQuest.weekDeck.length || 6;
  let chestTier: ChestTier = 'LOCKED';
  let chestLabel = 'Chest Locked';
  let chestIcon = '🔒';
  let chestColorClass = 'bg-slate-800 text-slate-300 border-slate-600/60';

  if (cardsHitThisWeek >= totalDeckCards || (dailyQuest.weeklyDeckTotalKes > 0 && weeklyGrossEarned >= dailyQuest.weeklyDeckTotalKes)) {
    chestTier = 'GOLD_LEGEND';
    chestLabel = 'Gold Chest Unlocked';
    chestIcon = '👑';
    chestColorClass = 'bg-amber-500/25 text-amber-200 border-amber-400/70';
  } else if (cardsHitThisWeek >= Math.max(3, totalDeckCards - 2)) {
    chestTier = 'SILVER';
    chestLabel = 'Silver Chest Unlocked';
    chestIcon = '🥈';
    chestColorClass = 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60';
  } else if (cardsHitThisWeek >= 2) {
    chestTier = 'BRONZE';
    chestLabel = 'Bronze Chest Unlocked';
    chestIcon = '🥉';
    chestColorClass = 'bg-orange-500/20 text-orange-200 border-orange-400/60';
  }

  const weeklySurplusAboveBaseKes = Math.max(0, Math.round(weeklyNetEarned - opts.baseNetFloorKes * activeWorkedDays));
  const guiltFreeTreatKes = chestTier === 'LOCKED' ? 0 : Math.round(weeklySurplusAboveBaseKes * 0.15);
  const wealthLockKes = Math.max(0, weeklySurplusAboveBaseKes - guiltFreeTreatKes);

  return {
    currentStreakDays,
    bonusCreditsEarned,
    frozenRestDaysCount,
    cardsHitThisWeek,
    totalDeckCards,
    weeklyGrossEarned: Math.round(weeklyGrossEarned),
    weeklyNetEarned: Math.round(weeklyNetEarned),
    weeklySurplusAboveBaseKes,
    chestTier,
    chestLabel,
    chestIcon,
    chestColorClass,
    guiltFreeTreatKes,
    wealthLockKes,
  };
}
