import { escapeHtml, safeJsonForScript } from '../utils/security';
import { renderGlobalSearchButton, renderGlobalSearchModal } from './globalSearchPartial';
import {
  computeBestHoursAndDays,
  computeFuelEfficiencyDrift,
  buildWeeklyHustleScorecard,
  formatScorecardWeekLabel,
} from '../utils/riderTools';
import { getNairobiTodayIso, getWeekBoundsIso } from '../utils/math';
import { computeDailyQuest, computeQuestStreakAndChest } from '../utils/dailyQuest';

export function renderRiderDashboard(data: any): string {
  const {
    active_bike = null,
    bikes = [],
    rider_logs = [],
    unsynced_shifts_count = 0,
    notifications = [],
    odometer_config = null,
    strict_saver_config = null,
    daily_quest = null,
    quest_streak = null,
    flex_schedule = null,
    smart_shift_defaults = null,
    platform_remittance = null,
    weekly_batch_pot = [],
    smart_holding_pot = null,
    has_quick_pin = false,
    has_biometric = false,
    time_intelligence = {},
    maintenance_schedules = [],
    compliance_deadlines = [],
    roadside_incidents = [],
    bike_financings = [],
    ev_roi_stats = {
      totalKm: 0,
      evKm: 0,
      petrolKm: 0,
      actualSpent: 0,
      petrolEquivalentCost: 0,
      netSavingsKes: 0,
      costPerKmActual: 0,
      costPerKmPetrol: 4.50,
      costPerKmEv: 1.80,
      co2SavedKg: 0,
      savingsPercentage: 0,
    },
    allocation_rules = [],
    accounts = [],
    toast = '',
    scorecard_week = '',
    usd_to_kes = 129.0,
    current_currency = 'Ksh',
    today = getNairobiTodayIso(),
    username = 'Member',
    email = '',
    is_logged_in = false,
    active_profile = 'RIDER',
    paystack_public_key = 'pk_live_b022e1dacdacdeebb08984a294e68edf3ed1c4ea',
    paystack_shift_fee_kes = 100,
    is_paystack_paywalled = false,
    paystack_server_configured = false,
  } = data;

  const activeProfileMode = (active_profile === 'TRADER' || active_profile === 'SALARIED') ? active_profile : 'RIDER';
  const activeProfileIcon = activeProfileMode === 'TRADER' ? '🥬' : activeProfileMode === 'SALARIED' ? '💼' : '🛵';
  const activeProfileLabel = activeProfileMode === 'TRADER' ? 'Mama Mboga Mode' : activeProfileMode === 'SALARIED' ? 'Salaried Mode' : 'Rider Mode';
  const activeProfileBadge = activeProfileMode === 'TRADER'
    ? 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
    : activeProfileMode === 'SALARIED'
      ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-800 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800'
      : 'bg-blue-50 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800';

  const ti = time_intelligence;
  const activePowerType = (active_bike && active_bike.power_type) || 'PETROL';

  const lastShift = rider_logs && rider_logs.length > 0 ? rider_logs[0] : null;
  const lastShiftTotalExp = lastShift ? (Number(lastShift.fuel_cost || 0) + Number(lastShift.food_spent || 0) + Number(lastShift.airtime_spent || 0) + Number(lastShift.misc_expenses || 0) + Number(lastShift.maintenance_cost || 0)) : 0;
  const lastShiftPersonalSpend = lastShift ? (Number(lastShift.food_spent || 0) + Number(lastShift.airtime_spent || 0) + Number(lastShift.misc_expenses || 0)) : 0;
  const lastShiftNet = lastShift ? (Number(lastShift.total_earned || 0) - lastShiftTotalExp) : 0;

  // CPK (Cost Per Kilometer) & Odometer synchronization across all shifts
  const totalKmCovered = Number(((rider_logs || []).reduce((acc: number, l: any) => acc + Number(l.kilometers || 0), 0)).toFixed(1));
  const totalFuelExp = (rider_logs || []).reduce((acc: number, l: any) => acc + Number(l.fuel_cost || 0), 0);
  const totalShiftMaintExp = (rider_logs || []).reduce((acc: number, l: any) => acc + Number(l.maintenance_cost || 0), 0);
  const totalScheduleMaintExp = (maintenance_schedules || []).reduce((acc: number, m: any) => acc + Number(m.cost_kes || 0), 0);
  const totalMaintExp = totalShiftMaintExp + totalScheduleMaintExp;
  const shiftsWithKmCount = (rider_logs || []).filter((l: any) => Number(l.kilometers || 0) > 0).length;

  const lastServiceOdo = Number(odometer_config?.last_service_odo ?? 0);
  const currentOdometer = Number(odometer_config?.current_odometer ?? odometer_config?.base_odometer ?? lastServiceOdo);
  const baseOdometer = currentOdometer;
  const serviceIntervalKm = Number(odometer_config?.service_interval_km ?? 3000);
  const nextServiceOdo = Number((lastServiceOdo + serviceIntervalKm).toFixed(1));
  const remainingServiceKm = Number((nextServiceOdo - currentOdometer).toFixed(1));
  const kmSinceLastService = Math.max(0, Number((currentOdometer - lastServiceOdo).toFixed(1)));

  const effectiveCpkDistance = totalKmCovered > 0 ? totalKmCovered : kmSinceLastService;
  const defaultCpkFallback = activePowerType === 'ELECTRIC' ? '1.80' : '4.50';
  const overallCpk = effectiveCpkDistance > 0 && totalFuelExp > 0
    ? (totalFuelExp / effectiveCpkDistance).toFixed(2)
    : (totalKmCovered > 0 ? (totalFuelExp / totalKmCovered).toFixed(2) : defaultCpkFallback);
  const allInCpk = effectiveCpkDistance > 0 && (totalFuelExp + totalMaintExp) > 0
    ? ((totalFuelExp + totalMaintExp) / effectiveCpkDistance).toFixed(2)
    : overallCpk;

  // Remittance, Strict Saver Floor, Home-Lunch Bonus & Savings Account Tracker
  const todayShifts = (rider_logs || []).filter((l: any) => l.date === today);
  const todayNetEarned = todayShifts.reduce((acc: number, l: any) => {
    const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
    return acc + (Number(l.total_earned || 0) - exp);
  }, 0);
  const latestShiftLog = (rider_logs || [])[0];
  const latestShiftNet = latestShiftLog
    ? Math.max(0, Number(latestShiftLog.total_earned || 0) - (Number(latestShiftLog.fuel_cost || 0) + Number(latestShiftLog.food_spent || 0) + Number(latestShiftLog.airtime_spent || 0) + Number(latestShiftLog.misc_expenses || 0) + Number(latestShiftLog.maintenance_cost || 0)))
    : 0;
  const strictNetFloor = Number(strict_saver_config?.net_floor_kes || active_bike?.daily_target || 1000);
  const strictFuelAllowance = Number(strict_saver_config?.fuel_allowance_kes ?? (activePowerType === 'ELECTRIC' ? 300 : 500));
  const strictLunchAllowance = Number(strict_saver_config?.lunch_allowance_kes ?? 150);
  const strictAirtimeAllowance = Number(strict_saver_config?.airtime_allowance_kes ?? 50);
  const strictPersonalCap = strictLunchAllowance + strictAirtimeAllowance;
  const strictDailyKodi = Number(strict_saver_config?.daily_kodi_kes ?? 0);
  const saveUnspentLunch = strict_saver_config?.save_unspent_lunch !== false;

  // 1. Resolve Linked Savings Account from accounts (Finance Hub)
  const strictAccNameLower = String(strict_saver_config?.savings_account_name || '').trim().toLowerCase();
  const linkedSavingsAcc = (accounts || []).find((a: any) => String(a.id) === String(strict_saver_config?.savings_account_id || ''))
    || (accounts || []).find((a: any) => String(a.id) === String(smart_holding_pot?.sourceAccountId || ''))
    || (strictAccNameLower && strictAccNameLower !== 'strict savings account'
        ? (accounts || []).find((a: any) => String(a.name || '').trim().toLowerCase() === strictAccNameLower || String(a.name || '').toLowerCase().includes(strictAccNameLower))
        : null)
    || (accounts || []).find((a: any) => /kcb/i.test(String(a.name || '')))
    || (accounts || []).find((a: any) => ['SAVINGS', 'INVESTMENT', 'MMF'].includes(String(a.account_type || '').toUpperCase()) || /mmf|sacco|lock|save|ziidi/i.test(String(a.name || '')))
    || (accounts || [])[0];

  const savingsAccountId = linkedSavingsAcc ? String(linkedSavingsAcc.id) : (strict_saver_config?.savings_account_id || '');
  const savingsAccountName = linkedSavingsAcc?.name || strict_saver_config?.savings_account_name || 'Strict Savings Account';

  // Live Account Balance 100% in sync with Finance Hub:
  const liveFinanceBalance = linkedSavingsAcc ? Number(linkedSavingsAcc.balance || 0) : Number(strict_saver_config?.starting_savings_balance || 0);
  const startingSavingsBalance = liveFinanceBalance;

  // Chronological ledger across all shifts to compute cumulative savings & overdue
  let cumulativeSavedFromShifts = 0;
  let cumulativeOverdueKes = 0;
  const chronologicalShifts = [...(rider_logs || [])].reverse();
  for (const s of chronologicalShifts) {
    const sGross = Number(s.total_earned || 0);
    const sFuel = Number(s.fuel_cost || 0);
    const sFood = Number(s.food_spent || 0);
    const sAirtime = Number(s.airtime_spent || 0);
    const sMisc = Number(s.misc_expenses || 0) + Number(s.maintenance_cost || 0);
    const sNet = sGross - (sFuel + sFood + sAirtime + sMisc);
    const sLunchBonus = saveUnspentLunch ? Math.max(0, strictLunchAllowance - sFood) : 0;
    const sStrictTarget = strictNetFloor + sLunchBonus;

    cumulativeSavedFromShifts += Math.max(0, sNet);
    if (sNet >= sStrictTarget) {
      const sExtra = sNet - sStrictTarget;
      cumulativeOverdueKes = Math.max(0, cumulativeOverdueKes - sExtra);
    } else {
      const sDeficit = sStrictTarget - Math.max(0, sNet);
      cumulativeOverdueKes += sDeficit;
    }
  }

  // 100% In Sync: Expected balance directly reflects the actual live balance of the linked account in Finance Hub!
  const expectedSavingsAccountBalance = liveFinanceBalance;
  const lastShiftFood = lastShift ? Number(lastShift.food_spent || 0) : 0;
  const lastShiftLunchSaved = (lastShift && saveUnspentLunch) ? Math.max(0, strictLunchAllowance - lastShiftFood) : 0;
  const lastShiftStrictTarget = strictNetFloor + lastShiftLunchSaved;
  const lastShiftMetStrict = lastShift ? (lastShiftNet >= lastShiftStrictTarget) : false;
  const lastShiftShortfall = lastShift ? Math.max(0, lastShiftStrictTarget - Math.max(0, lastShiftNet)) : 0;
  const lastShiftOverflow = lastShift ? Math.max(0, lastShiftNet - lastShiftStrictTarget) : 0;
  const baseRequiredGross = strictNetFloor + strictFuelAllowance + strictPersonalCap + strictDailyKodi;
  const activeTargetMode = daily_quest?.mode || strict_saver_config?.target_mode || 'FLEX_RANDOM';
  const activeTodayGrossTarget = daily_quest?.today?.grossTargetKes ?? baseRequiredGross;
  const activeTodayNetTarget = daily_quest?.today?.netTargetKes ?? strictNetFloor;
  const activeFlexMinKes = daily_quest?.minGrossKes ?? Number(strict_saver_config?.flex_gross_min_kes || 1500);
  const activeFlexMaxKes = daily_quest?.maxGrossKes ?? Number(strict_saver_config?.flex_gross_max_kes || Math.max(activeFlexMinKes + 400, 2500));
  const activeFlexStepKes = daily_quest?.stepKes ?? Number(strict_saver_config?.flex_step_kes || 1);
  const activeFixedExpBudget = strictFuelAllowance + strictPersonalCap + strictDailyKodi;
  const todayGrossEarned = (rider_logs || [])
    .filter((l: any) => String(l.date || '').slice(0, 10) === today)
    .reduce((sum: number, l: any) => sum + Number(l.total_earned || 0), 0);
  const todayQuestProgressPct = activeTodayGrossTarget > 0
    ? Math.min(100, Math.round((todayGrossEarned / activeTodayGrossTarget) * 100))
    : 0;
  const todayQuestCrushed = todayGrossEarned >= activeTodayGrossTarget && activeTodayGrossTarget > 0;
  const requiredGrossBeforeHome = activeTodayGrossTarget + cumulativeOverdueKes;

  // 🔥 Weekly Extra Hustle & Streak Challenge (Strictly EXTRA Cash Above the Ksh 1,000 Pay Yourself First Floor!)
  const workDaysPerWeek = Math.min(7, Math.max(1, Number(strict_saver_config?.work_days_per_week || 6)));
  const dailyBonusTargetKes = Math.max(50, Number(strict_saver_config?.daily_bonus_target_kes || 300));
  const bonusMission = String(strict_saver_config?.bonus_mission || '80_20_REWARD');
  const weeklyFloorKes = strictNetFloor * workDaysPerWeek;
  const weeklyExtraTargetKes = dailyBonusTargetKes * workDaysPerWeek;
  const bronzeExtraTargetKes = Math.round(weeklyExtraTargetKes * 0.5);
  const silverExtraTargetKes = weeklyExtraTargetKes;
  const beastExtraTargetKes = Math.round(weeklyExtraTargetKes * 1.5);

  const { mondayIso: currentWeekMondayStr, sundayIso: currentWeekSundayStr, dayOfWeek: currentDayOfWeek } = getWeekBoundsIso(today);
  const shiftDateOffsetInfo = (offsetDays: number) => {
    const dt = new Date(`${String(today).slice(0, 10)}T12:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + offsetDays);
    const iso = dt.toISOString().slice(0, 10);
    const dayShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()];
    return { iso, dayShort };
  };
  const quickTodayInfo = shiftDateOffsetInfo(0);
  const quickYesterdayInfo = shiftDateOffsetInfo(-1);
  const quick2DaysAgoInfo = shiftDateOffsetInfo(-2);

  const thisWeekShifts = (rider_logs || []).filter((l: any) => {
    const dStr = String(l.date || '').slice(0, 10);
    return dStr >= currentWeekMondayStr && dStr <= currentWeekSundayStr;
  });
  const thisWeekEarnedShiftsCount = thisWeekShifts.filter((l: any) => Number(l.total_earned || 0) > 0).length;
  const dailyNetByDate = new Map<string, number>();
  for (const l of thisWeekShifts) {
    const dStr = String(l.date || '').slice(0, 10);
    if (!dStr) continue;
    const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
    const net = Math.max(0, Number(l.total_earned || 0) - exp);
    if (Number(l.total_earned || 0) > 0) {
      dailyNetByDate.set(dStr, (dailyNetByDate.get(dStr) || 0) + net);
    }
  }

  let thisWeekNetEarned = 0;
  let thisWeekFloorProtectedKes = 0;
  let thisWeekExtraSurplusKes = 0;
  let extraStreakDaysCount = 0;

  for (const [, dayNet] of dailyNetByDate.entries()) {
    thisWeekNetEarned += dayNet;
    const floorPart = Math.min(dayNet, strictNetFloor);
    const extraPart = Math.max(0, dayNet - strictNetFloor);
    thisWeekFloorProtectedKes += floorPart;
    thisWeekExtraSurplusKes += extraPart;
    if (extraPart > 0) extraStreakDaysCount += 1;
  }

  const uniqueDaysLoggedThisWeek = flex_schedule && Number.isFinite(Number(flex_schedule.daysWorkedThisWeek))
    ? Number(flex_schedule.daysWorkedThisWeek)
    : dailyNetByDate.size;
  const hasDuplicateShiftDatesThisWeek = thisWeekEarnedShiftsCount > uniqueDaysLoggedThisWeek;
  const preferredOffDay = String(strict_saver_config?.preferred_off_day || 'TUESDAY').toUpperCase();
  const isRestDayToday = flex_schedule ? Boolean(flex_schedule.isRestDayToday) : (currentDayOfWeek === 6 && workDaysPerWeek <= 6);
  const restDayLabel = flex_schedule?.restDayLabel || 'Flexible Off Day';
  const remainingWorkDaysThisWeek = Math.max(0, workDaysPerWeek - uniqueDaysLoggedThisWeek);
  const remainingExtraTargetKes = Math.max(0, weeklyExtraTargetKes - thisWeekExtraSurplusKes);
  const dynamicDailyExtraPaceKes = remainingWorkDaysThisWeek > 0 && remainingExtraTargetKes > 0
    ? Math.ceil(remainingExtraTargetKes / remainingWorkDaysThisWeek)
    : dailyBonusTargetKes;
  const weeklyExtraProgressPct = weeklyExtraTargetKes > 0
    ? Math.min(150, Math.round((thisWeekExtraSurplusKes / weeklyExtraTargetKes) * 100))
    : 0;

  const extraWealthBoosterKes = bonusMission === '80_20_REWARD'
    ? Math.round(thisWeekExtraSurplusKes * 0.8)
    : thisWeekExtraSurplusKes;
  const extraSundayTreatKes = bonusMission === '80_20_REWARD'
    ? Math.max(0, thisWeekExtraSurplusKes - extraWealthBoosterKes)
    : 0;

  const weeklyBadgeTier = thisWeekExtraSurplusKes >= beastExtraTargetKes
    ? { icon: '👑', label: 'Beast Mode Overachiever (150%+ Extra)', badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-400/50' }
    : thisWeekExtraSurplusKes >= silverExtraTargetKes
      ? { icon: '🥈', label: 'Pro Hustler (100% Extra Target Hit!)', badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50' }
      : thisWeekExtraSurplusKes >= bronzeExtraTargetKes
        ? { icon: '🥉', label: 'Bronze Hustler (50%+ Extra Banked)', badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-400/50' }
        : { icon: '🔥', label: `${extraStreakDaysCount}-Day Extra Streak (${weeklyExtraProgressPct}%)`, badgeClass: 'bg-indigo-500/20 text-indigo-300 border-indigo-400/40' };

  // 🧠 Personal Best Hours/Days, Fuel/Battery Efficiency Drift & Weekly Hustle Scorecard
  const bestHoursReport = computeBestHoursAndDays(rider_logs || []);
  const fuelDriftReport = computeFuelEfficiencyDrift(rider_logs || [], activePowerType);
  const todayGrossEarnedForSc = todayShifts.reduce((s: number, l: any) => s + (Number(l.total_earned || 0) || 0), 0);

  const buildWeekScorecardBundle = (monIso: string, isCurrentWeek: boolean) => {
    const monDt = new Date(`${monIso}T12:00:00Z`);
    const sunDt = new Date(monDt);
    sunDt.setUTCDate(monDt.getUTCDate() + 6);
    const sunIso = sunDt.toISOString().slice(0, 10);
    const wShifts = (rider_logs || []).filter((l: any) => {
      const d = String(l.date || '').slice(0, 10);
      return d >= monIso && d <= sunIso;
    });
    const wNetByDate = new Map<string, number>();
    let wNet = 0;
    let wGross = 0;
    let wKm = 0;
    let wHours = 0;
    for (const l of wShifts) {
      const d = String(l.date || '').slice(0, 10);
      const g = Number(l.total_earned || 0) || 0;
      const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
      const n = Math.max(0, g - exp);
      wGross += g;
      wNet += n;
      wKm += Number(l.kilometers ?? l.km_driven ?? 0) || 0;
      wHours += Math.max(0.5, Number(l.shift_hours ?? l.hours_worked ?? l.duration_hours ?? 8) || 8);
      if (g > 0 && d) wNetByDate.set(d, (wNetByDate.get(d) || 0) + n);
    }

    let bestLabel = '—';
    let bestNet = 0;
    for (const [dKey, dNet] of wNetByDate.entries()) {
      if (dNet > bestNet) {
        bestNet = dNet;
        const dtObj = new Date(`${dKey}T12:00:00Z`);
        bestLabel = !Number.isNaN(dtObj.getTime())
          ? `${dtObj.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })} (${dKey})`
          : dKey;
      }
    }
    if (bestNet === 0 && bestHoursReport.bestDay) {
      bestLabel = bestHoursReport.bestDay.day;
      bestNet = bestHoursReport.bestDay.avgNet;
    }

    const weekPlatReport = computeBestHoursAndDays(wShifts);
    const topApp = weekPlatReport.topPlatformByHr?.platform || bestHoursReport.topPlatformByHr?.platform || 'General';

    let wStreak = quest_streak;
    if (!isCurrentWeek) {
      const wFixedExp = strictFuelAllowance + strictPersonalCap + strictDailyKodi;
      const wUserSeed = String(username || email || 'guest');
      const wQuest = computeDailyQuest({
        todayIso: sunIso,
        baseNetFloorKes: strictNetFloor,
        fixedExpensesKes: wFixedExp,
        mode: strict_saver_config?.target_mode || 'FLEX_RANDOM',
        minGrossKes: strict_saver_config?.flex_gross_min_kes,
        maxGrossKes: strict_saver_config?.flex_gross_max_kes,
        stepKes: strict_saver_config?.flex_step_kes,
        userSeed: wUserSeed,
        workDaysPerWeek,
        learnedPeakDay: flex_schedule?.learnedPeakDay || null,
      });
      wStreak = computeQuestStreakAndChest({
        todayIso: sunIso,
        riderLogs: rider_logs || [],
        restDays: Array.isArray(data?.weekly_rest_days) ? data.weekly_rest_days : [],
        dailyQuest: wQuest,
        baseNetFloorKes: strictNetFloor,
        fixedExpensesKes: wFixedExp,
        userSeed: wUserSeed,
        learnedPeakDay: flex_schedule?.learnedPeakDay || null,
      });
    }

    const daysCount = isCurrentWeek ? uniqueDaysLoggedThisWeek : wNetByDate.size;
    return buildWeeklyHustleScorecard({
      weekLabel: formatScorecardWeekLabel(monIso),
      shiftsCount: daysCount,
      workDaysPerWeek,
      daysWorkedIn7: daysCount,
      totalGrossKes: wGross,
      totalNetKes: wNet,
      ...(isCurrentWeek ? { todayGrossKes: todayGrossEarnedForSc, todayNetKes: todayNetEarned } : {}),
      totalKm: wKm,
      avgNetPerHr: wHours > 0 ? wNet / wHours : 0,
      bestDayLabel: bestLabel,
      bestDayNetKes: bestNet,
      topPlatform: topApp,
      streakDays: Number(wStreak?.currentStreakDays ?? extraStreakDaysCount ?? 0),
      chestLabel: String(wStreak?.chestLabel || 'Locked'),
      chestIcon: String(wStreak?.chestIcon || '🎁'),
      cardsHit: Number(wStreak?.cardsHitThisWeek ?? daysCount ?? 0),
      totalCards: Number(wStreak?.totalDeckCards ?? workDaysPerWeek ?? 6),
    });
  };

  const prevWeekMonDate = new Date(`${currentWeekMondayStr}T12:00:00Z`);
  prevWeekMonDate.setUTCDate(prevWeekMonDate.getUTCDate() - 7);
  const prevWeekMondayStr = prevWeekMonDate.toISOString().slice(0, 10);
  const prevWeekSunDate = new Date(`${prevWeekMondayStr}T12:00:00Z`);
  prevWeekSunDate.setUTCDate(prevWeekSunDate.getUTCDate() + 6);
  const prevWeekSundayStr = prevWeekSunDate.toISOString().slice(0, 10);
  const prevWeekShiftsCount = (rider_logs || []).filter((l: any) => {
    const d = String(l.date || '').slice(0, 10);
    return d >= prevWeekMondayStr && d <= prevWeekSundayStr && Number(l.total_earned || 0) > 0;
  }).length;

  const weeklyScorecardThis = buildWeekScorecardBundle(currentWeekMondayStr, true);
  const weeklyScorecardLast = buildWeekScorecardBundle(prevWeekMondayStr, false);
  const defaultScorecardWeek = scorecard_week === 'LAST'
    ? 'LAST'
    : scorecard_week === 'THIS'
      ? 'THIS'
      : ((thisWeekEarnedShiftsCount === 0 && prevWeekShiftsCount > 0) || (thisWeekEarnedShiftsCount <= 1 && prevWeekShiftsCount >= 2))
        ? 'LAST'
        : 'THIS';
  const weeklyScorecard = defaultScorecardWeek === 'LAST' ? weeklyScorecardLast : weeklyScorecardThis;

  // 📦 Sunday Batch Waterfall Holding Pot (Avoid Daily M-Pesa Charges)
  const batchPotEntries: any[] = Array.isArray(weekly_batch_pot) ? weekly_batch_pot : [];
  const batchPotTotalKes = batchPotEntries.reduce((sum: number, e: any) => sum + Number(e.net_amount || 0), 0);
  const batchBucketMap = new Map<string, { bucket_name: string; target_type: string; percentage: number; amount: number }>();
  for (const entry of batchPotEntries) {
    for (const sp of (entry.splits || [])) {
      const prev = batchBucketMap.get(sp.bucket_name);
      if (prev) {
        prev.amount = Math.round((prev.amount + Number(sp.amount || 0)) * 100) / 100;
      } else {
        batchBucketMap.set(sp.bucket_name, {
          bucket_name: sp.bucket_name,
          target_type: sp.target_type,
          percentage: Number(sp.percentage || 0),
          amount: Math.round(Number(sp.amount || 0) * 100) / 100,
        });
      }
    }
  }
  const batchBucketList = Array.from(batchBucketMap.values());
  const bucketCountForFeeCalc = Math.max(3, batchBucketList.length || 3);
  const transfersAvoidedCount = batchPotEntries.length > 1
    ? (batchPotEntries.length * bucketCountForFeeCalc) - bucketCountForFeeCalc
    : (workDaysPerWeek * bucketCountForFeeCalc) - bucketCountForFeeCalc;
  const estMpesaFeesSavedKes = transfersAvoidedCount * 11;
  const platRemit = platform_remittance || {
    uber_owed: 0,
    bolt_owed: 0,
    other_owed: 0,
    total_owed: 0,
    lockout_threshold_kes: 6000,
    last_remitted_date: '',
    last_remitted_amount: 0,
    last_remitted_platform: '',
    notes: '',
  };
  const platLockoutThreshold = Number(platRemit.lockout_threshold_kes || 6000);
  const platUberOwed = Number(platRemit.uber_owed || 0);
  const platBoltOwed = Number(platRemit.bolt_owed || 0);
  const platOtherOwed = Number(platRemit.other_owed || 0);
  const platTotalOwed = Number(platRemit.total_owed || (platUberOwed + platBoltOwed + platOtherOwed));
  const platRemainingBuffer = Math.max(0, platLockoutThreshold - platTotalOwed);
  const platThresholdPct = Math.min(100, Math.round((platTotalOwed / platLockoutThreshold) * 100));
  const platIsCritical = platThresholdPct >= 85 || platRemainingBuffer <= 900;
  const platIsCaution = !platIsCritical && platThresholdPct >= 50;
  const platStatusClass = platIsCritical
    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
    : platIsCaution
      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
      : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';

  const closeoutSplitAmount = todayNetEarned > 0 ? todayNetEarned : (latestShiftNet > 0 ? latestShiftNet : strictNetFloor);
  const dailyTarget = Number(active_bike?.daily_target || strictNetFloor);
  const dailyTargetMetPct = Math.min(100, Math.round((todayNetEarned / (dailyTarget || 1)) * 100));

  // 📱 Platform Earnings Breakdown synced with all shift choices:
  // (Uber Delivery, Glovo Delivery, Bolt Delivery, Uber Car, Bolt Car, Faras, Yego, Boda & Private)
  const platStatsMap: Record<string, {
    key: string;
    label: string;
    icon: string;
    category: 'DELIVERY' | 'CAR' | 'BODA' | 'OTHER';
    categoryLabel: string;
    gross: number;
    net: number;
    hours: number;
    km: number;
    shifts: number;
    color: string;
  }> = {
    UBER_DELIVERY: { key: 'UBER_DELIVERY', label: 'Uber Delivery / Uber Eats', icon: '🛵', category: 'DELIVERY', categoryLabel: 'Delivery', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'emerald' },
    GLOVO_DELIVERY: { key: 'GLOVO_DELIVERY', label: 'Glovo Delivery (Food & Courier)', icon: '🛵', category: 'DELIVERY', categoryLabel: 'Delivery', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'amber' },
    BOLT_DELIVERY: { key: 'BOLT_DELIVERY', label: 'Bolt Delivery / Bolt Food', icon: '🛵', category: 'DELIVERY', categoryLabel: 'Delivery', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'teal' },
    UBER_CAR: { key: 'UBER_CAR', label: 'Uber Car Rides (UberX/ChapChap)', icon: '🚗', category: 'CAR', categoryLabel: 'Car Ride', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'emerald' },
    BOLT_CAR: { key: 'BOLT_CAR', label: 'Bolt Car Rides (Base/Lite)', icon: '🚗', category: 'CAR', categoryLabel: 'Car Ride', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'teal' },
    FARAS: { key: 'FARAS', label: 'Faras (Car & Boda Rides)', icon: '🚗', category: 'CAR', categoryLabel: 'Car & Boda', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'cyan' },
    YEGO: { key: 'YEGO', label: 'Yego (Car & Boda Rides)', icon: '🚗', category: 'CAR', categoryLabel: 'Car & Boda', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'purple' },
    BODA_RIDES: { key: 'BODA_RIDES', label: 'Uber & Bolt Boda Passenger', icon: '🛵', category: 'BODA', categoryLabel: 'Boda', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'blue' },
    LITTLE_INDRIVE: { key: 'LITTLE_INDRIVE', label: 'Little Cab & inDrive Car Rides', icon: '🚕', category: 'CAR', categoryLabel: 'Car Ride', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'indigo' },
    DIRECT: { key: 'DIRECT', label: 'Private Clients & Stage Boda', icon: '🤝', category: 'OTHER', categoryLabel: 'Offline / Direct', gross: 0, net: 0, hours: 0, km: 0, shifts: 0, color: 'rose' },
  };

  // ⚡ Electric EV Fleet Stats
  const evFleetStats = {
    shifts: 0,
    gross: 0,
    net: 0,
    hours: 0,
    km: 0,
    cost: 0,
    hourlyYield: 0,
    cpk: 0,
  };

  // ⛽ Fuel Station & EV Swap Hub Efficiency Leaderboard
  const stationMap = new Map<string, {
    station: string;
    isEv: boolean;
    totalSpent: number;
    totalKm: number;
    totalLitres: number;
    totalSwaps: number;
    visits: number;
  }>();

  for (const l of (rider_logs || [])) {
    const gross = Number(l.total_earned || 0);
    const exp = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
    const net = Math.max(0, gross - exp);
    const hrs = Math.max(0.5, Number(l.shift_hours || 8));
    const km = Math.max(0, Number(l.kilometers || 0));

    // Track Electric EV overlay
    const isElectricShift =
      String(l.power_type || '').toUpperCase() === 'ELECTRIC' ||
      String(l.channel || '').toUpperCase().includes('_EV') ||
      String(l.channel || '').toUpperCase().includes('ELECTRIC') ||
      Number(l.swaps_count || 0) > 0;
    if (isElectricShift && gross > 0) {
      evFleetStats.shifts += 1;
      evFleetStats.gross += gross;
      evFleetStats.net += net;
      evFleetStats.hours += hrs;
      evFleetStats.km += km;
      evFleetStats.cost += Number(l.fuel_cost || 0);
    }

    const u = Number(l.uber_earned || 0);
    const b = Number(l.bolt_earned || 0);
    const g = Number(l.glovo_earned || 0);
    const f = Number(l.faras_earned || 0);
    const y = Number(l.yego_earned || 0);
    const lt = Number(l.little_earned || 0);
    const dc = Number(l.direct_cash_earned || 0);
    const explicitSum = u + b + g + f + y + lt + dc;

    if (explicitSum > 0) {
      const addPart = (key: string, amt: number) => {
        if (amt <= 0 || !platStatsMap[key]) return;
        const ratio = amt / explicitSum;
        platStatsMap[key].gross += amt;
        platStatsMap[key].net += net * ratio;
        platStatsMap[key].hours += hrs * ratio;
        platStatsMap[key].km += km * ratio;
        platStatsMap[key].shifts += 1;
      };
      const ch = String(l.channel || l.platform || '').toUpperCase();
      const uKey = (ch.includes('DELIVERY') || ch.includes('EAT')) ? 'UBER_DELIVERY' : (ch.includes('BODA') ? 'BODA_RIDES' : 'UBER_CAR');
      const bKey = (ch.includes('DELIVERY') || ch.includes('FOOD')) ? 'BOLT_DELIVERY' : (ch.includes('BODA') ? 'BODA_RIDES' : 'BOLT_CAR');
      addPart(uKey, u);
      addPart(bKey, b);
      addPart('GLOVO_DELIVERY', g);
      addPart('FARAS', f);
      addPart('YEGO', y);
      addPart('LITTLE_INDRIVE', lt);
      addPart('DIRECT', dc);
    } else if (gross > 0) {
      const ch = String(l.channel || l.platform || '').toUpperCase();
      const addSingle = (key: string) => {
        if (!platStatsMap[key]) return;
        platStatsMap[key].gross += gross;
        platStatsMap[key].net += net;
        platStatsMap[key].hours += hrs;
        platStatsMap[key].km += km;
        platStatsMap[key].shifts += 1;
      };

      if (ch.includes('GLOVO')) {
        addSingle('GLOVO_DELIVERY');
      } else if (ch.includes('FARAS')) {
        addSingle('FARAS');
      } else if (ch.includes('YEGO')) {
        addSingle('YEGO');
      } else if (ch.includes('UBER_DELIVERY') || (ch.includes('UBER') && (ch.includes('DELIVERY') || ch.includes('EAT')))) {
        addSingle('UBER_DELIVERY');
      } else if (ch.includes('BOLT_DELIVERY') || (ch.includes('BOLT') && (ch.includes('DELIVERY') || ch.includes('FOOD')))) {
        addSingle('BOLT_DELIVERY');
      } else if (ch.includes('UBER_BODA') || ch.includes('BOLT_BODA') || (ch.includes('BODA') && (ch.includes('UBER') || ch.includes('BOLT')))) {
        addSingle('BODA_RIDES');
      } else if (ch.includes('UBER')) {
        addSingle('UBER_CAR');
      } else if (ch.includes('BOLT')) {
        addSingle('BOLT_CAR');
      } else if (ch.includes('LITTLE') || ch.includes('INDRIVE')) {
        addSingle('LITTLE_INDRIVE');
      } else if (ch.includes('DIRECT') || ch.includes('PRIVATE') || ch.includes('ERRAND') || ch.includes('BODA') || ch.includes('STAGE')) {
        addSingle('DIRECT');
      } else {
        // Blended / ALL: distribute across primary Kenyan platforms proportionally
        platStatsMap.UBER_CAR.gross += gross * 0.30;
        platStatsMap.UBER_CAR.net += net * 0.30;
        platStatsMap.UBER_CAR.hours += hrs * 0.30;
        platStatsMap.UBER_CAR.km += km * 0.30;
        platStatsMap.UBER_CAR.shifts += 1;

        platStatsMap.BOLT_CAR.gross += gross * 0.25;
        platStatsMap.BOLT_CAR.net += net * 0.25;
        platStatsMap.BOLT_CAR.hours += hrs * 0.25;
        platStatsMap.BOLT_CAR.km += km * 0.25;
        platStatsMap.BOLT_CAR.shifts += 1;

        platStatsMap.GLOVO_DELIVERY.gross += gross * 0.15;
        platStatsMap.GLOVO_DELIVERY.net += net * 0.15;
        platStatsMap.GLOVO_DELIVERY.hours += hrs * 0.15;
        platStatsMap.GLOVO_DELIVERY.km += km * 0.15;
        platStatsMap.GLOVO_DELIVERY.shifts += 1;

        platStatsMap.FARAS.gross += gross * 0.15;
        platStatsMap.FARAS.net += net * 0.15;
        platStatsMap.FARAS.hours += hrs * 0.15;
        platStatsMap.FARAS.km += km * 0.15;
        platStatsMap.FARAS.shifts += 1;

        platStatsMap.DIRECT.gross += gross * 0.15;
        platStatsMap.DIRECT.net += net * 0.15;
        platStatsMap.DIRECT.hours += hrs * 0.15;
        platStatsMap.DIRECT.km += km * 0.15;
        platStatsMap.DIRECT.shifts += 1;
      }
    }

    // Fuel / Swap station aggregation
    const fCost = Number(l.fuel_cost || 0);
    if (fCost > 0) {
      const isEvShift = String(l.power_type || '').toUpperCase() === 'ELECTRIC' || Number(l.swaps_count || 0) > 0;
      const rawSt = String(l.fuel_station || (isEvShift ? 'Spiro / Roam EV Swap' : 'Rubis / Shell Petrol')).trim();
      const stKey = rawSt.toLowerCase();
      const existing = stationMap.get(stKey) || {
        station: rawSt,
        isEv: isEvShift,
        totalSpent: 0,
        totalKm: 0,
        totalLitres: 0,
        totalSwaps: 0,
        visits: 0,
      };
      existing.totalSpent += fCost;
      existing.totalKm += km;
      existing.totalLitres += Number(l.fuel_litres || 0);
      existing.totalSwaps += Number(l.swaps_count || 0);
      existing.visits += 1;
      stationMap.set(stKey, existing);
    }
  }

  evFleetStats.hourlyYield = evFleetStats.hours > 0 ? Math.round(evFleetStats.net / evFleetStats.hours) : 0;
  evFleetStats.cpk = evFleetStats.km > 0 ? Math.round((evFleetStats.cost / evFleetStats.km) * 100) / 100 : 0;

  const totalPlatformGross = Object.values(platStatsMap).reduce((s, p) => s + p.gross, 0) || 1;
  const platformBreakdownList = Object.values(platStatsMap)
    .map((p) => ({
      ...p,
      sharePct: p.gross > 0 ? Math.round((p.gross / totalPlatformGross) * 100) : 0,
      netPerHour: p.hours > 0 ? Math.round((p.net / p.hours) * 100) / 100 : 0,
      netPerKm: p.km > 0 ? Math.round((p.net / p.km) * 100) / 100 : 0,
    }))
    .sort((a, b) => b.netPerHour - a.netPerHour);

  const topPlatformItem = platformBreakdownList.find((p) => p.gross > 0) || platformBreakdownList[0];
  const activePlatforms = platformBreakdownList.filter((p) => p.gross > 0);
  const displayPlatforms = activePlatforms.length >= 3 ? activePlatforms : platformBreakdownList.slice(0, 6);

  const stationEfficiencyList = Array.from(stationMap.values())
    .map((st) => {
      const cpk = st.totalKm > 0 ? Math.round((st.totalSpent / st.totalKm) * 100) / 100 : 0;
      const kmPerUnit = st.isEv
        ? (st.totalSwaps > 0 ? Math.round((st.totalKm / st.totalSwaps) * 10) / 10 : 0)
        : (st.totalLitres > 0 ? Math.round((st.totalKm / st.totalLitres) * 10) / 10 : 0);
      const avgUnitCost = st.isEv
        ? (st.totalSwaps > 0 ? Math.round(st.totalSpent / st.totalSwaps) : Math.round(st.totalSpent / st.visits))
        : (st.totalLitres > 0 ? Math.round((st.totalSpent / st.totalLitres) * 10) / 10 : 0);
      return {
        ...st,
        cpk,
        kmPerUnit,
        avgUnitCost,
      };
    })
    .sort((a, b) => {
      if (a.cpk > 0 && b.cpk > 0) return a.cpk - b.cpk;
      return b.totalSpent - a.totalSpent;
    });

  const bestStationItem = stationEfficiencyList.find((s) => s.cpk > 0) || stationEfficiencyList[0] || null;

  const formatKes = (val: number | string) => 'Ksh ' + (Number(val) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatNum = (val: number | string) => (Number(val) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const getDaysDiff = (targetDateStr?: string | null): { days: number; label: string; status: 'EXPIRED' | 'URGENT' | 'SOON' | 'GOOD' } => {
    if (!targetDateStr) return { days: 999, label: 'No date set', status: 'GOOD' };
    const target = new Date(targetDateStr).getTime();
    const now = new Date().setHours(0,0,0,0);
    const diff = Math.ceil((target - now) / (1000 * 60 * 60 * 24));
    if (diff < 0) return { days: diff, label: `EXPIRED (${Math.abs(diff)} days ago)`, status: 'EXPIRED' };
    if (diff === 0) return { days: 0, label: 'Expires TODAY!', status: 'EXPIRED' };
    if (diff <= 30) return { days: diff, label: `⏳ Expiring in ${diff} days! (Renew soon)`, status: 'URGENT' };
    if (diff <= 95) return { days: diff, label: `⏳ Expiring in ~${Math.round(diff/30)} months (${diff} days)`, status: 'SOON' };
    return { days: diff, label: `✅ Valid (${diff} days remaining)`, status: 'GOOD' };
  };

  return `<!DOCTYPE html>
<html lang="en" class="h-full">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
    <title>Finatrack - Rider Fleet & Time Yield Intelligence</title>
    <link rel="manifest" href="/manifest.json">
    <meta name="theme-color" content="#0f172a">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
    <meta name="apple-mobile-web-app-title" content="Finatrack">
    <meta name="application-name" content="Finatrack">
    
    <!-- Icons for PWA, PC, Android, iOS -->
    <link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png">
    <link rel="icon" type="image/png" sizes="512x512" href="/icons/icon-512.png">
    <link rel="icon" type="image/svg+xml" href="/icons/icon.svg">
    <link rel="shortcut icon" href="/favicon.ico">
    <link rel="apple-touch-icon" href="/apple-touch-icon.png">
    <link rel="apple-touch-icon" sizes="180x180" href="/icons/icon-192.png">
    <link rel="apple-touch-icon" sizes="192x192" href="/icons/icon-192.png">
    <link rel="apple-touch-icon" sizes="512x512" href="/icons/icon-512.png">
    
    <!-- Paystack Inline Popup SDK -->
    <script src="https://js.paystack.co/v1/inline.js"></script>
    <script>
        (function() {
            try {
                if (localStorage.getItem('finatrack_clean_epoch') !== '20261109_fresh_v1' || window.location.search.indexOf('reset_ls=1') !== -1) {
                    ['finatrack_current_odo', 'finatrack_last_service_odo', 'finatrack_interval_km', 'finatrack_doc_scans_v1'].forEach(function(k) {
                        localStorage.removeItem(k);
                    });
                    localStorage.setItem('finatrack_clean_epoch', '20261109_fresh_v1');
                }
            } catch (e) {}
            var theme = localStorage.getItem('theme');
            if (theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                document.documentElement.classList.add('dark');
            } else {
                document.documentElement.classList.remove('dark');
            }
            if (localStorage.getItem('finatrack_privacy_blur') === '1') {
                document.documentElement.classList.add('privacy-blur');
            }
        })();
    </script>
    <script src="https://cdn.tailwindcss.com"></script>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <script>
        tailwind.config = {
            darkMode: 'class',
            theme: {
                extend: {
                    fontFamily: {
                        sans: ['"Plus Jakarta Sans"', 'sans-serif'],
                    },
                    colors: {
                        primary: '#3B82F6',
                        dark: '#0F172A',
                    }
                }
            }
        }
    </script>
    <style>
        html {
            scroll-behavior: smooth;
            -webkit-tap-highlight-color: transparent;
        }
        html, body {
            overflow-x: hidden;
            max-width: 100vw;
        }
        button, a, [role="button"], input, select, textarea, summary {
            touch-action: manipulation;
        }
        input, select, textarea {
            max-width: 100%;
            min-width: 0;
        }
        @media (min-width: 1024px) {
            main > .rounded-3xl {
                transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1), box-shadow 0.2s ease, border-color 0.2s ease;
            }
            main > .rounded-3xl:hover {
                box-shadow: 0 12px 28px -8px rgba(15, 23, 42, 0.08), 0 4px 10px -4px rgba(15, 23, 42, 0.04);
            }
            html.dark main > .rounded-3xl:hover {
                box-shadow: 0 12px 28px -8px rgba(0, 0, 0, 0.45), 0 4px 12px -4px rgba(59, 130, 246, 0.08);
            }
        }
        .convertible-amount { transition: all 0.2s ease-in-out; }
        html.privacy-blur .convertible-amount,
        html.privacy-blur .privacy-amount {
            filter: blur(7px);
            user-select: none;
        }
        html.privacy-blur .convertible-amount:hover,
        html.privacy-blur .privacy-amount:hover {
            filter: blur(0px);
        }
        ::-webkit-scrollbar { width: 6px; height: 6px; }
        ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 9999px; }
        .dark ::-webkit-scrollbar-thumb { background: #334155; }
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
        /* Tailwind v4 -> v3 CDN compatibility utilities */
        .shadow-xs { box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05); }
        .shadow-2xs { box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.03); }
        .backdrop-blur-xs { -webkit-backdrop-filter: blur(4px); backdrop-filter: blur(4px); }
        .rounded-xs { border-radius: 0.125rem; }
        .aspect-4\/3 { aspect-ratio: 4 / 3; }
        .active\:scale-98:active { transform: scale(0.98); }
        @supports (padding: max(0px)) {
            .safe-area-bottom {
                padding-bottom: max(0.6rem, env(safe-area-inset-bottom));
            }
        }
    </style>
    <script>
        window.HAS_SERVER_RIDER_PIN = ${has_quick_pin ? 'true' : 'false'};
        window.HAS_SERVER_BIOMETRIC = ${has_biometric ? 'true' : 'false'};
        function escHtml(s) {
            return String(s == null ? '' : s)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        }
        function getCsrfToken() {
            var meta = document.querySelector('meta[name="csrf-token"]');
            if (meta && meta.getAttribute('content')) return meta.getAttribute('content');
            var m = document.cookie.match(/(?:^|;\s*)finatrack_csrf=([^;]+)/);
            return m ? decodeURIComponent(m[1]) : '';
        }
        const USD_TO_KES = ${usd_to_kes};
        const bikesData = ${safeJsonForScript(bikes)};
        let currentPowerType = '${activePowerType}';
        let deferredPrompt = null;

        if ('serviceWorker' in navigator) {
            window.addEventListener('load', () => {
                navigator.serviceWorker.register('/sw.js').catch(() => {});
            });
        }

        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            deferredPrompt = e;
            showInstallUi();
        });

        window.addEventListener('appinstalled', () => {
            deferredPrompt = null;
            hideInstallUi();
        });

        function isRunningStandalone() {
            return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
        }

        function showInstallUi() {
            if (isRunningStandalone()) return;
            document.querySelectorAll('.pwa-install-trigger').forEach(el => el.classList.remove('hidden'));
        }

        function hideInstallUi() {
            document.querySelectorAll('.pwa-install-trigger').forEach(el => el.classList.add('hidden'));
            const banner = document.getElementById('pwa-bottom-banner');
            if (banner) banner.classList.add('hidden');
        }

        function triggerAppInstall() {
            if (deferredPrompt) {
                deferredPrompt.prompt();
                deferredPrompt.userChoice.then((choiceResult) => {
                    if (choiceResult.outcome === 'accepted') {
                        hideInstallUi();
                    }
                    deferredPrompt = null;
                });
            } else {
                const isIos = /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase());
                if (isIos) {
                    const modal = document.getElementById('ios-install-modal');
                    if (modal) modal.classList.remove('hidden');
                } else {
                    alert('To install Finatrack:\\n1. Tap your browser menu (⋮ or ⋯)\\n2. Select "Install app" or "Add to Home screen"');
                }
            }
        }

        let activeCurrency = '${current_currency}';
        try {
            const ls = localStorage.getItem('finatrack_currency');
            if (ls === 'USD' || ls === 'Ksh') activeCurrency = ls;
        } catch (e) {}

        function getCurrency() {
            try {
                const ls = localStorage.getItem('finatrack_currency');
                if (ls === 'USD' || ls === 'Ksh') return ls;
                const match = document.cookie.match(/finatrack_currency=(Ksh|USD)/);
                if (match) return match[1];
            } catch (e) {}
            return activeCurrency || 'Ksh';
        }

        function setCurrency(curr) {
            const validCurr = (curr === 'USD') ? 'USD' : 'Ksh';
            activeCurrency = validCurr;
            try {
                localStorage.setItem('finatrack_currency', validCurr);
            } catch (e) {}
            try {
                document.cookie = "finatrack_currency=" + validCurr + ";path=/;max-age=31536000;SameSite=Lax";
            } catch (e) {}
            applyConversion();
        }

        function applyConversion() {
            const curr = getCurrency();
            const selectEl = document.getElementById('currency-selector');
            if (selectEl) selectEl.value = curr;

            document.querySelectorAll('.convertible-amount').forEach(el => {
                const kesValue = parseFloat(el.getAttribute('data-kes')) || 0;
                const prefix = el.getAttribute('data-prefix') || '';
                if (curr === 'Ksh') {
                    el.innerText = prefix + 'Ksh ' + kesValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
                } else {
                    el.innerText = prefix + '$' + (kesValue / USD_TO_KES).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
                }
            });

            document.querySelectorAll('.curr-symbol-label').forEach(el => {
                el.innerText = curr === 'Ksh' ? 'Ksh' : '$';
            });
        }

        function setShiftPreset(start, end) {
            const sInput = document.getElementById('input_start_time');
            const eInput = document.getElementById('input_end_time');
            if (sInput) sInput.value = start;
            if (eInput) eInput.value = end;
            calcDuration();
        }

        function calcDuration() {
            const s = document.getElementById('input_start_time')?.value;
            const e = document.getElementById('input_end_time')?.value;
            if (!s || !e) return;
            const sM = parseInt(s.split(':')[0]) * 60 + parseInt(s.split(':')[1]);
            const eM = parseInt(e.split(':')[0]) * 60 + parseInt(e.split(':')[1]);
            let diff = eM - sM;
            if (diff <= 0) diff += 24 * 60;
            const hrs = (diff / 60).toFixed(1);
            const badge = document.getElementById('shift-duration-badge');
            if (badge) badge.innerText = '⏱️ ' + hrs + ' hrs';
            const hInput = document.getElementById('input_shift_hours');
            if (hInput) hInput.value = hrs;
        }

        function recalcStintsSummary() {
            var rows = document.querySelectorAll('.stint-row');
            var items = [];
            var totalEarned = 0;
            var totalMins = 0;

            rows.forEach(function(row, idx) {
                var numEl = row.querySelector('.row-num');
                if (numEl) numEl.textContent = '#' + (idx + 1);

                var sIn = row.querySelector('.stint-start');
                var eIn = row.querySelector('.stint-end');
                var pIn = row.querySelector('.stint-platform');
                var earnIn = row.querySelector('.stint-earned');

                var sVal = (sIn && sIn.value) ? sIn.value : '11:00';
                var eVal = (eIn && eIn.value) ? eIn.value : '14:00';
                var pVal = (pIn && pIn.value) ? pIn.value : 'Uber Eats';
                var earnVal = parseFloat((earnIn && earnIn.value) ? earnIn.value : '0') || 0;

                var sM = parseInt(sVal.split(':')[0], 10) * 60 + parseInt(sVal.split(':')[1], 10);
                var eM = parseInt(eVal.split(':')[0], 10) * 60 + parseInt(eVal.split(':')[1], 10);
                var diff = eM - sM;
                if (diff <= 0) diff += 24 * 60;
                var hrs = diff / 60;
                totalMins += diff;
                totalEarned += earnVal;

                var hrYield = hrs > 0 ? (earnVal / hrs).toFixed(0) : '0';
                var badge = row.querySelector('.stint-badge');
                if (badge) {
                    badge.innerText = '⚡ Ksh ' + hrYield + '/hr (' + hrs.toFixed(1) + 'h)';
                }

                items.push({
                    id: 'stint_' + (idx + 1),
                    start_time: sVal,
                    end_time: eVal,
                    platform: pVal,
                    earned: earnVal.toString()
                });
            });

            var totalHrs = (totalMins / 60).toFixed(1);
            var hrsEl = document.getElementById('stints-summary-hours');
            if (hrsEl) hrsEl.textContent = totalHrs + ' hrs';
            var earnEl = document.getElementById('stints-summary-earned');
            if (earnEl) earnEl.textContent = 'Ksh ' + totalEarned.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

            if (items.length > 0 && totalEarned > 0) {
                var pEarn = document.querySelector('input[name="total_earned"]');
                if (pEarn) pEarn.value = totalEarned.toFixed(2);
                var pHours = document.getElementById('input_shift_hours');
                if (pHours) pHours.value = totalHrs;
                var pBadge = document.getElementById('shift-duration-badge');
                if (pBadge) pBadge.innerText = '⏱️ ' + totalHrs + ' hrs (Multi-Stint)';
                if (items[0].start_time) {
                    var sStart = document.getElementById('input_start_time');
                    if (sStart) sStart.value = items[0].start_time;
                }
                if (items[items.length - 1].end_time) {
                    var sEnd = document.getElementById('input_end_time');
                    if (sEnd) sEnd.value = items[items.length - 1].end_time;
                }
            }

            var jsonInput = document.getElementById('stints_json_input');
            if (jsonInput) {
                jsonInput.value = items.length > 0 ? JSON.stringify(items) : '';
            }
            if (typeof updateStrictSaverAudit === 'function') {
                updateStrictSaverAudit();
            }
        }

        function addStintRow(start, end, earned, platform) {
            var list = document.getElementById('stints-list');
            if (!list) return;
            var rows = list.querySelectorAll('.stint-row');
            if (!start || typeof start !== 'string') {
                if (rows.length > 0) {
                    var lastEndInput = rows[rows.length - 1].querySelector('.stint-end');
                    var lastEnd = (lastEndInput && lastEndInput.value) ? lastEndInput.value : '17:00';
                    var parts = lastEnd.split(':');
                    var startH = parseInt(parts[0], 10) || 17;
                    var startM = parseInt(parts[1], 10) || 0;
                    var endH = (startH + 3) % 24;
                    start = String(startH).padStart(2, '0') + ':' + String(startM).padStart(2, '0');
                    end = String(endH).padStart(2, '0') + ':' + String(startM).padStart(2, '0');
                } else {
                    start = '11:00';
                    end = '14:00';
                }
            }
            if (!end || typeof end !== 'string') end = '20:00';
            if (!platform) platform = 'Uber Eats';
            if (earned === undefined || typeof earned !== 'string' && typeof earned !== 'number') earned = '';

            var newIdx = rows.length + 1;
            var rowDiv = document.createElement('div');
            rowDiv.className = 'stint-row p-2.5 bg-white dark:bg-gray-900 border border-blue-200 dark:border-blue-900/60 rounded-xl grid grid-cols-1 sm:grid-cols-12 gap-2 items-center text-xs shadow-xs';
            rowDiv.innerHTML = '<div class="sm:col-span-1 font-extrabold text-blue-600 dark:text-blue-400 row-num">#' + newIdx + '</div>' +
                '<div class="sm:col-span-4 flex items-center gap-1.5">' +
                    '<input type="time" value="' + start + '" class="stint-start w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg text-xs font-bold">' +
                    '<span class="text-gray-400 text-xs font-semibold">to</span>' +
                    '<input type="time" value="' + end + '" class="stint-end w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg text-xs font-bold">' +
                '</div>' +
                '<div class="sm:col-span-2">' +
                    '<select class="stint-platform w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg text-xs font-medium">' +
                        '<optgroup label="📦 Delivery (Motorbike & Electric EV)">' +
                            '<option value="Uber Delivery (Motorbike)"' + (platform === 'Uber Delivery (Motorbike)' || platform === 'Uber Eats' ? ' selected' : '') + '>🛵 Uber Delivery / Uber Eats (Motorbike)</option>' +
                            '<option value="Uber Delivery (Electric EV)"' + (platform === 'Uber Delivery (Electric EV)' ? ' selected' : '') + '>🔋 Uber Delivery / Uber Eats (Electric EV)</option>' +
                            '<option value="Glovo Delivery (Motorbike)"' + (platform === 'Glovo Delivery (Motorbike)' || platform === 'Glovo / Jumia' ? ' selected' : '') + '>🛵 Glovo Delivery (Motorbike)</option>' +
                            '<option value="Glovo Delivery (Electric EV)"' + (platform === 'Glovo Delivery (Electric EV)' ? ' selected' : '') + '>🔋 Glovo Delivery (Electric EV)</option>' +
                            '<option value="Bolt Delivery (Motorbike)"' + (platform === 'Bolt Delivery (Motorbike)' || platform === 'Bolt Deliveries' ? ' selected' : '') + '>🛵 Bolt Delivery / Bolt Food (Motorbike)</option>' +
                            '<option value="Bolt Delivery (Electric EV)"' + (platform === 'Bolt Delivery (Electric EV)' ? ' selected' : '') + '>🔋 Bolt Delivery / Bolt Food (Electric EV)</option>' +
                        '</optgroup>' +
                        '<optgroup label="🚗 Car Rides (Uber, Bolt, Faras, Yego — Petrol & EV)">' +
                            '<option value="Uber Car / Ride"' + (platform === 'Uber Car / Ride' ? ' selected' : '') + '>🚗 Uber Car Ride (UberX / ChapChap)</option>' +
                            '<option value="Uber Electric Car (EV)"' + (platform === 'Uber Electric Car (EV)' ? ' selected' : '') + '>⚡ Uber Electric Car Ride (EV)</option>' +
                            '<option value="Bolt Car / Ride"' + (platform === 'Bolt Car / Ride' ? ' selected' : '') + '>🚗 Bolt Car Ride (Bolt / Economy)</option>' +
                            '<option value="Bolt Electric Car (EV)"' + (platform === 'Bolt Electric Car (EV)' ? ' selected' : '') + '>⚡ Bolt Electric Car Ride (EV)</option>' +
                            '<option value="Faras Car Ride"' + (platform === 'Faras Car Ride' || platform === 'Faras' ? ' selected' : '') + '>🚗 Faras Car Ride</option>' +
                            '<option value="Faras Electric Car (EV)"' + (platform === 'Faras Electric Car (EV)' ? ' selected' : '') + '>⚡ Faras Electric Car Ride (EV)</option>' +
                            '<option value="Yego Car Ride"' + (platform === 'Yego Car Ride' ? ' selected' : '') + '>🚗 Yego Car Ride</option>' +
                            '<option value="Yego Electric Car (EV)"' + (platform === 'Yego Electric Car (EV)' ? ' selected' : '') + '>⚡ Yego Electric Car Ride (EV)</option>' +
                            '<option value="Little Cab"' + (platform === 'Little Cab' ? ' selected' : '') + '>🚗 Little Cab Car Ride</option>' +
                            '<option value="inDrive"' + (platform === 'inDrive' ? ' selected' : '') + '>🚗 inDrive Car Ride</option>' +
                        '</optgroup>' +
                        '<optgroup label="🛵 Motorbike / Boda Rides (Uber, Bolt, Faras, Yego — Petrol & EV)">' +
                            '<option value="Uber Boda (Motorbike)"' + (platform === 'Uber Boda (Motorbike)' ? ' selected' : '') + '>🛵 Uber Boda (Motorbike)</option>' +
                            '<option value="Uber Electric Boda (EV)"' + (platform === 'Uber Electric Boda (EV)' ? ' selected' : '') + '>🔋 Uber Electric Boda (EV)</option>' +
                            '<option value="Bolt Boda (Motorbike)"' + (platform === 'Bolt Boda (Motorbike)' ? ' selected' : '') + '>🛵 Bolt Boda (Motorbike)</option>' +
                            '<option value="Bolt Electric Boda (EV)"' + (platform === 'Bolt Electric Boda (EV)' ? ' selected' : '') + '>🔋 Bolt Electric Boda (EV)</option>' +
                            '<option value="Faras Boda (Motorbike)"' + (platform === 'Faras Boda (Motorbike)' ? ' selected' : '') + '>🛵 Faras Boda (Motorbike)</option>' +
                            '<option value="Faras Electric Boda (EV)"' + (platform === 'Faras Electric Boda (EV)' ? ' selected' : '') + '>🔋 Faras Electric Boda (EV)</option>' +
                            '<option value="Yego Boda (Motorbike)"' + (platform === 'Yego Boda (Motorbike)' ? ' selected' : '') + '>🛵 Yego Boda (Motorbike)</option>' +
                            '<option value="Yego Electric Boda (EV)"' + (platform === 'Yego Electric Boda (EV)' ? ' selected' : '') + '>🔋 Yego Electric Boda (EV)</option>' +
                            '<option value="Boda Passenger"' + (platform === 'Boda Passenger' ? ' selected' : '') + '>🛵 Stage / Private Boda (Motorbike / EV)</option>' +
                        '</optgroup>' +
                        '<optgroup label="💼 Offline / Direct">' +
                            '<option value="Direct Client"' + (platform === 'Direct Client' ? ' selected' : '') + '>💼 Private / Direct Client</option>' +
                        '</optgroup>' +
                    '</select>' +
                '</div>' +
                '<div class="sm:col-span-2">' +
                    '<input type="number" step="any" inputmode="decimal" value="' + earned + '" placeholder="Earned Ksh" class="stint-earned w-full p-2 border border-emerald-300 dark:border-emerald-700 dark:bg-gray-800 rounded-lg text-xs font-bold text-emerald-600 dark:text-emerald-400">' +
                '</div>' +
                '<div class="sm:col-span-3 flex items-center justify-between gap-1.5">' +
                    '<span class="stint-badge px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/80 text-blue-700 dark:text-blue-300 font-bold text-[11px] whitespace-nowrap border border-blue-200 dark:border-blue-900">' +
                        '⚡ Ksh 0/hr (0.0h)' +
                    '</span>' +
                    '<button type="button" class="btn-del-stint text-rose-500 hover:text-rose-700 font-bold p-1 hover:bg-rose-50 dark:hover:bg-rose-950 rounded-md transition" title="Delete stint">✕</button>' +
                '</div>';

            var delBtn = rowDiv.querySelector('.btn-del-stint');
            if (delBtn) {
                delBtn.onclick = function() {
                    rowDiv.remove();
                    recalcStintsSummary();
                };
            }

            var inputs = rowDiv.querySelectorAll('input, select');
            inputs.forEach(function(inp) {
                inp.oninput = recalcStintsSummary;
                inp.onchange = recalcStintsSummary;
            });

            list.appendChild(rowDiv);
            recalcStintsSummary();
        }

        function clearAllStints() {
            var list = document.getElementById('stints-list');
            if (list) list.innerHTML = '';
            recalcStintsSummary();
            var pEarn = document.querySelector('input[name="total_earned"]');
            if (pEarn) pEarn.value = '';
            calcDuration();
        }

        var shiftCurrentPage = 1;
        var shiftPageSize = 5;
        var shiftCurrentFilter = 'ALL';

        function setShiftFilter(type) {
            shiftCurrentFilter = type;
            shiftCurrentPage = 1;
            document.querySelectorAll('.shift-filter-btn').forEach(function(b) {
                b.className = 'shift-filter-btn px-2.5 py-1 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition cursor-pointer';
            });
            var activeBtn = document.getElementById('shift-filter-btn-' + type);
            if (activeBtn) {
                activeBtn.className = 'shift-filter-btn px-2.5 py-1 rounded-lg bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-xs font-bold transition cursor-pointer';
            }
            applyShiftDisplay();
        }

        function shiftGoToPage(p) {
            shiftCurrentPage = p;
            applyShiftDisplay();
            var card = document.getElementById('shift-history-card');
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }

        function shiftPrevPage() {
            if (shiftCurrentPage > 1) {
                shiftGoToPage(shiftCurrentPage - 1);
            }
        }

        function shiftNextPage() {
            var mobileItems = document.querySelectorAll('.shift-mobile-item');
            var matchingTotal = 0;
            mobileItems.forEach(function(el) {
                var itemType = el.getAttribute('data-power-type') || 'PETROL';
                if (shiftCurrentFilter === 'ALL' || itemType === shiftCurrentFilter) {
                    matchingTotal++;
                }
            });
            var totalPages = Math.max(1, Math.ceil(matchingTotal / shiftPageSize));
            if (shiftCurrentPage < totalPages) {
                shiftGoToPage(shiftCurrentPage + 1);
            }
        }

        function applyShiftDisplay() {
            var mobileItems = document.querySelectorAll('.shift-mobile-item');
            var desktopItems = document.querySelectorAll('.shift-desktop-item');
            var matchingTotal = 0;

            mobileItems.forEach(function(el) {
                var itemType = el.getAttribute('data-power-type') || 'PETROL';
                if (shiftCurrentFilter === 'ALL' || itemType === shiftCurrentFilter) {
                    matchingTotal++;
                }
            });

            var totalPages = Math.max(1, Math.ceil(matchingTotal / shiftPageSize));
            if (shiftCurrentPage > totalPages) {
                shiftCurrentPage = totalPages;
            }
            if (shiftCurrentPage < 1) {
                shiftCurrentPage = 1;
            }

            var startIdx = (shiftCurrentPage - 1) * shiftPageSize;
            var endIdx = startIdx + shiftPageSize;

            var mIdx = 0;
            mobileItems.forEach(function(el) {
                var itemType = el.getAttribute('data-power-type') || 'PETROL';
                if (shiftCurrentFilter === 'ALL' || itemType === shiftCurrentFilter) {
                    if (mIdx >= startIdx && mIdx < endIdx) {
                        el.classList.remove('hidden');
                    } else {
                        el.classList.add('hidden');
                    }
                    mIdx++;
                } else {
                    el.classList.add('hidden');
                }
            });

            var dIdx = 0;
            desktopItems.forEach(function(el) {
                var itemType = el.getAttribute('data-power-type') || 'PETROL';
                if (shiftCurrentFilter === 'ALL' || itemType === shiftCurrentFilter) {
                    if (dIdx >= startIdx && dIdx < endIdx) {
                        el.classList.remove('hidden');
                    } else {
                        el.classList.add('hidden');
                    }
                    dIdx++;
                } else {
                    el.classList.add('hidden');
                }
            });

            var startDisplay = matchingTotal === 0 ? 0 : startIdx + 1;
            var endDisplay = Math.min(endIdx, matchingTotal);

            var rangeEl = document.getElementById('shift-visible-range');
            if (rangeEl) rangeEl.innerText = startDisplay + '–' + endDisplay;

            var totalEl = document.getElementById('shift-total-filtered-count');
            if (totalEl) totalEl.innerText = String(matchingTotal);

            var pageInfoEl = document.getElementById('shift-page-info');
            if (pageInfoEl) pageInfoEl.innerText = 'Page ' + shiftCurrentPage + ' of ' + totalPages;

            var prevBtn = document.getElementById('shift-prev-btn');
            if (prevBtn) {
                if (shiftCurrentPage <= 1) {
                    prevBtn.disabled = true;
                    prevBtn.classList.add('opacity-40', 'cursor-not-allowed');
                } else {
                    prevBtn.disabled = false;
                    prevBtn.classList.remove('opacity-40', 'cursor-not-allowed');
                }
            }

            var nextBtn = document.getElementById('shift-next-btn');
            if (nextBtn) {
                if (shiftCurrentPage >= totalPages) {
                    nextBtn.disabled = true;
                    nextBtn.classList.add('opacity-40', 'cursor-not-allowed');
                } else {
                    nextBtn.disabled = false;
                    nextBtn.classList.remove('opacity-40', 'cursor-not-allowed');
                }
            }

            var paginationContainer = document.getElementById('shift-pagination-controls');
            if (paginationContainer) {
                if (matchingTotal <= shiftPageSize) {
                    paginationContainer.classList.add('hidden');
                } else {
                    paginationContainer.classList.remove('hidden');
                }
            }

            var pagesContainer = document.getElementById('shift-pagination-pages');
            if (pagesContainer) {
                var html = '';
                for (var p = 1; p <= totalPages; p++) {
                    var isActive = p === shiftCurrentPage;
                    html += '<button type="button" onclick="shiftGoToPage(' + p + ')" class="w-8 h-8 rounded-xl text-xs font-bold transition flex items-center justify-center cursor-pointer ' +
                        (isActive ? 'bg-blue-600 text-white shadow-xs' : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700') + '">' + p + '</button>';
                }
                pagesContainer.innerHTML = html;
            }
        }

        const SHIFT_TOTAL_KM = ${totalKmCovered};
        const SHIFT_TOTAL_FUEL = ${totalFuelExp};
        const SHIFT_TOTAL_MAINT = ${totalMaintExp};
        let BASE_ODOMETER = ${currentOdometer};

        window.addEventListener('DOMContentLoaded', () => {
            recalcStintsSummary();
            applyShiftDisplay();
            calcOdometerServiceStatus(false);
        });

        function calcSimStintYield() {
            const s = document.getElementById('sim_stint_start')?.value;
            const e = document.getElementById('sim_stint_end')?.value;
            const earn = parseFloat(document.getElementById('sim_stint_earned')?.value || '0') || 0;
            if (!s || !e) return;
            const sM = parseInt(s.split(':')[0]) * 60 + parseInt(s.split(':')[1]);
            const eM = parseInt(e.split(':')[0]) * 60 + parseInt(e.split(':')[1]);
            let diff = eM - sM;
            if (diff <= 0) diff += 24 * 60;
            const hrs = diff / 60;
            const yieldVal = hrs > 0 ? (earn / hrs).toFixed(2) : '0.00';
            const resEl = document.getElementById('sim_stint_result');
            if (resEl) {
                const curr = getCurrency();
                if (curr === 'USD') {
                    resEl.innerText = '$' + (parseFloat(yieldVal) / USD_TO_KES).toFixed(2) + ' / hr (' + hrs.toFixed(1) + 'h)';
                } else {
                    resEl.innerText = 'Ksh ' + parseFloat(yieldVal).toLocaleString(undefined, {minimumFractionDigits: 2}) + ' / hr (' + hrs.toFixed(1) + 'h)';
                }
            }
        }

        function shareStintWhatsApp(date, startTime, endTime, hours, trips, gross, fuel, food, airtime, misc, net, powerType, plate) {
            const hrs = parseFloat(hours) || 8;
            const g = parseFloat(gross) || 0;
            const f = parseFloat(fuel) || 0;
            const fd = parseFloat(food) || 0;
            const air = parseFloat(airtime) || 0;
            const m = parseFloat(misc) || 0;
            const n = parseFloat(net) || 0;
            const yieldVal = hrs > 0 ? (g / hrs).toFixed(2) : '0.00';
            const upkeep = fd + air + m;
            const savedMmf = (n * 0.20).toFixed(2);
            
            const text = "🏁 *Finatrack Daily Shift Performance*\\n" +
                         "📅 *Date:* " + date + "\\n" +
                         "🚗 *Vehicle:* " + (plate || 'Fleet Vehicle') + " (" + (powerType || 'PETROL') + ")\\n" +
                         "⏱️ *Working Hours:* " + (startTime || '11:00') + " - " + (endTime || '22:00') + " (" + hrs + "h) | *Trips:* " + (trips || 0) + "\\n" +
                         "💰 *Gross Inflow:* Ksh " + g.toLocaleString() + "\\n" +
                         "⛽ *Fuel / Energy:* Ksh " + f.toLocaleString() + "\\n" +
                         "🍲 *Upkeep & Lunch:* Ksh " + upkeep.toLocaleString() + "\\n" +
                         "🛡️ *Net Profit:* Ksh " + n.toLocaleString() + " (*Yield:* Ksh " + yieldVal + "/hr)\\n" +
                         "💧 *Waterfall Saved:* Ksh " + savedMmf + " to Ziidi MMF\\n" +
                         "----------------------------\\n" +
                         "_Logged via Finatrack Fleet_ 🇰🇪";

            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(text).catch(() => {});
                }
            } catch(e) {}
            
            const waUrl = "https://api.whatsapp.com/send?text=" + encodeURIComponent(text);
            window.open(waUrl, '_blank');
        }

        function syncOdoFromLastService() {
            const lastEl = document.getElementById('last_service_odo_input');
            const curEl = document.getElementById('current_odometer_input');
            const liveKm = parseFloat(document.getElementById('shift_km_input')?.value) || 0;
            const last = parseFloat(lastEl?.value) || 0;
            const syncedCur = Number((last + liveKm).toFixed(1));
            BASE_ODOMETER = last;
            if (curEl) curEl.value = String(syncedCur);
            calcOdometerServiceStatus(true);
        }

        function getEffectiveStartOdo() {
            const startEl = document.getElementById('shift_start_odo_input');
            const parsed = parseFloat(startEl?.value);
            return !isNaN(parsed) && parsed >= 0 ? parsed : BASE_ODOMETER;
        }

        function onShiftClosingOdoInput() {
            const startOdo = getEffectiveStartOdo();
            const closeEl = document.getElementById('shift_closing_odo_input');
            const kmEl = document.getElementById('shift_km_input');
            const closingOdo = parseFloat(closeEl?.value);
            if (!isNaN(closingOdo) && closingOdo >= startOdo && startOdo >= 0) {
                const calculatedKm = Number((closingOdo - startOdo).toFixed(1));
                if (kmEl) kmEl.value = String(calculatedKm);
            } else if (closeEl && closeEl.value === '' && kmEl) {
                kmEl.value = '';
            }
            onShiftKmOrFuelInput('CLOSING_ODO');
        }

        function onShiftStartOdoInput() {
            const startOdo = getEffectiveStartOdo();
            BASE_ODOMETER = startOdo;
            const closeEl = document.getElementById('shift_closing_odo_input');
            const kmEl = document.getElementById('shift_km_input');
            const closingOdo = parseFloat(closeEl?.value);
            if (!isNaN(closingOdo) && closingOdo >= startOdo) {
                if (kmEl) kmEl.value = String(Number((closingOdo - startOdo).toFixed(1)));
                onShiftKmOrFuelInput('CLOSING_ODO');
            } else {
                onShiftKmOrFuelInput('KM');
            }
        }

        function onShiftKmOrFuelInput(source) {
            const startOdo = getEffectiveStartOdo();
            BASE_ODOMETER = startOdo;
            const liveKm = Math.max(0, parseFloat(document.getElementById('shift_km_input')?.value) || 0);
            const liveFuel = Math.max(0, parseFloat(document.getElementById('shift_fuel_cost_input')?.value) || 0);
            const closeEl = document.getElementById('shift_closing_odo_input');
            const curEl = document.getElementById('current_odometer_input');
            const last = parseFloat(document.getElementById('last_service_odo_input')?.value) || 0;
            const interval = parseFloat(document.getElementById('service_interval_km_select')?.value) || 3000;

            let projectedOdo = Number((startOdo + liveKm).toFixed(1));
            if (source === 'CLOSING_ODO') {
                const explicitClosing = parseFloat(closeEl?.value);
                if (!isNaN(explicitClosing) && explicitClosing >= startOdo) {
                    projectedOdo = Number(explicitClosing.toFixed(1));
                }
            } else if (closeEl && document.activeElement?.id !== 'shift_closing_odo_input') {
                if (liveKm > 0) {
                    closeEl.value = String(projectedOdo);
                }
            }

            if (curEl && (liveKm > 0 || projectedOdo > 0 || document.activeElement?.id === 'shift_km_input' || document.activeElement?.id === 'shift_closing_odo_input')) {
                curEl.value = String(projectedOdo);
            }

            const previewEl = document.getElementById('shift-live-cpk-odo-preview');
            if (previewEl) {
                if (liveKm > 0 || liveFuel > 0) {
                    previewEl.classList.remove('hidden');
                    const shiftCpk = liveKm > 0 ? (liveFuel / liveKm).toFixed(2) : '0.00';
                    const nextDue = last + interval;
                    const rem = Number((nextDue - projectedOdo).toFixed(1));
                    previewEl.innerText = '⚡ Auto-Calc: ' + liveKm.toLocaleString() + ' km covered (Odo ' + startOdo.toLocaleString() + ' → ' + projectedOdo.toLocaleString() + ' km) • CPK: Ksh ' + shiftCpk + '/km • ' + (rem > 0 ? rem.toLocaleString() + ' km to service' : 'Service Due!');
                } else {
                    previewEl.classList.add('hidden');
                }
            }

            calcOdometerServiceStatus(false);
            updateStrictSaverAudit();
        }

        var STRICT_NET_FLOOR = ${strictNetFloor};
        var STRICT_TODAY_NET_TARGET = ${activeTodayNetTarget};
        var STRICT_TODAY_GROSS_TARGET = ${activeTodayGrossTarget};
        var STRICT_TARGET_MODE = ${safeJsonForScript(activeTargetMode)};
        var STRICT_FUEL_ALLOWANCE = ${strictFuelAllowance};
        var STRICT_LUNCH_ALLOWANCE = ${strictLunchAllowance};
        var STRICT_AIRTIME_ALLOWANCE = ${strictAirtimeAllowance};
        var STRICT_PERSONAL_CAP = ${strictPersonalCap};
        var STRICT_DAILY_KODI = ${strictDailyKodi};
        var STRICT_SAVE_UNSPENT_LUNCH = ${saveUnspentLunch ? 'true' : 'false'};
        var STRICT_SHORTFALL = ${cumulativeOverdueKes};
        var STRICT_EXPECTED_ACC_BALANCE = ${expectedSavingsAccountBalance};
        var STRICT_SAVINGS_ACC_NAME = ${safeJsonForScript(savingsAccountName)};

        function onStrictSavingsAccChange(sel) {
            if (!sel || !sel.selectedOptions || !sel.selectedOptions[0]) return;
            var opt = sel.selectedOptions[0];
            var accNameInput = document.getElementById('strict_savings_acc_name_input');
            var balanceInput = document.getElementById('strict_starting_savings_input');
            if (accNameInput && opt.dataset.accname) {
                accNameInput.value = opt.dataset.accname;
                STRICT_SAVINGS_ACC_NAME = opt.dataset.accname;
            }
            if (balanceInput && opt.dataset.balance !== undefined) {
                balanceInput.value = opt.dataset.balance;
                STRICT_EXPECTED_ACC_BALANCE = parseFloat(opt.dataset.balance) || 0;
            }
            var shiftSel = document.getElementById('shift_earnings_account_select');
            if (shiftSel && sel.value) {
                for (var i = 0; i < shiftSel.options.length; i++) {
                    if (shiftSel.options[i].value === sel.value) {
                        shiftSel.value = sel.value;
                        break;
                    }
                }
            }
            updateStrictSaverAudit();
        }
        window.onStrictSavingsAccChange = onStrictSavingsAccChange;

        function setShiftLunchMode(ateAtHome) {
            var foodInput = document.querySelector('input[name="food_spent"]');
            if (foodInput) {
                foodInput.value = ateAtHome ? '0' : String(STRICT_LUNCH_ALLOWANCE);
            }
            var badgeEl = document.getElementById('shift-lunch-bonus-badge');
            if (badgeEl) {
                if (ateAtHome) {
                    badgeEl.className = 'mt-1 text-[10px] font-black text-emerald-600 dark:text-emerald-400';
                    badgeEl.innerText = '🏠 12:00 PM Home-Lunch Rule Active: +Ksh ' + STRICT_LUNCH_ALLOWANCE.toLocaleString() + ' unspent lunch locked into today\\'s savings!';
                } else {
                    badgeEl.className = 'mt-1 text-[10px] font-semibold text-gray-500 dark:text-gray-400';
                    badgeEl.innerText = '🍲 Standard Lunch Allowance: Ksh ' + STRICT_LUNCH_ALLOWANCE.toLocaleString() + ' (or click Ate at Home to save +Ksh ' + STRICT_LUNCH_ALLOWANCE.toLocaleString() + ')';
                }
            }
            updateStrictSaverAudit();
        }

        function updateStrictContractPreview() {
            var nf = Math.max(100, parseFloat(document.getElementById('strict_net_floor_input')?.value) || 1000);
            var fa = Math.max(0, parseFloat(document.getElementById('strict_fuel_allowance_input')?.value) || 0);
            var la = Math.max(0, parseFloat(document.getElementById('strict_lunch_allowance_input')?.value) || 0);
            var aa = Math.max(0, parseFloat(document.getElementById('strict_airtime_allowance_input')?.value) || 0);
            var pc = la + aa;
            var dk = Math.max(0, parseFloat(document.getElementById('strict_daily_kodi_input')?.value) || 0);
            var sul = document.getElementById('strict_save_unspent_lunch_select')?.value !== '0';
            STRICT_NET_FLOOR = nf;
            STRICT_FUEL_ALLOWANCE = fa;
            STRICT_LUNCH_ALLOWANCE = la;
            STRICT_AIRTIME_ALLOWANCE = aa;
            STRICT_PERSONAL_CAP = pc;
            STRICT_DAILY_KODI = dk;
            STRICT_SAVE_UNSPENT_LUNCH = sul;
            var reqGross = (STRICT_TARGET_MODE === 'FLEX_RANDOM' && STRICT_TODAY_GROSS_TARGET > 0 ? STRICT_TODAY_GROSS_TARGET : (nf + fa + pc + dk)) + STRICT_SHORTFALL;
            var reqEl = document.getElementById('strict_required_gross_display');
            if (reqEl) reqEl.innerText = 'Ksh ' + reqGross.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
            var floorEl = document.getElementById('strict_net_floor_display');
            if (floorEl) floorEl.innerText = 'Ksh ' + nf.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
            var capEl = document.getElementById('strict_cap_display');
            if (capEl) capEl.innerText = 'Ksh ' + pc.toLocaleString();
            updateStrictSaverAudit();
        }

        function updateStrictSaverAudit() {
            var gross = Math.max(0, parseFloat(document.querySelector('input[name="total_earned"]')?.value) || 0);
            var fuel = Math.max(0, parseFloat(document.getElementById('shift_fuel_cost_input')?.value) || 0);
            var foodRaw = document.querySelector('input[name="food_spent"]')?.value;
            var food = Math.max(0, parseFloat(foodRaw) || 0);
            var airtime = Math.max(0, parseFloat(document.querySelector('input[name="airtime_spent"]')?.value) || 0);
            var misc = Math.max(0, parseFloat(document.querySelector('input[name="misc_expenses"]')?.value) || 0);

            var unremittedUber = Math.max(0, parseFloat(document.getElementById('shift_unremitted_uber')?.value) || 0);
            var unremittedBolt = Math.max(0, parseFloat(document.getElementById('shift_unremitted_bolt')?.value) || 0);
            var unremittedTotal = unremittedUber + unremittedBolt;

            var personalSpend = food + airtime + misc;
            var totalExp = fuel + personalSpend;
            var pureNet = Math.max(0, gross - totalExp - unremittedTotal);
            var lunchSaved = STRICT_SAVE_UNSPENT_LUNCH ? Math.max(0, STRICT_LUNCH_ALLOWANCE - food) : 0;
            var baseTodayNet = (STRICT_TARGET_MODE === 'FLEX_RANDOM' && STRICT_TODAY_NET_TARGET > STRICT_NET_FLOOR) ? STRICT_TODAY_NET_TARGET : STRICT_NET_FLOOR;
            var strictTargetToday = baseTodayNet + lunchSaved;
            var projectedAccBalance = STRICT_EXPECTED_ACC_BALANCE + Math.max(0, pureNet);

            var netVerdictEl = document.getElementById('live-strict-net-verdict');
            var capVerdictEl = document.getElementById('live-strict-cap-verdict');
            var splitLinkEl = document.getElementById('live-strict-split-link');

            if (netVerdictEl) {
                if (gross <= 0) {
                    netVerdictEl.className = 'text-xs font-extrabold text-indigo-300';
                    netVerdictEl.innerText = '🎯 Strict Daily Contract: Save Ksh ' + strictTargetToday.toLocaleString() + (lunchSaved > 0 ? ' (Ksh ' + STRICT_NET_FLOOR.toLocaleString() + ' Target + 🏠 Ksh ' + lunchSaved.toLocaleString() + ' Home-Lunch Saved)' : ' Net Target') + ' • 🏦 Your ' + STRICT_SAVINGS_ACC_NAME + ' currently reads: Ksh ' + STRICT_EXPECTED_ACC_BALANCE.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
                } else if (pureNet >= strictTargetToday) {
                    var extraProfit = pureNet - strictTargetToday;
                    netVerdictEl.className = 'text-xs font-extrabold text-emerald-400';
                    netVerdictEl.innerText = '🎉 CONGRATS! You saved Ksh ' + pureNet.toLocaleString() + ' today (Ksh ' + STRICT_NET_FLOOR.toLocaleString() + ' Target' + (lunchSaved > 0 ? ' + Ksh ' + lunchSaved.toLocaleString() + ' Home-Lunch Saved' : '') + (extraProfit > 0 ? ' + Ksh ' + extraProfit.toLocaleString() + ' Extra Profit' : '') + ')! 🏦 Your ' + STRICT_SAVINGS_ACC_NAME + ' should now read: Ksh ' + projectedAccBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
                } else {
                    var todayDeficit = strictTargetToday - Math.max(0, pureNet);
                    var totalOverdue = STRICT_SHORTFALL + todayDeficit;
                    netVerdictEl.className = 'text-xs font-extrabold text-rose-400';
                    netVerdictEl.innerText = '💪 LET\\'S CATCH UP! You have an overdue of Ksh ' + totalOverdue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' (Today\\'s Net: Ksh ' + Math.max(0, pureNet).toLocaleString() + ' vs Ksh ' + strictTargetToday.toLocaleString() + ' strict target' + (lunchSaved > 0 ? ' incl. Ksh ' + lunchSaved.toLocaleString() + ' home-lunch lock' : '') + '). 🏦 Your ' + STRICT_SAVINGS_ACC_NAME + ' should now read: Ksh ' + projectedAccBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
                }
            }

            if (capVerdictEl) {
                if (personalSpend <= STRICT_PERSONAL_CAP && fuel <= STRICT_FUEL_ALLOWANCE) {
                    capVerdictEl.className = 'text-[11px] font-bold text-emerald-300';
                    capVerdictEl.innerText = '🟢 Shift Expenses Within Budget! Fuel: Ksh ' + fuel.toLocaleString() + '/' + STRICT_FUEL_ALLOWANCE.toLocaleString() + ' • Lunch: Ksh ' + food.toLocaleString() + '/' + STRICT_LUNCH_ALLOWANCE.toLocaleString() + (lunchSaved > 0 ? ' (🏠 +Ksh ' + lunchSaved.toLocaleString() + ' Lunch Saved!)' : '') + ' • Airtime: Ksh ' + airtime.toLocaleString() + '/' + STRICT_AIRTIME_ALLOWANCE.toLocaleString();
                } else {
                    var overCap = Math.max(0, personalSpend - STRICT_PERSONAL_CAP) + Math.max(0, fuel - STRICT_FUEL_ALLOWANCE);
                    capVerdictEl.className = 'text-[11px] font-black text-amber-300';
                    capVerdictEl.innerText = '⚠️ Expense Check: Fuel Ksh ' + fuel.toLocaleString() + '/' + STRICT_FUEL_ALLOWANCE.toLocaleString() + ' • Lunch Ksh ' + food.toLocaleString() + '/' + STRICT_LUNCH_ALLOWANCE.toLocaleString() + ' • Airtime Ksh ' + airtime.toLocaleString() + '/' + STRICT_AIRTIME_ALLOWANCE.toLocaleString() + (overCap > 0 ? ' (Ksh ' + overCap.toLocaleString() + ' above standard budget)' : '');
                }
            }

            if (splitLinkEl && pureNet > 0) {
                splitLinkEl.href = '/?pay_yourself_amount=' + pureNet.toFixed(2) + '#waterfall-card';
                splitLinkEl.innerText = '👑 23:50 Split Ksh ' + pureNet.toLocaleString() + ' Now →';
            }

            syncCashVsWalletSplit(false);
        }

        function syncPlatformSplitToGross() {
            var uber = Math.max(0, parseFloat(document.getElementById('shift_uber_earned')?.value) || 0);
            var bolt = Math.max(0, parseFloat(document.getElementById('shift_bolt_earned')?.value) || 0);
            var glovo = Math.max(0, parseFloat(document.getElementById('shift_glovo_earned')?.value) || 0);
            var faras = Math.max(0, parseFloat(document.getElementById('shift_faras_earned')?.value) || 0);
            var yego = Math.max(0, parseFloat(document.getElementById('shift_yego_earned')?.value) || 0);
            var little = Math.max(0, parseFloat(document.getElementById('shift_little_earned')?.value) || 0);
            var direct = Math.max(0, parseFloat(document.getElementById('shift_direct_cash_earned')?.value) || 0);
            var sum = uber + bolt + glovo + faras + yego + little + direct;
            if (sum > 0) {
                var grossInp = document.querySelector('input[name="total_earned"]');
                if (grossInp) {
                    grossInp.value = String(sum);
                }
            }
            updateStrictSaverAudit();
        }

        function filterPlatformStats(cat) {
            document.querySelectorAll('.plat-filter-btn').forEach(function(b) {
                b.className = 'plat-filter-btn px-2.5 py-1 rounded-lg text-gray-400 hover:text-white transition cursor-pointer text-[10px] font-bold';
            });
            var activeBtn = document.getElementById('plat-btn-' + cat);
            if (activeBtn) {
                activeBtn.className = 'plat-filter-btn px-2.5 py-1 rounded-lg bg-indigo-600 text-white shadow-xs font-bold transition cursor-pointer text-[10px]';
            }
            document.querySelectorAll('.platform-stat-row').forEach(function(row) {
                var rCat = row.getAttribute('data-category');
                if (cat === 'ALL' || rCat === cat) {
                    row.classList.remove('hidden');
                } else {
                    row.classList.add('hidden');
                }
            });
        }
        window.filterPlatformStats = filterPlatformStats;

        function syncCashVsWalletSplit(fromCashOrWalletInput) {
            var gross = Math.max(0, parseFloat(document.querySelector('input[name="total_earned"]')?.value) || 0);
            var fuel = Math.max(0, parseFloat(document.getElementById('shift_fuel_cost_input')?.value) || 0);
            var food = Math.max(0, parseFloat(document.querySelector('input[name="food_spent"]')?.value) || 0);
            var airtime = Math.max(0, parseFloat(document.querySelector('input[name="airtime_spent"]')?.value) || 0);
            var misc = Math.max(0, parseFloat(document.querySelector('input[name="misc_expenses"]')?.value) || 0);
            var totalExp = fuel + food + airtime + misc;

            var unremittedUber = Math.max(0, parseFloat(document.getElementById('shift_unremitted_uber')?.value) || 0);
            var unremittedBolt = Math.max(0, parseFloat(document.getElementById('shift_unremitted_bolt')?.value) || 0);
            var unremittedTotal = unremittedUber + unremittedBolt;

            var cashInp = document.getElementById('shift_cash_in_hand');
            var walletInp = document.getElementById('shift_app_wallet_balance');
            var summaryEl = document.getElementById('shift_wallet_reconcile_summary');
            if (!cashInp || !walletInp) return;

            var cashVal = Math.max(0, parseFloat(cashInp.value) || 0);
            var walletVal = Math.max(0, parseFloat(walletInp.value) || 0);

            if (fromCashOrWalletInput === 'CASH' && gross > 0) {
                walletVal = Math.max(0, gross - cashVal);
                walletInp.value = String(walletVal);
            } else if (fromCashOrWalletInput === 'WALLET' && gross > 0) {
                cashVal = Math.max(0, gross - walletVal);
                cashInp.value = String(cashVal);
            }

            var effectiveCash = (cashVal > 0 || walletVal > 0) ? cashVal : gross;
            var liquidPocketNet = Math.max(0, effectiveCash - totalExp - unremittedTotal);
            if (summaryEl) {
                var sumHtml = '💵 Liquid Pocket Cash (After Expenses): <strong class="text-emerald-600 dark:text-emerald-400">Ksh ' + liquidPocketNet.toLocaleString() + '</strong> • 📱 Stuck in App Wallet: <strong class="text-amber-600 dark:text-amber-400">Ksh ' + walletVal.toLocaleString() + '</strong>';
                if (unremittedTotal > 0) {
                    sumHtml += ' • 🚗 Held for Uber/Bolt: <strong class="text-rose-500 font-bold">Ksh ' + unremittedTotal.toLocaleString() + ' (Protected from Split)</strong>';
                }
                summaryEl.innerHTML = sumHtml;
            }
        }

        function applyRoadsidePreset(typeKey, titleHint, defaultAmt) {
            var drawer = document.getElementById('add-roadside-incident-drawer');
            if (drawer) drawer.classList.remove('hidden');
            var typeSel = document.getElementById('roadside_incident_type_select');
            var titleInp = document.getElementById('roadside_incident_title_input');
            var amtInp = document.getElementById('roadside_incident_amount_input');
            if (typeSel) typeSel.value = typeKey;
            if (titleInp) titleInp.value = titleHint;
            if (amtInp && defaultAmt) amtInp.value = String(defaultAmt);
            if (amtInp) amtInp.focus();
        }

        window.syncPlatformSplitToGross = syncPlatformSplitToGross;
        window.syncCashVsWalletSplit = syncCashVsWalletSplit;
        window.applyRoadsidePreset = applyRoadsidePreset;

        function calcOdometerServiceStatus(fromUserEdit) {
            const curInput = document.getElementById('current_odometer_input');
            const lastInput = document.getElementById('last_service_odo_input');
            const intervalSelect = document.getElementById('service_interval_km_select');
            const cur = parseFloat(curInput?.value) || 0;
            const last = parseFloat(lastInput?.value) || 0;
            const interval = parseFloat(intervalSelect?.value) || 3000;
            const liveKm = Math.max(0, parseFloat(document.getElementById('shift_km_input')?.value) || 0);
            const liveFuel = Math.max(0, parseFloat(document.getElementById('shift_fuel_cost_input')?.value) || 0);

            if (fromUserEdit) {
                BASE_ODOMETER = Math.max(0, Number((cur - liveKm).toFixed(1)));
            }

            const nextOdo = Number((last + interval).toFixed(1));
            const remaining = Number((nextOdo - cur).toFixed(1));
            const drivenSinceService = Math.max(0, Number((cur - last).toFixed(1)));

            const nextEl = document.getElementById('next_service_odo_display');
            const badgeEl = document.getElementById('odo_service_badge');
            const drivenEl = document.getElementById('km_since_service_display');
            const svcOdoInput = document.getElementById('service_odometer_form_input');

            if (nextEl) nextEl.innerText = nextOdo.toLocaleString() + ' km';
            if (drivenEl) drivenEl.innerText = drivenSinceService.toLocaleString() + ' km';
            if (svcOdoInput && !svcOdoInput.dataset.touched) svcOdoInput.value = String(cur);

            if (badgeEl) {
                if (remaining <= 0) {
                    badgeEl.className = 'px-2.5 py-1 rounded-full text-xs font-black bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-300 animate-pulse';
                    badgeEl.innerText = '🚨 Overdue by ' + Math.abs(remaining).toLocaleString() + ' km!';
                } else if (remaining <= 500) {
                    badgeEl.className = 'px-2.5 py-1 rounded-full text-xs font-black bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 border border-amber-300';
                    badgeEl.innerText = '⚠️ Service Soon (' + remaining.toLocaleString() + ' km left)';
                } else {
                    badgeEl.className = 'px-2.5 py-1 rounded-full text-xs font-black bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300';
                    badgeEl.innerText = '✅ In Good Standing (' + remaining.toLocaleString() + ' km left)';
                }
            }

            // Calculate Real CPK from shift logs (plus live shift inputs) or odometer delta fallback
            const totalKmWithLive = Number((SHIFT_TOTAL_KM + liveKm).toFixed(1));
            const totalFuelWithLive = SHIFT_TOTAL_FUEL + liveFuel;
            const cpkDist = totalKmWithLive > 0 ? totalKmWithLive : drivenSinceService;
            const defaultCpk = currentPowerType === 'ELECTRIC' ? 1.80 : 4.50;
            const realFuelCpk = (cpkDist > 0 && totalFuelWithLive > 0)
                ? (totalFuelWithLive / cpkDist).toFixed(2)
                : (totalKmWithLive > 0 ? (totalFuelWithLive / totalKmWithLive).toFixed(2) : defaultCpk.toFixed(2));
            const realAllInCpk = (cpkDist > 0 && (totalFuelWithLive + SHIFT_TOTAL_MAINT) > 0)
                ? ((totalFuelWithLive + SHIFT_TOTAL_MAINT) / cpkDist).toFixed(2)
                : realFuelCpk;

            const cpkEl = document.getElementById('real_cpk_display');
            if (cpkEl) {
                cpkEl.innerHTML = 'Ksh ' + realFuelCpk + ' <span class="text-[10px] text-gray-400 font-normal">/ km</span>';
            }
            const cpkAllInEl = document.getElementById('real_all_in_cpk_display');
            if (cpkAllInEl) {
                cpkAllInEl.innerText = 'All-in (Fuel+Maint): Ksh ' + realAllInCpk + '/km';
            }
            const shiftKmBadgeEl = document.getElementById('odo_shift_km_total_badge');
            if (shiftKmBadgeEl) {
                shiftKmBadgeEl.innerText = 'Driven since service: ' + drivenSinceService.toLocaleString() + ' km';
            }

            try {
                localStorage.setItem('finatrack_current_odo', String(BASE_ODOMETER));
                localStorage.setItem('finatrack_last_service_odo', String(last));
                localStorage.setItem('finatrack_interval_km', String(interval));
                const cfgObj = {
                    base_odometer: BASE_ODOMETER,
                    current_odometer: BASE_ODOMETER,
                    last_service_odo: last,
                    service_interval_km: interval,
                    updated_at: new Date().toISOString()
                };
                document.cookie = "finatrack_odometer_config=" + encodeURIComponent(JSON.stringify(cfgObj)) + ";path=/;max-age=31536000;SameSite=Lax";
            } catch(e) {}
        }

        function showTimeTab(tabId, btn) {
            document.querySelectorAll('.time-tab-content').forEach(el => el.classList.add('hidden'));
            const target = document.getElementById('time-tab-' + tabId);
            if (target) target.classList.remove('hidden');

            document.querySelectorAll('.time-tab-btn').forEach(b => {
                b.classList.remove('bg-blue-600', 'text-white', 'dark:bg-blue-600');
                b.classList.add('bg-white', 'dark:bg-gray-800', 'text-gray-700', 'dark:text-gray-300');
            });
            if (btn) {
                btn.classList.remove('bg-white', 'dark:bg-gray-800', 'text-gray-700', 'dark:text-gray-300');
                btn.classList.add('bg-blue-600', 'text-white');
            }
        }

        function calcServiceTotal() {
            const oil = parseFloat(document.getElementById('service_oil_cost')?.value) || 0;
            const pads = parseFloat(document.getElementById('service_brake_pad_cost')?.value) || 0;
            const plug = parseFloat(document.getElementById('service_spark_plug_cost')?.value) || 0;
            const labor = parseFloat(document.getElementById('service_labor_cost')?.value) || 0;
            const other = parseFloat(document.getElementById('service_other_cost')?.value) || 0;
            const total = oil + pads + plug + labor + other;
            const totalInput = document.getElementById('service_total_cost');
            if (totalInput) totalInput.value = total > 0 ? total.toFixed(2) : '';
            const badge = document.getElementById('service_total_badge');
            if (badge) {
                const curr = getCurrency();
                badge.innerText = curr === 'Ksh' ? 'Ksh ' + total.toLocaleString(undefined, {minimumFractionDigits: 2}) : '$' + (total / USD_TO_KES).toLocaleString(undefined, {minimumFractionDigits: 2});
            }
        }

        function toggleComplianceDrawer(id) {
            const drawer = document.getElementById('comp-drawer-' + id);
            if (drawer) drawer.classList.toggle('hidden');
        }

        function computeDefaultExpiryDate(monthsAhead) {
            const d = new Date();
            d.setMonth(d.getMonth() + (parseInt(monthsAhead, 10) || 12));
            return d.toISOString().slice(0, 10);
        }

        function onDocIntervalChanged(monthsVal) {
            const expiryInput = document.getElementById('new-doc-expiry-input');
            if (expiryInput) {
                expiryInput.value = computeDefaultExpiryDate(monthsVal);
            }
        }

        function onDocTypePresetChanged(typeVal) {
            const titleInput = document.getElementById('new-doc-title-input');
            const intervalSelect = document.getElementById('new-doc-interval-select');
            const expiryInput = document.getElementById('new-doc-expiry-input');
            const notesInput = document.getElementById('new-doc-notes-input');
            const selectEl = document.getElementById('new-doc-category-select');
            if (selectEl && selectEl.value !== typeVal) {
                selectEl.value = typeVal;
            }
            if (!titleInput) return;

            let months = '12';
            let placeholderNotes = 'e.g. Reference / Policy number, issuing authority, or renewal notes...';

            if (typeVal === 'GOOD_CONDUCT') {
                titleInput.value = 'Certificate of Good Conduct (DCI Police Clearance)';
                months = '12';
                placeholderNotes = 'e.g. eCitizen Ref #PCC-..., DCI / Huduma Centre (Required by Uber, Bolt & SACCOs)';
            } else if (typeVal === 'DL') {
                titleInput.value = 'NTSA Driving License (Smart DL)';
                months = '36';
                placeholderNotes = 'e.g. DL #..., Class A2 / B / C endorsement';
            } else if (typeVal === 'PSV_BADGE') {
                titleInput.value = 'NTSA PSV Driver Badge';
                months = '12';
                placeholderNotes = 'e.g. NTSA TIMS Badge #..., Ride-Hailing / PSV Endorsement';
            } else if (typeVal === 'FOOD_HANDLER') {
                titleInput.value = 'County Food Handler Medical Certificate';
                months = '6';
                placeholderNotes = 'e.g. Nairobi County Health Cert #... (Bolt Food / Glovo / Uber Eats)';
            } else if (typeVal === 'KRA_TCC') {
                titleInput.value = 'KRA Tax Compliance Certificate (TCC)';
                months = '12';
                placeholderNotes = 'e.g. KRA PIN A0..., iTax TCC Serial #...';
            } else if (typeVal === 'HEALTH_COVER') {
                titleInput.value = 'SHA / NHIF & Rider Personal Accident Cover';
                months = '12';
                placeholderNotes = 'e.g. SHA / NHIF Member #..., Personal Accident Policy';
            } else if (typeVal === 'SACCO_ID') {
                titleInput.value = 'SACCO / Stage Membership Permit';
                months = '12';
                placeholderNotes = 'e.g. SACCO Member #..., Stage / Welfare Sticker';
            } else if (typeVal === 'NATIONAL_ID') {
                titleInput.value = 'National ID / Passport';
                months = '60';
                placeholderNotes = 'e.g. ID / Passport #...';
            } else if (typeVal === 'UBER_INSPECT') {
                titleInput.value = 'Uber / Bolt Vehicle Inspection Report';
                months = '12';
                placeholderNotes = 'e.g. Partner Inspection Centre, Sticker / Pass Ref #...';
            } else if (typeVal === 'INSURANCE_PSV') {
                titleInput.value = 'Commercial PSV / Ride-Hail Insurance';
                months = '12';
                placeholderNotes = 'e.g. Policy #POL-..., Directline / Heritage / Britam';
            } else if (typeVal === 'SPEED_GOVERNOR') {
                titleInput.value = 'NTSA Speed Governor & Limiter Certificate';
                months = '12';
                placeholderNotes = 'e.g. Governor Serial #..., Vendor & Sim Expiry';
            } else if (typeVal === 'INSPECTION') {
                titleInput.value = 'NTSA Motor Vehicle Inspection Certificate';
                months = '12';
                placeholderNotes = 'e.g. NTSA Booking Ref #..., Likoni Rd / Industrial Area';
            } else if (typeVal === 'INSURANCE_COMP') {
                titleInput.value = 'Comprehensive Vehicle / Motorbike Insurance';
                months = '12';
                placeholderNotes = 'e.g. Policy #..., Underwriter & Agent Contact';
            } else if (typeVal === 'INSURANCE_TP') {
                titleInput.value = 'Third-Party Vehicle / Motorbike Insurance';
                months = '12';
                placeholderNotes = 'e.g. Policy #..., Monthly or Annual Third-Party Cover';
            } else if (typeVal === 'PSV') {
                titleInput.value = 'County PSV Sticker / Parking Permit';
                months = '12';
                placeholderNotes = 'e.g. County Receipt #..., Zone / Stage Permit';
            } else if (typeVal === 'LOGBOOK') {
                titleInput.value = 'Vehicle Logbook / Asset Registration';
                months = '36';
                placeholderNotes = 'e.g. Logbook #..., NTSA TIMS Registered Owner';
            } else if (typeVal === 'CUSTOM') {
                titleInput.value = '';
                months = '12';
                placeholderNotes = 'Enter any reference number, issuer, or notes for your custom document...';
                titleInput.focus();
            }

            if (intervalSelect) intervalSelect.value = months;
            if (expiryInput && !expiryInput.value) {
                expiryInput.value = computeDefaultExpiryDate(months);
            } else if (expiryInput) {
                expiryInput.value = computeDefaultExpiryDate(months);
            }
            if (notesInput) notesInput.placeholder = placeholderNotes;
        }

        function selectDocPresetQuick(presetKey) {
            const container = document.getElementById('new-comp-form-container');
            if (container) {
                container.classList.remove('hidden');
            }
            onDocTypePresetChanged(presetKey);
            if (container) {
                container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        }

        function openNewDocWithCamera(side) {
            const container = document.getElementById('new-comp-form-container');
            if (container) {
                container.classList.remove('hidden');
                container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            openDocCameraCapture(null, null, side || 'front');
        }

        function toggleMaintDrawer(forceOpen) {
            const container = document.getElementById('maint-log-form-container');
            if (!container) return;
            if (forceOpen === true) {
                container.classList.remove('hidden');
            } else if (forceOpen === false) {
                container.classList.add('hidden');
            } else {
                container.classList.toggle('hidden');
            }
            if (!container.classList.contains('hidden')) {
                container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                setTimeout(function() {
                    const oilInp = document.getElementById('service_oil_cost');
                    if (oilInp) oilInp.focus();
                }, 150);
            }
        }

        function applyMaintRepairPreset(titleStr, oilKes, padsKes, plugKes, laborKes, otherKes, notesStr) {
            const container = document.getElementById('maint-log-form-container');
            if (container) {
                container.classList.remove('hidden');
                container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            const titleInp = document.getElementById('service_type_input');
            const oilInp = document.getElementById('service_oil_cost');
            const padsInp = document.getElementById('service_brake_pad_cost');
            const plugInp = document.getElementById('service_spark_plug_cost');
            const laborInp = document.getElementById('service_labor_cost');
            const otherInp = document.getElementById('service_other_cost');
            const notesInp = document.getElementById('service_notes_input');

            if (titleInp && titleStr !== undefined) titleInp.value = titleStr;
            if (oilInp) oilInp.value = oilKes > 0 ? String(oilKes) : '';
            if (padsInp) padsInp.value = padsKes > 0 ? String(padsKes) : '';
            if (plugInp) plugInp.value = plugKes > 0 ? String(plugKes) : '';
            if (laborInp) laborInp.value = laborKes > 0 ? String(laborKes) : '';
            if (otherInp) otherInp.value = otherKes > 0 ? String(otherKes) : '';
            if (notesInp && notesStr !== undefined) notesInp.value = notesStr;

            calcServiceTotal();
            if (titleStr === '' && titleInp) {
                titleInp.focus();
            }
        }

        window.toggleMaintDrawer = toggleMaintDrawer;
        window.applyMaintRepairPreset = applyMaintRepairPreset;
        window.calcServiceTotal = calcServiceTotal;

        // ==========================================
        // 📄 DIGITAL GLOVEBOX, LIVE CAMERA & DOCUMENT SCANNER (PHONE & PC)
        // ==========================================
        var _gloveboxTesseractLoaded = false;
        function loadGloveboxTesseract() {
            if (window.Tesseract) return Promise.resolve(window.Tesseract);
            if (_gloveboxTesseractLoaded) {
                return new Promise(function(resolve, reject) {
                    var interval = setInterval(function() {
                        if (window.Tesseract) {
                            clearInterval(interval);
                            resolve(window.Tesseract);
                        }
                    }, 150);
                    setTimeout(function() {
                        clearInterval(interval);
                        if (window.Tesseract) resolve(window.Tesseract);
                        else reject(new Error('OCR engine timed out'));
                    }, 20000);
                });
            }
            _gloveboxTesseractLoaded = true;
            return new Promise(function(resolve, reject) {
                var s = document.createElement('script');
                s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
                s.async = true;
                s.onload = function() {
                    if (window.Tesseract) resolve(window.Tesseract);
                    else reject(new Error('Tesseract failed'));
                };
                s.onerror = function() {
                    _gloveboxTesseractLoaded = false;
                    reject(new Error('Network error loading OCR'));
                };
                document.head.appendChild(s);
            });
        }

        // 3-Tier Storage: In-Memory + IndexedDB + localStorage
        var _finatrackDocScansMem = {};
        try {
            var _initRaw = localStorage.getItem('finatrack_doc_scans_v1');
            if (_initRaw) {
                _finatrackDocScansMem = JSON.parse(_initRaw) || {};
            }
        } catch(e) {}

        function openGloveboxIdb() {
            return new Promise(function(resolve) {
                if (!window.indexedDB) return resolve(null);
                try {
                    var req = window.indexedDB.open('finatrack_glovebox_db', 1);
                    req.onupgradeneeded = function(ev) {
                        var db = ev.target.result;
                        if (!db.objectStoreNames.contains('scans')) {
                            db.createObjectStore('scans');
                        }
                    };
                    req.onsuccess = function(ev) { resolve(ev.target.result); };
                    req.onerror = function() { resolve(null); };
                } catch(e) {
                    resolve(null);
                }
            });
        }

        function hydrateScansFromIdb() {
            openGloveboxIdb().then(function(db) {
                if (!db) return;
                try {
                    var tx = db.transaction('scans', 'readonly');
                    var st = tx.objectStore('scans');
                    var getReq = st.get('all_scans');
                    getReq.onsuccess = function() {
                        if (getReq.result && typeof getReq.result === 'object') {
                            var merged = Object.assign({}, getReq.result, _finatrackDocScansMem);
                            _finatrackDocScansMem = merged;
                            refreshDocCardScanBadges();
                        }
                    };
                } catch(e) {}
            });
        }

        function getDocScansStore() {
            try {
                var raw = localStorage.getItem('finatrack_doc_scans_v1');
                if (raw) {
                    var parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') {
                        _finatrackDocScansMem = Object.assign({}, parsed, _finatrackDocScansMem);
                    }
                }
            } catch(e) {}
            return _finatrackDocScansMem;
        }

        function saveDocScansStore(store) {
            _finatrackDocScansMem = store || {};
            try {
                localStorage.setItem('finatrack_doc_scans_v1', JSON.stringify(_finatrackDocScansMem));
            } catch(e) {
                console.warn('localStorage quota reached, persisting in IndexedDB & memory:', e);
            }
            openGloveboxIdb().then(function(db) {
                if (!db) return;
                try {
                    var tx = db.transaction('scans', 'readwrite');
                    tx.objectStore('scans').put(_finatrackDocScansMem, 'all_scans');
                } catch(e) {}
            });
        }

        function normalizeDocKey(title, docId) {
            var base = (title || '').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 40);
            return docId ? (docId + '_' + base) : ('doc_' + base);
        }

        function hasAnyScanData(entry) {
            if (!entry) return false;
            return Boolean(
                entry.dataUri ||
                (entry.front && entry.front.dataUri) ||
                (entry.back && entry.back.dataUri)
            );
        }

        function getDocSides(entry) {
            if (!entry) return { front: null, back: null };
            var front = entry.front && entry.front.dataUri ? entry.front : (entry.dataUri ? {
                dataUri: entry.dataUri,
                type: entry.type || 'image',
                name: entry.name || 'Front Side',
                sizeKb: entry.sizeKb || 0
            } : null);
            var back = entry.back && entry.back.dataUri ? entry.back : null;
            return { front: front, back: back };
        }

        function findStoredScanForDoc(store, docId, title) {
            if (!store) return null;
            var keyWithId = normalizeDocKey(title, docId);
            var keyNoId = normalizeDocKey(title, null);
            if (hasAnyScanData(store[keyWithId])) return store[keyWithId];
            if (hasAnyScanData(store[keyNoId])) return store[keyNoId];
            var keys = Object.keys(store);
            var normTitle = (title || '').toLowerCase().trim();
            for (var i = 0; i < keys.length; i++) {
                var k = keys[i];
                var entry = store[k];
                if (!hasAnyScanData(entry)) continue;
                if (docId && (entry.docId === docId || k.indexOf(docId + '_') === 0)) return entry;
                if (normTitle && entry.title && entry.title.toLowerCase().trim() === normTitle) return entry;
            }
            return null;
        }

        function upsertDocScanSideInStore(docId, title, side, scanObj) {
            var targetSide = (side === 'back') ? 'back' : 'front';
            var store = getDocScansStore();
            var existing = findStoredScanForDoc(store, docId, title) || {};
            var sides = getDocSides(existing);
            if (targetSide === 'back') {
                sides.back = scanObj;
            } else {
                sides.front = scanObj;
            }
            var primary = sides.front || sides.back;
            var key = normalizeDocKey(title, docId);
            store[key] = {
                docId: docId || existing.docId || null,
                title: title || existing.title || 'Document',
                dataUri: primary ? primary.dataUri : '',
                type: primary ? primary.type : 'image',
                name: primary ? primary.name : 'Document',
                sizeKb: (sides.front ? (sides.front.sizeKb || 0) : 0) + (sides.back ? (sides.back.sizeKb || 0) : 0),
                front: sides.front || null,
                back: sides.back || null,
                attachedAt: new Date().toISOString()
            };
            saveDocScansStore(store);
            return store[key];
        }

        var _pendingNewDocScan = null;
        var _pendingNewDocScans = { front: null, back: null };

        function compressDocumentFile(file) {
            return new Promise(function(resolve) {
                if (!file) {
                    resolve(null);
                    return;
                }
                var isPdf = (file.type === 'application/pdf') || /\\.pdf$/i.test(file.name || '');
                if (isPdf) {
                    var r = new FileReader();
                    r.onload = function(e) {
                        resolve({
                            dataUri: e.target.result,
                            type: 'pdf',
                            name: file.name || 'document.pdf',
                            sizeKb: Math.max(1, Math.round((file.size || 1024) / 1024))
                        });
                    };
                    r.onerror = function() { resolve(null); };
                    r.readAsDataURL(file);
                    return;
                }

                var reader = new FileReader();
                reader.onload = function(ev) {
                    var rawDataUri = ev.target.result;
                    var img = new Image();
                    img.onload = function() {
                        try {
                            var maxW = 1100;
                            var maxH = 1400;
                            var w = img.width || 800;
                            var h = img.height || 600;
                            if (w > maxW || h > maxH) {
                                var ratio = Math.min(maxW / w, maxH / h);
                                w = Math.round(w * ratio);
                                h = Math.round(h * ratio);
                            }
                            var canvas = document.createElement('canvas');
                            canvas.width = w;
                            canvas.height = h;
                            var ctx = canvas.getContext('2d');
                            if (!ctx) {
                                resolve({ dataUri: rawDataUri, type: 'image', name: file.name || 'photo.jpg', sizeKb: Math.max(1, Math.round((file.size || 1024) / 1024)) });
                                return;
                            }
                            ctx.drawImage(img, 0, 0, w, h);
                            var compressedUri = canvas.toDataURL('image/jpeg', 0.80);
                            resolve({
                                dataUri: compressedUri,
                                type: 'image',
                                name: file.name || 'photo.jpg',
                                sizeKb: Math.max(1, Math.round(compressedUri.length * 0.75 / 1024))
                            });
                        } catch(e) {
                            resolve({ dataUri: rawDataUri, type: 'image', name: file.name || 'photo.jpg', sizeKb: Math.max(1, Math.round((file.size || 1024) / 1024)) });
                        }
                    };
                    img.onerror = function() {
                        resolve({ dataUri: rawDataUri, type: 'image', name: file.name || 'photo.jpg', sizeKb: Math.max(1, Math.round((file.size || 1024) / 1024)) });
                    };
                    img.src = rawDataUri;
                };
                reader.onerror = function() { resolve(null); };
                reader.readAsDataURL(file);
            });
        }

        var _pdfThumbSvg = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="%23e11d48" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>';

        function renderNewDocDualSidePreviews() {
            var previewBox = document.getElementById('new-doc-scan-preview-box');
            var frontSlot = document.getElementById('new-doc-front-preview-slot');
            var backSlot = document.getElementById('new-doc-back-preview-slot');
            var frontImg = document.getElementById('new-doc-front-thumb');
            var backImg = document.getElementById('new-doc-back-thumb');
            var frontMeta = document.getElementById('new-doc-front-meta');
            var backMeta = document.getElementById('new-doc-back-meta');
            var ocrStatus = document.getElementById('new-doc-scan-ocr-status');

            var hasFront = Boolean(_pendingNewDocScans.front && _pendingNewDocScans.front.dataUri);
            var hasBack = Boolean(_pendingNewDocScans.back && _pendingNewDocScans.back.dataUri);
            _pendingNewDocScan = _pendingNewDocScans.front || _pendingNewDocScans.back || null;

            if (!hasFront && !hasBack) {
                if (previewBox) previewBox.classList.add('hidden');
                return;
            }
            if (previewBox) previewBox.classList.remove('hidden');

            if (frontSlot) {
                if (hasFront) {
                    frontSlot.classList.remove('opacity-60');
                    if (frontImg) {
                        frontImg.src = _pendingNewDocScans.front.type === 'pdf' ? _pdfThumbSvg : _pendingNewDocScans.front.dataUri;
                        frontImg.classList.remove('hidden');
                    }
                    if (frontMeta) {
                        frontMeta.innerHTML = '<span class="text-emerald-600 dark:text-emerald-400 font-extrabold">✅ 🪪 Front Attached</span> • ' + escHtml(_pendingNewDocScans.front.name) + ' (' + escHtml(_pendingNewDocScans.front.sizeKb) + ' KB)';
                    }
                } else {
                    frontSlot.classList.add('opacity-60');
                    if (frontImg) frontImg.classList.add('hidden');
                    if (frontMeta) {
                        frontMeta.innerHTML = '<span class="text-gray-500">🪪 Front Side not attached yet (Details / Photo)</span>';
                    }
                }
            }

            if (backSlot) {
                if (hasBack) {
                    backSlot.classList.remove('opacity-60');
                    if (backImg) {
                        backImg.src = _pendingNewDocScans.back.type === 'pdf' ? _pdfThumbSvg : _pendingNewDocScans.back.dataUri;
                        backImg.classList.remove('hidden');
                    }
                    if (backMeta) {
                        backMeta.innerHTML = '<span class="text-emerald-600 dark:text-emerald-400 font-extrabold">✅ 🔄 Back Attached</span> • ' + escHtml(_pendingNewDocScans.back.name) + ' (' + escHtml(_pendingNewDocScans.back.sizeKb) + ' KB)';
                    }
                } else {
                    backSlot.classList.add('opacity-60');
                    if (backImg) backImg.classList.add('hidden');
                    if (backMeta) {
                        backMeta.innerHTML = '<span class="text-amber-600 dark:text-amber-400 font-semibold">🔄 Optional: Attach Back Side for DL / ID Expiry Dates</span>';
                    }
                }
            }

            if (ocrStatus) {
                var sideSummary = (hasFront && hasBack) ? 'Both Front &amp; Back Sides' : (hasFront ? 'Front Side' : 'Back Side');
                ocrStatus.innerHTML = '<div class="flex flex-wrap items-center gap-2 mt-1">' +
                    '<button type="button" onclick="runOcrOnPendingDocScan()" class="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-[11px] font-bold transition shadow-xs active:scale-95 cursor-pointer">🔍 Auto-Read Details &amp; Expiry (' + sideSummary + ')</button>' +
                    (!hasBack ? '<button type="button" onclick="openNewDocBackCamera()" class="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold transition shadow-xs active:scale-95 cursor-pointer">📷 + Snap Back Side (Expiry)</button>' : '') +
                    '<span class="text-[11px] text-emerald-600 dark:text-emerald-400 font-bold">👇 Click &quot;💾 Save Document to Tracker&quot; below when ready!</span>' +
                    '</div>';
            }
        }

        function openNewDocBackCamera() {
            openDocCameraCapture(null, null, 'back');
        }

        function handleNewDocBackSelect(inputEl) {
            handleNewDocScanSelect(inputEl, 'back');
        }

        function removePendingDocSide(side) {
            if (side === 'back') {
                _pendingNewDocScans.back = null;
            } else if (side === 'front') {
                _pendingNewDocScans.front = null;
            } else {
                _pendingNewDocScans.front = null;
                _pendingNewDocScans.back = null;
            }
            renderNewDocDualSidePreviews();
            savePendingDocScanOnCreate();
            refreshDocCardScanBadges();
        }

        async function handleNewDocScanSelect(inputOrFile, side) {
            var targetSide = (side === 'back') ? 'back' : 'front';
            var file = null;
            var inputEl = null;
            if (inputOrFile && inputOrFile.files && inputOrFile.files.length > 0) {
                inputEl = inputOrFile;
                file = inputOrFile.files[0];
            } else if (inputOrFile instanceof File || (inputOrFile && inputOrFile.size !== undefined)) {
                file = inputOrFile;
            }
            if (!file) return;

            var container = document.getElementById('new-comp-form-container');
            if (container) container.classList.remove('hidden');

            var previewBox = document.getElementById('new-doc-scan-preview-box');
            var ocrStatus = document.getElementById('new-doc-scan-ocr-status');
            if (previewBox) previewBox.classList.remove('hidden');
            if (ocrStatus) {
                ocrStatus.innerHTML = '<span class="text-xs text-amber-600 dark:text-amber-400 font-bold animate-pulse">⏳ Processing ' + (targetSide === 'back' ? '🔄 Back Side' : '🪪 Front Side') + ' image...</span>';
            }

            try {
                // If user selected 2 files at once in a file picker, treat file[0] as Front and file[1] as Back!
                var secondFile = (inputEl && inputEl.files && inputEl.files.length > 1) ? inputEl.files[1] : null;
                var res = await compressDocumentFile(file);
                var resBack = secondFile ? await compressDocumentFile(secondFile) : null;
                if (inputEl) inputEl.value = '';

                if (!res || !res.dataUri) {
                    if (ocrStatus) ocrStatus.innerHTML = '<span class="text-rose-500 text-xs font-bold">⚠️ Could not read image file. Please try another photo.</span>';
                    return;
                }

                if (secondFile && resBack && resBack.dataUri) {
                    _pendingNewDocScans.front = res;
                    _pendingNewDocScans.back = resBack;
                } else if (targetSide === 'back') {
                    _pendingNewDocScans.back = res;
                } else {
                    _pendingNewDocScans.front = res;
                }

                renderNewDocDualSidePreviews();
                savePendingDocScanOnCreate();
                refreshDocCardScanBadges();
                // Automatically run smart OCR so expiry date & details populate with birth-date protection
                runOcrOnPendingDocScan();
            } catch (err) {
                if (inputEl) inputEl.value = '';
                console.warn('Doc compression error:', err);
                if (ocrStatus) {
                    ocrStatus.innerHTML = '<span class="text-rose-500 text-xs font-bold">⚠️ Could not compress, please try again.</span>';
                }
            }
        }

        function applyDataUriToNewDocForm(dataUri, nameStr, side) {
            var targetSide = (side === 'back') ? 'back' : 'front';
            var container = document.getElementById('new-comp-form-container');
            if (container) container.classList.remove('hidden');

            var sizeKb = Math.max(1, Math.round(dataUri.length * 0.75 / 1024));
            var scanObj = {
                dataUri: dataUri,
                type: 'image',
                name: nameStr || ((targetSide === 'back' ? 'Back_Camera_' : 'Front_Camera_') + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.jpg'),
                sizeKb: sizeKb
            };

            if (targetSide === 'back') {
                _pendingNewDocScans.back = scanObj;
            } else {
                _pendingNewDocScans.front = scanObj;
            }

            renderNewDocDualSidePreviews();
            savePendingDocScanOnCreate();
            refreshDocCardScanBadges();
            runOcrOnPendingDocScan();
        }

        // ==========================================
        // 🧠 SMART KENYAN DOCUMENT OCR PARSER (ID, SMART DL FRONT/BACK, INSURANCE, GOOD CONDUCT)
        // Filters out Birth Dates (DOB) & Issue Dates so they NEVER become Expiry Dates!
        // ==========================================
        function parseAllDatesWithContext(rawText, sideSource) {
            if (!rawText) return [];
            var results = [];
            var nowYear = new Date().getFullYear();
            var monthsMap = {
                jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
                jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
            };

            // Normalize OCR quirks like "12 . 05 . 1998" or "15 / 08 / 2027"
            var text = rawText.replace(/(\\d)\\s*([\\/\\-\\.])\\s*(\\d)/g, '$1$2$3');
            var lines = text.split(/\\r?\\n/);

            for (var lineIdx = 0; lineIdx < lines.length; lineIdx++) {
                var line = lines[lineIdx];
                var prevLine = lineIdx > 0 ? lines[lineIdx - 1] : '';
                var lineMatches = [];

                // Pattern 1: DD/MM/YYYY or DD.MM.YYYY or DD-MM-YYYY
                var re1 = /\\b(\\d{1,2})[\\/\\-\\.](\\d{1,2})[\\/\\-\\.]((?:19|20)\\d{2})\\b/g;
                var m1;
                while ((m1 = re1.exec(line)) !== null) {
                    var d1 = parseInt(m1[1], 10);
                    var mo1 = parseInt(m1[2], 10);
                    var yr1 = parseInt(m1[3], 10);
                    if (mo1 > 12 && d1 <= 12) { var tmp = d1; d1 = mo1; mo1 = tmp; }
                    if (mo1 >= 1 && mo1 <= 12 && d1 >= 1 && d1 <= 31) {
                        var iso1 = yr1 + '-' + ('0' + mo1).slice(-2) + '-' + ('0' + d1).slice(-2);
                        lineMatches.push({ iso: iso1, year: yr1, index: m1.index, raw: m1[0] });
                    }
                }

                // Pattern 2: YYYY-MM-DD or YYYY/MM/DD
                var re2 = /\\b((?:19|20)\\d{2})[\\/\\-\\.](\\d{1,2})[\\/\\-\\.](\\d{1,2})\\b/g;
                var m2;
                while ((m2 = re2.exec(line)) !== null) {
                    var yr2 = parseInt(m2[1], 10);
                    var mo2 = parseInt(m2[2], 10);
                    var d2 = parseInt(m2[3], 10);
                    if (mo2 >= 1 && mo2 <= 12 && d2 >= 1 && d2 <= 31) {
                        var iso2 = yr2 + '-' + ('0' + mo2).slice(-2) + '-' + ('0' + d2).slice(-2);
                        lineMatches.push({ iso: iso2, year: yr2, index: m2.index, raw: m2[0] });
                    }
                }

                // Pattern 3: DD Mon YYYY (e.g. 15 AUG 2027)
                var re3 = /\\b(\\d{1,2})\\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\\s,\\-]+((?:19|20)\\d{2})\\b/gi;
                var m3;
                while ((m3 = re3.exec(line)) !== null) {
                    var d3 = parseInt(m3[1], 10);
                    var moStr = m3[2].toLowerCase().slice(0, 3);
                    var mo3 = monthsMap[moStr] || '01';
                    var yr3 = parseInt(m3[3], 10);
                    if (d3 >= 1 && d3 <= 31) {
                        var iso3 = yr3 + '-' + mo3 + '-' + ('0' + d3).slice(-2);
                        lineMatches.push({ iso: iso3, year: yr3, index: m3.index, raw: m3[0] });
                    }
                }

                // Sort matches on this line by position
                lineMatches.sort(function(a, b) { return a.index - b.index; });

                for (var j = 0; j < lineMatches.length; j++) {
                    var item = lineMatches[j];
                    var beforeOnLine = line.slice(0, item.index);
                    var contextBefore = (prevLine + ' ' + beforeOnLine).slice(-80);
                    var contextAfter = line.slice(item.index + item.raw.length, item.index + item.raw.length + 35);

                    var role = 'CANDIDATE';

                    // 1. Birth Date (DOB) Detection:
                    // - Any year <= (nowYear - 14) is a birth year (nobody's current license/insurance expired 14+ years ago)
                    // - Or preceded by BIRTH, DOB, D.O.B, BORN, KUZALIWA, or Smart DL field "3."
                    var isBirthLabel = /\\b(birth|d\\.?o\\.?b|born|kuzaliwa|tarehe\\s*ya\\s*kuzaliwa)\\b/i.test(contextBefore) || /(?:^|\\s)3[\\.\\:\\)]\\s*$/.test(beforeOnLine.trim());
                    var isExpiryLabel = /\\b(expir|exp\\.?|valid\\s*until|valid\\s*to|valid\\s*thru|validity|renew|due\\s*date|4b[\\.\\:\\)]?)\\b/i.test(contextBefore + ' ' + contextAfter);
                    var isIssueLabel = /\\b(issue|issued|valid\\s*from|date\\s*of\\s*issue|kutolewa|4a[\\.\\:\\)]?)\\b/i.test(contextBefore);

                    if (item.year <= (nowYear - 14) || (isBirthLabel && !isExpiryLabel)) {
                        role = 'DOB';
                    } else if (isExpiryLabel && item.year >= (nowYear - 5)) {
                        role = 'EXPIRY_EXPLICIT';
                    } else if (isIssueLabel && !isExpiryLabel) {
                        role = 'ISSUE';
                    } else if (lineMatches.length >= 2) {
                        // On NTSA Smart DL Back Table, each class row has: [Issue Date] [Expiry Date]
                        var firstOnLine = lineMatches[0];
                        var lastOnLine = lineMatches[lineMatches.length - 1];
                        if (j === 0 && lastOnLine.iso > firstOnLine.iso && firstOnLine.year > (nowYear - 14)) {
                            role = 'ISSUE';
                        } else if (j === lineMatches.length - 1 && lastOnLine.iso > firstOnLine.iso && lastOnLine.year >= (nowYear - 3)) {
                            role = 'EXPIRY_TABLE_PAIR';
                        }
                    }

                    results.push({
                        iso: item.iso,
                        year: item.year,
                        role: role,
                        side: sideSource || 'front',
                        raw: item.raw
                    });
                }
            }
            return results;
        }

        function analyzeKenyanDocumentOcr(frontText, backText, docCategoryHint) {
            var fText = frontText || '';
            var bText = backText || '';
            var combinedText = (fText + '\\n' + bText).trim();
            var nowYear = new Date().getFullYear();

            var allDates = parseAllDatesWithContext(fText, 'front').concat(parseAllDatesWithContext(bText, 'back'));

            var detectedDob = null;
            var detectedIssue = null;
            var explicitExpiries = [];
            var tablePairExpiries = [];
            var candidateExpiries = [];

            for (var i = 0; i < allDates.length; i++) {
                var d = allDates[i];
                if (d.role === 'DOB') {
                    if (!detectedDob) detectedDob = d.iso;
                } else if (d.role === 'ISSUE') {
                    if (!detectedIssue || d.iso > detectedIssue) detectedIssue = d.iso;
                } else if (d.role === 'EXPIRY_EXPLICIT') {
                    explicitExpiries.push(d);
                } else if (d.role === 'EXPIRY_TABLE_PAIR') {
                    tablePairExpiries.push(d);
                } else if (d.role === 'CANDIDATE' && d.year >= (nowYear - 2) && d.year <= (nowYear + 15)) {
                    candidateExpiries.push(d);
                }
            }

            // Pick best expiry date (NEVER picking DOB or ISSUE)
            var bestExpiry = null;
            var expirySourceSide = null;

            function pickLatestDate(arr) {
                if (!arr || arr.length === 0) return null;
                // Prefer back side if available, otherwise latest date
                var backItems = arr.filter(function(x) { return x.side === 'back'; });
                var pool = backItems.length > 0 ? backItems : arr;
                pool.sort(function(a, b) { return a.iso < b.iso ? 1 : (a.iso > b.iso ? -1 : 0); });
                return pool[0];
            }

            var chosen = pickLatestDate(explicitExpiries) || pickLatestDate(tablePairExpiries);
            if (!chosen && candidateExpiries.length > 0) {
                // Filter out any candidate that equals detectedDob or detectedIssue
                var filteredCandidates = candidateExpiries.filter(function(c) {
                    if (detectedDob && c.iso === detectedDob) return false;
                    if (detectedIssue && c.iso <= detectedIssue) return false;
                    return true;
                });
                chosen = pickLatestDate(filteredCandidates);
            }

            if (chosen) {
                bestExpiry = chosen.iso;
                expirySourceSide = chosen.side;
            }

            // Detect Document Type & Reference Numbers
            var isNationalId = (docCategoryHint === 'NATIONAL_ID') ||
                (/\\b(JAMHURI\\s+YA\\s+KENYA|IDENTITY\\s+CARD|KITAMBULISHO|SERIAL\\s+NUMBER)\\b/i.test(combinedText) && !/\\b(DRIVING\\s+LICEN[CS]E|NTSA)\\b/i.test(combinedText));
            var isDrivingLicense = (docCategoryHint === 'DL') || /\\b(DRIVING\\s+LICEN[CS]E|PERMIS\\s+DE\\s+CONDUIRE|NTSA)\\b/i.test(combinedText);

            var refParts = [];
            var stdRefMatch = combinedText.match(/\\b(PCC[A-Z0-9\\-]+|POL[\\-0-9A-Z]+|DL[\\-0-9A-Z]{5,}|NTSA[0-9A-Z]+|A\\d{9}[A-Z])\\b/i);
            if (stdRefMatch) {
                refParts.push('Ref: ' + stdRefMatch[0].toUpperCase());
            }

            var idNumMatch = combinedText.match(/\\b(?:ID\\s*(?:NO|NUMBER)?[\\s\\:\\.]*)(\\d{7,9})\\b/i) ||
                (isNationalId ? combinedText.match(/\\b(\\d{8})\\b/) : null);
            if (idNumMatch && idNumMatch[1]) {
                refParts.push('ID #' + idNumMatch[1]);
            }

            // Detect endorsed DL classes on back side (e.g. Class A2, B, C1)
            if (isDrivingLicense && bText) {
                var classMatches = bText.match(/\\b(A[123]|B[123]?|C[1E]?|D[123]?|PSV)\\b/g);
                if (classMatches && classMatches.length > 0) {
                    var uniqueClasses = [];
                    classMatches.forEach(function(cls) {
                        if (uniqueClasses.indexOf(cls) === -1) uniqueClasses.push(cls);
                    });
                    if (uniqueClasses.length > 0) {
                        refParts.push('Classes: ' + uniqueClasses.slice(0, 5).join(', '));
                    }
                }
            }

            if (detectedDob) {
                refParts.push('DOB: ' + detectedDob);
            }
            if (detectedIssue && !bestExpiry) {
                refParts.push('Issued: ' + detectedIssue);
            }

            return {
                expiryDate: bestExpiry,
                expirySourceSide: expirySourceSide,
                detectedDob: detectedDob,
                detectedIssue: detectedIssue,
                isNationalId: isNationalId,
                isDrivingLicense: isDrivingLicense,
                notesSummary: refParts.join(' • ')
            };
        }

        async function runOcrOnPendingDocScan() {
            var hasFront = Boolean(_pendingNewDocScans.front && _pendingNewDocScans.front.dataUri && _pendingNewDocScans.front.type !== 'pdf');
            var hasBack = Boolean(_pendingNewDocScans.back && _pendingNewDocScans.back.dataUri && _pendingNewDocScans.back.type !== 'pdf');

            if (!hasFront && !hasBack) {
                if (_pendingNewDocScan && _pendingNewDocScan.type !== 'pdf') {
                    _pendingNewDocScans.front = _pendingNewDocScan;
                    hasFront = true;
                } else {
                    alert('OCR text extraction works on photo/image scans. If using PDF, enter details manually.');
                    return;
                }
            }

            var ocrStatus = document.getElementById('new-doc-scan-ocr-status');
            if (ocrStatus) {
                ocrStatus.innerHTML = '<span class="text-xs font-bold text-amber-600 dark:text-amber-400 animate-pulse">⏳ Smart-scanning ' + (hasFront && hasBack ? '🪪 Front &amp; 🔄 Back sides' : (hasBack ? '🔄 Back side' : '🪪 Front side')) + ' (filtering out Birth Date)...</span>';
            }

            try {
                var Tesseract = await loadGloveboxTesseract();
                var frontText = '';
                var backText = '';

                if (hasFront) {
                    var resF = await Tesseract.recognize(_pendingNewDocScans.front.dataUri, 'eng');
                    frontText = (resF && resF.data && resF.data.text) ? resF.data.text : '';
                }
                if (hasBack) {
                    var resB = await Tesseract.recognize(_pendingNewDocScans.back.dataUri, 'eng');
                    backText = (resB && resB.data && resB.data.text) ? resB.data.text : '';
                }

                var docCatSelect = document.getElementById('new-doc-category-select');
                var catHint = docCatSelect ? docCatSelect.value : '';
                var analysis = analyzeKenyanDocumentOcr(frontText, backText, catHint);

                var expiryInput = document.getElementById('new-doc-expiry-input');
                var notesInput = document.getElementById('new-doc-notes-input');

                // Auto-switch preset if Kenyan National ID or DL was detected
                if (analysis.isNationalId && docCatSelect && docCatSelect.value === 'GOOD_CONDUCT') {
                    onDocTypePresetChanged('NATIONAL_ID');
                } else if (analysis.isDrivingLicense && docCatSelect && docCatSelect.value === 'GOOD_CONDUCT') {
                    onDocTypePresetChanged('DL');
                }

                // ONLY update expiryInput if a genuine Expiry Date was found (NEVER Birth Date!)
                if (analysis.expiryDate && expiryInput) {
                    expiryInput.value = analysis.expiryDate;
                }

                if (analysis.notesSummary && notesInput) {
                    notesInput.value = analysis.notesSummary;
                }

                if (ocrStatus) {
                    var msgHtml = '';
                    var dobShieldBadge = analysis.detectedDob
                        ? ' <span class="px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">🛡️ Ignored Birth Date (' + analysis.detectedDob + ')</span>'
                        : '';

                    if (analysis.expiryDate) {
                        msgHtml = '<div class="space-y-1">' +
                            '<div class="text-xs font-bold text-emerald-600 dark:text-emerald-400 flex flex-wrap items-center gap-1.5">' +
                            '<span>✅ Expiry Date Auto-Read: <strong>' + analysis.expiryDate + '</strong>' + (analysis.expirySourceSide === 'back' ? ' (from 🔄 Back Side)' : '') + '</span>' +
                            dobShieldBadge +
                            '</div>' +
                            (analysis.notesSummary ? '<p class="text-[11px] text-gray-600 dark:text-gray-300 font-mono">📋 ' + analysis.notesSummary + '</p>' : '') +
                            '</div>';
                    } else if (analysis.isNationalId) {
                        msgHtml = '<div class="space-y-1">' +
                            '<div class="text-xs font-bold text-emerald-600 dark:text-emerald-400 flex flex-wrap items-center gap-1.5">' +
                            '<span>🪪 Kenyan National ID Detected!</span>' +
                            dobShieldBadge +
                            '</div>' +
                            '<p class="text-[11px] text-amber-700 dark:text-amber-300 font-semibold">Birth Date was kept in Notes &amp; excluded from Expiry Date (National ID has no expiry).</p>' +
                            '</div>';
                    } else if (!hasBack) {
                        msgHtml = '<div class="space-y-1.5">' +
                            '<div class="text-xs font-bold text-amber-700 dark:text-amber-300 flex flex-wrap items-center gap-1.5">' +
                            '<span>🪪 Front Side Details Read!</span>' +
                            dobShieldBadge +
                            '</div>' +
                            '<p class="text-[11px] text-gray-600 dark:text-gray-300">No expiry date on the Front side. <strong>For a Driving License, snap or upload the 🔄 Back Side</strong> to auto-read the Expiry Date!</p>' +
                            '<div class="flex flex-wrap items-center gap-2 pt-0.5">' +
                            '<button type="button" onclick="openNewDocBackCamera()" class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold transition shadow-xs cursor-pointer">📷 Snap Back Side (Expiry)</button>' +
                            '<label class="px-2.5 py-1 bg-purple-600 hover:bg-purple-500 text-white rounded-lg text-[11px] font-bold transition shadow-xs cursor-pointer inline-flex items-center gap-1">' +
                            '<span>📁 Upload Back Side</span>' +
                            '<input type="file" accept="image/*,application/pdf" class="sr-only" onchange="handleNewDocBackSelect(this)">' +
                            '</label>' +
                            '</div>' +
                            '</div>';
                    } else {
                        msgHtml = '<div class="text-xs font-bold text-emerald-600 dark:text-emerald-400 flex flex-wrap items-center gap-1.5">' +
                            '<span>✅ Scan attached! Please verify the Expiry Date below.</span>' +
                            dobShieldBadge +
                            '</div>';
                    }
                    ocrStatus.innerHTML = msgHtml;
                }
            } catch(err) {
                console.warn('OCR doc error:', err);
                if (ocrStatus) {
                    ocrStatus.innerHTML = '<span class="text-xs text-rose-500 font-semibold">⚠️ Could not auto-read text. Your image(s) are still attached!</span>';
                }
            }
        }

        async function runOcrOnExistingDocScans(docId, title) {
            var store = getDocScansStore();
            var item = findStoredScanForDoc(store, docId, title);
            var sides = getDocSides(item);
            var hasFront = Boolean(sides.front && sides.front.dataUri && sides.front.type !== 'pdf');
            var hasBack = Boolean(sides.back && sides.back.dataUri && sides.back.type !== 'pdf');
            if (!hasFront && !hasBack) {
                alert('Please attach a photo of the document (Front or Back) first.');
                return;
            }
            var statusBanner = document.getElementById('glovebox-ocr-live-banner');
            if (statusBanner) {
                statusBanner.classList.remove('hidden');
                statusBanner.innerHTML = '<span class="animate-pulse">⏳ Scanning ' + (hasFront && hasBack ? '🪪 Front + 🔄 Back sides' : (hasBack ? '🔄 Back side' : '🪪 Front side')) + ' for Expiry Date (excluding Birth Date)...</span>';
            }
            try {
                var Tesseract = await loadGloveboxTesseract();
                var fText = '';
                var bText = '';
                if (hasFront) {
                    var rf = await Tesseract.recognize(sides.front.dataUri, 'eng');
                    fText = (rf && rf.data && rf.data.text) ? rf.data.text : '';
                }
                if (hasBack) {
                    var rb = await Tesseract.recognize(sides.back.dataUri, 'eng');
                    bText = (rb && rb.data && rb.data.text) ? rb.data.text : '';
                }
                var analysis = analyzeKenyanDocumentOcr(fText, bText, '');
                var drawer = document.getElementById('comp-drawer-' + docId);
                if (drawer) {
                    drawer.classList.remove('hidden');
                    var expInput = drawer.querySelector('input[name="expiry_date"]');
                    var notesInput = drawer.querySelector('input[name="notes"]');
                    if (analysis.expiryDate && expInput) expInput.value = analysis.expiryDate;
                    if (analysis.notesSummary && notesInput && !notesInput.value) notesInput.value = analysis.notesSummary;
                }
                if (statusBanner) {
                    var dobMsg = analysis.detectedDob ? ' • 🛡️ Ignored Birth Date (' + escHtml(analysis.detectedDob) + ')' : '';
                    if (analysis.expiryDate) {
                        statusBanner.innerHTML = '✅ Found Expiry Date: <strong>' + escHtml(analysis.expiryDate) + '</strong>' + dobMsg + (analysis.notesSummary ? ' • ' + escHtml(analysis.notesSummary) : '') + ' (Updated in Edit form below!)';
                    } else {
                        statusBanner.innerHTML = 'ℹ️ Details extracted' + dobMsg + (analysis.notesSummary ? ' (' + escHtml(analysis.notesSummary) + ')' : '') + (!hasBack ? '. Attach 🔄 Back Side to read Driving License expiry date!' : '');
                    }
                }
            } catch (e) {
                if (statusBanner) statusBanner.innerHTML = '⚠️ Could not auto-read text from image.';
            }
        }

        function savePendingDocScanOnCreate() {
            var hasFront = Boolean(_pendingNewDocScans.front && _pendingNewDocScans.front.dataUri);
            var hasBack = Boolean(_pendingNewDocScans.back && _pendingNewDocScans.back.dataUri);
            if (!hasFront && !hasBack && !_pendingNewDocScan) return true;
            try {
                var title = document.getElementById('new-doc-title-input')?.value || 'Document';
                var frontObj = hasFront ? _pendingNewDocScans.front : _pendingNewDocScan;
                var backObj = hasBack ? _pendingNewDocScans.back : null;
                var primary = frontObj || backObj;
                if (!primary) return true;

                var key = normalizeDocKey(title, null);
                var store = getDocScansStore();
                store[key] = {
                    title: title,
                    dataUri: primary.dataUri,
                    type: primary.type,
                    name: primary.name,
                    sizeKb: (frontObj ? (frontObj.sizeKb || 0) : 0) + (backObj ? (backObj.sizeKb || 0) : 0),
                    front: frontObj || null,
                    back: backObj || null,
                    attachedAt: new Date().toISOString()
                };
                saveDocScansStore(store);
            } catch(e) {
                console.warn('Error saving pending doc scan:', e);
            }
            return true;
        }

        function attachScanToExistingDoc(docId, title, inputOrFile, side) {
            var targetSide = (side === 'back') ? 'back' : 'front';
            var file = null;
            var inputEl = null;
            if (inputOrFile && inputOrFile.files && inputOrFile.files.length > 0) {
                inputEl = inputOrFile;
                file = inputOrFile.files[0];
            } else if (inputOrFile instanceof File || (inputOrFile && inputOrFile.size !== undefined)) {
                file = inputOrFile;
            }
            if (!file) return;

            var secondFile = (inputEl && inputEl.files && inputEl.files.length > 1) ? inputEl.files[1] : null;

            compressDocumentFile(file).then(function(res) {
                if (!res || !res.dataUri) {
                    if (inputEl) inputEl.value = '';
                    alert('Could not read the selected file. Please try another image or PDF.');
                    return;
                }
                if (secondFile) {
                    compressDocumentFile(secondFile).then(function(res2) {
                        if (inputEl) inputEl.value = '';
                        upsertDocScanSideInStore(docId, title, 'front', res);
                        if (res2 && res2.dataUri) {
                            upsertDocScanSideInStore(docId, title, 'back', res2);
                        }
                        refreshDocCardScanBadges();
                        showGloveboxModal(docId, title, 'both');
                    });
                } else {
                    if (inputEl) inputEl.value = '';
                    upsertDocScanSideInStore(docId, title, targetSide, res);
                    refreshDocCardScanBadges();
                    showGloveboxModal(docId, title, 'both');
                }
            });
        }

        function attachDataUriToExistingDoc(docId, title, dataUri, nameStr, side) {
            if (!dataUri) return;
            var targetSide = (side === 'back') ? 'back' : 'front';
            var sizeKb = Math.max(1, Math.round(dataUri.length * 0.75 / 1024));
            var scanObj = {
                dataUri: dataUri,
                type: 'image',
                name: nameStr || ((targetSide === 'back' ? 'Back_' : 'Front_') + new Date().toISOString().slice(0, 10) + '.jpg'),
                sizeKb: sizeKb
            };
            upsertDocScanSideInStore(docId, title, targetSide, scanObj);
            refreshDocCardScanBadges();
            showGloveboxModal(docId, title, 'both');
        }

        // ==========================================
        // 📷 LIVE WEBCAM / PHONE CAMERA STREAM MODAL (SUPPORTS FRONT & BACK DOCUMENT SIDES)
        // ==========================================
        var _activeCameraStream = null;
        var _cameraTargetDocId = null;
        var _cameraTargetDocTitle = null;
        var _cameraTargetSide = 'front';
        var _cameraFacingMode = 'environment';

        function setCameraModalSide(side) {
            _cameraTargetSide = (side === 'back') ? 'back' : 'front';
            var btnFront = document.getElementById('cam-side-btn-front');
            var btnBack = document.getElementById('cam-side-btn-back');
            var subtitleEl = document.getElementById('doc-live-camera-subtitle');
            var targetTitle = _cameraTargetDocTitle || (document.getElementById('new-doc-title-input')?.value || 'Document');

            if (btnFront && btnBack) {
                if (_cameraTargetSide === 'back') {
                    btnBack.className = 'flex-1 py-1.5 px-3 rounded-xl text-xs font-black bg-indigo-600 text-white shadow-xs transition cursor-pointer';
                    btnFront.className = 'flex-1 py-1.5 px-3 rounded-xl text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 transition cursor-pointer';
                } else {
                    btnFront.className = 'flex-1 py-1.5 px-3 rounded-xl text-xs font-black bg-amber-600 text-white shadow-xs transition cursor-pointer';
                    btnBack.className = 'flex-1 py-1.5 px-3 rounded-xl text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 transition cursor-pointer';
                }
            }
            if (subtitleEl) {
                var sideLabel = (_cameraTargetSide === 'back') ? '🔄 BACK SIDE (Expiry Dates / Classes)' : '🪪 FRONT SIDE (Details / ID / Photo)';
                subtitleEl.innerText = sideLabel + ' • ' + targetTitle;
            }
        }

        async function startCameraStreamInModal() {
            var videoEl = document.getElementById('doc-live-camera-video');
            var statusEl = document.getElementById('doc-live-camera-status');
            var snapBtn = document.getElementById('doc-live-camera-snap-btn');

            stopActiveCameraStream();

            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                if (statusEl) {
                    statusEl.innerHTML = '⚠️ Live camera viewfinder requires camera permissions or HTTPS. Tap <strong>&quot;📱 Select / Capture Photo from Device&quot;</strong> below to take or pick a photo directly!';
                    statusEl.classList.remove('hidden');
                }
                if (snapBtn) snapBtn.classList.add('hidden');
                return;
            }

            if (statusEl) {
                statusEl.innerHTML = '⏳ Starting camera... Please click <strong>Allow</strong> if your browser asks for camera access.';
                statusEl.classList.remove('hidden');
            }

            try {
                var constraints = {
                    video: {
                        facingMode: { ideal: _cameraFacingMode },
                        width: { ideal: 1280 },
                        height: { ideal: 960 }
                    },
                    audio: false
                };
                var stream = null;
                try {
                    stream = await navigator.mediaDevices.getUserMedia(constraints);
                } catch (firstErr) {
                    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
                }
                _activeCameraStream = stream;
                if (videoEl) {
                    videoEl.srcObject = stream;
                    await videoEl.play().catch(function() {});
                }
                if (statusEl) statusEl.classList.add('hidden');
                if (snapBtn) snapBtn.classList.remove('hidden');
            } catch (err) {
                console.warn('Camera access error:', err);
                if (statusEl) {
                    statusEl.innerHTML = '⚠️ Could not access live camera (' + escHtml(err && err.message ? err.message : 'Permission denied or no webcam found') + '). Use <strong>&quot;📱 Select / Capture Photo from Device&quot;</strong> below!';
                    statusEl.classList.remove('hidden');
                }
                if (snapBtn) snapBtn.classList.add('hidden');
            }
        }

        function stopActiveCameraStream() {
            if (_activeCameraStream) {
                try {
                    _activeCameraStream.getTracks().forEach(function(t) { t.stop(); });
                } catch(e) {}
                _activeCameraStream = null;
            }
            var videoEl = document.getElementById('doc-live-camera-video');
            if (videoEl) {
                videoEl.srcObject = null;
            }
        }

        function openDocCameraCapture(docId, title, side) {
            _cameraTargetDocId = docId || null;
            _cameraTargetDocTitle = title || (document.getElementById('new-doc-title-input')?.value || 'Document');
            var modal = document.getElementById('doc-live-camera-modal');
            setCameraModalSide(side || 'front');
            if (modal) modal.classList.remove('hidden');
            startCameraStreamInModal();
        }

        function closeDocCameraModal() {
            stopActiveCameraStream();
            var modal = document.getElementById('doc-live-camera-modal');
            if (modal) modal.classList.add('hidden');
        }

        function flipDocCamera() {
            _cameraFacingMode = (_cameraFacingMode === 'environment') ? 'user' : 'environment';
            startCameraStreamInModal();
        }

        function captureLiveCameraFrame() {
            var videoEl = document.getElementById('doc-live-camera-video');
            if (!videoEl || !videoEl.videoWidth) {
                alert('Camera stream is not ready yet. Please wait a moment or use the file upload button.');
                return;
            }
            var maxW = 1100;
            var maxH = 1400;
            var w = videoEl.videoWidth;
            var h = videoEl.videoHeight;
            if (w > maxW || h > maxH) {
                var ratio = Math.min(maxW / w, maxH / h);
                w = Math.round(w * ratio);
                h = Math.round(h * ratio);
            }
            var canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            var ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.drawImage(videoEl, 0, 0, w, h);
            var dataUri = canvas.toDataURL('image/jpeg', 0.82);

            var targetId = _cameraTargetDocId;
            var targetTitle = _cameraTargetDocTitle || 'Document';
            var targetSide = _cameraTargetSide || 'front';
            closeDocCameraModal();

            if (targetId) {
                attachDataUriToExistingDoc(targetId, targetTitle, dataUri, (targetSide === 'back' ? 'Back_' : 'Front_') + targetId + '.jpg', targetSide);
            } else {
                applyDataUriToNewDocForm(dataUri, (targetSide === 'back' ? 'Back_Document_Snap.jpg' : 'Front_Document_Snap.jpg'), targetSide);
            }
        }

        function handleModalFallbackFileInput(inputEl) {
            if (!inputEl || !inputEl.files || !inputEl.files[0]) return;
            var targetId = _cameraTargetDocId;
            var targetTitle = _cameraTargetDocTitle || 'Document';
            var targetSide = _cameraTargetSide || 'front';
            closeDocCameraModal();
            if (targetId) {
                attachScanToExistingDoc(targetId, targetTitle, inputEl, targetSide);
            } else {
                handleNewDocScanSelect(inputEl, targetSide);
            }
        }

        function refreshDocCardScanBadges() {
            var store = getDocScansStore();
            document.querySelectorAll('[data-comp-doc-id]').forEach(function(card) {
                var id = card.getAttribute('data-comp-doc-id');
                var title = card.getAttribute('data-comp-doc-title');
                var item = findStoredScanForDoc(store, id, title);
                var sides = getDocSides(item);
                var hasFront = Boolean(sides.front && sides.front.dataUri);
                var hasBack = Boolean(sides.back && sides.back.dataUri);

                var badgeEl = card.querySelector('.glovebox-status-badge');
                var viewBtn = card.querySelector('.glovebox-view-btn');
                var previewContainer = card.querySelector('.glovebox-card-preview');
                var previewImg = card.querySelector('.glovebox-card-preview-img');
                var previewBackWrap = card.querySelector('.glovebox-card-preview-back-wrap');
                var previewBackImg = card.querySelector('.glovebox-card-preview-back-img');
                var previewLabel = card.querySelector('.glovebox-card-preview-label');

                if (hasFront || hasBack) {
                    if (badgeEl) {
                        badgeEl.className = 'glovebox-status-badge text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 flex items-center gap-1';
                        badgeEl.innerHTML = (hasFront && hasBack)
                            ? '<span>📎</span> Front + Back Attached'
                            : (hasFront ? '<span>📎</span> Front Side Attached' : '<span>📎</span> Back Side Attached');
                    }
                    if (viewBtn) {
                        viewBtn.classList.remove('hidden');
                    }
                    if (previewContainer) {
                        previewContainer.classList.remove('hidden');
                        var primarySide = sides.front || sides.back;
                        if (previewImg && primarySide) {
                            previewImg.src = primarySide.type === 'pdf' ? _pdfThumbSvg : primarySide.dataUri;
                        }
                        if (previewBackWrap && previewBackImg) {
                            if (hasFront && hasBack) {
                                previewBackWrap.classList.remove('hidden');
                                previewBackImg.src = sides.back.type === 'pdf' ? _pdfThumbSvg : sides.back.dataUri;
                            } else {
                                previewBackWrap.classList.add('hidden');
                            }
                        }
                        if (previewLabel) {
                            previewLabel.innerText = (hasFront && hasBack)
                                ? '🪪 Front + 🔄 Back Sides Ready'
                                : (hasFront ? '🪪 Front Side Ready (Tap +Back if 2-sided)' : '🔄 Back Side Ready');
                        }
                    }
                } else {
                    if (badgeEl) {
                        badgeEl.className = 'glovebox-status-badge text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400';
                        badgeEl.innerText = '📷 No Scan Attached';
                    }
                    if (viewBtn) {
                        viewBtn.classList.add('hidden');
                    }
                    if (previewContainer) {
                        previewContainer.classList.add('hidden');
                    }
                }
            });
        }

        var _currentGloveboxDocId = null;
        var _currentGloveboxDocTitle = null;

        function triggerGloveboxCamera(side) {
            document.getElementById('doc-glovebox-modal')?.classList.add('hidden');
            openDocCameraCapture(_currentGloveboxDocId, _currentGloveboxDocTitle, side || 'front');
        }

        function triggerGloveboxUpload(inputEl, side) {
            attachScanToExistingDoc(_currentGloveboxDocId, _currentGloveboxDocTitle, inputEl, side || 'front');
        }

        function triggerGloveboxOcr() {
            runOcrOnExistingDocScans(_currentGloveboxDocId, _currentGloveboxDocTitle);
        }

        function viewGloveboxBoth() { showGloveboxModal(_currentGloveboxDocId, _currentGloveboxDocTitle, 'both'); }
        function viewGloveboxFront() { showGloveboxModal(_currentGloveboxDocId, _currentGloveboxDocTitle, 'front'); }
        function viewGloveboxBack() { showGloveboxModal(_currentGloveboxDocId, _currentGloveboxDocTitle, 'back'); }
        function snapGloveboxFront() { triggerGloveboxCamera('front'); }
        function snapGloveboxBack() { triggerGloveboxCamera('back'); }
        function uploadGloveboxFront(inputEl) { triggerGloveboxUpload(inputEl, 'front'); }
        function uploadGloveboxBack(inputEl) { triggerGloveboxUpload(inputEl, 'back'); }

        function showGloveboxModal(docId, title, viewSide) {
            _currentGloveboxDocId = docId;
            _currentGloveboxDocTitle = title;
            var activeSide = viewSide || 'both';
            var store = getDocScansStore();
            var keyWithId = normalizeDocKey(title, docId);
            var keyNoId = normalizeDocKey(title, null);
            var item = findStoredScanForDoc(store, docId, title);
            var sides = getDocSides(item);
            var hasFront = Boolean(sides.front && sides.front.dataUri);
            var hasBack = Boolean(sides.back && sides.back.dataUri);

            var modal = document.getElementById('doc-glovebox-modal');
            var modalTitle = document.getElementById('glovebox-modal-title');
            var modalViewer = document.getElementById('glovebox-modal-viewer');
            var downloadBtn = document.getElementById('glovebox-download-btn');
            var deleteBtn = document.getElementById('glovebox-delete-scan-btn');

            if (!modal) return;
            if (modalTitle) modalTitle.innerText = title;

            if (hasFront || hasBack) {
                var controlsHtml = '<div class="flex flex-wrap items-center justify-between gap-2 mb-3 p-2.5 bg-gray-100 dark:bg-gray-800/80 rounded-xl text-xs">' +
                    '<div class="flex items-center gap-1.5 flex-wrap">' +
                    '<button type="button" onclick="viewGloveboxBoth()" class="px-2.5 py-1 rounded-lg font-bold cursor-pointer ' + (activeSide === 'both' ? 'bg-amber-600 text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300') + '">🪪+🔄 Both Sides</button>' +
                    (hasFront ? '<button type="button" onclick="viewGloveboxFront()" class="px-2.5 py-1 rounded-lg font-bold cursor-pointer ' + (activeSide === 'front' ? 'bg-amber-600 text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300') + '">🪪 Front Side</button>' : '') +
                    (hasBack ? '<button type="button" onclick="viewGloveboxBack()" class="px-2.5 py-1 rounded-lg font-bold cursor-pointer ' + (activeSide === 'back' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300') + '">🔄 Back Side</button>' : '') +
                    '<button type="button" onclick="triggerGloveboxOcr()" class="px-2.5 py-1 rounded-lg font-bold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer">🔍 Auto-Read Expiry</button>' +
                    '</div>' +
                    '<div class="flex items-center gap-1.5 flex-wrap">' +
                    '<button type="button" onclick="snapGloveboxFront()" class="px-2 py-1 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-[11px] font-bold cursor-pointer">📷 ' + (hasFront ? 'Retake Front' : '+ Snap Front') + '</button>' +
                    '<button type="button" onclick="snapGloveboxBack()" class="px-2 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold cursor-pointer">📷 ' + (hasBack ? 'Retake Back' : '+ Snap Back') + '</button>' +
                    '<label class="px-2 py-1 bg-gray-800 hover:bg-gray-700 text-white rounded-lg text-[11px] font-bold cursor-pointer inline-flex items-center gap-1">' +
                    '<span>📁 +Upload Back</span>' +
                    '<input type="file" accept="image/*,application/pdf" class="sr-only" onchange="uploadGloveboxBack(this)">' +
                    '</label>' +
                    '</div>' +
                    '</div>' +
                    '<div id="glovebox-ocr-live-banner" class="hidden mb-3 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 text-xs font-semibold"></div>';

                var renderSideBlock = function(sideObj, labelText) {
                    if (!sideObj || !sideObj.dataUri) return '';
                    if (sideObj.type === 'pdf') {
                        return '<div class="space-y-1.5">' +
                            '<p class="text-xs font-extrabold text-amber-500">' + labelText + '</p>' +
                            '<iframe src="' + sideObj.dataUri + '" class="w-full h-[55vh] rounded-xl border border-gray-700" title="' + labelText + '"></iframe>' +
                            '</div>';
                    }
                    return '<div class="space-y-1.5">' +
                        '<div class="flex items-center justify-between text-xs px-1">' +
                        '<span class="font-extrabold text-amber-400">' + labelText + '</span>' +
                        '<a href="' + sideObj.dataUri + '" download="' + (title.replace(/[^a-z0-9]/gi, '_') || 'doc') + '_' + labelText.replace(/[^a-z0-9]/gi, '') + '.jpg" class="text-emerald-400 hover:underline font-bold">⬇️ Download Side</a>' +
                        '</div>' +
                        '<div class="flex items-center justify-center p-2 bg-slate-950 rounded-xl border border-gray-800">' +
                        '<img src="' + sideObj.dataUri + '" alt="' + labelText + '" class="max-w-full max-h-[55vh] object-contain rounded-lg shadow-lg">' +
                        '</div>' +
                        '</div>';
                };

                var bodyHtml = '';
                if (activeSide === 'front' && hasFront) {
                    bodyHtml = renderSideBlock(sides.front, '🪪 FRONT SIDE (Details / ID / Photo)');
                } else if (activeSide === 'back' && hasBack) {
                    bodyHtml = renderSideBlock(sides.back, '🔄 BACK SIDE (Expiry Dates / Vehicle Classes)');
                } else {
                    bodyHtml = '<div class="grid grid-cols-1 ' + (hasFront && hasBack ? 'md:grid-cols-2' : '') + ' gap-3 max-h-[65vh] overflow-y-auto pr-1">' +
                        (hasFront ? renderSideBlock(sides.front, '🪪 FRONT SIDE (Details / Photo)') : '') +
                        (hasBack ? renderSideBlock(sides.back, '🔄 BACK SIDE (Expiry Dates / Classes)') : '') +
                        '</div>';
                }

                if (modalViewer) {
                    modalViewer.innerHTML = controlsHtml + bodyHtml;
                }

                var primarySide = (activeSide === 'back' && hasBack) ? sides.back : (sides.front || sides.back);
                if (downloadBtn && primarySide) {
                    downloadBtn.href = primarySide.dataUri;
                    downloadBtn.download = (title.replace(/[^a-z0-9]/gi, '_') || 'document') + (primarySide.type === 'pdf' ? '.pdf' : '.jpg');
                    downloadBtn.classList.remove('hidden');
                }
                if (deleteBtn) {
                    deleteBtn.onclick = function() {
                        if (confirm('Remove scanned copies for ' + title + '?')) {
                            delete store[keyWithId];
                            delete store[keyNoId];
                            Object.keys(store).forEach(function(k) {
                                if (docId && (store[k]?.docId === docId || k.indexOf(docId + '_') === 0)) {
                                    delete store[k];
                                }
                            });
                            saveDocScansStore(store);
                            refreshDocCardScanBadges();
                            modal.classList.add('hidden');
                        }
                    };
                    deleteBtn.classList.remove('hidden');
                }
            } else {
                if (modalViewer) {
                    modalViewer.innerHTML = '<div class="p-8 text-center space-y-3 bg-gray-50 dark:bg-gray-800/60 rounded-2xl border border-dashed border-gray-300 dark:border-gray-700">' +
                        '<span class="text-4xl">📷</span>' +
                        '<h4 class="font-bold text-gray-800 dark:text-gray-200">No Scanned Copy Attached Yet</h4>' +
                        '<p class="text-xs text-gray-500 dark:text-gray-400">Attach the <strong>🪪 Front Side</strong> (details) and optional <strong>🔄 Back Side</strong> (expiry dates for Driving License / ID).</p>' +
                        '<div class="flex flex-wrap justify-center gap-2 pt-2">' +
                        '<button type="button" onclick="snapGloveboxFront()" class="px-3.5 py-2 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-xl text-xs transition shadow-xs cursor-pointer">📷 Snap Front Side</button>' +
                        '<button type="button" onclick="snapGloveboxBack()" class="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-xl text-xs transition shadow-xs cursor-pointer">📷 Snap Back Side</button>' +
                        '<label class="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-xs transition shadow-xs cursor-pointer inline-flex items-center gap-1">' +
                        '<span>📁 Upload Front</span>' +
                        '<input type="file" accept="image/*,application/pdf" class="sr-only" onchange="uploadGloveboxFront(this)">' +
                        '</label>' +
                        '<label class="px-3.5 py-2 bg-purple-600 hover:bg-purple-500 text-white font-bold rounded-xl text-xs transition shadow-xs cursor-pointer inline-flex items-center gap-1">' +
                        '<span>📁 Upload Back</span>' +
                        '<input type="file" accept="image/*,application/pdf" class="sr-only" onchange="uploadGloveboxBack(this)">' +
                        '</label>' +
                        '</div>' +
                        '</div>';
                }
                if (downloadBtn) downloadBtn.classList.add('hidden');
                if (deleteBtn) deleteBtn.classList.add('hidden');
            }

            modal.classList.remove('hidden');
        }

        // Expose all document & camera handlers globally
        window.selectDocPresetQuick = selectDocPresetQuick;
        window.openNewDocWithCamera = openNewDocWithCamera;
        window.openNewDocBackCamera = openNewDocBackCamera;
        window.handleNewDocBackSelect = handleNewDocBackSelect;
        window.onDocTypePresetChanged = onDocTypePresetChanged;
        window.onDocIntervalChanged = onDocIntervalChanged;
        window.toggleComplianceDrawer = toggleComplianceDrawer;
        window.handleNewDocScanSelect = handleNewDocScanSelect;
        window.removePendingDocSide = removePendingDocSide;
        window.runOcrOnPendingDocScan = runOcrOnPendingDocScan;
        window.runOcrOnExistingDocScans = runOcrOnExistingDocScans;
        window.savePendingDocScanOnCreate = savePendingDocScanOnCreate;
        window.attachScanToExistingDoc = attachScanToExistingDoc;
        window.showGloveboxModal = showGloveboxModal;
        window.viewGloveboxBoth = viewGloveboxBoth;
        window.viewGloveboxFront = viewGloveboxFront;
        window.viewGloveboxBack = viewGloveboxBack;
        window.snapGloveboxFront = snapGloveboxFront;
        window.snapGloveboxBack = snapGloveboxBack;
        window.uploadGloveboxFront = uploadGloveboxFront;
        window.uploadGloveboxBack = uploadGloveboxBack;
        window.triggerGloveboxCamera = triggerGloveboxCamera;
        window.triggerGloveboxUpload = triggerGloveboxUpload;
        window.triggerGloveboxOcr = triggerGloveboxOcr;
        window.openDocCameraCapture = openDocCameraCapture;
        window.setCameraModalSide = setCameraModalSide;
        window.closeDocCameraModal = closeDocCameraModal;
        window.flipDocCamera = flipDocCamera;
        window.captureLiveCameraFrame = captureLiveCameraFrame;
        window.handleModalFallbackFileInput = handleModalFallbackFileInput;

        document.addEventListener('DOMContentLoaded', function() {
            hydrateScansFromIdb();
            refreshDocCardScanBadges();
        });
        setTimeout(function() {
            hydrateScansFromIdb();
            refreshDocCardScanBadges();
        }, 600);


        // ==========================================
        // ⚡ DYNAMIC EV VS PETROL ADAPTATION ENGINE
        // ==========================================
        function setPowerType(type) {
            currentPowerType = type;
            const hiddenPowerInput = document.getElementById('input_power_type');
            if (hiddenPowerInput) hiddenPowerInput.value = type;

            const btnPetrol = document.getElementById('btn-power-petrol');
            const btnElectric = document.getElementById('btn-power-electric');
            const stationLabel = document.getElementById('station-field-label');
            const stationSelect = document.getElementById('fuel_station_select');
            const costLabel = document.getElementById('energy-cost-label');
            const metricContainer = document.getElementById('metric-field-container');

            const maintPetrol = document.getElementById('maint-checklist-petrol');
            const maintElectric = document.getElementById('maint-checklist-electric');

            const lbl1 = document.getElementById('label_item_1');
            const lbl2 = document.getElementById('label_item_2');
            const lbl3 = document.getElementById('label_item_3');
            const lbl4 = document.getElementById('label_item_4');
            const lbl5 = document.getElementById('label_item_5');
            const svcTitle = document.getElementById('service_type_input');
            const notesInput = document.getElementById('service_notes_input');

            if (type === 'ELECTRIC') {
                if (btnElectric) {
                    btnElectric.className = 'px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-bold text-xs shadow-xs transition active:scale-95';
                }
                if (btnPetrol) {
                    btnPetrol.className = 'px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 font-semibold text-xs transition active:scale-95';
                }
                if (stationLabel) stationLabel.innerHTML = '🔋 EV Battery Swap Station';
                if (costLabel) costLabel.innerHTML = '🔋 Battery Swap Cost (<span class="curr-symbol-label">Ksh</span>)';

                if (stationSelect) {
                    stationSelect.innerHTML = '<option value="SPIRO">Spiro Swap Station</option>' +
                                              '<option value="ROAM">Roam Hub / Station</option>' +
                                              '<option value="AMPERSAND">Ampersand Swap Point</option>' +
                                              '<option value="KIRI">Kiri EV Hub</option>' +
                                              '<option value="ARC_RIDE">ARC Ride Station</option>' +
                                              '<option value="BASIGO">BasiGo Hub</option>' +
                                              '<option value="OTHER">Other EV Network</option>';
                }

                if (metricContainer) {
                    metricContainer.innerHTML = '<label class="block text-xs font-semibold text-emerald-600 dark:text-emerald-400 mb-1">🔋 Swaps Count</label>' +
                                                '<input type="number" step="1" min="0" inputmode="numeric" name="swaps_count" value="1" placeholder="e.g. 2 swaps" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-bold text-emerald-600 dark:text-emerald-400">';
                }

                if (lbl1) lbl1.innerHTML = '🔋 Battery Terminals & Latch';
                if (lbl2) lbl2.innerHTML = '🛑 Regenerative Braking & Pads';
                if (lbl3) lbl3.innerHTML = '⚡ Motor Controller & BMS (0 if OK)';
                if (lbl4) lbl4.innerHTML = '👨‍🔧 EV Technician Labor Fee';
                if (lbl5) lbl5.innerHTML = '🛵 Drive Belt / Tire / Wiring';
                if (svcTitle && svcTitle.value === 'Oil Change, Brake Pads & Labor Service') {
                    svcTitle.value = 'EV Battery Latch, Regen Braking & Tech Inspection';
                }
                if (notesInput) {
                    notesInput.placeholder = 'e.g. Cleaned battery latch terminals, checked motor controller harness, tuned regen braking.';
                }

                if (maintElectric) maintElectric.classList.remove('hidden');
                if (maintPetrol) maintPetrol.classList.add('hidden');
            } else {
                if (btnPetrol) {
                    btnPetrol.className = 'px-3 py-1.5 rounded-xl bg-amber-600 text-white font-bold text-xs shadow-xs transition active:scale-95';
                }
                if (btnElectric) {
                    btnElectric.className = 'px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 font-semibold text-xs transition active:scale-95';
                }
                if (stationLabel) stationLabel.innerHTML = '⛽ Petrol Station';
                if (costLabel) costLabel.innerHTML = '⛽ Fuel & Petrol Cost (<span class="curr-symbol-label">Ksh</span>)';

                if (stationSelect) {
                    stationSelect.innerHTML = '<option value="RUBIS">Rubis Energy</option>' +
                                              '<option value="TOTAL">TotalEnergies</option>' +
                                              '<option value="SHELL">Shell / Vivo</option>' +
                                              '<option value="OLA">Ola Energy</option>' +
                                              '<option value="HASS">Hass Petroleum</option>' +
                                              '<option value="OTHER">Other Station</option>';
                }

                if (metricContainer) {
                    metricContainer.innerHTML = '<label class="block text-xs font-semibold text-amber-600 dark:text-amber-400 mb-1">⛽ Fuel Litres (Optional)</label>' +
                                                '<input type="number" step="any" inputmode="decimal" name="fuel_litres" placeholder="0.00" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm">';
                }

                if (lbl1) lbl1.innerHTML = '🛢️ Engine Oil & Filter';
                if (lbl2) lbl2.innerHTML = '🛑 Brake Pads / Shoes';
                if (lbl3) lbl3.innerHTML = '⚡ Spark Plug (0 if OK)';
                if (lbl4) lbl4.innerHTML = '👨‍🔧 Mechanic Labor Fee';
                if (lbl5) lbl5.innerHTML = '🔩 Other Spares / Chain';
                if (svcTitle && svcTitle.value === 'EV Battery Latch, Regen Braking & Tech Inspection') {
                    svcTitle.value = 'Oil Change, Brake Pads & Labor Service';
                }
                if (notesInput) {
                    notesInput.placeholder = 'e.g. Changed oil (20W-50) & brake pads. Spark plug was good so did not buy new one. Paid mechanic labor.';
                }

                if (maintPetrol) maintPetrol.classList.remove('hidden');
                if (maintElectric) maintElectric.classList.add('hidden');
            }

            applyConversion();
        }

        function onBikeSelectChanged(bikeId) {
            if (!bikeId) return;
            if (String(bikeId).indexOf('_EV') !== -1 || String(bikeId).indexOf('ELECTRIC') !== -1) {
                setPowerType('ELECTRIC');
                return;
            }
            if (String(bikeId).indexOf('PRESET_') === 0) {
                setPowerType('PETROL');
                return;
            }
            const bike = bikesData.find(b => b.id === bikeId);
            if (bike && bike.power_type) {
                setPowerType(bike.power_type === 'ELECTRIC' ? 'ELECTRIC' : 'PETROL');
            }
        }

        function onShiftChannelChange(channelVal) {
            if (!channelVal) return;
            const upper = String(channelVal).toUpperCase();
            if (upper.indexOf('_EV') !== -1 || upper.indexOf('ELECTRIC') !== -1) {
                setPowerType('ELECTRIC');
            }
        }
        window.onShiftChannelChange = onShiftChannelChange;

        function updateThemeIcon() {
            const isDark = document.documentElement.classList.contains('dark');
            const btns = document.querySelectorAll('.dark-mode-toggle-btn');
            btns.forEach(btn => {
                btn.innerHTML = isDark ? '☀️' : '🌙';
                btn.title = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
            });
            const isBlurred = document.documentElement.classList.contains('privacy-blur');
            document.querySelectorAll('.privacy-toggle-btn').forEach(btn => {
                btn.innerHTML = isBlurred ? '🙈' : '👁️';
                btn.title = isBlurred ? 'Show Balances (Privacy Mode On)' : 'Hide Balances (Privacy Mode)';
            });
        }

        function toggleDarkMode() {
            const isDark = document.documentElement.classList.toggle('dark');
            localStorage.setItem('theme', isDark ? 'dark' : 'light');
            updateThemeIcon();
        }

        function togglePrivacyBlur() {
            const isBlurred = document.documentElement.classList.toggle('privacy-blur');
            localStorage.setItem('finatrack_privacy_blur', isBlurred ? '1' : '0');
            updateThemeIcon();
        }
        window.togglePrivacyBlur = togglePrivacyBlur;

        document.addEventListener('DOMContentLoaded', () => {
            const theme = localStorage.getItem('theme');
            if (theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                document.documentElement.classList.add('dark');
            } else {
                document.documentElement.classList.remove('dark');
            }
            updateThemeIcon();
            applyConversion();
            calcDuration();
            setPowerType(currentPowerType);
            if (!isRunningStandalone()) {
                showInstallUi();
            }
        });
    </script>
</head>
<body class="bg-gray-50 dark:bg-slate-950 text-gray-900 dark:text-gray-100 min-h-screen antialiased flex flex-col justify-between font-sans">

    ${toast ? `
    <div id="toast-banner" class="bg-blue-600 text-white px-4 py-2.5 text-center text-sm font-semibold shadow-md flex items-center justify-center gap-2">
        <span>✅ ${escapeHtml(toast)}</span>
        <button onclick="document.getElementById('toast-banner').remove()" class="ml-4 text-blue-200 hover:text-white">✕</button>
    </div>` : ''}

    <header class="bg-white/95 dark:bg-gray-900/95 backdrop-blur-md border-b border-gray-200/80 dark:border-gray-800 sticky top-0 z-30 shadow-xs">
        <div class="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 h-14 sm:h-16 flex justify-between items-center gap-2">
            <a href="/rider" class="flex items-center space-x-2.5 shrink-0">
                <div class="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-base sm:text-lg text-white shadow-xs">
                    🛵
                </div>
                <div>
                    <h1 class="font-extrabold text-base sm:text-lg text-gray-900 dark:text-white tracking-tight leading-none">Rider Fleet</h1>
                    <span class="hidden sm:block text-[10px] text-blue-600 dark:text-blue-400 font-bold uppercase tracking-wider mt-0.5">EV &amp; ICE Time Intelligence</span>
                </div>
            </a>
            
            <div class="flex items-center gap-1.5 sm:gap-2.5 overflow-x-auto sm:overflow-visible no-scrollbar min-w-0 flex-1 justify-start sm:justify-end py-1">
                <button onclick="triggerAppInstall()" class="pwa-install-trigger shrink-0 px-2.5 sm:px-3 py-1.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white rounded-xl text-xs font-extrabold shadow-xs transition flex items-center gap-1 hidden">
                    <span>📲</span>
                    <span class="hidden sm:inline">Install App</span>
                </button>

                <!-- Profile Switcher Button -->
                <button type="button" onclick="openProfileModal()" class="shrink-0 px-2.5 sm:px-3 py-1.5 ${activeProfileBadge} rounded-xl text-xs font-black transition active:scale-95 flex items-center gap-1 shadow-2xs border">
                    <span>${activeProfileIcon} <span class="hidden md:inline">${activeProfileLabel}</span></span>
                    <span class="text-[10px] opacity-70">▾</span>
                </button>

                <div class="hidden lg:flex items-center space-x-1 bg-gray-100/80 dark:bg-gray-800/80 p-1 rounded-xl border border-gray-200/60 dark:border-gray-700/60">
                    <a href="/" class="px-2.5 py-1 rounded-lg text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-700 transition">
                        ⚡ Finance
                    </a>
                    <a href="/trader" class="px-2.5 py-1 rounded-lg text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-700 transition">
                        🥬 Trader
                    </a>
                    <a href="/salaried" class="px-2.5 py-1 rounded-lg text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-700 transition">
                        💼 Salaried
                    </a>
                </div>

                <a href="/" class="hidden sm:inline-flex lg:hidden px-2.5 py-1.5 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-bold transition items-center gap-1 shadow-xs">
                    <span>⚡ Finance</span>
                </a>

                <select id="currency-selector" onchange="setCurrency(this.value)" class="shrink-0 text-xs bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl px-2 sm:px-2.5 py-1.5 font-bold text-gray-700 dark:text-gray-200 cursor-pointer">
                    <option value="Ksh" ${current_currency === 'Ksh' ? 'selected' : ''}>KSH</option>
                    <option value="USD" ${current_currency === 'USD' ? 'selected' : ''}>USD</option>
                </select>

                ${is_logged_in ? `
                <div class="shrink-0 flex items-center space-x-1.5 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/80 px-2.5 py-1.5 rounded-xl shadow-xs">
                    <span class="text-xs">👤</span>
                    <span class="text-xs font-bold text-blue-800 dark:text-blue-300 max-w-[90px] truncate hidden sm:inline">${escapeHtml(username)}</span>
                    <form action="/auth/logout" method="POST" class="inline m-0 p-0">
                        <input type="hidden" name="redirect_to" value="/rider">
                        <button type="submit" title="Logout" class="text-[11px] text-rose-500 dark:text-rose-400 font-bold hover:underline ml-0.5">✕</button>
                    </form>
                </div>
                ` : `
                <a href="/login" class="shrink-0 px-2.5 sm:px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 shadow-xs">
                    <span>🔑</span>
                    <span class="hidden sm:inline">Sign In</span>
                </a>
                `}

                ${(() => {
                  const urgentNotifs = (notifications || []).filter((n: any) => n.urgency === 'OVERDUE' || n.urgency === 'CRITICAL' || n.urgency === 'WARNING');
                  const badgeCount = urgentNotifs.length;
                  return `
                <div class="relative shrink-0" id="rider-notif-wrapper">
                    <button type="button" onclick="toggleRiderNotifDropdown()" class="relative px-2 sm:px-2.5 py-1.5 rounded-xl ${badgeCount > 0 ? 'bg-amber-50 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300' : 'bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'} text-xs font-extrabold hover:bg-amber-100 dark:hover:bg-amber-900/60 transition flex items-center gap-1 shadow-2xs" title="Rider Notifications: Daily Logger, Upcoming Loans, Service & Permits">
                        <span>🔔</span>
                        ${badgeCount > 0 ? `<span class="px-1.5 py-0.2 bg-rose-600 text-white text-[10px] font-black rounded-full leading-tight">${badgeCount}</span>` : ''}
                    </button>
                    <div id="rider-notif-dropdown" class="hidden fixed sm:absolute right-2 sm:right-0 top-14 sm:top-11 w-[calc(100vw-1rem)] sm:w-96 max-w-md bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl z-50 overflow-hidden">
                        <div class="p-3.5 bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white flex items-center justify-between">
                            <div>
                                <h3 class="text-xs font-black uppercase tracking-wider flex items-center gap-1.5">
                                    <span>🔔 Rider & Finance Alerts</span>
                                    <span class="px-1.5 py-0.5 bg-blue-600 text-white rounded-full text-[10px]">${(notifications || []).length}</span>
                                </h3>
                                <p class="text-[10px] text-slate-300 mt-0.5">Daily Logger • Upcoming Loans • Service & Permits</p>
                            </div>
                            <button type="button" onclick="toggleRiderNotifDropdown()" class="text-slate-400 hover:text-white text-sm font-bold px-1">✕</button>
                        </div>
                        <div class="max-h-80 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800">
                            ${(notifications || []).map((n: any) => {
                              const pillCls = n.urgency === 'OVERDUE' || n.urgency === 'CRITICAL'
                                ? 'bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                                : n.urgency === 'WARNING'
                                ? 'bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                                : 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800';
                              return `
                            <div class="p-3 hover:bg-gray-50 dark:hover:bg-gray-800/60 transition flex items-start justify-between gap-2.5">
                                <div class="flex items-start gap-2.5 min-w-0">
                                    <span class="text-lg shrink-0 mt-0.5">${escapeHtml(n.icon || '🔔')}</span>
                                    <div class="min-w-0">
                                        <div class="flex items-center gap-1.5 flex-wrap">
                                            <p class="text-xs font-extrabold text-gray-900 dark:text-white truncate">${escapeHtml(n.title)}</p>
                                            <span class="text-[9px] font-black px-1.5 py-0.2 rounded border ${pillCls}">${escapeHtml(n.urgency)}</span>
                                        </div>
                                        <p class="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 leading-snug">${escapeHtml(n.subtitle)}</p>
                                    </div>
                                </div>
                                <a href="${escapeHtml(n.action_href || '#')}" onclick="document.getElementById('rider-notif-dropdown')?.classList.add('hidden')" class="shrink-0 px-2.5 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-lg text-[10px] transition whitespace-nowrap shadow-2xs">
                                    ${escapeHtml(n.action_label || 'Open →')}
                                </a>
                            </div>`;
                            }).join('')}
                        </div>
                        <div class="p-2.5 bg-gray-50 dark:bg-gray-950 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between text-[11px]">
                            <a href="#shift-log-card" onclick="document.getElementById('rider-notif-dropdown')?.classList.add('hidden')" class="font-bold text-blue-600 dark:text-blue-400 hover:underline">⏱️ Daily Shift Logger</a>
                            <a href="/#debts-card" class="font-bold text-indigo-600 dark:text-indigo-400 hover:underline">💳 Upcoming Loans →</a>
                        </div>
                    </div>
                </div>`;
                })()}

                ${renderGlobalSearchButton()}

                <button type="button" onclick="openRiderPinModal()" class="shrink-0 px-2 sm:px-2.5 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-xs font-extrabold hover:bg-indigo-100 dark:hover:bg-indigo-900 transition flex items-center gap-1" title="PIN &amp; Fingerprint Lock">
                    <span>🔐</span>
                    <span class="hidden md:inline">${has_quick_pin || has_biometric ? 'PIN / Bio' : 'Set PIN'}</span>
                </button>

                <button onclick="togglePrivacyBlur()" class="shrink-0 privacy-toggle-btn p-1.5 sm:p-2 rounded-xl bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-sm hover:bg-gray-200 dark:hover:bg-gray-700 transition" title="Hide or Show Balances">
                    👁️
                </button>

                <button onclick="toggleDarkMode()" class="shrink-0 dark-mode-toggle-btn p-1.5 sm:p-2 rounded-xl bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-sm hover:bg-gray-200 dark:hover:bg-gray-700 transition" title="Toggle Dark/Light Mode">
                    🌙
                </button>
            </div>
        </div>
    </header>

    <main class="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-5 sm:space-y-6 flex-1 w-full pb-28 sm:pb-10">
        
        <!-- 👋 Welcome Greeting Hero Banner -->
        <div class="bg-white dark:bg-gray-900 rounded-2xl p-4 sm:p-5 border border-gray-200/80 dark:border-gray-800 shadow-xs flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <div class="flex items-center space-x-3">
                <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-xl sm:text-2xl text-white shadow-md shrink-0">
                    🛵
                </div>
                <div>
                    <h2 class="text-base sm:text-lg font-black text-gray-900 dark:text-white leading-tight">
                        ${is_logged_in ? `Welcome back, <span class="text-blue-600 dark:text-blue-400 font-extrabold">${escapeHtml(username)}</span>!` : `Welcome to <span class="text-blue-600 dark:text-blue-400 font-extrabold">Rider Fleet Tracker</span>!`}
                    </h2>
                    <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Dynamic EV battery swap &amp; ICE fuel intelligence with automatic financial ledger synchronization.</p>
                </div>
            </div>
            <div class="flex flex-wrap items-center gap-2 text-xs w-full sm:w-auto">
                <button type="button" id="rider-quick-pin-bio-btn" onclick="openRiderPinModal()" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-extrabold transition flex items-center gap-1.5 shadow-xs active:scale-95">
                    <span>🔐 PIN &amp; Fingerprint</span>
                </button>
                <a href="/finance/statement" class="px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-xl font-bold transition flex items-center gap-1.5 shadow-2xs active:scale-95">
                    <span>📄 SACCO Statement</span>
                </a>
                ${is_logged_in ? `
                <span class="px-3 py-1.5 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300 font-bold rounded-xl flex items-center gap-1.5 shadow-2xs">
                    <span class="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                    <span>Authenticated (${escapeHtml(username)})</span>
                </span>
                ` : `
                <a href="/login" class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition active:scale-95">
                    <span>🔑 Sign In / Register</span>
                </a>
                `}
            </div>
        </div>

        <!-- Mobile Quick Action Pills (Horizontal scroll on phone) -->
        <div class="flex sm:hidden overflow-x-auto gap-2 py-2 no-scrollbar -mx-3.5 px-3.5 sticky top-14 z-20 bg-gray-50/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-gray-200/70 dark:border-gray-800/70">
            <a href="/?pay_yourself_amount=${closeoutSplitAmount.toFixed(2)}#waterfall-card" class="flex items-center space-x-1.5 px-3.5 py-2 bg-gradient-to-r from-amber-500 to-emerald-600 active:scale-95 text-slate-950 text-xs font-black rounded-xl shadow-xs shrink-0 transition">
                <span>👑 Pay Yourself (23:50)</span>
            </a>
            <button onclick="document.getElementById('platform-remittance-card')?.scrollIntoView({behavior: 'smooth'})" class="flex items-center space-x-1.5 px-3.5 py-2 ${platTotalOwed > 0 ? (platIsCritical ? 'bg-rose-600 animate-pulse text-white' : 'bg-slate-800 text-amber-300 border border-amber-600/50') : 'bg-slate-800 text-gray-300 border border-slate-700'} text-xs font-bold rounded-xl shadow-xs shrink-0 transition active:scale-95">
                <span>🚗 Uber: Ksh ${platTotalOwed.toLocaleString()}</span>
            </button>
            <button onclick="document.getElementById('shift-log-card')?.scrollIntoView({behavior: 'smooth'})" class="flex items-center space-x-1.5 px-3.5 py-2 bg-blue-600 active:scale-95 text-white text-xs font-bold rounded-xl shadow-xs shrink-0 transition">
                <span>⏱️ Log Shift</span>
            </button>
            <button onclick="toggleMaintDrawer(true)" class="flex items-center space-x-1.5 px-3.5 py-2 bg-indigo-600 active:scale-95 text-white text-xs font-bold rounded-xl shadow-xs shrink-0 transition">
                <span>🛠️ Service</span>
            </button>
            <button onclick="document.getElementById('compliance-card')?.scrollIntoView({behavior: 'smooth'})" class="flex items-center space-x-1.5 px-3.5 py-2 bg-amber-600 active:scale-95 text-white text-xs font-bold rounded-xl shadow-xs shrink-0 transition">
                <span>📜 Documents</span>
            </button>
            <button onclick="document.getElementById('fleet-card')?.scrollIntoView({behavior: 'smooth'})" class="flex items-center space-x-1.5 px-3.5 py-2 bg-slate-800 active:scale-95 text-emerald-400 text-xs font-bold rounded-xl shadow-xs shrink-0 border border-slate-700 transition">
                <span>🛵 Fleet</span>
            </button>
            <a href="/" class="flex items-center space-x-1.5 px-3.5 py-2 bg-emerald-600 active:scale-95 text-white text-xs font-bold rounded-xl shadow-xs shrink-0 transition">
                <span>⚡ Finance</span>
            </a>
            <button onclick="triggerAppInstall()" class="pwa-install-trigger flex items-center space-x-1.5 px-3.5 py-2 bg-gradient-to-r from-pink-600 to-rose-600 active:scale-95 text-white text-xs font-bold rounded-xl shadow-xs shrink-0 transition">
                <span>📲 Install</span>
            </button>
        </div>

        <!-- ☀️ Daily Rider Shift Briefing & Strict Saver Contract Card -->
        <div id="shift-briefing-card" class="bg-gradient-to-br from-slate-900 via-blue-950 to-slate-900 rounded-3xl p-6 text-white shadow-xl border border-blue-800/40 space-y-4">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-blue-800/60 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-400/30 flex items-center justify-center text-xl shadow-xs">
                        🛡️
                    </div>
                    <div>
                        <h2 class="text-lg font-black text-white flex items-center gap-2">
                            <span>Strict Money Follower &amp; Daily Shift Contract</span>
                            <span class="text-[10px] bg-emerald-500/20 text-emerald-300 font-extrabold px-2 py-0.5 rounded-full uppercase tracking-wider border border-emerald-400/30">Strict Saver Mode</span>
                        </h2>
                        <p class="text-xs text-blue-200">Memorize 1 Gross number while on the road • Audit Net Floor &amp; Expense Cap when you log at home at 23:50.</p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="document.getElementById('strict-contract-drawer')?.classList.toggle('hidden')" class="px-3 py-1.5 bg-indigo-900/80 hover:bg-indigo-800 border border-indigo-500/50 text-indigo-200 text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1.5 active:scale-95">
                        <span>⚙️ Edit Strict Rules</span>
                    </button>
                    <a href="/?pay_yourself_amount=${closeoutSplitAmount.toFixed(2)}#waterfall-card" class="px-3.5 py-1.5 bg-gradient-to-r from-amber-500 to-emerald-500 hover:from-amber-400 hover:to-emerald-400 text-slate-950 text-xs font-black rounded-xl transition shadow-xs flex items-center gap-1.5 active:scale-95">
                        <span>👑 23:50 Pay Yourself First (Ksh ${closeoutSplitAmount.toLocaleString()})</span>
                    </a>
                    <button onclick="document.getElementById('shift-log-card')?.scrollIntoView({behavior: 'smooth'})" class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1.5 active:scale-95">
                        <span>⚡ Log Shift (At Home)</span>
                    </button>
                </div>
            </div>

            <!-- Collapsible Strict Saver Contract Editor -->
            <div id="strict-contract-drawer" class="hidden p-4 bg-slate-950/90 border border-indigo-700/60 rounded-2xl space-y-3">
                <div class="flex flex-wrap justify-between items-center gap-2 border-b border-indigo-900/60 pb-2">
                    <div>
                        <h3 class="text-xs font-black text-amber-300 uppercase tracking-wider">🛡️ Set Your Strict Money Follower Contract (Fuel 500 • Lunch 150 • Airtime 50 • Net Target 1,000)</h3>
                        <p class="text-[11px] text-gray-400">When you leave home at 12:00 PM having already eaten lunch, unspent lunch is automatically locked into your savings alongside your target and extra profit.</p>
                    </div>
                    <div class="flex items-center gap-1.5">
                        <span class="text-[10px] text-gray-400 font-bold">Quick Target:</span>
                        <button type="button" onclick="document.getElementById('strict_net_floor_input').value='1000'; updateStrictContractPreview();" class="px-2 py-0.5 bg-slate-800 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/50 rounded-lg text-[10px] font-bold">Ksh 1,000</button>
                        <button type="button" onclick="document.getElementById('strict_net_floor_input').value='1500'; updateStrictContractPreview();" class="px-2 py-0.5 bg-slate-800 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/50 rounded-lg text-[10px] font-bold">Ksh 1,500</button>
                        <button type="button" onclick="document.getElementById('strict_net_floor_input').value='2000'; updateStrictContractPreview();" class="px-2 py-0.5 bg-slate-800 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/50 rounded-lg text-[10px] font-bold">Ksh 2,000</button>
                    </div>
                </div>
                <form action="/rider/strict-contract" method="POST" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end text-xs">
                    <input type="hidden" name="bike_id" value="${active_bike?.id || ''}">
                    <div>
                        <label class="block text-[11px] font-bold text-emerald-300 mb-1">🎯 1. Strict Net Target (After Exp)</label>
                        <input type="number" step="any" id="strict_net_floor_input" name="net_floor_kes" value="${strictNetFloor}" oninput="updateStrictContractPreview()" class="w-full p-2 bg-slate-900 border border-emerald-700 rounded-xl font-black text-emerald-400 text-sm" required>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-cyan-300 mb-1">⛽ 2. Daily Fuel / Swap Budget</label>
                        <input type="number" step="any" id="strict_fuel_allowance_input" name="fuel_allowance_kes" value="${strictFuelAllowance}" oninput="updateStrictContractPreview()" class="w-full p-2 bg-slate-900 border border-cyan-800 rounded-xl font-bold text-cyan-300 text-sm" required>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 mb-1">🍲 3. Daily Lunch Budget (Default 150)</label>
                        <input type="number" step="any" id="strict_lunch_allowance_input" name="lunch_allowance_kes" value="${strictLunchAllowance}" oninput="updateStrictContractPreview()" class="w-full p-2 bg-slate-900 border border-amber-800 rounded-xl font-bold text-amber-300 text-sm" required>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-rose-300 mb-1">📱 4. Daily Airtime Budget (Default 50)</label>
                        <input type="number" step="any" id="strict_airtime_allowance_input" name="airtime_allowance_kes" value="${strictAirtimeAllowance}" oninput="updateStrictContractPreview()" class="w-full p-2 bg-slate-900 border border-rose-800 rounded-xl font-bold text-rose-300 text-sm" required>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-emerald-300 mb-1">🏠 5. 12 PM Home-Lunch Savings Rule</label>
                        <select id="strict_save_unspent_lunch_select" name="save_unspent_lunch" onchange="updateStrictContractPreview()" class="w-full p-2 bg-slate-900 border border-emerald-700 rounded-xl font-bold text-emerald-300 text-xs">
                            <option value="1" ${saveUnspentLunch ? 'selected' : ''}>🔒 Strict: Save Unspent Lunch (+Ksh ${strictLunchAllowance})</option>
                            <option value="0" ${!saveUnspentLunch ? 'selected' : ''}>Relaxed: Don't Lock Unspent Lunch</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-indigo-300 mb-1">🏦 6. Target Account You Save To (Synced with Finance Hub)</label>
                        <select name="savings_account_id" id="strict_savings_acc_select" onchange="onStrictSavingsAccChange(this)" class="w-full p-2 bg-slate-900 border border-indigo-700 rounded-xl font-bold text-indigo-200 text-xs">
                            <option value="">-- Custom / Strict Savings Vault --</option>
                            ${(accounts || []).map((a: any) => `<option value="${escapeHtml(a.id)}" data-accname="${escapeHtml(a.name)}" data-balance="${Number(a.balance || 0)}" ${String(savingsAccountId) === String(a.id) ? 'selected' : ''}>${escapeHtml(a.name)} (${escapeHtml(a.account_type)}) - Balance: Ksh ${Number(a.balance || 0).toLocaleString()}</option>`).join('')}
                        </select>
                        <input type="hidden" id="strict_savings_acc_name_input" name="savings_account_name" value="${escapeHtml(savingsAccountName)}">
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-purple-300 mb-1">💰 7. Current Account Balance (Finance Hub)</label>
                        <input type="number" step="any" id="strict_starting_savings_input" name="starting_savings_balance" value="${expectedSavingsAccountBalance}" class="w-full p-2 bg-slate-900 border border-purple-800 rounded-xl font-bold text-purple-300 text-sm" placeholder="Current Balance">
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 mb-1">📅 8. Work Days / Week</label>
                        <select name="work_days_per_week" class="w-full p-2 bg-slate-900 border border-amber-700 rounded-xl font-bold text-amber-300 text-xs">
                            <option value="5" ${workDaysPerWeek === 5 ? 'selected' : ''}>5 Days / Week</option>
                            <option value="6" ${workDaysPerWeek === 6 ? 'selected' : ''}>6 Days / Week</option>
                            <option value="7" ${workDaysPerWeek === 7 ? 'selected' : ''}>7 Days / Week</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-indigo-300 mb-1">🛋️ Usual Off Day (Flexible)</label>
                        <select name="preferred_off_day" class="w-full p-2 bg-slate-900 border border-indigo-700 rounded-xl font-bold text-indigo-300 text-xs">
                            <option value="TUESDAY" ${preferredOffDay === 'TUESDAY' ? 'selected' : ''}>Tuesday (Most Common)</option>
                            <option value="DYNAMIC" ${preferredOffDay === 'DYNAMIC' ? 'selected' : ''}>Dynamic (Auto-Learn)</option>
                            <option value="MONDAY" ${preferredOffDay === 'MONDAY' ? 'selected' : ''}>Monday</option>
                            <option value="WEDNESDAY" ${preferredOffDay === 'WEDNESDAY' ? 'selected' : ''}>Wednesday</option>
                            <option value="THURSDAY" ${preferredOffDay === 'THURSDAY' ? 'selected' : ''}>Thursday</option>
                            <option value="FRIDAY" ${preferredOffDay === 'FRIDAY' ? 'selected' : ''}>Friday</option>
                            <option value="SATURDAY" ${preferredOffDay === 'SATURDAY' ? 'selected' : ''}>Saturday</option>
                            <option value="SUNDAY" ${preferredOffDay === 'SUNDAY' ? 'selected' : ''}>Sunday</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-emerald-300 mb-1">🔥 9. Daily Extra Hustle Goal (Above ${strictNetFloor})</label>
                        <input type="number" step="50" min="50" name="daily_bonus_target_kes" value="${dailyBonusTargetKes}" class="w-full p-2 bg-slate-900 border border-emerald-700 rounded-xl font-black text-emerald-400 text-sm" placeholder="300">
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-cyan-300 mb-1">🎯 10. Extra Hustle Sunday Mission</label>
                        <select name="bonus_mission" class="w-full p-2 bg-slate-900 border border-cyan-700 rounded-xl font-bold text-cyan-300 text-xs">
                            <option value="80_20_REWARD" ${bonusMission === '80_20_REWARD' ? 'selected' : ''}>🍗 80% Wealth Booster + 20% Sunday Reward</option>
                            <option value="GOAL_BOOSTER" ${bonusMission === 'GOAL_BOOSTER' ? 'selected' : ''}>🚀 100% Fast-Track Goal / Sacco Booster</option>
                            <option value="BIKE_UPGRADE" ${bonusMission === 'BIKE_UPGRADE' ? 'selected' : ''}>🛠️ 100% Tyre, Spares &amp; Bike Upgrade Pot</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-purple-300 mb-1">🎲 11. Daily Target Style</label>
                        <select name="target_mode" class="w-full p-2 bg-slate-900 border border-purple-700 rounded-xl font-bold text-purple-200 text-xs">
                            <option value="FLEX_RANDOM" ${activeTargetMode === 'FLEX_RANDOM' ? 'selected' : ''}>🎲 Flexible Random Quest (Fun Daily Roll)</option>
                            <option value="FIXED" ${activeTargetMode === 'FIXED' ? 'selected' : ''}>🔒 Fixed Daily Gross Target</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-emerald-300 mb-1">📉 12. Min Daily Gross (Ksh)</label>
                        <input type="number" step="50" min="500" name="flex_gross_min_kes" value="${activeFlexMinKes}" class="w-full p-2 bg-slate-900 border border-emerald-700 rounded-xl font-bold text-emerald-300 text-sm" placeholder="1500">
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 mb-1">📈 13. Max Daily Gross (Ksh)</label>
                        <input type="number" step="50" min="500" name="flex_gross_max_kes" value="${activeFlexMaxKes}" class="w-full p-2 bg-slate-900 border border-amber-700 rounded-xl font-bold text-amber-300 text-sm" placeholder="2500">
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-cyan-300 mb-1">🪜 14. Random Step Size</label>
                        <select name="flex_step_kes" class="w-full p-2 bg-slate-900 border border-cyan-700 rounded-xl font-bold text-cyan-200 text-xs">
                            <option value="1" ${activeFlexStepKes === 1 ? 'selected' : ''}>🔮 Exact Mystery (e.g. 1657, 2346, 1987)</option>
                            <option value="50" ${activeFlexStepKes === 50 ? 'selected' : ''}>Ksh 50 steps</option>
                            <option value="100" ${activeFlexStepKes === 100 ? 'selected' : ''}>Ksh 100 steps (e.g. 1500, 1700, 2100)</option>
                            <option value="200" ${activeFlexStepKes === 200 ? 'selected' : ''}>Ksh 200 steps</option>
                            <option value="250" ${activeFlexStepKes === 250 ? 'selected' : ''}>Ksh 250 steps</option>
                            <option value="500" ${activeFlexStepKes === 500 ? 'selected' : ''}>Ksh 500 steps</option>
                        </select>
                    </div>
                    <div class="flex gap-2 items-end sm:col-span-2 lg:col-span-4">
                        <input type="hidden" id="strict_daily_kodi_input" name="daily_kodi_kes" value="${strictDailyKodi}">
                        <button type="submit" class="w-full py-2.5 px-3 bg-emerald-600 hover:bg-emerald-500 text-white font-black rounded-xl text-xs transition shadow-md active:scale-95">
                            🔒 Save Morning Quest Range &amp; Strict Floor Contract
                        </button>
                    </div>
                </form>
            </div>

            ${daily_quest ? (() => {
              const showFaceDown = daily_quest.mode === 'FLEX_RANDOM' && !daily_quest.isRevealedToday && todayGrossEarned <= 0;
              const altOffer = daily_quest.alternateOffer;
              const isShaveMode = daily_quest.carryoverMode === 'SHAVE_TOMORROW';
              return `
            <!-- 🎴 SMART MYSTERY DECK: BALANCED WEEKLY SHUFFLE + TAP-TO-REVEAL + CHOICE OF 2 + CARRYOVER -->
            <div id="morning-quest-card" class="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-indigo-950/95 via-purple-950/85 to-slate-950/95 border-2 ${todayQuestCrushed ? 'border-emerald-400/80 ring-2 ring-emerald-400/20' : showFaceDown ? 'border-amber-400/70 ring-2 ring-amber-400/20' : 'border-purple-500/60'} shadow-lg space-y-3.5">
                ${showFaceDown ? `
                <!-- Face-Down Mystery Card Ritual -->
                <div class="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                    <div class="flex items-center gap-3.5">
                        <div class="w-16 h-20 rounded-2xl bg-gradient-to-br from-amber-400 via-pink-500 to-purple-600 p-0.5 shadow-xl shrink-0">
                            <div class="w-full h-full rounded-2xl bg-slate-950/90 flex flex-col items-center justify-center border border-amber-300/40">
                                <span class="text-2xl animate-pulse">🎴</span>
                                <span class="text-[9px] font-black text-amber-300 tracking-wider uppercase mt-0.5">MYSTERY</span>
                            </div>
                        </div>
                        <div class="space-y-1">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-[11px] font-black uppercase tracking-wider text-amber-300">☀️ Good Morning (${escapeHtml(daily_quest.today.dayLabel)})</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900/90 text-purple-200 border border-purple-500/40">
                                    Deck Range: Ksh ${daily_quest.minGrossKes.toLocaleString()}–${daily_quest.maxGrossKes.toLocaleString()}
                                </span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-900/80 text-cyan-200 border border-cyan-500/30">
                                    ${workDaysPerWeek}-Card Balanced Week: Ksh ${daily_quest.weeklyDeckTotalKes.toLocaleString()}
                                </span>
                            </div>
                            <h3 class="text-xl sm:text-2xl font-black text-white">Today's Mystery Card is Ready — Tap to Flip!</h3>
                            <p class="text-xs text-purple-200/90">Gross target includes your Ksh ${activeFixedExpBudget.toLocaleString()} shift expenses budget. Flip to reveal today's card + an optional swap!</p>
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 shrink-0 w-full lg:w-auto">
                        <form action="/rider/daily-quest/reroll" method="POST" class="inline">
                            <input type="hidden" name="action" value="reveal">
                            <input type="hidden" name="redirect_to" value="/rider">
                            <button type="submit" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 via-orange-400 to-pink-500 hover:from-amber-300 hover:to-pink-400 text-slate-950 font-black text-sm transition active:scale-95 shadow-lg flex items-center gap-2">
                                <span>🎴 Flip Today's Quest</span>
                            </button>
                        </form>
                        <form action="/rider/daily-quest/reroll" method="POST" class="inline">
                            <input type="hidden" name="action" value="toggle_mode">
                            <input type="hidden" name="redirect_to" value="/rider">
                            <button type="submit" class="px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-600 text-slate-200 font-bold text-xs transition active:scale-95">
                                🔒 Switch to Fixed
                            </button>
                        </form>
                    </div>
                </div>
                ` : `
                <!-- Revealed Card State -->
                <div class="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3">
                    <div class="space-y-1.5">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-[11px] font-black uppercase tracking-wider text-amber-300">☀️ Today's Mission (${escapeHtml(daily_quest.today.dayLabel)})</span>
                            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black border ${daily_quest.today.tierColorClass}">
                                ${escapeHtml(daily_quest.today.tierIcon)} ${escapeHtml(daily_quest.today.tierBadge)}
                            </span>
                            ${daily_quest.mode === 'FLEX_RANDOM' ? `
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900/90 text-slate-300 border border-slate-700">
                                🎴 Range: Ksh ${daily_quest.minGrossKes.toLocaleString()}–${daily_quest.maxGrossKes.toLocaleString()}
                            </span>` : ''}
                            ${daily_quest.carryoverDiscountKes > 0 ? `
                            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-cyan-500/25 text-cyan-200 border border-cyan-400/50">
                                🛋️ -Ksh ${daily_quest.carryoverDiscountKes.toLocaleString()} earned from yesterday!
                            </span>` : ''}
                            ${todayQuestCrushed ? `
                            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-500 text-slate-950 animate-pulse">
                                🎉 QUEST CRUSHED!
                            </span>` : ''}
                        </div>
                        <div class="flex items-baseline gap-3 flex-wrap">
                            <p class="text-3xl sm:text-4xl font-black tracking-tight text-white">
                                Ksh ${activeTodayGrossTarget.toLocaleString()}
                                <span class="text-xs font-bold text-slate-400 uppercase tracking-wider ml-1">Gross</span>
                            </p>
                            <span class="text-xs font-bold text-emerald-300">
                                Pure Net: Ksh ${activeTodayNetTarget.toLocaleString()} (after Ksh ${activeFixedExpBudget.toLocaleString()} exp)
                            </span>
                        </div>
                        <p class="text-xs text-purple-200/90 font-medium">${escapeHtml(daily_quest.today.hypeLine)}</p>
                    </div>

                    <div class="flex flex-wrap items-center gap-2 shrink-0 w-full lg:w-auto">
                        ${daily_quest.mode === 'FLEX_RANDOM' ? `
                        <form action="/rider/daily-quest/reroll" method="POST" class="inline">
                            <input type="hidden" name="action" value="reroll">
                            <input type="hidden" name="redirect_to" value="/rider">
                            <button type="submit" class="px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-pink-500 hover:from-amber-400 hover:to-pink-400 text-slate-950 font-black text-xs transition active:scale-95 shadow-md flex items-center gap-1.5">
                                <span>🎲 Re-roll Today</span>
                            </button>
                        </form>
                        <form action="/rider/daily-quest/reroll" method="POST" class="inline">
                            <input type="hidden" name="action" value="toggle_carryover">
                            <input type="hidden" name="redirect_to" value="/rider">
                            <button type="submit" title="Choose what extra earnings above today's card do tomorrow" class="px-3 py-2 rounded-xl ${isShaveMode ? 'bg-cyan-900/80 border-cyan-400/60 text-cyan-200' : 'bg-emerald-950/70 border-emerald-500/40 text-emerald-200'} border font-bold text-xs transition active:scale-95">
                                ${isShaveMode ? '🛋️ Extra → Shave Tomorrow' : '📈 Extra → Savings'}
                            </button>
                        </form>
                        ` : ''}
                        <form action="/rider/daily-quest/reroll" method="POST" class="inline">
                            <input type="hidden" name="action" value="toggle_mode">
                            <input type="hidden" name="redirect_to" value="/rider">
                            <button type="submit" class="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-600 text-slate-200 font-bold text-xs transition active:scale-95">
                                ${daily_quest.mode === 'FLEX_RANDOM' ? '🔒 Fixed Mode' : '🎴 Mystery Deck'}
                            </button>
                        </form>
                        <button type="button" onclick="document.getElementById('morning-quest-peek-strip')?.classList.toggle('hidden')" class="px-3 py-2 rounded-xl bg-indigo-900/80 hover:bg-indigo-800 border border-indigo-500/60 text-indigo-200 font-bold text-xs transition active:scale-95">
                            👀 Peek Weekly Deck
                        </button>
                    </div>
                </div>

                ${altOffer ? `
                <!-- Choice of 2 Morning Card Swap (Trades inside this week's deck so weekly total stays intact!) -->
                <div class="p-3 rounded-xl bg-slate-950/75 border ${altOffer.offerType === 'BOSS_PUSH' ? 'border-amber-500/40' : 'border-emerald-500/40'} flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${altOffer.offerType === 'BOSS_PUSH' ? 'bg-amber-500/20 text-amber-300 border border-amber-400/40' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'}">
                            ${altOffer.offerType === 'BOSS_PUSH' ? '🔥 Optional Boss Card' : '🌿 Optional Chill Swap'}
                        </span>
                        <span class="text-slate-200 font-semibold">
                            Want to swap today for <strong class="text-white">Ksh ${Number(altOffer.grossTargetKes).toLocaleString()}</strong> (Net Ksh ${Number(altOffer.netTargetKes).toLocaleString()})?
                            <span class="text-slate-400">${escapeHtml(altOffer.offerLabel)}${daily_quest.swapsUsedThisWeek > 0 ? ` • ${daily_quest.swapsUsedThisWeek} swap${daily_quest.swapsUsedThisWeek === 1 ? '' : 's'} this week` : ''}</span>
                        </span>
                    </div>
                    <form action="/rider/daily-quest/reroll" method="POST" class="shrink-0">
                        <input type="hidden" name="action" value="accept_alt">
                        <input type="hidden" name="alt_gross" value="${Number(altOffer.grossTargetKes)}">
                        <input type="hidden" name="redirect_to" value="/rider">
                        <button type="submit" class="px-3 py-1.5 rounded-lg ${altOffer.offerType === 'BOSS_PUSH' ? 'bg-amber-500 hover:bg-amber-400 text-slate-950' : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'} font-black text-[11px] transition active:scale-95">
                            ${altOffer.offerType === 'BOSS_PUSH' ? `🔥 Take Ksh ${Number(altOffer.grossTargetKes).toLocaleString()}` : `🌿 Swap to Ksh ${Number(altOffer.grossTargetKes).toLocaleString()}`}
                        </button>
                    </form>
                </div>
                ` : ''}

                <!-- Live Today Quest Progress Bar -->
                <div class="space-y-1">
                    <div class="flex justify-between items-center text-[11px] font-bold">
                        <span class="text-slate-300">Today Earned: <strong class="text-white">Ksh ${todayGrossEarned.toLocaleString()}</strong> / Ksh ${activeTodayGrossTarget.toLocaleString()}</span>
                        <span class="${todayQuestCrushed ? 'text-emerald-400 font-black' : 'text-cyan-300'}">${todayQuestProgressPct}% • Deck Total: Ksh ${daily_quest.weeklyDeckTotalKes.toLocaleString()}/wk</span>
                    </div>
                    <div class="w-full h-2.5 bg-slate-900/90 rounded-full overflow-hidden border border-slate-800">
                        <div class="h-full rounded-full transition-all duration-500 ${todayQuestCrushed ? 'bg-gradient-to-r from-emerald-400 to-teal-300' : 'bg-gradient-to-r from-purple-500 via-cyan-400 to-emerald-400'}" style="width: ${todayQuestProgressPct}%"></div>
                    </div>
                </div>

                <!-- Collapsible Balanced Weekly Deck & Next 3 Days Preview -->
                <div id="morning-quest-peek-strip" class="hidden pt-2 border-t border-purple-800/50 space-y-2.5">
                    <div class="flex items-center justify-between text-[10px] text-purple-200 font-bold uppercase tracking-wider flex-wrap gap-1">
                        <span>🃏 This Week's Balanced Deck (${daily_quest.weekDeck.length} cards • Demand-weighted • No back-to-back repeats)</span>
                        <span>Sum: Ksh ${daily_quest.weeklyDeckTotalKes.toLocaleString()} • Step: ${daily_quest.stepKes === 1 ? '🔮 Exact Mystery' : 'Ksh ' + daily_quest.stepKes}</span>
                    </div>
                    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                        ${daily_quest.weekDeck.map((d: any) => `
                        <div class="p-2.5 rounded-xl border ${d.isToday ? 'bg-purple-900/60 border-amber-400/80 ring-1 ring-amber-400/30' : d.isPast ? 'bg-slate-950/40 border-slate-800/70 opacity-65' : 'bg-slate-950/75 border-slate-800'} space-y-0.5">
                            <div class="flex items-center justify-between text-[10px] font-bold">
                                <span class="${d.isToday ? 'text-amber-300' : 'text-slate-400'} uppercase">${d.isToday ? 'TODAY' : escapeHtml(d.dayLabel.slice(0, 3))}</span>
                                <span>${escapeHtml(d.tierIcon)}</span>
                            </div>
                            <p class="text-sm font-black text-white">Ksh ${Number(d.grossTargetKes).toLocaleString()}</p>
                            <p class="text-[9px] text-slate-400 truncate">Net ${Number(d.netTargetKes).toLocaleString()} • ${escapeHtml(d.tierBadge)}</p>
                        </div>`).join('')}
                    </div>
                </div>
                `}

                <!-- 🏆 Persistent Streak, Weekly Mystery Chest & Nudges Bar -->
                <div class="pt-3 border-t border-purple-800/40 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-2.5">
                    ${quest_streak ? `
                    <div id="quest-streak-chest-strip" class="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                        <span class="px-2.5 py-1 rounded-xl bg-amber-500/20 text-amber-200 border border-amber-400/50">
                            🔥 ${Number(quest_streak.currentStreakDays || 0)}d Streak${quest_streak.bonusCreditsEarned > 0 ? ` • +${Number(quest_streak.bonusCreditsEarned)} Boss/Jackpot` : ''}
                        </span>
                        ${quest_streak.frozenRestDaysCount > 0 ? `
                        <span class="px-2.5 py-1 rounded-xl bg-sky-500/20 text-sky-200 border border-sky-400/40">
                            ❄️ ${Number(quest_streak.frozenRestDaysCount)} rest frozen
                        </span>` : ''}
                        <span class="px-2.5 py-1 rounded-xl border ${quest_streak.chestColorClass}">
                            ${escapeHtml(quest_streak.chestIcon)} ${escapeHtml(quest_streak.chestLabel)} (${Number(quest_streak.cardsHitThisWeek || 0)}/${Number(quest_streak.totalDeckCards || 6)} cards hit)
                        </span>
                        ${quest_streak.guiltFreeTreatKes > 0 ? `
                        <span class="px-2.5 py-1 rounded-xl bg-emerald-500/20 text-emerald-200 border border-emerald-400/50">
                            🍗 Guilt-Free Treat Unlocked: Ksh ${Number(quest_streak.guiltFreeTreatKes).toLocaleString()}
                        </span>
                        <span class="px-2.5 py-1 rounded-xl bg-indigo-500/20 text-indigo-200 border border-indigo-400/40">
                            🏦 Wealth Lock: Ksh ${Number(quest_streak.wealthLockKes).toLocaleString()}
                        </span>` : `
                        <span class="text-purple-200/80 font-semibold">
                            Hit ${Math.max(0, 2 - Number(quest_streak.cardsHitThisWeek || 0))} more card${(2 - Number(quest_streak.cardsHitThisWeek || 0)) === 1 ? '' : 's'} to unlock Bronze Chest &amp; 15% treat!
                        </span>`}
                    </div>` : `<div></div>`}
                    <div class="flex flex-wrap items-center gap-2 shrink-0">
                        <button type="button" id="quest-nudge-btn" onclick="toggleQuestNudges()" class="px-3 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-purple-500/40 text-purple-200 text-[11px] font-bold transition active:scale-95">
                            ⏰ Phone Alarms: Off
                        </button>
                        <button type="button" onclick="toggleAlarmPanel()" class="px-3 py-1.5 rounded-xl bg-purple-900/70 hover:bg-purple-800 border border-purple-400/50 text-purple-100 text-[11px] font-bold transition active:scale-95">
                            ⚙️ Set Alarm Times
                        </button>
                    </div>
                </div>

                <!-- ⏰ Phone Alarm & Reminder Center (PWA Web Alarms + Offline Calendar/Clock Sync) -->
                <div id="rider-alarm-panel" class="hidden pt-3 border-t border-purple-700/50 space-y-3">
                    <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                        <div>
                            <h4 class="text-xs font-black uppercase tracking-wider text-amber-300">⏰ Phone Alarm &amp; Reminder Schedule</h4>
                            <p class="text-[11px] text-purple-200/85">Plays an alarm chime, vibrates &amp; shows a lock-screen reminder with Snooze. Sync to your phone Calendar or Clock app so it rings offline even when the app is closed.</p>
                        </div>
                        <label class="inline-flex items-center gap-1.5 text-[11px] font-bold text-purple-100 shrink-0 cursor-pointer">
                            <input type="checkbox" id="alarm-sound-enabled" checked class="rounded border-purple-500 bg-slate-900 text-amber-400 focus:ring-amber-400">
                            <span>🔊 Alarm Chime</span>
                        </label>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                        <div class="p-2.5 rounded-xl bg-slate-950/90 border border-purple-500/40 flex items-center justify-between gap-2">
                            <label class="flex items-center gap-2 font-bold text-purple-100 cursor-pointer min-w-0">
                                <input type="checkbox" id="alarm-am-enabled" checked class="rounded border-purple-500 bg-slate-900 text-emerald-400 focus:ring-emerald-400">
                                <span class="truncate">☀️ Morning Flip</span>
                            </label>
                            <input type="time" id="alarm-am-time" value="07:00" onchange="updateAlarmSyncLinks()" class="px-2 py-1 rounded-lg bg-slate-900 border border-purple-500/40 text-amber-300 font-mono font-bold text-xs">
                        </div>
                        <div class="p-2.5 rounded-xl bg-slate-950/90 border border-cyan-500/40 flex items-center justify-between gap-2">
                            <label class="flex items-center gap-2 font-bold text-cyan-100 cursor-pointer min-w-0">
                                <input type="checkbox" id="alarm-mid-enabled" checked class="rounded border-cyan-500 bg-slate-900 text-emerald-400 focus:ring-emerald-400">
                                <span class="truncate">⚡ Mid-Shift Check</span>
                            </label>
                            <input type="time" id="alarm-mid-time" value="14:00" onchange="updateAlarmSyncLinks()" class="px-2 py-1 rounded-lg bg-slate-900 border border-cyan-500/40 text-cyan-300 font-mono font-bold text-xs">
                        </div>
                        <div class="p-2.5 rounded-xl bg-slate-950/90 border border-amber-500/40 flex items-center justify-between gap-2">
                            <label class="flex items-center gap-2 font-bold text-amber-100 cursor-pointer min-w-0">
                                <input type="checkbox" id="alarm-pm-enabled" checked class="rounded border-amber-500 bg-slate-900 text-emerald-400 focus:ring-emerald-400">
                                <span class="truncate">🌙 Evening Log</span>
                            </label>
                            <input type="time" id="alarm-pm-time" value="20:30" onchange="updateAlarmSyncLinks()" class="px-2 py-1 rounded-lg bg-slate-900 border border-amber-500/40 text-amber-300 font-mono font-bold text-xs">
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <button type="button" onclick="saveAlarmPrefsAndEnable()" class="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition active:scale-95 shadow-sm">
                            💾 Save &amp; Enable Alarms
                        </button>
                        <button type="button" onclick="triggerRiderAlarm('⏰ FinaTrack Alarm Test', 'Your alarm chime, vibration & lock-screen reminder are working!', '/rider#morning-quest-card', 'finatrack-test-alarm', true)" class="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/60 text-amber-200 text-xs font-extrabold transition active:scale-95">
                            🔊 Test Alarm Ring
                        </button>
                        <span id="alarm-save-status" class="text-[11px] font-bold text-emerald-300"></span>
                    </div>

                    <!-- Offline Lock-Screen Phone Alarms Strip -->
                    <div class="p-3 rounded-xl bg-slate-950/90 border border-indigo-500/40 space-y-2">
                        <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                            <span class="text-[10px] font-black uppercase tracking-wider text-indigo-300">📴 Offline Lock-Screen Phone Alarms (Works Even When Browser Is Closed)</span>
                            <a id="alarm-ics-download-link" href="/rider/alarms.ics?am=07:00&amp;mid=14:00&amp;pm=20:30&amp;off=${encodeURIComponent(preferredOffDay)}&amp;target=${Math.round(activeTodayGrossTarget)}" class="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-black transition active:scale-95 shrink-0">
                                📅 Add to Phone Calendar / Reminders (.ics)
                            </a>
                        </div>
                        <div class="flex flex-wrap items-center gap-2 text-[11px]">
                            <span class="text-slate-400 font-semibold">⏰ Set in Android Clock:</span>
                            <a id="alarm-clock-am" href="intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=7;i.android.intent.extra.alarm.MINUTES=0;S.android.intent.extra.alarm.MESSAGE=FinaTrack%20Morning%20Card;end" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-200 font-bold">7:00 AM</a>
                            <a id="alarm-clock-mid" href="intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=14;i.android.intent.extra.alarm.MINUTES=0;S.android.intent.extra.alarm.MESSAGE=FinaTrack%20Mid-Shift%20Check;end" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-cyan-200 font-bold">2:00 PM</a>
                            <a id="alarm-clock-pm" href="intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=20;i.android.intent.extra.alarm.MINUTES=30;S.android.intent.extra.alarm.MESSAGE=FinaTrack%20Evening%20Shift%20Log;end" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-emerald-200 font-bold">8:30 PM</a>
                        </div>
                    </div>
                </div>
            </div>
            `;
            })() : ''}

            <!-- 🔔 Fixed Alarm Ringing Banner (Active PWA Alarm Popup with Snooze/Dismiss) -->
            <div id="rider-alarm-ring-modal" class="hidden fixed top-3 left-1/2 -translate-x-1/2 z-[100] w-[calc(100vw-1.5rem)] max-w-md p-4 rounded-2xl bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 text-slate-950 shadow-2xl border-2 border-white/80">
                <div class="flex items-start justify-between gap-3">
                    <div class="space-y-0.5 min-w-0">
                        <p id="rider-alarm-ring-title" class="text-sm font-black truncate">⏰ FinaTrack Alarm</p>
                        <p id="rider-alarm-ring-body" class="text-xs font-bold text-slate-900/90 leading-snug"></p>
                    </div>
                    <span class="text-2xl animate-bounce shrink-0">🔔</span>
                </div>
                <div class="mt-3 flex items-center gap-2">
                    <button type="button" onclick="snoozeActiveAlarm(15)" class="flex-1 px-3 py-2 rounded-xl bg-slate-950 text-amber-300 text-xs font-black hover:bg-slate-900 active:scale-95 transition">
                        ⏰ Snooze 15m
                    </button>
                    <button type="button" onclick="dismissActiveAlarm()" class="flex-1 px-3 py-2 rounded-xl bg-white/95 text-slate-950 text-xs font-black hover:bg-white active:scale-95 transition">
                        ✅ Dismiss
                    </button>
                </div>
            </div>

            <!-- 🛵 LIVE ON-ROAD SHIFT MODE (Glove-Friendly Quick Tap Counter) -->
            <div id="live-shift-card" class="p-4 sm:p-5 rounded-2xl bg-slate-950/90 border border-cyan-500/50 shadow-lg space-y-3">
                <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2.5">
                    <div class="flex items-center gap-2.5 flex-wrap">
                        <span id="live-shift-status-pill" class="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-slate-800 text-slate-300 border border-slate-600 uppercase tracking-wider">⚪ Standby</span>
                        <h3 class="text-sm sm:text-base font-black text-white">🛵 Live On-Road Shift Mode</h3>
                        <span id="live-shift-timer" class="font-mono text-xs font-black px-2 py-0.5 rounded-lg bg-slate-900 text-cyan-300 border border-cyan-700/60">00:00</span>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                        <button type="button" id="live-shift-start-btn" onclick="startLiveShift()" class="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition active:scale-95 shadow-sm">
                            ▶️ Start Shift
                        </button>
                        <button type="button" id="live-shift-end-btn" onclick="endLiveShift()" class="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black transition active:scale-95 shadow-sm">
                            🏁 End Shift &amp; Fill Form
                        </button>
                    </div>
                </div>

                <div class="grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
                    <div class="p-2.5 rounded-xl bg-slate-900/90 border border-emerald-500/30">
                        <span class="text-[10px] text-emerald-300 font-bold uppercase block">Gross Earned</span>
                        <span id="live-shift-gross" class="text-lg font-black text-white">Ksh 0</span>
                    </div>
                    <div class="p-2.5 rounded-xl bg-slate-900/90 border border-rose-500/30">
                        <span class="text-[10px] text-rose-300 font-bold uppercase block">Fuel / Food / Air</span>
                        <span id="live-shift-exp" class="text-lg font-black text-rose-300">Ksh 0</span>
                    </div>
                    <div class="p-2.5 rounded-xl bg-slate-900/90 border border-amber-500/30">
                        <span class="text-[10px] text-amber-300 font-bold uppercase block">Left to Crush Card</span>
                        <span id="live-shift-remaining" class="text-lg font-black text-amber-300">Ksh ${activeTodayGrossTarget.toLocaleString()}</span>
                    </div>
                    <div class="p-2.5 rounded-xl bg-slate-900/90 border border-cyan-500/30">
                        <span class="text-[10px] text-cyan-300 font-bold uppercase block">Pace &amp; Trips (<span id="live-shift-trips">0</span>)</span>
                        <span id="live-shift-pace" class="text-sm font-black text-cyan-200">Tap Start to track</span>
                    </div>
                </div>

                <div class="flex flex-wrap gap-2">
                    <button type="button" onclick="tapLiveShift('gross', 200)" class="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black active:scale-95 transition">+200</button>
                    <button type="button" onclick="tapLiveShift('gross', 500)" class="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black active:scale-95 transition">+500</button>
                    <button type="button" onclick="tapLiveShift('gross', 1000)" class="px-3.5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black active:scale-95 transition">+1000</button>
                    <button type="button" onclick="tapLiveShift('fuel', 500)" class="px-3 py-2.5 rounded-xl bg-amber-900/80 hover:bg-amber-800 border border-amber-500/50 text-amber-200 text-xs font-black active:scale-95 transition">-Fuel 500</button>
                    <button type="button" onclick="tapLiveShift('food', 150)" class="px-3 py-2.5 rounded-xl bg-rose-950/80 hover:bg-rose-900 border border-rose-500/50 text-rose-200 text-xs font-black active:scale-95 transition">-Lunch 150</button>
                    <button type="button" onclick="tapLiveShift('airtime', 50)" class="px-3 py-2.5 rounded-xl bg-rose-950/80 hover:bg-rose-900 border border-rose-500/50 text-rose-200 text-xs font-black active:scale-95 transition">-Airtime 50</button>
                    <button type="button" onclick="undoLiveShiftTap()" class="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs font-bold active:scale-95 transition">↺ Undo</button>
                </div>

                <!-- 📸 Temporary On-Device Screenshot / Photo Earnings Scanner (Never Saved) -->
                <div class="pt-2.5 border-t border-cyan-500/25 space-y-2">
                    <div class="flex flex-wrap items-center gap-2">
                        <input type="file" id="live-shift-ocr-file" accept="image/*" class="hidden">
                        <input type="file" id="live-shift-ocr-camera" accept="image/*" capture="environment" class="hidden">
                        <button type="button" onclick="triggerLiveShiftScan(false)" class="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-black transition active:scale-95 shadow-sm">
                            📸 Scan Screenshot
                        </button>
                        <button type="button" onclick="triggerLiveShiftScan(true)" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black transition active:scale-95 shadow-sm">
                            📷 Snap Photo
                        </button>
                        <span class="text-[10px] font-semibold text-slate-400">🔒 Temporary scan only — read on your device &amp; immediately discarded (never saved).</span>
                    </div>
                    <p id="live-shift-scan-status" class="hidden text-xs font-bold text-cyan-300"></p>
                    <div id="live-shift-scan-result" class="hidden p-3 rounded-xl bg-slate-900/95 border border-cyan-500/50 space-y-2.5"></div>
                </div>
            </div>

            <!-- 🎉 LIVE CONGRATS vs 💪 LET'S CATCH UP (OVERDUE) & EXPECTED ACCOUNT BALANCE BANNER -->
            ${lastShift ? (
              (lastShiftMetStrict && cumulativeOverdueKes <= 0) ? `
              <div class="p-4 bg-gradient-to-r from-emerald-950/95 via-teal-950/90 to-slate-950 border-2 border-emerald-500/70 rounded-2xl shadow-lg flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
                  <div class="space-y-1">
                      <div class="flex items-center gap-2 flex-wrap">
                          <span class="px-2.5 py-0.5 bg-emerald-500 text-slate-950 font-black text-[11px] rounded-full uppercase tracking-wider">🎉 CONGRATS! TARGET &amp; PROFIT HIT</span>
                          <span class="text-xs font-bold text-emerald-300">Latest Shift (${lastShift.date})</span>
                      </div>
                      <p class="text-sm sm:text-base font-black text-white">
                          You saved <span class="text-emerald-400 convertible-amount" data-kes="${lastShiftNet}">Ksh ${lastShiftNet.toLocaleString(undefined, {minimumFractionDigits: 2})}</span> on your shift!
                          <span class="text-xs font-bold text-emerald-200">
                              (Ksh ${strictNetFloor.toLocaleString()} Target${lastShiftLunchSaved > 0 ? ` + 🏠 Ksh ${lastShiftLunchSaved.toLocaleString()} Home-Lunch Saved` : ''}${lastShiftOverflow > 0 ? ` + 🚀 Ksh ${lastShiftOverflow.toLocaleString()} Extra Profit` : ''})
                          </span>
                      </p>
                      <p class="text-xs text-emerald-200/90">
                          🏦 Your <strong class="text-amber-300 underline decoration-amber-400/60">${savingsAccountName}</strong> in Finance Hub:
                          <strong class="text-base font-black text-amber-300 ml-1 convertible-amount" data-kes="${expectedSavingsAccountBalance}">Ksh ${expectedSavingsAccountBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong>
                          <span class="text-xs text-emerald-300 font-bold ml-1">✅ (100% Synced)</span>
                      </p>
                  </div>
                  <div class="bg-slate-950/90 border border-emerald-500/50 px-4 py-2.5 rounded-xl text-right shrink-0">
                      <span class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-300 block">🏦 ${savingsAccountName} (Finance Hub)</span>
                      <span class="text-xl font-black text-emerald-400 convertible-amount" data-kes="${expectedSavingsAccountBalance}">Ksh ${expectedSavingsAccountBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                      <span class="text-[10px] text-emerald-300 font-bold block">✅ 100% in Sync with Finance</span>
                  </div>
              </div>
              ` : `
              <div class="p-4 bg-gradient-to-r from-rose-950/95 via-amber-950/85 to-slate-950 border-2 border-rose-500/70 rounded-2xl shadow-lg flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
                  <div class="space-y-1">
                      <div class="flex items-center gap-2 flex-wrap">
                          <span class="px-2.5 py-0.5 bg-rose-500 text-white font-black text-[11px] rounded-full uppercase tracking-wider animate-pulse">💪 LET'S CATCH UP! OVERDUE ACTIVE</span>
                          <span class="text-xs font-bold text-rose-200">Latest Shift (${lastShift.date}): Saved Ksh ${lastShiftNet.toLocaleString()} vs Ksh ${lastShiftStrictTarget.toLocaleString()} Strict Target</span>
                      </div>
                      <p class="text-sm sm:text-base font-black text-white">
                          Let's catch up! You have an overdue of <span class="text-rose-400 underline convertible-amount" data-kes="${cumulativeOverdueKes}">Ksh ${cumulativeOverdueKes.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span> to recover.
                      </p>
                      <p class="text-xs text-amber-200/90">
                          🏦 Your <strong class="text-amber-300">${savingsAccountName}</strong> currently reads <strong class="text-white font-black convertible-amount" data-kes="${expectedSavingsAccountBalance}">Ksh ${expectedSavingsAccountBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong> in Finance Hub
                          (and will read <strong class="text-emerald-300 font-black convertible-amount" data-kes="${expectedSavingsAccountBalance + cumulativeOverdueKes}">Ksh ${(expectedSavingsAccountBalance + cumulativeOverdueKes).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong> once you clear the overdue!).
                      </p>
                  </div>
                  <div class="bg-slate-950/90 border border-rose-500/50 px-4 py-2.5 rounded-xl text-right shrink-0">
                      <span class="text-[10px] font-extrabold uppercase tracking-wider text-rose-300 block">⚠️ Overdue To Catch Up</span>
                      <span class="text-xl font-black text-rose-400 convertible-amount" data-kes="${cumulativeOverdueKes}">Ksh ${cumulativeOverdueKes.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                      <span class="text-[10px] text-amber-300 block">🏦 In Finance Now: Ksh ${expectedSavingsAccountBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                  </div>
              </div>
              `
            ) : `
              <div class="p-4 bg-slate-950/90 border border-indigo-500/40 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                  <div class="space-y-1">
                      <span class="text-[10px] font-black uppercase tracking-wider text-amber-300">🏦 Strict Savings &amp; Overdue Tracker (${savingsAccountName} • Finance Hub Synced)</span>
                      <p class="text-xs sm:text-sm font-bold text-white">
                          Daily Rule: <strong class="text-emerald-400">Ksh ${strictNetFloor.toLocaleString()} Net Target</strong> + <strong class="text-cyan-300">Ksh ${strictFuelAllowance.toLocaleString()} Fuel</strong> + <strong class="text-amber-300">Ksh ${strictLunchAllowance.toLocaleString()} Lunch</strong> + <strong class="text-rose-300">Ksh ${strictAirtimeAllowance.toLocaleString()} Airtime</strong>.
                          If you eat lunch at home at 12:00 PM (<code class="text-emerald-300">Lunch = 0</code>), that <strong>Ksh ${strictLunchAllowance.toLocaleString()}</strong> is automatically added to your savings!
                      </p>
                  </div>
                  <div class="bg-slate-900 border border-indigo-700/60 px-3.5 py-2 rounded-xl text-right shrink-0">
                      <span class="text-[10px] text-indigo-300 font-bold block">🏦 ${savingsAccountName} (Finance Hub)</span>
                      <span class="text-lg font-black text-emerald-400">Ksh ${expectedSavingsAccountBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                  </div>
              </div>
            `}

            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                <!-- 1. Strict Net Take-Home Floor -->
                <div class="p-4 bg-slate-950/80 border border-emerald-800/60 rounded-2xl space-y-2">
                    <div class="flex justify-between items-center text-xs">
                        <span class="text-[10px] text-emerald-300 font-bold uppercase tracking-wider">🎯 1. Strict Net Target (+ Home Lunch)</span>
                        <span class="text-[10px] px-2 py-0.5 bg-emerald-500/20 text-emerald-300 rounded-full font-bold">Pure Savings</span>
                    </div>
                    <p id="strict_net_floor_display" class="text-2xl font-black text-emerald-400 convertible-amount" data-kes="${strictNetFloor}">Ksh ${strictNetFloor.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
                    <p class="text-[11px] text-gray-300">With Lunch: <strong class="text-emerald-300">Save Ksh ${strictNetFloor.toLocaleString()}</strong> • Ate at Home (12 PM): <strong class="text-amber-300">Save Ksh ${(strictNetFloor + strictLunchAllowance).toLocaleString()}</strong> (+ extra profit)</p>
                </div>

                <!-- 2. Hard Shift Expense Cap (Fuel 500 + Lunch 150 + Airtime 50) -->
                <div class="p-4 bg-slate-950/80 border border-blue-900/60 rounded-2xl space-y-2">
                    <div class="flex justify-between items-center text-xs">
                        <span class="text-[10px] text-rose-300 font-bold uppercase tracking-wider">🛑 2. Strict Shift Expense Budget</span>
                        <span class="text-[10px] px-2 py-0.5 ${lastShiftPersonalSpend <= strictPersonalCap ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'} rounded-full font-bold">
                            ${lastShiftPersonalSpend <= strictPersonalCap ? '🟢 Within Cap' : '🚨 Over Cap!'}
                        </span>
                    </div>
                    <p class="text-2xl font-black text-cyan-300">
                        <span id="strict_cap_display">Ksh ${strictPersonalCap.toLocaleString()}</span>
                        <span class="text-xs font-normal text-gray-400">+ Ksh ${strictFuelAllowance.toLocaleString()} ${activePowerType === 'ELECTRIC' ? 'Swap' : 'Fuel'}</span>
                    </p>
                    <p class="text-[11px] text-gray-300">
                        🍲 Lunch: <strong class="text-amber-300">Ksh ${strictLunchAllowance}</strong> (or <strong class="text-emerald-400">Ksh 0</strong> if ate at home) • 📱 Airtime: <strong class="text-rose-300">Ksh ${strictAirtimeAllowance}</strong> • ⛽ Fuel: <strong class="text-cyan-300">Ksh ${strictFuelAllowance}</strong>
                    </p>
                </div>

                <!-- 3. On-Road "Can I Go Home?" Gross Target & Post-Shift Overflow Verdict -->
                <div class="p-4 bg-slate-950/80 border border-amber-700/60 rounded-2xl space-y-2">
                    <div class="flex justify-between items-center text-xs">
                        <span class="text-[10px] text-amber-300 font-bold uppercase tracking-wider">🏁 3. Required Gross Before Home</span>
                        <span class="text-[10px] px-2 py-0.5 bg-amber-500/20 text-amber-300 rounded-full font-bold">Roadside Rule</span>
                    </div>
                    <p id="strict_required_gross_display" class="text-2xl font-black text-amber-400 convertible-amount" data-kes="${requiredGrossBeforeHome}">Ksh ${requiredGrossBeforeHome.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
                    <p class="text-[11px] text-gray-300">
                        ${cumulativeOverdueKes > 0
                          ? `⚠️ Includes <strong class="text-rose-400">+Ksh ${cumulativeOverdueKes.toLocaleString()} overdue catch-up</strong> on top of Ksh ${(strictNetFloor + strictFuelAllowance + strictPersonalCap + strictDailyKodi).toLocaleString()} standard gross`
                          : `Ksh ${strictNetFloor.toLocaleString()} Target + Ksh ${strictFuelAllowance.toLocaleString()} Fuel + Ksh ${strictLunchAllowance.toLocaleString()} Lunch + Ksh ${strictAirtimeAllowance.toLocaleString()} Airtime`}
                    </p>
                </div>
            </div>

            <!-- 🔥 4. Weekly Extra Hustle & Streak Challenge (Strictly EXTRA Cash Above Ksh 1,000 Pay Yourself First Floor!) -->
            <div class="p-4 bg-slate-950/90 border border-indigo-500/40 rounded-2xl space-y-3">
                <!-- Smart Flexible Schedule & Off-Day Toggle Bar -->
                <div class="p-3 rounded-xl border ${isRestDayToday ? 'bg-indigo-950/70 border-indigo-600/60' : 'bg-slate-900/80 border-slate-800'} flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2.5">
                    <div class="space-y-0.5 text-[11px]">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="font-black ${isRestDayToday ? 'text-indigo-200' : 'text-amber-300'}">
                                ${isRestDayToday ? `🛋️ ${escapeHtml(restDayLabel)} Active` : `📅 Smart ${workDaysPerWeek}-Day Flexible Schedule`}
                            </span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-gray-200 border border-slate-700">
                                ${uniqueDaysLoggedThisWeek}/${workDaysPerWeek} Work Days Done
                            </span>
                            ${hasDuplicateShiftDatesThisWeek ? `
                            <a href="#shift-history-card" class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-400/50 hover:bg-amber-500/30 transition">
                                ⚠️ ${thisWeekEarnedShiftsCount} shifts on ${uniqueDaysLoggedThisWeek} date${uniqueDaysLoggedThisWeek === 1 ? '' : 's'} — edit date?
                            </a>
                            ` : ''}
                            ${flex_schedule?.learnedPeakDay ? `
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                🧠 Peak: ${escapeHtml(flex_schedule.learnedPeakDay.charAt(0) + flex_schedule.learnedPeakDay.slice(1).toLowerCase())}s
                            </span>
                            ` : ''}
                        </div>
                        <p class="text-[11px] text-gray-300">${escapeHtml(flex_schedule?.smartAdvice || `Usual off day: ${preferredOffDay === 'DYNAMIC' ? 'Flexible' : preferredOffDay.charAt(0) + preferredOffDay.slice(1).toLowerCase()} (changeable anytime).`)}</p>
                    </div>
                    <form action="/rider/rest-day/toggle" method="POST" class="shrink-0">
                        <input type="hidden" name="date" value="${today}">
                        <button type="submit" class="px-3 py-1.5 rounded-xl text-[11px] font-extrabold transition active:scale-95 shadow-xs ${isRestDayToday ? 'bg-indigo-600 hover:bg-indigo-500 text-white' : 'bg-slate-800 hover:bg-indigo-900/70 text-indigo-300 border border-indigo-700/70'}">
                            ${isRestDayToday ? '🛵 Working Today? Switch to Active' : '🛋️ Take Today as Off Day'}
                        </button>
                    </form>
                </div>

                <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                    <div class="space-y-1">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-xs font-black uppercase tracking-wider text-amber-300">🔥 Weekly Extra Hustle Challenge (Strictly Above Ksh ${strictNetFloor.toLocaleString()} Floor)</span>
                            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black border ${weeklyBadgeTier.badgeClass}">
                                ${weeklyBadgeTier.icon} ${weeklyBadgeTier.label}
                            </span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                👑 Ksh ${strictNetFloor.toLocaleString()}/day Floor Untouched (Ksh ${thisWeekFloorProtectedKes.toLocaleString()} Protected)
                            </span>
                        </div>
                        <p class="text-[11px] text-gray-300">
                            ${isRestDayToday
                              ? `🛋️ <strong>${restDayLabel}:</strong> Resting & recharging today! Your ${workDaysPerWeek}-day weekly target automatically paces across your active working days.`
                              : remainingExtraTargetKes > 0
                                ? `⚡ <strong>Push Harder After Ksh ${strictNetFloor.toLocaleString()}:</strong> Your first Ksh ${strictNetFloor.toLocaleString()}/day is locked for <strong>Pay Yourself First</strong>. To hit your <strong class="text-amber-300">+Ksh ${weeklyExtraTargetKes.toLocaleString()} Weekly Extra Hustle Pool</strong> (${workDaysPerWeek} days × +Ksh ${dailyBonusTargetKes.toLocaleString()}/day), aim for <strong class="text-emerald-400">+Ksh ${dynamicDailyExtraPaceKes.toLocaleString()}/day extra</strong> (Net <strong>Ksh ${(strictNetFloor + dynamicDailyExtraPaceKes).toLocaleString()}/day</strong>) over the remaining <strong>${remainingWorkDaysThisWeek} workday${remainingWorkDaysThisWeek === 1 ? '' : 's'}</strong>!`
                                : `🎉 <strong>Extra Hustle Target Crushed!</strong> Your sacred Ksh ${strictNetFloor.toLocaleString()}/day floor is safe AND you banked <strong class="text-emerald-400">+Ksh ${thisWeekExtraSurplusKes.toLocaleString()}</strong> pure extra cash above your floor this week!`}
                        </p>
                    </div>
                    <div class="text-right shrink-0 bg-slate-900/90 border border-indigo-800/60 px-3.5 py-2 rounded-xl">
                        <span class="text-[10px] text-amber-300 uppercase font-extrabold block">🔥 Extra Cash Above ${strictNetFloor.toLocaleString()}</span>
                        <span class="text-lg font-black text-emerald-400 convertible-amount" data-kes="${thisWeekExtraSurplusKes}">+Ksh ${thisWeekExtraSurplusKes.toLocaleString()}</span>
                        <span class="text-xs text-gray-400"> / +Ksh ${weeklyExtraTargetKes.toLocaleString()} (${weeklyExtraProgressPct}%)</span>
                    </div>
                </div>

                <!-- Progress Bar for Extra Surplus Above Floor -->
                <div class="w-full bg-slate-800 h-2.5 rounded-full overflow-hidden">
                    <div class="bg-gradient-to-r from-indigo-500 via-emerald-400 to-amber-400 h-2.5 rounded-full transition-all" style="width: ${Math.min(100, weeklyExtraProgressPct)}%"></div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-4 gap-2 text-[11px]">
                    <div class="p-2.5 rounded-xl border ${thisWeekExtraSurplusKes >= bronzeExtraTargetKes ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-200' : 'bg-slate-900/70 border-slate-800 text-gray-400'} flex items-center justify-between">
                        <span>🥉 <strong>Bronze (50% Extra)</strong></span>
                        <span class="font-black">+Ksh ${bronzeExtraTargetKes.toLocaleString()} ${thisWeekExtraSurplusKes >= bronzeExtraTargetKes ? '✅' : ''}</span>
                    </div>
                    <div class="p-2.5 rounded-xl border ${thisWeekExtraSurplusKes >= silverExtraTargetKes ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-200' : 'bg-slate-900/70 border-slate-800 text-gray-400'} flex items-center justify-between">
                        <span>🥈 <strong>Pro Hustler (100%)</strong></span>
                        <span class="font-black">+Ksh ${silverExtraTargetKes.toLocaleString()} ${thisWeekExtraSurplusKes >= silverExtraTargetKes ? '✅' : ''}</span>
                    </div>
                    <div class="p-2.5 rounded-xl border ${thisWeekExtraSurplusKes >= beastExtraTargetKes ? 'bg-amber-950/60 border-amber-500/60 text-amber-200' : 'bg-slate-900/70 border-slate-800 text-gray-400'} flex items-center justify-between">
                        <span>👑 <strong>Beast Mode (150%+)</strong></span>
                        <span class="font-black">+Ksh ${beastExtraTargetKes.toLocaleString()}+ ${thisWeekExtraSurplusKes >= beastExtraTargetKes ? '🔥' : ''}</span>
                    </div>
                    <div class="p-2.5 rounded-xl border bg-indigo-950/50 border-indigo-700/50 text-indigo-200 flex items-center justify-between">
                        <span>${bonusMission === 'BIKE_UPGRADE' ? '🛠️ <strong>Spares/Tyre Pot</strong>' : bonusMission === 'GOAL_BOOSTER' ? '🚀 <strong>Goal Booster</strong>' : '🍗 <strong>80/20 Reward</strong>'}</span>
                        <span class="font-black text-emerald-300">
                            ${bonusMission === '80_20_REWARD'
                              ? `📈 ${extraWealthBoosterKes.toLocaleString()} / 🍗 ${extraSundayTreatKes.toLocaleString()}`
                              : `Ksh ${thisWeekExtraSurplusKes.toLocaleString()}`}
                        </span>
                    </div>
                </div>
            </div>
        </div>

        <!-- 🧠 Road Intelligence: Best Hours/Days, Fuel Drift Alert & Weekly Hustle Scorecard -->
        <div id="rider-road-intelligence-card" class="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <!-- Panel A: Best Hours & Best Days Heatmap -->
            <div class="bg-gradient-to-br from-slate-900 via-indigo-950/80 to-slate-900 border border-indigo-700/50 rounded-3xl p-4 sm:p-5 text-white shadow-lg space-y-3">
                <div class="flex items-center justify-between gap-2 border-b border-indigo-800/50 pb-2.5">
                    <div class="flex items-center gap-2">
                        <span class="text-xl">⏰</span>
                        <div>
                            <h3 class="text-sm font-black text-white">Best Hours &amp; Best Days</h3>
                            <p class="text-[10px] text-indigo-200/80">Auto-mined from ${bestHoursReport.sampleSize} logged shift${bestHoursReport.sampleSize === 1 ? '' : 's'}</p>
                        </div>
                    </div>
                    ${bestHoursReport.topPlatformByHr ? `
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">
                        📱 ${escapeHtml(bestHoursReport.topPlatformByHr.platform)} Wins
                    </span>` : ''}
                </div>
                <p class="text-xs font-semibold text-indigo-100 leading-snug">${escapeHtml(bestHoursReport.advice)}</p>
                ${bestHoursReport.dayBreakdown.length > 0 ? `
                <div class="grid grid-cols-3 sm:grid-cols-4 gap-1.5 text-[10px]">
                    ${bestHoursReport.dayBreakdown.slice(0, 7).map((d, i) => `
                    <div class="p-2 rounded-xl border ${i === 0 ? 'bg-emerald-950/70 border-emerald-500/60 text-emerald-200' : i === bestHoursReport.dayBreakdown.length - 1 && bestHoursReport.dayBreakdown.length >= 2 ? 'bg-slate-950/80 border-slate-700 text-slate-400' : 'bg-slate-950/60 border-indigo-800/50 text-indigo-100'} text-center">
                        <span class="font-black block uppercase">${escapeHtml(d.shortDay)}</span>
                        <span class="font-bold block">Ksh ${d.avgNetPerHr.toLocaleString()}/hr</span>
                    </div>`).join('')}
                </div>` : ''}
                ${bestHoursReport.bestWindow ? `
                <div class="flex flex-wrap gap-1.5 text-[10px]">
                    <span class="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-200 border border-amber-400/40 font-bold">
                        🔥 Peak: ${escapeHtml(bestHoursReport.bestWindow.window)} (Ksh ${bestHoursReport.bestWindow.avgNetPerHr.toLocaleString()}/hr)
                    </span>
                    ${bestHoursReport.topPlatformByKm ? `
                    <span class="px-2 py-1 rounded-lg bg-cyan-500/15 text-cyan-200 border border-cyan-400/40 font-bold">
                        🛣️ Best/km: ${escapeHtml(bestHoursReport.topPlatformByKm.platform)} (Ksh ${bestHoursReport.topPlatformByKm.avgNetPerKm}/km)
                    </span>` : ''}
                </div>` : ''}
            </div>

            <!-- Panel B: Fuel / Battery Efficiency & Bike Health Drift Alert -->
            <div class="bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 border ${fuelDriftReport.status === 'ALERT' ? 'border-rose-500/80 ring-1 ring-rose-500/30' : fuelDriftReport.status === 'IMPROVED' ? 'border-emerald-500/70' : 'border-cyan-700/50'} rounded-3xl p-4 sm:p-5 text-white shadow-lg space-y-3">
                <div class="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                    <div class="flex items-center gap-2">
                        <span class="text-xl">${activePowerType === 'ELECTRIC' ? '🔋' : '⛽'}</span>
                        <div>
                            <h3 class="text-sm font-black text-white">Efficiency &amp; Bike Health Drift</h3>
                            <p class="text-[10px] text-slate-400">Rolling ${activePowerType === 'ELECTRIC' ? 'EV swap' : 'fuel'} KES/km check</p>
                        </div>
                    </div>
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${fuelDriftReport.status === 'ALERT' ? 'bg-rose-500/20 text-rose-300 border border-rose-400/50 animate-pulse' : fuelDriftReport.status === 'IMPROVED' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/50' : 'bg-slate-800 text-cyan-200 border border-slate-700'}">
                        ${fuelDriftReport.status === 'ALERT' ? `⚠️ +${fuelDriftReport.driftPct}% Drift` : fuelDriftReport.status === 'IMPROVED' ? `🟢 ${fuelDriftReport.driftPct}%` : fuelDriftReport.status === 'STABLE' ? '✅ Stable' : '⏳ Warming Up'}
                    </span>
                </div>
                <p class="text-xs font-extrabold ${fuelDriftReport.status === 'ALERT' ? 'text-rose-300' : fuelDriftReport.status === 'IMPROVED' ? 'text-emerald-300' : 'text-cyan-200'}">${escapeHtml(fuelDriftReport.headline)}</p>
                <p class="text-xs text-slate-300 leading-snug">${escapeHtml(fuelDriftReport.advice)}</p>
                ${fuelDriftReport.recentKesPerKm > 0 ? `
                <div class="grid grid-cols-3 gap-2 text-center text-[10px]">
                    <div class="p-2 rounded-xl bg-slate-950/90 border border-slate-800">
                        <span class="text-slate-400 block">Recent</span>
                        <span class="text-xs font-black text-white">Ksh ${fuelDriftReport.recentKesPerKm.toFixed(2)}/km</span>
                    </div>
                    <div class="p-2 rounded-xl bg-slate-950/90 border border-slate-800">
                        <span class="text-slate-400 block">Baseline</span>
                        <span class="text-xs font-black text-cyan-300">Ksh ${fuelDriftReport.baselineKesPerKm.toFixed(2)}/km</span>
                    </div>
                    <div class="p-2 rounded-xl bg-slate-950/90 border border-slate-800">
                        <span class="text-slate-400 block">Per Ksh 500</span>
                        <span class="text-xs font-black text-emerald-300">~${fuelDriftReport.kmPer500Kes} km</span>
                    </div>
                </div>` : ''}
            </div>

            <!-- Panel C: 1-Tap Weekly Hustle Scorecard (Copy / Privacy-Safe Share) -->
            <div class="bg-gradient-to-br from-slate-900 via-purple-950/75 to-slate-900 border border-purple-600/50 rounded-3xl p-4 sm:p-5 text-white shadow-lg space-y-3">
                <div class="flex items-center justify-between gap-2 border-b border-purple-800/50 pb-2.5">
                    <div class="flex items-center gap-2">
                        <span class="text-xl">🏆</span>
                        <div>
                            <h3 class="text-sm font-black text-white">Weekly Hustle Scorecard</h3>
                            <p class="text-[10px] text-purple-200/80">1-tap WhatsApp/Notes summary</p>
                        </div>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                        <div class="flex items-center bg-slate-950/80 p-0.5 rounded-lg border border-purple-700/50 text-[10px] font-bold">
                            <button type="button" id="scorecard-wk-this" onclick="setScorecardWeek('THIS')" class="px-2 py-0.5 rounded-md transition ${defaultScorecardWeek === 'THIS' ? 'bg-purple-600 text-white' : 'text-purple-300 hover:text-white'}">This Wk</button>
                            <button type="button" id="scorecard-wk-last" onclick="setScorecardWeek('LAST')" class="px-2 py-0.5 rounded-md transition ${defaultScorecardWeek === 'LAST' ? 'bg-purple-600 text-white' : 'text-purple-300 hover:text-white'}">Last Wk</button>
                        </div>
                        <label class="inline-flex items-center gap-1.5 text-[10px] font-bold text-purple-200 cursor-pointer shrink-0">
                            <input type="checkbox" id="scorecard-privacy-toggle" onchange="renderWeeklyScorecardPreview()" class="rounded border-purple-400 bg-slate-900 text-amber-400">
                            <span>🙈 Hide</span>
                        </label>
                    </div>
                </div>
                <pre id="weekly-scorecard-preview" class="p-2.5 rounded-xl bg-slate-950/90 border border-purple-800/60 text-[10px] sm:text-[11px] font-mono text-purple-100 whitespace-pre-wrap leading-relaxed max-h-44 overflow-y-auto">${escapeHtml(weeklyScorecard.fullText)}</pre>
                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="copyWeeklyScorecard()" class="flex-1 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition active:scale-95">
                        📋 Copy Scorecard
                    </button>
                    <button type="button" onclick="shareWeeklyScorecard()" class="px-3 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-black transition active:scale-95">
                        📤 Share
                    </button>
                </div>
                <p id="scorecard-copy-status" class="hidden text-[11px] font-bold text-emerald-300"></p>
            </div>
        </div>

        <!-- 📦 7-POINT SMART HOLDING POT & INTERACTIVE CLOSEOUT ENGINE -->
        ${(() => {
          const hp = smart_holding_pot || {
            config: {
              source_account_id: '',
              parking_strategy: 'ZIIDI_MMF',
              parking_apy_pct: 13.5,
              closeout_day: 'SUNDAY',
              threshold_kes: 5000,
              auto_skim_commission: true,
              auto_skim_service: true,
              service_rate_per_km: 2.5,
              auto_skim_bills: true,
              settled_bucket_keys: [],
            },
            sourceAccountId: null,
            sourceAccountName: 'M-Pesa Wallet',
            walletTotalBalanceKes: 0,
            grossPotTotalKes: batchPotTotalKes,
            settledPotKes: 0,
            ringFencedPotKes: batchPotTotalKes,
            trueFreeSpendableKes: 0,
            isRingFenceBreached: false,
            ringFenceShortfallKes: 0,
            parkingLabel: 'Safaricom Ziidi MMF (Zero-Fee Nightly Parking)',
            parkingApyPct: 13.5,
            dailyParkedInterestNetKes: 2.36,
            weeklyParkedInterestNetKes: 16.55,
            annualParkedInterestNetKes: 862,
            stayParkedInMmfKes: 0,
            withdrawOnCloseoutKes: batchPotTotalKes,
            weeklyKmDriven: 0,
            skimCommissionKes: 0,
            skimServiceReserveKes: 0,
            skimBillsReserveKes: 0,
            totalPrioritySkimsKes: 0,
            cleanProfitForSplitsKes: batchPotTotalKes,
            checklistItems: [],
            pendingItemsCount: 0,
            settledItemsCount: 0,
            isCloseoutDayToday: false,
            isThresholdReached: false,
            shouldPromptCloseout: false,
            triggerHeadline: '📦 Accumulating Weekly Holding Pot',
            triggerReason: 'ACCUMULATING',
            daysQueuedCount: batchPotEntries.length,
            totalShiftsAccumulated: batchPotEntries.length,
          };
          const hpCfg = hp.config || {};
          const checklistItems: any[] = Array.isArray(hp.checklistItems) ? hp.checklistItems : [];

          return `
        <div id="sunday-batch-card" class="bg-gradient-to-br from-slate-900 via-emerald-950/85 to-slate-900 rounded-3xl p-5 sm:p-6 text-white shadow-xl border ${hp.shouldPromptCloseout ? 'border-amber-400/80 ring-2 ring-amber-400/20' : 'border-emerald-700/50'} space-y-4">
            <!-- Header + Trigger Status + Quick Actions -->
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-emerald-800/60 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-xl shadow-xs shrink-0">
                        📦
                    </div>
                    <div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <h2 class="text-base sm:text-lg font-black text-white">Smart Ring-Fenced Holding Pot &amp; Closeout Engine</h2>
                            <span class="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-400/40 font-black px-2.5 py-0.5 rounded-full uppercase tracking-wider">
                                Save ~${transfersAvoidedCount} Transfers / Wk (~Ksh ${estMpesaFeesSavedKes} Saved)
                            </span>
                            <span class="text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-400/40 font-bold px-2 py-0.5 rounded-full">
                                ☁️ Cloud Synced • ${hp.totalShiftsAccumulated} Shift${hp.totalShiftsAccumulated === 1 ? '' : 's'}
                            </span>
                        </div>
                        <p class="text-xs text-emerald-200/90 mt-0.5">
                            Ring-fence daily net splits across multiple shifts, earn zero-fee nightly Ziidi/M-Shwari interest, auto-skim priority obligations first, then tick off each M-Pesa transfer step-by-step!
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="document.getElementById('holding-pot-settings-drawer')?.classList.toggle('hidden')" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-700/50 text-xs font-extrabold rounded-xl transition active:scale-95">
                        ⚙️ Pot Rules &amp; Triggers
                    </button>
                    <form action="/rider/batch-pot/queue" method="POST" class="inline">
                        <input type="hidden" name="date" value="${today}">
                        <input type="hidden" name="net_amount" value="${Math.max(0, lastShiftNet || strictNetFloor)}">
                        <input type="hidden" name="queue_mode" value="ACCUMULATE">
                        <button type="submit" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white text-xs font-extrabold rounded-xl transition shadow-xs flex items-center gap-1.5">
                            <span>➕ Queue +Ksh ${Math.max(0, lastShiftNet || strictNetFloor).toLocaleString()}</span>
                        </button>
                    </form>
                    ${hp.ringFencedPotKes > 0 ? `
                    <form action="/rider/batch-pot/disburse" method="POST" class="inline" onsubmit="return confirm('Settle all ${hp.pendingItemsCount} remaining closeout items (Ksh ${hp.ringFencedPotKes.toLocaleString()}) via clean Internal Transfers from ${escapeHtml(String(hp.sourceAccountName || '').replace(/['\\]/g, ''))} now?');">
                        <input type="hidden" name="source_account_id" value="${escapeHtml(hp.sourceAccountId || '')}">
                        <button type="submit" class="px-3.5 py-1.5 bg-gradient-to-r from-amber-500 to-emerald-500 hover:from-amber-400 hover:to-emerald-400 text-slate-950 text-xs font-black rounded-xl transition shadow-md flex items-center gap-1.5 active:scale-95">
                            <span>🚀 Disburse All Remaining (Ksh ${hp.ringFencedPotKes.toLocaleString()})</span>
                        </button>
                    </form>
                    <form action="/rider/batch-pot/clear" method="POST" class="inline" onsubmit="return confirm('Clear the Weekly Batch Holding Pot across device & cloud?');">
                        <button type="submit" class="px-2.5 py-1.5 bg-slate-800 hover:bg-rose-950 text-gray-300 hover:text-rose-300 border border-slate-700 text-xs font-bold rounded-xl transition">
                            Reset
                        </button>
                    </form>
                    ` : ''}
                </div>
            </div>

            <!-- Flexible Trigger Alert Banner + Semantic Color-Code Key -->
            <div class="p-3 rounded-2xl border ${hp.shouldPromptCloseout ? 'bg-amber-500/20 border-amber-400/70 border-l-4 border-l-amber-400 text-amber-200' : 'bg-slate-950/75 border-slate-800 border-l-4 border-l-cyan-400 text-slate-200'} flex flex-col lg:flex-row justify-between items-start lg:items-center gap-2 text-xs">
                <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-black">${escapeHtml(hp.triggerHeadline)}</span>
                    <span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-slate-900/90 border border-slate-700 text-cyan-300 shrink-0">
                        Trigger: ${escapeHtml(hpCfg.closeout_day || 'SUNDAY')} or Ksh ${Number(hpCfg.threshold_kes || 5000).toLocaleString()}+
                    </span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[10px] font-extrabold">
                    <span class="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-300 border border-sky-500/40">🔵 Total Wallet</span>
                    <span class="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40">🟡 Ring-Fenced / Skims</span>
                    <span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">🟢 Free Cash / Sent</span>
                    <span class="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">🩵 Ziidi MMF Yield</span>
                    <span class="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40">🔴 Debt / Breach</span>
                </div>
            </div>

            <!-- 1. RING-FENCED CASH METER (True Spendable vs. Locked in Holding Pot) & 2. ZERO-FEE INTEREST PARKING HACK -->
            <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div class="p-3.5 rounded-2xl bg-sky-950/35 border border-sky-500/40 border-l-4 border-l-sky-400 space-y-1">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-sky-300">🔵 📱 Total in ${escapeHtml(hp.sourceAccountName)}</span>
                    <p class="text-lg font-black text-white convertible-amount" data-kes="${hp.walletTotalBalanceKes}">Ksh ${Number(hp.walletTotalBalanceKes || 0).toLocaleString()}</p>
                    <p class="text-[10px] text-sky-200/80">Live linked source wallet balance</p>
                </div>

                <div class="p-3.5 rounded-2xl bg-amber-950/40 border border-amber-500/50 border-l-4 border-l-amber-400 space-y-1">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-amber-300">🟡 🔒 Ring-Fenced in Pot (Do Not Touch)</span>
                    <p class="text-lg font-black text-amber-300 convertible-amount" data-kes="${hp.ringFencedPotKes}">Ksh ${Number(hp.ringFencedPotKes || 0).toLocaleString()}</p>
                    <p class="text-[10px] text-amber-200/85">${hp.settledPotKes > 0 ? `Ksh ${hp.settledPotKes.toLocaleString()} already sent` : 'Protected for closeout waterfall'}</p>
                </div>

                <div class="p-3.5 rounded-2xl ${hp.isRingFenceBreached ? 'bg-rose-950/65 border-rose-500/70 border-l-4 border-l-rose-500' : 'bg-emerald-950/50 border-emerald-500/50 border-l-4 border-l-emerald-400'} border space-y-1">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider ${hp.isRingFenceBreached ? 'text-rose-200' : 'text-emerald-300'}">
                        ${hp.isRingFenceBreached ? '🔴 🚨 Ring-Fence Shortfall' : '🟢 True Free Cash to Spend'}
                    </span>
                    <p class="text-lg font-black ${hp.isRingFenceBreached ? 'text-rose-400' : 'text-emerald-400'} convertible-amount" data-kes="${hp.isRingFenceBreached ? hp.ringFenceShortfallKes : hp.trueFreeSpendableKes}">
                        ${hp.isRingFenceBreached ? `-Ksh ${Number(hp.ringFenceShortfallKes).toLocaleString()}` : `Ksh ${Number(hp.trueFreeSpendableKes || 0).toLocaleString()}`}
                    </p>
                    <p class="text-[10px] ${hp.isRingFenceBreached ? 'text-rose-200/90' : 'text-emerald-200/85'}">
                        ${hp.isRingFenceBreached ? 'Wallet dipped below held pot!' : 'Safe to spend without touching pot'}
                    </p>
                </div>

                <div class="p-3.5 rounded-2xl bg-cyan-950/45 border border-cyan-500/50 border-l-4 border-l-cyan-400 space-y-1">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-cyan-300">🩵 🇰🇪 Nightly Parking (${hp.parkingApyPct}% p.a.)</span>
                    <p class="text-lg font-black text-cyan-300">+Ksh ${Number(hp.weeklyParkedInterestNetKes || 0).toFixed(2)}<span class="text-xs font-bold text-cyan-200">/wk</span></p>
                    <p class="text-[10px] text-cyan-200/90">
                        ${hp.stayParkedInMmfKes > 0
                          ? `Keep <strong>Ksh ${hp.stayParkedInMmfKes.toLocaleString()}</strong> in Ziidi • Withdraw only <strong>Ksh ${hp.withdrawOnCloseoutKes.toLocaleString()}</strong>`
                          : `Park nightly in Ziidi/M-Shwari (0 fee) → +Ksh ${Math.round(hp.annualParkedInterestNetKes || 0).toLocaleString()}/yr`}
                    </p>
                </div>
            </div>

            <!-- Collapsible Smart Holding Pot Settings Drawer -->
            <form id="holding-pot-settings-drawer" action="/rider/batch-pot/config" method="POST" class="hidden p-4 rounded-2xl bg-slate-950/95 border border-cyan-700/60 space-y-3 text-xs">
                <div class="flex items-center justify-between border-b border-slate-800 pb-2">
                    <span class="font-black text-cyan-300 uppercase tracking-wider">⚙️ Configure Ring-Fence Wallet, Parking Strategy, Triggers &amp; Priority Skims</span>
                    <button type="button" onclick="document.getElementById('holding-pot-settings-drawer')?.classList.add('hidden')" class="text-gray-400 hover:text-white">✕</button>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                        <label class="block text-[11px] font-bold text-emerald-300 mb-1">1. Source Holding Wallet</label>
                        <select name="source_account_id" class="w-full p-2 bg-slate-900 border border-slate-700 rounded-xl font-bold text-white text-xs">
                            <option value="">Auto-Detect M-Pesa Wallet</option>
                            ${(accounts || []).map((a: any) => `<option value="${escapeHtml(a.id)}" ${String(hp.sourceAccountId) === String(a.id) ? 'selected' : ''}>${escapeHtml(a.name)} (Ksh ${Number(a.balance || 0).toLocaleString()})</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-cyan-300 mb-1">2. Zero-Fee Nightly Parking</label>
                        <select name="parking_strategy" class="w-full p-2 bg-slate-900 border border-slate-700 rounded-xl font-bold text-cyan-300 text-xs">
                            <option value="ZIIDI_MMF" ${hpCfg.parking_strategy === 'ZIIDI_MMF' ? 'selected' : ''}>Safaricom Ziidi MMF (13.5% p.a. • 0 Fee)</option>
                            <option value="MSHWARI" ${hpCfg.parking_strategy === 'MSHWARI' ? 'selected' : ''}>M-Shwari Lock/Save (7.5% p.a. • 0 Fee)</option>
                            <option value="MPESA_WALLET" ${hpCfg.parking_strategy === 'MPESA_WALLET' ? 'selected' : ''}>Normal M-Pesa Wallet (0% p.a.)</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 mb-1">3. Preferred Closeout Day</label>
                        <select name="closeout_day" class="w-full p-2 bg-slate-900 border border-slate-700 rounded-xl font-bold text-amber-300 text-xs">
                            ${['SUNDAY', 'TUESDAY', 'SATURDAY', 'FRIDAY', 'MONDAY', 'WEDNESDAY', 'THURSDAY'].map(d => `<option value="${d}" ${hpCfg.closeout_day === d ? 'selected' : ''}>${d.charAt(0) + d.slice(1).toLowerCase()}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 mb-1">4. Threshold Trigger (Ksh)</label>
                        <input type="number" step="500" min="500" name="threshold_kes" value="${hpCfg.threshold_kes || 5000}" class="w-full p-2 bg-slate-900 border border-slate-700 rounded-xl font-black text-amber-300 text-xs">
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800/80 items-center">
                    <label class="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" name="auto_skim_commission" value="1" ${hpCfg.auto_skim_commission !== false ? 'checked' : ''} class="rounded text-emerald-500">
                        <span class="text-[11px] font-bold text-gray-200">Step 1: Skim Uber/Bolt Debt</span>
                    </label>
                    <label class="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" name="auto_skim_service" value="1" ${hpCfg.auto_skim_service !== false ? 'checked' : ''} class="rounded text-emerald-500">
                        <span class="text-[11px] font-bold text-gray-200">Step 2: Skim Service/Tyre Wear</span>
                    </label>
                    <div class="flex items-center gap-1.5">
                        <span class="text-[11px] text-gray-400">Wear Rate (Ksh/km):</span>
                        <input type="number" step="0.5" min="0" name="service_rate_per_km" value="${hpCfg.service_rate_per_km ?? 2.5}" class="w-20 p-1.5 bg-slate-900 border border-slate-700 rounded-lg font-bold text-white text-xs">
                    </div>
                    <label class="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" name="auto_skim_bills" value="1" ${hpCfg.auto_skim_bills !== false ? 'checked' : ''} class="rounded text-emerald-500">
                        <span class="text-[11px] font-bold text-gray-200">Step 3: Skim 7-Day Bills</span>
                    </label>
                </div>
                <div class="flex justify-end">
                    <button type="submit" class="px-4 py-1.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black rounded-xl text-xs transition active:scale-95">
                        💾 Save Holding Pot Rules
                    </button>
                </div>
            </form>

            <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <!-- Left 5 Cols: Daily Multi-Shift Accumulation Log -->
                <div class="lg:col-span-5 bg-slate-950/80 border border-emerald-900/60 rounded-2xl p-4 space-y-2.5 flex flex-col justify-between">
                    <div class="space-y-2.5">
                        <div class="flex items-center justify-between text-xs border-b border-slate-800 pb-2">
                            <span class="font-extrabold text-emerald-300 uppercase tracking-wider">🗓️ Queued Days (${batchPotEntries.length} day${batchPotEntries.length === 1 ? '' : 's'} • ${hp.totalShiftsAccumulated} shift${hp.totalShiftsAccumulated === 1 ? '' : 's'})</span>
                            <span class="font-black text-white">Gross Pot: <strong class="text-emerald-400">Ksh ${Number(hp.grossPotTotalKes || 0).toLocaleString()}</strong></span>
                        </div>

                        ${batchPotEntries.length > 0 ? `
                        <div class="space-y-2 max-h-64 overflow-y-auto pr-1">
                            ${batchPotEntries.map((e: any) => `
                            <div class="p-2.5 bg-slate-900/90 border border-slate-800 rounded-xl flex flex-col gap-1 text-xs">
                                <div class="flex items-center justify-between">
                                    <div class="flex items-center gap-1.5 flex-wrap">
                                        <span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-black text-[10px]">${e.day_label || 'Shift'}</span>
                                        <span class="font-bold text-gray-200">${e.date}</span>
                                        ${Number(e.shifts_count || 1) > 1 ? `<span class="px-1.5 py-0.5 rounded bg-indigo-500/25 text-indigo-300 font-bold text-[10px]">+${e.shifts_count} shifts summed</span>` : ''}
                                        ${Number(e.km_driven || 0) > 0 ? `<span class="text-[10px] text-slate-400">• ${e.km_driven} km</span>` : ''}
                                    </div>
                                    <span class="font-black text-emerald-400">Ksh ${Number(e.net_amount || 0).toLocaleString()}</span>
                                </div>
                            </div>
                            `).join('')}
                        </div>
                        ` : `
                        <div class="p-4 text-center text-xs text-gray-400 bg-slate-900/50 rounded-xl border border-dashed border-slate-800">
                            No shifts queued in this week's holding pot yet. Check <strong>"📦 Queue to Batch Pot"</strong> when logging shifts below (multiple stints on the same day auto-sum!) or tap <strong>"➕ Queue"</strong> above.
                        </div>
                        `}
                    </div>

                    <!-- Priority Auto-Skim Summary Box -->
                    <div class="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1 text-[11px]">
                        <div class="flex justify-between text-slate-300">
                            <span>Gross Queued Pot:</span>
                            <strong class="text-white">Ksh ${Number(hp.grossPotTotalKes || 0).toLocaleString()}</strong>
                        </div>
                        <div class="flex justify-between text-amber-300">
                            <span>− Priority Skims (Comm + Service + 7d Bills):</span>
                            <strong>-Ksh ${Number(hp.totalPrioritySkimsKes || 0).toLocaleString()}</strong>
                        </div>
                        <div class="flex justify-between text-emerald-400 font-black pt-1 border-t border-slate-800">
                            <span>= Clean Net Profit for % Splits:</span>
                            <span>Ksh ${Number(hp.cleanProfitForSplitsKes || 0).toLocaleString()}</span>
                        </div>
                    </div>
                </div>

                <!-- Right 7 Cols: Interactive Step-by-Step M-Pesa Closeout Checklist -->
                <div class="lg:col-span-7 bg-slate-950/80 border border-amber-700/50 rounded-2xl p-4 space-y-3 flex flex-col justify-between">
                    <div class="space-y-2.5">
                        <div class="flex items-center justify-between text-xs border-b border-slate-800 pb-2">
                            <span class="font-extrabold text-amber-300 uppercase tracking-wider">✅ Interactive M-Pesa Closeout Checklist (Step-by-Step)</span>
                            <span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold">
                                ${hp.settledItemsCount}/${checklistItems.length} Sent • ${hp.pendingItemsCount} Pending
                            </span>
                        </div>

                        ${checklistItems.length > 0 ? `
                        <div class="space-y-2 max-h-72 overflow-y-auto pr-1">
                            ${checklistItems.map((item: any) => {
                              const rowColor = item.isSettled
                                ? 'bg-emerald-950/35 border-emerald-600/50 border-l-4 border-l-emerald-400 opacity-85'
                                : item.stepNumber === 1
                                  ? 'bg-rose-950/35 border-rose-500/50 border-l-4 border-l-rose-500'
                                  : item.stepNumber === 2
                                    ? 'bg-amber-950/35 border-amber-500/50 border-l-4 border-l-amber-400'
                                    : item.stepNumber === 3
                                      ? 'bg-indigo-950/40 border-indigo-500/50 border-l-4 border-l-indigo-400'
                                      : item.stayParkedInMmf
                                        ? 'bg-cyan-950/35 border-cyan-500/50 border-l-4 border-l-cyan-400'
                                        : 'bg-emerald-950/25 border-emerald-600/40 border-l-4 border-l-emerald-400';
                              const badgeColor = item.isSettled
                                ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50'
                                : item.stepNumber === 1
                                  ? 'bg-rose-500/25 text-rose-200 border border-rose-400/50'
                                  : item.stepNumber === 2
                                    ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                                    : item.stepNumber === 3
                                      ? 'bg-indigo-500/25 text-indigo-200 border border-indigo-400/50'
                                      : item.stayParkedInMmf
                                        ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50'
                                        : 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50';
                              const amtColor = item.isSettled
                                ? 'text-emerald-300'
                                : item.stepNumber === 1
                                  ? 'text-rose-300'
                                  : item.stepNumber === 2
                                    ? 'text-amber-300'
                                    : item.stepNumber === 3
                                      ? 'text-indigo-300'
                                      : item.stayParkedInMmf
                                        ? 'text-cyan-300'
                                        : 'text-emerald-400';
                              return `
                            <div class="p-3 rounded-xl border ${rowColor} flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
                                <div class="space-y-0.5 pr-2">
                                    <div class="flex items-center gap-1.5 flex-wrap">
                                        <span class="text-[10px] font-black px-2 py-0.5 rounded ${badgeColor}">${escapeHtml(item.stepBadge)}</span>
                                        <span class="font-black text-white ${item.isSettled ? 'line-through text-emerald-300' : ''}">${escapeHtml(item.title)}</span>
                                        ${item.stayParkedInMmf ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/25 text-cyan-200 border border-cyan-400/50 font-bold">🩵 Stay Parked in Ziidi</span>` : ''}
                                    </div>
                                    <p class="text-[11px] text-slate-300">${escapeHtml(item.subtitle)} • Dest: <strong class="text-white">${escapeHtml(item.destinationLabel)}</strong></p>
                                </div>

                                <div class="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                                    <span class="font-black text-sm ${amtColor} mr-1">Ksh ${Number(item.amount || 0).toLocaleString()}</span>
                                    <button type="button" onclick="navigator.clipboard?.writeText('${Math.round(Number(item.amount || 0))}'); this.textContent='Copied!'; var self=this; setTimeout(function(){self.textContent='📋 Copy';}, 1200);" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-[10px] font-bold transition">
                                        📋 Copy
                                    </button>
                                    ${item.isSettled ? `
                                    <span class="px-2.5 py-1 bg-emerald-500/25 text-emerald-200 border border-emerald-400/50 rounded-lg text-[10px] font-black">✓ Sent</span>
                                    ` : `
                                    <form action="/rider/batch-pot/disburse-item" method="POST" class="inline">
                                        <input type="hidden" name="item_key" value="${escapeHtml(item.key)}">
                                        <input type="hidden" name="title" value="${escapeHtml(item.title)}">
                                        <input type="hidden" name="target_type" value="${escapeHtml(item.targetType)}">
                                        <input type="hidden" name="target_id" value="${escapeHtml(item.targetId || '')}">
                                        <input type="hidden" name="source_account_id" value="${escapeHtml(hp.sourceAccountId || '')}">
                                        <input type="hidden" name="amount" value="${Number(item.amount || 0)}">
                                        <input type="hidden" name="stay_parked" value="${item.stayParkedInMmf ? '1' : '0'}">
                                        <input type="hidden" name="total_items" value="${checklistItems.length}">
                                        <button type="submit" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[10px] font-black transition active:scale-95 shadow-2xs">
                                            ✓ Mark Sent
                                        </button>
                                    </form>
                                    `}
                                </div>
                            </div>
                            `;
                            }).join('')}
                        </div>
                        ` : `
                        <div class="space-y-1.5 pt-1 text-xs text-gray-400">
                            <p>Example ${workDaysPerWeek}-Day Priority-First Closeout Waterfall (at Ksh ${strictNetFloor.toLocaleString()}/day):</p>
                            <div class="flex justify-between p-2 rounded-xl bg-slate-900/70 border border-slate-800">
                                <span>Step 1–3: Auto-Skim Uber Debt + Bike Wear + 7d Bills</span>
                                <strong class="text-amber-300">Skimmed First</strong>
                            </div>
                            <div class="flex justify-between p-2 rounded-xl bg-slate-900/70 border border-slate-800">
                                <span>Step 4a: 📈 Ziidi MMF (30% • Stays Parked Earning 13.5%)</span>
                                <strong class="text-emerald-400">Ksh ${Math.round(strictNetFloor * workDaysPerWeek * 0.3).toLocaleString()}</strong>
                            </div>
                            <div class="flex justify-between p-2 rounded-xl bg-slate-900/70 border border-slate-800">
                                <span>Step 4b: 🔒 Lock Savings (30%) &amp; 🎯 Goals/SACCO (20%)</span>
                                <strong class="text-cyan-300">Ksh ${Math.round(strictNetFloor * workDaysPerWeek * 0.5).toLocaleString()}</strong>
                            </div>
                        </div>
                        `}
                    </div>
                    <p class="text-[11px] text-emerald-300/90 pt-2 border-t border-slate-800">
                        💡 <strong>True Internal Transfer Accounting:</strong> Clicking <strong>✓ Mark Sent</strong> deducts from <strong>${escapeHtml(hp.sourceAccountName)}</strong> and credits each bucket with zero double-counting of income!
                    </p>
                </div>
            </div>
        </div>`;
        })()}

        <!-- 🛵 Active Motorbike & Fleet Management Card -->
        <div id="fleet-card" class="bg-white dark:bg-gray-900 rounded-3xl p-6 shadow-sm border border-gray-100 dark:border-gray-800 space-y-4">
            <div class="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 border-b dark:border-gray-800 pb-4">
                <div class="flex items-center space-x-3">
                    <div class="w-12 h-12 rounded-2xl ${active_bike ? (activePowerType === 'ELECTRIC' ? 'bg-gradient-to-tr from-emerald-500 to-teal-600' : 'bg-gradient-to-tr from-amber-500 to-rose-600') : 'bg-slate-700'} flex items-center justify-center text-2xl text-white shadow-md">
                        ${active_bike ? (activePowerType === 'ELECTRIC' ? '⚡' : '🏍️') : '🛵'}
                    </div>
                    <div>
                        <div class="flex items-center space-x-2">
                            <h2 class="text-lg font-black text-gray-900 dark:text-white">${active_bike ? `Active Vehicle: ${escapeHtml(active_bike.plate_number)} (${escapeHtml(active_bike.model_name || 'Fleet Vehicle')})` : 'No Vehicle Registered Yet'}</h2>
                            ${active_bike ? `
                            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${activePowerType === 'ELECTRIC' ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' : (activePowerType === 'HYBRID' ? 'bg-cyan-100 dark:bg-cyan-950 text-cyan-700 dark:text-cyan-300' : (activePowerType === 'DIESEL' ? 'bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300' : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'))}">
                                ${activePowerType === 'ELECTRIC' ? '⚡ Electric EV' : (activePowerType === 'HYBRID' ? '🔋 Hybrid Electric' : (activePowerType === 'DIESEL' ? '🛢️ Diesel Engine (ICE)' : '⛽ Petrol Engine (ICE)'))}
                            </span>` : `
                            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300">
                                Quick Setup
                            </span>`}
                        </div>
                        <p class="text-xs text-gray-500 dark:text-gray-400">${active_bike ? `Strict Net Take-Home Floor: <strong class="convertible-amount text-emerald-600 dark:text-emerald-400 font-bold" data-kes="${active_bike?.daily_target || strictNetFloor}">Ksh ${(Number(active_bike?.daily_target) || strictNetFloor).toLocaleString(undefined, {minimumFractionDigits: 2})}</strong> (Required Gross: Ksh ${requiredGrossBeforeHome.toLocaleString()}) • Managed by ${escapeHtml(active_bike?.owner_name || username)}` : 'Register your car (Uber/Bolt), motorbike or electric EV below to start tracking shifts & finance.'}</p>
                    </div>
                </div>

                <div class="flex items-center gap-2">
                    <button type="button" onclick="document.getElementById('add-bike-form-container').classList.toggle('hidden')" class="px-3.5 py-2 bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-xl text-xs font-bold transition flex items-center gap-1.5 active:scale-95">
                        <span>➕ Register Vehicle (Car / Bike / EV)</span>
                    </button>
                </div>
            </div>

            <!-- Add Vehicle Collapsible Form -->
            <div id="add-bike-form-container" class="${bikes.length === 0 ? '' : 'hidden'} p-4 bg-gray-50 dark:bg-gray-800/60 rounded-2xl border border-gray-200 dark:border-gray-700 space-y-3">
                <h3 class="text-xs font-bold text-gray-800 dark:text-gray-200 uppercase tracking-wider">Register Car (Uber / Bolt / Taxi), Motorbike or Electric EV to Fleet</h3>
                <form action="/bikes/create" method="POST" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">Plate Number</label>
                        <input type="text" name="plate_number" placeholder="e.g. KDA 123B / KMEV 456C" required class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-base sm:text-sm font-bold uppercase">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">Make / Model / Class</label>
                        <input type="text" name="model_name" placeholder="e.g. Toyota Vitz / Demio / Alto / Boxer 150" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-base sm:text-sm font-semibold">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">Power System</label>
                        <select name="power_type" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-base sm:text-sm font-bold text-emerald-600 dark:text-emerald-400">
                            <option value="PETROL">⛽ Petrol (Vitz, Demio, Alto, Boxer, TVS)</option>
                            <option value="HYBRID">🔋 Hybrid (Aqua, Prius, Fielder, Note)</option>
                            <option value="DIESEL">🛢️ Diesel Engine (Probox, Commercial Van)</option>
                            <option value="ELECTRIC">⚡ Electric EV (Nissan Leaf, BYD, Spiro, Roam)</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">Strict Net Target After Expenses (<span class="curr-symbol-label">Ksh</span>)</label>
                        <input type="number" step="any" inputmode="decimal" name="daily_target" value="${strictNetFloor}" placeholder="1000.00" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-base sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 convertible-placeholder">
                    </div>
                    <div class="flex items-end">
                        <button type="submit" class="w-full bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold py-2.5 rounded-xl text-sm transition shadow-xs">
                            Save to Fleet
                        </button>
                    </div>
                </form>
            </div>

            <!-- Fleet Switcher Grid -->
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                ${bikes.length > 0 ? bikes.map((b: any) => `
                <div class="p-3.5 rounded-2xl border ${b.is_active ? 'bg-blue-50/60 dark:bg-blue-950/40 border-blue-300 dark:border-blue-700' : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700'} flex justify-between items-center">
                    <div class="space-y-0.5">
                        <div class="flex items-center space-x-2">
                            <span class="font-black text-sm text-gray-900 dark:text-white font-mono">${escapeHtml(b.plate_number)}</span>
                            <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${b.power_type === 'ELECTRIC' ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' : (b.power_type === 'HYBRID' ? 'bg-cyan-100 dark:bg-cyan-950 text-cyan-700 dark:text-cyan-300' : (b.power_type === 'DIESEL' ? 'bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300' : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'))}">
                                ${b.power_type === 'ELECTRIC' ? '⚡ EV' : (b.power_type === 'HYBRID' ? '🔋 Hybrid' : (b.power_type === 'DIESEL' ? '🛢️ Diesel' : '⛽ Petrol'))}
                            </span>
                        </div>
                        <p class="text-xs text-gray-500 dark:text-gray-400">${escapeHtml(b.model_name || 'Vehicle')} • Target: <strong class="convertible-amount font-bold text-gray-800 dark:text-gray-200" data-kes="${b.daily_target}">Ksh ${(Number(b.daily_target) || 0).toLocaleString(undefined, {minimumFractionDigits: 2})}</strong></p>
                    </div>
                    <div class="flex items-center space-x-1.5">
                        ${b.is_active ? `
                        <span class="px-2.5 py-1 bg-blue-600 text-white font-bold text-xs rounded-xl shadow-2xs">Active</span>
                        ` : `
                        <form action="/bikes/activate/${escapeHtml(b.id)}" method="POST">
                            <button type="submit" class="px-2.5 py-1 bg-white dark:bg-gray-700 hover:bg-gray-100 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 font-bold text-xs rounded-xl transition active:scale-95">
                                Select
                            </button>
                        </form>
                        `}
                        <form action="/bikes/delete/${escapeHtml(b.id)}" method="POST" onsubmit="return confirm('Remove vehicle ${escapeHtml(String(b.plate_number || '').replace(/['\\]/g, ''))} from fleet?');">
                            <button type="submit" title="Remove vehicle" class="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-lg transition active:scale-95">
                                🗑️
                            </button>
                        </form>
                    </div>
                </div>`).join('') : `
                <div class="col-span-full p-4 text-center rounded-2xl bg-gray-50 dark:bg-gray-800/40 border border-dashed border-gray-300 dark:border-gray-700">
                    <p class="text-xs text-gray-500 dark:text-gray-400 font-medium">🚗 No vehicles in your fleet yet. Fill the registration form above to add your first ride-hailing car, motorbike, or electric EV.</p>
                </div>
                `}
            </div>
        </div>

        <!-- ⚡ EV vs. Petrol Cost-Savings & ROI Comparator Banner -->
        <div id="ev-savings-card" class="bg-gradient-to-br from-slate-900 via-teal-950 to-slate-900 p-6 rounded-3xl text-white shadow-lg border border-teal-800/50 space-y-4">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-teal-800/60 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-gradient-to-tr from-cyan-500 to-teal-600 flex items-center justify-center text-xl shadow-md shrink-0">
                        ⚡
                    </div>
                    <div>
                        <h2 class="text-base font-bold text-white flex items-center gap-2">
                            <span>EV vs. Petrol Cost-Savings & ROI Comparator</span>
                            <span class="text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-black px-2 py-0.5 rounded-full uppercase tracking-wider">${ev_roi_stats.savingsPercentage}% Cheaper</span>
                        </h2>
                        <p class="text-xs text-teal-200">Real-time savings comparing actual battery swap / fuel spend against petrol baseline</p>
                    </div>
                </div>
            </div>

            <!-- Savings Metrics Grid -->
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div class="p-3.5 bg-slate-950/80 border border-teal-900/60 rounded-xl">
                    <p class="text-[10px] text-teal-300 uppercase tracking-wider font-semibold">Total Distance</p>
                    <p class="text-xl font-black text-white mt-0.5">${formatNum(ev_roi_stats.totalKm)} <span class="text-xs font-normal text-gray-400">km</span></p>
                    <p class="text-[10px] text-gray-400">EV: ${formatNum(ev_roi_stats.evKm)} km • Petrol: ${formatNum(ev_roi_stats.petrolKm)} km</p>
                </div>

                <div class="p-3.5 bg-slate-950/80 border border-teal-900/60 rounded-xl">
                    <p class="text-[10px] text-teal-300 uppercase tracking-wider font-semibold">Net Shillings Saved</p>
                    <p class="text-xl font-black text-emerald-400 mt-0.5 convertible-amount" data-kes="${ev_roi_stats.netSavingsKes}">${formatKes(ev_roi_stats.netSavingsKes)}</p>
                    <p class="text-[10px] text-emerald-300">vs. pure petrol baseline</p>
                </div>

                <div class="p-3.5 bg-slate-950/80 border border-teal-900/60 rounded-xl">
                    <p class="text-[10px] text-teal-300 uppercase tracking-wider font-semibold">Unit Running Cost</p>
                    <p class="text-xl font-black text-cyan-300 mt-0.5">Ksh ${ev_roi_stats.costPerKmEv.toFixed(2)} <span class="text-xs font-normal text-gray-400">/ km</span></p>
                    <p class="text-[10px] text-gray-400">Petrol avg: Ksh ${ev_roi_stats.costPerKmPetrol.toFixed(2)}/km</p>
                </div>

                <div class="p-3.5 bg-slate-950/80 border border-teal-900/60 rounded-xl">
                    <p class="text-[10px] text-teal-300 uppercase tracking-wider font-semibold">🍃 CO2 Offset</p>
                    <p class="text-xl font-black text-emerald-300 mt-0.5">${formatNum(ev_roi_stats.co2SavedKg)} <span class="text-xs font-normal text-gray-400">kg</span></p>
                    <p class="text-[10px] text-gray-400">Clean energy reduction</p>
                </div>
            </div>
        </div>

        <!-- 📱 Platform Earnings Breakdown & ⛽ Fuel / Swap Station Efficiency Leaderboard -->
        <div id="platform-and-station-intelligence-card" class="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <!-- Left: Platform Yield Leaderboard (Uber vs. Bolt vs. Glovo vs. Faras vs. Yego vs. Direct Cash) -->
            <div class="bg-gradient-to-br from-slate-900 via-indigo-950/70 to-slate-900 rounded-3xl p-6 text-white shadow-lg border border-indigo-800/50 space-y-4">
                <div class="flex items-start justify-between gap-2 border-b border-indigo-800/60 pb-3">
                    <div class="flex items-center space-x-2.5">
                        <div class="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-lg">
                            📱
                        </div>
                        <div>
                            <h2 class="text-base font-black text-white flex items-center gap-2 flex-wrap">
                                <span>Platform Earnings &amp; Yield Breakdown</span>
                                ${topPlatformItem && topPlatformItem.gross > 0 ? `
                                <span class="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 font-extrabold px-2 py-0.5 rounded-full">
                                    🏆 Best Yield: ${topPlatformItem.icon} ${topPlatformItem.label}
                                </span>` : ''}
                            </h2>
                            <p class="text-[11px] text-indigo-200/80">Compare Net KES/hr and KES/km across Uber, Bolt, Glovo Delivery, Faras, Yego &amp; Private Errands</p>
                        </div>
                    </div>
                </div>

                <!-- 🎛️ Category Filter Pills -->
                <div class="flex items-center gap-1.5 p-1 bg-slate-950/90 rounded-xl border border-indigo-900/60 flex-wrap text-xs font-bold">
                    <button type="button" onclick="filterPlatformStats('ALL')" id="plat-btn-ALL" class="plat-filter-btn px-2.5 py-1 rounded-lg bg-indigo-600 text-white shadow-xs transition cursor-pointer text-[10px]">
                        🌐 All Channels (${displayPlatforms.length})
                    </button>
                    <button type="button" onclick="filterPlatformStats('DELIVERY')" id="plat-btn-DELIVERY" class="plat-filter-btn px-2.5 py-1 rounded-lg text-gray-400 hover:text-white transition cursor-pointer text-[10px]">
                        📦 Delivery (Glovo/Uber/Bolt)
                    </button>
                    <button type="button" onclick="filterPlatformStats('CAR')" id="plat-btn-CAR" class="plat-filter-btn px-2.5 py-1 rounded-lg text-gray-400 hover:text-white transition cursor-pointer text-[10px]">
                        🚗 Car Rides (Uber/Bolt/Faras/Yego)
                    </button>
                    <button type="button" onclick="filterPlatformStats('BODA')" id="plat-btn-BODA" class="plat-filter-btn px-2.5 py-1 rounded-lg text-gray-400 hover:text-white transition cursor-pointer text-[10px]">
                        🛵 Boda
                    </button>
                    <button type="button" onclick="filterPlatformStats('OTHER')" id="plat-btn-OTHER" class="plat-filter-btn px-2.5 py-1 rounded-lg text-gray-400 hover:text-white transition cursor-pointer text-[10px]">
                        🤝 Offline / Stage
                    </button>
                </div>

                ${evFleetStats.shifts > 0 ? `
                <!-- ⚡ Electric EV Performance Across Platforms -->
                <div class="p-3 bg-emerald-950/70 border border-emerald-500/50 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
                    <div class="flex items-center gap-2">
                        <span class="text-xl">🔋</span>
                        <div>
                            <span class="font-extrabold text-emerald-200">⚡ Electric EV Shifts (${evFleetStats.shifts} shifts logged)</span>
                            <p class="text-[10px] text-emerald-300/80">Gross ${formatKes(evFleetStats.gross)} • Net ${formatKes(evFleetStats.net)} • Swap Energy Spend: ${formatKes(evFleetStats.cost)}</p>
                        </div>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                        <span class="px-2 py-0.5 rounded-lg bg-emerald-900/80 text-emerald-300 font-extrabold text-[11px] border border-emerald-600/50">
                            ⚡ ${formatKes(evFleetStats.hourlyYield)}/hr
                        </span>
                        <span class="px-2 py-0.5 rounded-lg bg-emerald-900/80 text-cyan-300 font-bold text-[11px] border border-emerald-600/50">
                            ${evFleetStats.cpk > 0 ? `Ksh ${evFleetStats.cpk.toFixed(2)}/km` : 'EV Energy'}
                        </span>
                    </div>
                </div>
                ` : ''}

                <div class="space-y-2.5" id="platform-stats-container">
                    ${displayPlatforms.map((p, idx) => `
                    <div class="platform-stat-row p-3 bg-slate-950/80 border ${idx === 0 && p.gross > 0 ? 'border-emerald-500/50' : 'border-indigo-900/50'} rounded-2xl space-y-1.5 transition" data-category="${p.category}">
                        <div class="flex items-center justify-between text-xs">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-base">${p.icon}</span>
                                <span class="font-extrabold text-white">${p.label}</span>
                                <span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">${p.categoryLabel}</span>
                                ${idx === 0 && p.gross > 0 ? `<span class="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">#1 Yield</span>` : ''}
                            </div>
                            <span class="font-black text-emerald-400 privacy-amount">${formatKes(p.gross)} <span class="text-[10px] text-gray-400 font-semibold">(${p.sharePct}%)</span></span>
                        </div>
                        <div class="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden">
                            <div class="bg-gradient-to-r from-indigo-500 to-emerald-400 h-1.5 rounded-full" style="width: ${Math.max(3, p.sharePct)}%"></div>
                        </div>
                        <div class="flex items-center justify-between text-[10px] text-gray-400 pt-0.5">
                            <span>Net Hourly: <strong class="text-cyan-300">${formatKes(p.netPerHour)}/hr</strong></span>
                            <span>Net / Km: <strong class="text-amber-300">${p.netPerKm > 0 ? `Ksh ${p.netPerKm.toFixed(2)}/km` : '—'}</strong></span>
                            <span>Logged: <strong class="text-gray-300">${p.shifts} shift${p.shifts === 1 ? '' : 's'}</strong></span>
                        </div>
                    </div>
                    `).join('')}
                </div>
            </div>

            <!-- Right: Fuel & EV Swap Station Efficiency Leaderboard -->
            <div class="bg-gradient-to-br from-slate-900 via-emerald-950/50 to-slate-900 rounded-3xl p-6 text-white shadow-lg border border-emerald-800/50 space-y-4">
                <div class="flex items-start justify-between gap-2 border-b border-emerald-800/60 pb-3">
                    <div class="flex items-center space-x-2.5">
                        <div class="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-lg">
                            ⛽
                        </div>
                        <div>
                            <h2 class="text-base font-black text-white flex items-center gap-2 flex-wrap">
                                <span>Fuel &amp; Battery Swap Station Leaderboard</span>
                                ${bestStationItem ? `
                                <span class="text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-400/30 font-extrabold px-2 py-0.5 rounded-full">
                                    ⭐ Best Mileage: ${escapeHtml(bestStationItem.station)}
                                </span>` : ''}
                            </h2>
                            <p class="text-[11px] text-emerald-200/80">Stations ranked by lowest Cost per Km (KES/km) &amp; highest mileage per shilling</p>
                        </div>
                    </div>
                </div>

                <div class="space-y-2.5">
                    ${stationEfficiencyList.length > 0 ? stationEfficiencyList.slice(0, 4).map((st, idx) => `
                    <div class="p-3 bg-slate-950/80 border ${idx === 0 && st.cpk > 0 ? 'border-emerald-500/50' : 'border-emerald-900/40'} rounded-2xl flex flex-col justify-between gap-1.5">
                        <div class="flex items-center justify-between text-xs">
                            <div class="flex items-center gap-2">
                                <span class="text-sm">${st.isEv ? '🔋' : '⛽'}</span>
                                <span class="font-extrabold text-white">${escapeHtml(st.station)}</span>
                                ${idx === 0 && st.cpk > 0 ? `<span class="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Most Economical</span>` : ''}
                            </div>
                            <span class="font-black text-cyan-300">${st.cpk > 0 ? `Ksh ${st.cpk.toFixed(2)} / km` : formatKes(st.totalSpent)}</span>
                        </div>
                        <div class="flex items-center justify-between text-[10px] text-gray-400">
                            <span>Total Spend: <strong class="text-amber-300 privacy-amount">${formatKes(st.totalSpent)}</strong> (${st.visits} refill${st.visits === 1 ? '' : 's'})</span>
                            <span>Distance: <strong class="text-white">${formatNum(st.totalKm)} km</strong></span>
                            <span>Efficiency: <strong class="text-emerald-300">${st.kmPerUnit > 0 ? `${st.kmPerUnit} km/${st.isEv ? 'swap' : 'L'}` : 'Log litres/swaps'}</strong></span>
                        </div>
                    </div>
                    `).join('') : `
                    <div class="p-5 bg-slate-950/60 border border-dashed border-emerald-800/50 rounded-2xl text-center text-xs text-gray-400">
                        Log your fuel station (e.g. Rubis, Shell, TotalEnergies) or EV Swap Hub (Spiro, Roam, ARC) when recording shifts to rank which station gives you the lowest cost per kilometer!
                    </div>
                    `}
                </div>

                ${bestStationItem && bestStationItem.cpk > 0 ? `
                <div class="p-2.5 bg-emerald-950/60 border border-emerald-700/40 rounded-xl text-[11px] text-emerald-200">
                    💡 <strong>Station Verdict:</strong> Refueling/swapping at <strong>${escapeHtml(bestStationItem.station)}</strong> averages <strong class="text-white">Ksh ${bestStationItem.cpk.toFixed(2)}/km</strong> across ${formatNum(bestStationItem.totalKm)} km.
                </div>` : ''}
            </div>
        </div>

        <!-- ⏰ Shift & Time Intelligence KPI Banner -->
        <div id="intelligence-card" class="bg-gradient-to-r from-blue-900 via-indigo-950 to-slate-900 rounded-3xl p-6 text-white shadow-lg border border-blue-800/40 space-y-4">
            <div class="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 border-b border-blue-800/60 pb-3">
                <div>
                    <h2 class="text-xl font-black flex items-center gap-2">
                        <span>⏰ Shift & Time Working Intelligence</span>
                        <span class="text-xs bg-blue-500/30 text-blue-200 border border-blue-400/40 px-2.5 py-0.5 rounded-full font-bold">Weekly & Monthly Analytics</span>
                    </h2>
                    <p class="text-xs text-blue-200 mt-0.5">Analyze which shift hours, days of the week, and peak windows generate your highest hourly rates.</p>
                </div>
                <div class="flex items-center space-x-2">
                    ${lastShift ? `
                    <button type="button" onclick="shareStintWhatsApp('${escapeHtml(String(lastShift.date || '').replace(/['\\]/g, ''))}', '${escapeHtml(String(lastShift.start_time || '11:00').replace(/['\\]/g, ''))}', '${escapeHtml(String(lastShift.end_time || '22:00').replace(/['\\]/g, ''))}', ${Number(lastShift.shift_hours) || 8}, ${Number(lastShift.trips_completed) || 0}, ${Number(lastShift.total_earned) || 0}, ${Number(lastShift.fuel_cost) || 0}, ${Number(lastShift.food_spent) || 0}, ${Number(lastShift.airtime_spent) || 0}, ${Number(lastShift.misc_expenses) || 0}, ${Number(lastShiftNet) || 0}, '${escapeHtml(String(lastShift.power_type || activePowerType).replace(/['\\]/g, ''))}', '${escapeHtml(String(active_bike ? active_bike.plate_number : '').replace(/['\\]/g, ''))}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 border border-emerald-400 rounded-xl text-xs font-bold text-white transition flex items-center space-x-1.5 shadow-sm active:scale-95" title="Share last shift to WhatsApp">
                        <span>📲 Share to WhatsApp</span>
                    </button>
                    ` : ''}
                    <a href="/rider/export/csv" class="px-3 py-1.5 bg-blue-800/70 hover:bg-blue-700 border border-blue-600 rounded-xl text-xs font-bold transition flex items-center space-x-1">
                        <span>📥 Export Shift CSV</span>
                    </a>
                </div>
            </div>

            <!-- KPI Cards Grid -->
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div class="p-4 bg-slate-950/70 border border-blue-900/60 rounded-2xl">
                    <p class="text-[10px] text-blue-300 font-bold uppercase tracking-wider">⚡ Gross Hourly Rate</p>
                    <p class="text-2xl font-black text-emerald-400 mt-1"><span class="convertible-amount" data-kes="${ti.overall_avg_gross_hourly || 0}">Ksh ${(Number(ti.overall_avg_gross_hourly) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span> <span class="text-xs font-normal text-gray-400">/ hr</span></p>
                    <p class="text-[10px] text-gray-400 mt-0.5">Overall gross yield per active hour</p>
                </div>

                <div class="p-4 bg-slate-950/70 border border-blue-900/60 rounded-2xl">
                    <p class="text-[10px] text-blue-300 font-bold uppercase tracking-wider">💵 Net Hourly Take-Home</p>
                    <p class="text-2xl font-black text-cyan-400 mt-1"><span class="convertible-amount" data-kes="${ti.overall_avg_net_hourly || 0}">Ksh ${(Number(ti.overall_avg_net_hourly) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span> <span class="text-xs font-normal text-gray-400">/ hr</span></p>
                    <p class="text-[10px] text-gray-400 mt-0.5">After fuel/swaps, lunch & upkeep</p>
                </div>

                <div class="p-4 bg-slate-950/70 border border-blue-900/60 rounded-2xl">
                    <p class="text-[10px] text-blue-300 font-bold uppercase tracking-wider">🏆 Best Day of Week</p>
                    <p class="text-lg font-black text-amber-300 mt-1 truncate">${ti.best_day || 'Friday'}</p>
                    <p class="text-[10px] text-gray-400 mt-0.5">Highest earning day per shift</p>
                </div>

                <div class="p-4 bg-slate-950/70 border border-blue-900/60 rounded-2xl">
                    <p class="text-[10px] text-blue-300 font-bold uppercase tracking-wider">🔥 Peak Shift Window</p>
                    <p class="text-base font-black text-indigo-300 mt-1 truncate">${ti.best_time_window || 'Midday (11am – 10pm)'}</p>
                    <p class="text-[10px] text-gray-400 mt-0.5">Most profitable working time</p>
                </div>
            </div>

            <!-- Tab Buttons -->
            <div class="flex flex-wrap gap-2 pt-2 border-t border-blue-800/40 text-xs font-bold">
                <button type="button" onclick="showTimeTab('windows', this)" class="time-tab-btn px-3 py-1.5 rounded-xl bg-blue-600 text-white transition shadow-sm">🕒 Peak Windows</button>
                <button type="button" onclick="showTimeTab('days', this)" class="time-tab-btn px-3 py-1.5 rounded-xl bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 transition shadow-sm">📅 Best Days of Week</button>
                <button type="button" onclick="showTimeTab('weekly', this)" class="time-tab-btn px-3 py-1.5 rounded-xl bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 transition shadow-sm">🗓️ Weekly Breakdown</button>
                <button type="button" onclick="showTimeTab('monthly', this)" class="time-tab-btn px-3 py-1.5 rounded-xl bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 transition shadow-sm">📈 Monthly Trends</button>
            </div>

            <!-- Windows Tab Content -->
            <div id="time-tab-windows" class="time-tab-content grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2">
                ${(ti.time_window_analysis || []).map((w: any) => `
                <div class="p-3 bg-slate-950/80 border border-blue-900/50 rounded-2xl space-y-1.5 flex flex-col justify-between">
                    <div>
                        <div class="flex justify-between items-center text-xs">
                            <span class="font-bold text-blue-200">${w.window_label}</span>
                            <span class="text-[10px] px-1.5 py-0.5 bg-blue-900/60 rounded text-blue-300 font-semibold">${w.share_pct}%</span>
                        </div>
                        <p class="text-lg font-black text-emerald-400 mt-1"><span class="convertible-amount" data-kes="${w.gross_hourly || 0}">Ksh ${(Number(w.gross_hourly) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span> <span class="text-xs font-normal text-gray-400">/ hr</span></p>
                    </div>
                    <p class="text-[11px] text-gray-400 pt-1 border-t border-blue-900/40">Net: <strong class="text-cyan-300 convertible-amount" data-kes="${w.net_hourly || 0}">Ksh ${(Number(w.net_hourly) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong>/hr • ${w.shifts_count} sessions</p>
                </div>`).join('')}
            </div>

            <!-- ⚡ Quick Stint & Session Yield Analyzer -->
            <div class="p-4 bg-slate-950/80 border border-blue-800/50 rounded-2xl space-y-3 pt-3">
                <div class="flex justify-between items-center text-xs">
                    <span class="font-bold text-blue-200">⚡ Live Stint Yield Analyzer (e.g. 11am – 2pm vs 2:13pm – 5pm)</span>
                    <span class="text-[10px] text-gray-400">Calculate any session on Uber / Bolt</span>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                    <div>
                        <label class="block text-[10px] text-gray-400 mb-0.5">Start Time</label>
                        <input type="time" id="sim_stint_start" value="11:00" onchange="calcSimStintYield()" class="w-full p-2 bg-slate-900 border border-blue-900 rounded-xl text-xs font-bold text-white">
                    </div>
                    <div>
                        <label class="block text-[10px] text-gray-400 mb-0.5">End Time</label>
                        <input type="time" id="sim_stint_end" value="14:00" onchange="calcSimStintYield()" class="w-full p-2 bg-slate-900 border border-blue-900 rounded-xl text-xs font-bold text-white">
                    </div>
                    <div>
                        <label class="block text-[10px] text-gray-400 mb-0.5">Earned (<span class="curr-symbol-label">Ksh</span>)</label>
                        <input type="number" step="any" id="sim_stint_earned" placeholder="e.g. 600" oninput="calcSimStintYield()" class="w-full p-2 bg-slate-900 border border-blue-900 rounded-xl text-xs font-bold text-emerald-400">
                    </div>
                    <div class="p-2.5 bg-blue-950/60 border border-blue-800/60 rounded-xl text-center">
                        <p class="text-[10px] text-blue-300 uppercase font-semibold">Calculated Yield</p>
                        <p class="text-base font-black text-cyan-300" id="sim_stint_result">Ksh 0.00 / hr (3.0h)</p>
                    </div>
                </div>
            </div>

            <!-- Days Tab Content -->
            <div id="time-tab-days" class="time-tab-content hidden grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
                ${(ti.day_analysis || []).map((d: any) => `
                <div class="p-3.5 bg-slate-950/80 border border-blue-900/50 rounded-2xl space-y-1.5">
                    <div class="flex justify-between items-center text-xs">
                        <span class="font-bold text-blue-200">${d.day_name}</span>
                        ${d.is_best ? `<span class="text-[10px] px-2 py-0.5 bg-amber-500/40 text-amber-200 border border-amber-400/40 rounded-full font-bold">🏆 Top Day</span>` : ''}
                    </div>
                    <p class="text-base font-black text-emerald-400"><span class="convertible-amount" data-kes="${d.avg_earned || 0}">Ksh ${(Number(d.avg_earned) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span> <span class="text-xs font-normal text-gray-400">/ shift</span></p>
                    <p class="text-[11px] text-gray-400">Top Window: <strong class="text-indigo-300">${d.top_window}</strong></p>
                </div>`).join('')}
            </div>

            <!-- Weekly Tab Content -->
            <div id="time-tab-weekly" class="time-tab-content hidden space-y-2 pt-2">
                ${(ti.weekly_breakdown || []).map((wk: any) => `
                <div class="p-3 bg-slate-950/80 border border-blue-900/50 rounded-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
                    <div>
                        <span class="font-bold text-blue-200">${wk.week_label}</span>
                        <span class="text-gray-400 ml-2">(${wk.shifts_count} shifts • ${wk.total_hours} hrs worked)</span>
                    </div>
                    <div class="flex items-center space-x-4">
                        <span>Gross: <strong class="text-emerald-400 convertible-amount" data-kes="${wk.gross || 0}">Ksh ${(Number(wk.gross) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong></span>
                        <span>Net: <strong class="text-cyan-400 convertible-amount" data-kes="${wk.net || 0}">Ksh ${(Number(wk.net) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong></span>
                        <span class="text-amber-300">Top: <strong>${wk.top_day}</strong></span>
                    </div>
                </div>`).join('')}
            </div>

            <!-- Monthly Tab Content -->
            <div id="time-tab-monthly" class="time-tab-content hidden space-y-2 pt-2">
                ${(ti.monthly_breakdown || []).map((m: any) => `
                <div class="p-3 bg-slate-950/80 border border-blue-900/50 rounded-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
                    <div>
                        <span class="font-bold text-blue-200">${m.month_label}</span>
                        <span class="text-gray-400 ml-2">(${m.shifts_count} shifts • ${m.total_hours} hrs)</span>
                    </div>
                    <div class="flex items-center space-x-4">
                        <span>Net Remittance: <strong class="text-emerald-400 convertible-amount" data-kes="${m.net || 0}">Ksh ${(Number(m.net) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong></span>
                        <span>Efficiency: <strong class="text-indigo-300 convertible-amount" data-kes="${m.avg_hourly || 0}">Ksh ${(Number(m.avg_hourly) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong>/hr</span>
                    </div>
                </div>`).join('')}
            </div>
        </div>

        <!-- ⏱️ Log Daily Shift Card (Dynamic EV & ICE Adaptation) -->
        <div id="shift-log-card" class="bg-white dark:bg-gray-900 rounded-3xl p-6 shadow-sm border border-gray-100 dark:border-gray-800 space-y-4">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b dark:border-gray-800 pb-3">
                <div>
                    <h2 class="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                        <span>Log Rider Shift & Exact Working Window</span>
                    </h2>
                    <p class="text-xs text-gray-500 dark:text-gray-400">Fields dynamically adapt whether you ride an Electric EV (battery swap) or Petrol motorbike.</p>
                </div>

                <!-- 1-Tap Power Type Switcher Pills -->
                <div class="flex items-center bg-gray-100 dark:bg-gray-800 p-1 rounded-2xl border border-gray-200 dark:border-gray-700">
                    <button type="button" onclick="setPowerType('PETROL')" id="btn-power-petrol" class="px-3 py-1.5 rounded-xl font-bold text-xs transition active:scale-95 ${activePowerType === 'PETROL' ? 'bg-amber-600 text-white shadow-xs' : 'text-gray-700 dark:text-gray-300'}">
                        ⛽ Petrol Engine
                    </button>
                    <button type="button" onclick="setPowerType('ELECTRIC')" id="btn-power-electric" class="px-3 py-1.5 rounded-xl font-bold text-xs transition active:scale-95 ${activePowerType === 'ELECTRIC' ? 'bg-emerald-600 text-white shadow-xs' : 'text-gray-700 dark:text-gray-300'}">
                        🔋 Electric (EV)
                    </button>
                </div>
            </div>

            <!-- ⚡ 1-TAP SMART SHIFT PRE-FILL & ROADSIDE QUICK-LOG (Put Less In, Let Finatrack Auto-Fill!) -->
            <div class="mb-4 p-3.5 rounded-2xl bg-gradient-to-r from-indigo-50 via-cyan-50/70 to-emerald-50 dark:from-slate-900 dark:via-indigo-950/70 dark:to-slate-900 border border-indigo-200 dark:border-indigo-800/70 space-y-3">
                <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2.5">
                    <div class="text-xs space-y-0.5">
                        <p class="font-black text-indigo-900 dark:text-cyan-300 flex items-center gap-1.5">
                            <span>🧠</span>
                            <span>Smart Shift Auto-Fill ${smart_shift_defaults?.sampleSize ? `(Learned from last ${smart_shift_defaults.sampleSize} shifts)` : '(From Strict Saver Contract)'}</span>
                        </p>
                        <p class="text-[11px] text-gray-600 dark:text-slate-300">
                            Typical: ⛽ <strong>Ksh ${Number(smart_shift_defaults?.fuelCost ?? strictFuelAllowance).toLocaleString()}</strong> • 🍲 <strong>Ksh ${Number(smart_shift_defaults?.foodSpent ?? strictLunchAllowance).toLocaleString()}</strong> • 📱 <strong>Ksh ${Number(smart_shift_defaults?.airtimeSpent ?? strictAirtimeAllowance).toLocaleString()}</strong> • 🛣️ <strong>~${Number(smart_shift_defaults?.avgKm ?? 110)} km</strong> — tap once &amp; just type Gross Earned!
                        </p>
                    </div>
                    <button type="button" onclick="smartAutoFillRiderShift()" class="px-3.5 py-2 bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-black rounded-xl shadow-sm transition active:scale-95 shrink-0 flex items-center gap-1.5">
                        <span>⚡ Auto-Fill Typical Shift</span>
                    </button>
                </div>

                <!-- 1-Line Roadside Quick-Log -->
                <form id="rider-smart-entry-form" action="/smart-entry" method="POST" class="flex flex-col sm:flex-row gap-2 pt-2 border-t border-indigo-200/70 dark:border-indigo-800/50">
                    <input type="hidden" name="redirect_to" value="/rider">
                    <input id="rider-smart-input" type="text" name="smart_input" autocomplete="off" placeholder='⚡ 2-Sec Roadside Log: e.g. "puncture 200", "fuel 500 cash", "private errand 800" or paste M-Pesa SMS...' class="flex-1 px-3 py-2 bg-white dark:bg-slate-950 border border-indigo-200 dark:border-indigo-800 rounded-xl text-xs font-semibold text-gray-900 dark:text-white placeholder-gray-400 outline-none focus:ring-2 focus:ring-cyan-400" required>
                    <button type="button" onclick="startVoiceSmartEntry('rider-smart-input', 'rider-voice-status')" title="Voice-to-Entry Mic" class="px-3 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black rounded-xl shadow-xs transition active:scale-95 shrink-0">
                        🎙️
                    </button>
                    <button type="submit" class="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black rounded-xl shadow-xs transition active:scale-95 shrink-0">
                        ⚡ Quick Log
                    </button>
                </form>
                <div class="flex items-center justify-between gap-2 text-[11px]">
                    <span id="rider-voice-status" class="text-indigo-700 dark:text-indigo-300 font-semibold"></span>
                </div>
                <div id="rider-offline-queue-banner" class="hidden p-2.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 border border-amber-400/60 text-amber-800 dark:text-amber-200 text-xs font-bold"></div>
            </div>
            <script>
            function smartAutoFillRiderShift() {
                var d = {
                    fuel: ${Number(smart_shift_defaults?.fuelCost ?? strictFuelAllowance)},
                    food: ${Number(smart_shift_defaults?.foodSpent ?? strictLunchAllowance)},
                    airtime: ${Number(smart_shift_defaults?.airtimeSpent ?? strictAirtimeAllowance)},
                    km: ${Number(smart_shift_defaults?.avgKm ?? 110)},
                    startTime: '${String(smart_shift_defaults?.startTime || '08:00').replace(/'/g, '')}',
                    endTime: '${String(smart_shift_defaults?.endTime || '19:00').replace(/'/g, '')}'
                };
                var setVal = function(sel, val) { var el = document.querySelector(sel); if (el) el.value = String(val); };
                setVal('#shift_fuel_cost_input', d.fuel);
                setVal('input[name="food_spent"]', d.food);
                setVal('input[name="airtime_spent"]', d.airtime);
                setVal('#shift_km_input', d.km);
                setVal('#input_start_time', d.startTime);
                setVal('#input_end_time', d.endTime);
                if (typeof calcDuration === 'function') calcDuration();
                if (typeof onShiftKmOrFuelInput === 'function') onShiftKmOrFuelInput();
                if (typeof updateStrictSaverAudit === 'function') updateStrictSaverAudit();
                var grossEl = document.querySelector('input[name="total_earned"]');
                if (grossEl) { grossEl.focus(); grossEl.select(); }
            }
            </script>

            <form id="rider-shift-log-form" action="/rider/logs" method="POST" onsubmit="return handleShiftFormSubmit(event)" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div id="live-shift-filled-reminder" class="hidden sm:col-span-2 lg:col-span-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-400/70 text-amber-900 dark:text-amber-200 text-xs font-extrabold">
                    ⚡ Live Shift totals filled below — tap &quot;Save Shift Record &amp; Sync&quot; to post to Finance Hub &amp; your synced account!
                </div>
                <input type="hidden" name="power_type" id="input_power_type" value="${activePowerType}">
                <input type="hidden" name="paystack_reference" id="shift_paystack_ref" value="">

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Assigned Vehicle / Bike / EV</label>
                    <select name="bike_id" onchange="onBikeSelectChanged(this.value)" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-bold">
                        ${bikes.length > 0 ? `<optgroup label="🚘 My Registered Fleet">${bikes.map((b: any) => `<option value="${escapeHtml(b.id)}" ${b.is_active ? 'selected' : ''}>${escapeHtml(b.plate_number)} (${escapeHtml(b.model_name || 'Vehicle')}) - ${b.power_type === 'ELECTRIC' ? '⚡ EV' : '⛽ ICE'}</option>`).join('')}</optgroup>` : ''}
                        <optgroup label="🛵 Motorbikes &amp; Delivery Bikes (Petrol &amp; Electric EV)">
                            <option value="PRESET_MOTO_DELIVERY">🛵 Delivery Motorbike (Uber Eats / Glovo / Bolt Food)</option>
                            <option value="PRESET_MOTO_DELIVERY_EV">🔋 Electric Delivery Bike — EV (Uber / Glovo / Bolt)</option>
                            <option value="PRESET_BODA_PETROL">🛵 Boda Motorbike — Petrol (Uber / Bolt / Faras / Yego)</option>
                            <option value="PRESET_BODA_EV">🔋 Electric Boda — EV (Spiro / Roam / Ampersand / Kiri)</option>
                        </optgroup>
                        <optgroup label="🚗 Ride-Hailing Cars (Petrol/Hybrid &amp; Electric EV)">
                            <option value="PRESET_CAR_PETROL">🚗 Car Ride — Petrol / Hybrid (Uber / Bolt / Faras / Yego)</option>
                            <option value="PRESET_CAR_EV">⚡ Electric Car Ride — EV (Uber / Bolt / Faras / Yego)</option>
                        </optgroup>
                    </select>
                </div>

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Shift Date (EAT)</label>
                    <input type="date" id="shift_date_input" name="date" value="${today}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-semibold" required>
                    <div class="flex flex-wrap gap-1 mt-1.5">
                        <button type="button" onclick="var el=document.getElementById('shift_date_input'); if(el) el.value='${quickTodayInfo.iso}';" class="px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-[10px] font-bold transition">Today (${quickTodayInfo.dayShort})</button>
                        <button type="button" onclick="var el=document.getElementById('shift_date_input'); if(el) el.value='${quickYesterdayInfo.iso}';" class="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/70 hover:bg-amber-100 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[10px] font-bold transition">Yesterday (${quickYesterdayInfo.dayShort})</button>
                        <button type="button" onclick="var el=document.getElementById('shift_date_input'); if(el) el.value='${quick2DaysAgoInfo.iso}';" class="px-2 py-0.5 rounded-md bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 text-[10px] font-bold transition">${quick2DaysAgoInfo.dayShort}</button>
                    </div>
                </div>

                <!-- Shift Start & End Times -->
                <div class="sm:col-span-2 space-y-1.5">
                    <div class="flex justify-between items-center">
                        <label class="block text-xs font-bold text-blue-600 dark:text-blue-400">⏰ Working Shift Hours</label>
                        <span id="shift-duration-badge" class="text-[11px] font-bold px-2 py-0.5 bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 rounded-md">⏱️ 11.0 hrs</span>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <input type="time" name="start_time" id="input_start_time" value="11:00" onchange="calcDuration()" class="p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-bold" required>
                        <input type="time" name="end_time" id="input_end_time" value="22:00" onchange="calcDuration()" class="p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-bold" required>
                    </div>
                    <input type="hidden" name="shift_hours" id="input_shift_hours" value="11.0">
                    <div class="flex flex-wrap gap-1.5 pt-1">
                        <button type="button" onclick="setShiftPreset('11:00', '22:00')" class="text-[10px] bg-gray-100 dark:bg-gray-800 hover:bg-blue-100 active:scale-95 border border-blue-200 dark:border-blue-800 px-2 py-1 rounded-lg font-semibold transition">☀️ 11am – 10pm (11h)</button>
                        <button type="button" onclick="setShiftPreset('06:00', '14:00')" class="text-[10px] bg-gray-100 dark:bg-gray-800 hover:bg-blue-100 active:scale-95 border border-blue-200 dark:border-blue-800 px-2 py-1 rounded-lg font-semibold transition">🌅 6am – 2pm (8h)</button>
                        <button type="button" onclick="setShiftPreset('14:00', '23:00')" class="text-[10px] bg-gray-100 dark:bg-gray-800 hover:bg-blue-100 active:scale-95 border border-blue-200 dark:border-blue-800 px-2 py-1 rounded-lg font-semibold transition">🌆 2pm – 11pm (9h)</button>
                        <button type="button" onclick="setShiftPreset('20:00', '04:00')" class="text-[10px] bg-gray-100 dark:bg-gray-800 hover:bg-blue-100 active:scale-95 border border-blue-200 dark:border-blue-800 px-2 py-1 rounded-lg font-semibold transition">🌙 8pm – 4am (8h)</button>
                    </div>
                </div>

                <!-- ⚡ Optional Online Stints / Multi-Session Splitter (Uber / Bolt) -->
                <details class="sm:col-span-2 lg:col-span-4 bg-gradient-to-r from-blue-50/90 via-indigo-50/70 to-blue-50/90 dark:from-blue-950/50 dark:via-indigo-950/30 dark:to-blue-950/50 p-4 sm:p-5 rounded-2xl border border-blue-300 dark:border-blue-800/80 space-y-3.5 shadow-xs">
                    <summary class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 cursor-pointer list-none select-none">
                        <div class="space-y-1">
                            <div class="flex items-center space-x-2">
                                <span class="px-2 py-0.5 bg-blue-600 text-white text-[10px] font-black rounded-full uppercase tracking-wider shadow-xs">MULTI-SESSION STINTS (OPTIONAL)</span>
                                <h3 class="text-xs sm:text-sm font-extrabold text-gray-900 dark:text-white flex items-center gap-1.5">
                                    <span>⚡ Multi-Session Online Stints (Uber / Bolt / Glovo)</span>
                                </h3>
                            </div>
                            <p class="text-[11px] text-gray-600 dark:text-gray-300">Took a break between sessions? Click "➕ Add Stint" to log each session separately.</p>
                        </div>
                        <div class="flex items-center gap-2">
                            <button type="button" onclick="event.stopPropagation(); this.closest('details').open = true; addStintRow();" class="px-3.5 py-2 bg-blue-600 hover:bg-blue-500 active:scale-95 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 shadow-xs shrink-0 cursor-pointer">
                                <span>➕ Add Stint</span>
                            </button>
                            <button type="button" onclick="event.stopPropagation(); clearAllStints();" class="px-3 py-2 bg-gray-200 dark:bg-gray-800 hover:bg-gray-300 dark:hover:bg-gray-700 active:scale-95 text-gray-700 dark:text-gray-300 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer" title="Clear stints">
                                <span>Reset</span>
                            </button>
                        </div>
                    </summary>

                    <!-- Hidden input to transmit stints JSON -->
                    <input type="hidden" name="stints_json" id="stints_json_input" value="">

                    <!-- Stints Container (Starts empty — no dummy data) -->
                    <div id="stints-builder-container" class="space-y-2.5 pt-3 border-t border-blue-200 dark:border-blue-900/60">
                        <div id="stints-list" class="space-y-2"></div>

                        <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 pt-2 border-t border-blue-200/60 dark:border-gray-800 text-xs">
                            <button type="button" onclick="addStintRow()" class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 active:scale-95 text-white font-bold rounded-xl transition shadow-xs flex items-center gap-1 text-xs cursor-pointer">
                                <span>➕ Add Session</span>
                            </button>
                            <div class="text-xs font-bold text-gray-700 dark:text-gray-300 bg-white/80 dark:bg-gray-900/80 px-3 py-1.5 rounded-xl border border-blue-200 dark:border-blue-900">
                                Total Sessions: <span id="stints-summary-hours" class="text-blue-600 dark:text-blue-400 font-black">0.0 hrs</span> • Gross: <span id="stints-summary-earned" class="text-emerald-600 dark:text-emerald-400 font-extrabold">Ksh 0.00</span>
                            </div>
                        </div>
                    </div>
                </details>

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Total Earned (<span class="curr-symbol-label">Ksh</span>)</label>
                    <input type="number" step="any" inputmode="decimal" name="total_earned" oninput="updateStrictSaverAudit()" placeholder="e.g. ${requiredGrossBeforeHome.toFixed(0)}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-bold text-emerald-600 dark:text-emerald-400" required>
                </div>

                <!-- Dynamic Station Select -->
                <div>
                    <label id="station-field-label" class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">
                        ${activePowerType === 'ELECTRIC' ? '🔋 EV Battery Swap Station' : '⛽ Petrol Station'}
                    </label>
                    <select name="fuel_station" id="fuel_station_select" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-medium">
                        ${activePowerType === 'ELECTRIC' ? `
                        <option value="SPIRO">Spiro Swap Station</option>
                        <option value="ROAM">Roam Hub / Station</option>
                        <option value="AMPERSAND">Ampersand Swap Point</option>
                        <option value="KIRI">Kiri EV Hub</option>
                        <option value="ARC_RIDE">ARC Ride Station</option>
                        <option value="BASIGO">BasiGo Hub</option>
                        <option value="OTHER">Other EV Network</option>
                        ` : `
                        <option value="RUBIS">Rubis Energy</option>
                        <option value="TOTAL">TotalEnergies</option>
                        <option value="SHELL">Shell / Vivo</option>
                        <option value="OLA">Ola Energy</option>
                        <option value="HASS">Hass Petroleum</option>
                        <option value="OTHER">Other Station</option>
                        `}
                    </select>
                </div>

                <!-- Dynamic Cost Label -->
                <div>
                    <div class="flex items-center justify-between mb-1">
                        <label id="energy-cost-label" class="block text-xs font-semibold text-gray-600 dark:text-gray-400">
                            ${activePowerType === 'ELECTRIC' ? '🔋 Battery Swap Cost (<span class="curr-symbol-label">Ksh</span>)' : '⛽ Fuel & Petrol Cost (<span class="curr-symbol-label">Ksh</span>)'}
                        </label>
                        <button type="button" onclick="document.getElementById('shift_fuel_cost_input').value=String(STRICT_FUEL_ALLOWANCE); onShiftKmOrFuelInput();" class="px-2 py-0.5 bg-cyan-50 dark:bg-cyan-950/70 text-cyan-700 dark:text-cyan-300 border border-cyan-300 dark:border-cyan-800 rounded-md text-[10px] font-bold hover:bg-cyan-100 transition">
                            ⛽ Ksh ${strictFuelAllowance}
                        </button>
                    </div>
                    <input type="number" step="any" inputmode="decimal" id="shift_fuel_cost_input" name="fuel_cost" value="${strictFuelAllowance}" oninput="onShiftKmOrFuelInput()" placeholder="${strictFuelAllowance}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-semibold">
                </div>

                <!-- Dynamic Metric (Litres vs Swaps Count) -->
                <div id="metric-field-container">
                    ${activePowerType === 'ELECTRIC' ? `
                    <label class="block text-xs font-semibold text-emerald-600 dark:text-emerald-400 mb-1">🔋 Swaps Count</label>
                    <input type="number" step="1" min="0" inputmode="numeric" name="swaps_count" value="1" placeholder="e.g. 2 swaps" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-bold text-emerald-600 dark:text-emerald-400">
                    ` : `
                    <label class="block text-xs font-semibold text-amber-600 dark:text-amber-400 mb-1">⛽ Fuel Litres (Optional)</label>
                    <input type="number" step="any" inputmode="decimal" name="fuel_litres" placeholder="0.00" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm">
                    `}
                </div>

                <div>
                    <div class="flex items-center justify-between gap-1 mb-1">
                        <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400">🍲 Food / Lunch (<span class="curr-symbol-label">Ksh</span>)</label>
                        <div class="flex items-center gap-1">
                            <button type="button" onclick="setShiftLunchMode(true)" class="px-1.5 py-0.5 bg-emerald-50 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 rounded-md text-[10px] font-extrabold hover:bg-emerald-100 transition" title="Left home around 12 PM already fed — lock Ksh ${strictLunchAllowance} lunch into savings!">
                                🏠 Ate at Home (0 → Save +${strictLunchAllowance})
                            </button>
                            <button type="button" onclick="setShiftLunchMode(false)" class="px-1.5 py-0.5 bg-amber-50 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 border border-amber-300 dark:border-amber-800 rounded-md text-[10px] font-bold hover:bg-amber-100 transition">
                                🍲 ${strictLunchAllowance}
                            </button>
                        </div>
                    </div>
                    <input type="number" step="any" inputmode="decimal" name="food_spent" value="${strictLunchAllowance}" oninput="updateStrictSaverAudit()" placeholder="${strictLunchAllowance}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-semibold">
                    <p id="shift-lunch-bonus-badge" class="mt-1 text-[10px] font-semibold text-gray-500 dark:text-gray-400">
                        🍲 Standard Lunch: Ksh ${strictLunchAllowance} (Click "🏠 Ate at Home" if you left at 12 PM fed to save +Ksh ${strictLunchAllowance}!)
                    </p>
                </div>

                <div>
                    <div class="flex items-center justify-between mb-1">
                        <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400">📱 Airtime &amp; Data (<span class="curr-symbol-label">Ksh</span>)</label>
                        <button type="button" onclick="document.querySelector('input[name=\\'airtime_spent\\']').value=String(STRICT_AIRTIME_ALLOWANCE); updateStrictSaverAudit();" class="px-2 py-0.5 bg-rose-50 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 rounded-md text-[10px] font-bold hover:bg-rose-100 transition">
                            📱 Ksh ${strictAirtimeAllowance}
                        </button>
                    </div>
                    <input type="number" step="any" inputmode="decimal" name="airtime_spent" value="${strictAirtimeAllowance}" oninput="updateStrictSaverAudit()" placeholder="${strictAirtimeAllowance}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-semibold">
                </div>

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">🛠️ Daily Upkeep / Parking / Misc (<span class="curr-symbol-label">Ksh</span>)</label>
                    <input type="number" step="any" inputmode="decimal" name="misc_expenses" oninput="updateStrictSaverAudit()" placeholder="0.00" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm">
                </div>

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">📦 Trips Completed</label>
                    <input type="number" step="1" min="0" inputmode="numeric" name="trips_completed" placeholder="e.g. 15 trips" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm">
                </div>

                <div class="sm:col-span-2 p-3 rounded-2xl bg-indigo-50/60 dark:bg-slate-900/90 border border-indigo-200 dark:border-indigo-800/70 space-y-2">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                        <span class="text-xs font-extrabold text-indigo-900 dark:text-indigo-300 flex items-center gap-1.5">
                            <span>📟</span>
                            <span>Flexible Odometer &amp; Auto-KM Calculator</span>
                        </span>
                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-cyan-300 border border-indigo-400/30">
                            Enter End-of-Shift Odo OR KM Covered — Auto-Calculates Both!
                        </span>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                            <label class="block text-[11px] font-bold text-gray-600 dark:text-gray-400 mb-1">1. Start Odo (Auto)</label>
                            <input type="number" step="any" inputmode="decimal" id="shift_start_odo_input" name="start_odometer" value="${currentOdometer}" oninput="onShiftStartOdoInput()" placeholder="Start Odo" class="w-full p-2 border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 rounded-xl text-xs font-bold text-gray-700 dark:text-gray-300">
                        </div>
                        <div>
                            <label class="block text-[11px] font-extrabold text-cyan-700 dark:text-cyan-300 mb-1">2. End-of-Shift Odo Reading</label>
                            <input type="number" step="any" inputmode="decimal" id="shift_closing_odo_input" name="closing_odometer" oninput="onShiftClosingOdoInput()" placeholder="e.g. ${Math.round(currentOdometer + 95)}" class="w-full p-2 border-2 border-cyan-400 dark:border-cyan-600 bg-white dark:bg-gray-950 rounded-xl text-xs font-black text-cyan-700 dark:text-cyan-300 focus:ring-2 focus:ring-cyan-400">
                        </div>
                        <div>
                            <label class="block text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300 mb-1">3. KM Covered (Auto-Calc)</label>
                            <input type="number" step="any" inputmode="decimal" id="shift_km_input" name="kilometers" oninput="onShiftKmOrFuelInput('KM')" placeholder="Auto or type km" class="w-full p-2 border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-gray-800 rounded-xl text-xs font-black text-emerald-700 dark:text-emerald-300">
                        </div>
                    </div>
                    <p id="shift-live-cpk-odo-preview" class="hidden text-[11px] font-extrabold text-emerald-700 dark:text-emerald-400"></p>
                </div>

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">🚖 Main Platform / Channel</label>
                    <select name="channel" onchange="onShiftChannelChange(this.value)" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-medium">
                        <option value="ALL">🌐 All Platforms (Blended Multi-App)</option>
                        <optgroup label="📦 Delivery Platforms (Motorbike &amp; Electric EV)">
                            <option value="UBER_DELIVERY">🛵 Uber Delivery / Uber Eats (Motorbike)</option>
                            <option value="UBER_DELIVERY_EV">🔋 Uber Delivery / Uber Eats (Electric Bike / EV)</option>
                            <option value="GLOVO_DELIVERY">🛵 Glovo Delivery (Motorbike)</option>
                            <option value="GLOVO_DELIVERY_EV">🔋 Glovo Delivery (Electric Bike / EV)</option>
                            <option value="BOLT_DELIVERY">🛵 Bolt Delivery / Bolt Food (Motorbike)</option>
                            <option value="BOLT_DELIVERY_EV">🔋 Bolt Delivery / Bolt Food (Electric Bike / EV)</option>
                        </optgroup>
                        <optgroup label="🚗 Car Rides (Uber, Bolt, Faras, Yego — Petrol &amp; Electric EV)">
                            <option value="UBER_CAR">🚗 Uber Car Ride (UberX / ChapChap / Comfort)</option>
                            <option value="UBER_CAR_EV">⚡ Uber Electric Car Ride (Green / EV)</option>
                            <option value="BOLT_CAR">🚗 Bolt Car Ride (Bolt / Base / Lite)</option>
                            <option value="BOLT_CAR_EV">⚡ Bolt Electric Car Ride (EV)</option>
                            <option value="FARAS_CAR">🚗 Faras Car Ride</option>
                            <option value="FARAS_CAR_EV">⚡ Faras Electric Car Ride (EV)</option>
                            <option value="YEGO_CAR">🚗 Yego Car Ride</option>
                            <option value="YEGO_CAR_EV">⚡ Yego Electric Car Ride (EV)</option>
                            <option value="LITTLE">🚗 Little Cab Car Ride</option>
                            <option value="INDRIVE">🚗 inDrive Car Ride</option>
                        </optgroup>
                        <optgroup label="🛵 Motorbike / Boda Rides (Uber, Bolt, Faras, Yego — Petrol &amp; EV)">
                            <option value="UBER_BODA">🛵 Uber Boda (Motorbike)</option>
                            <option value="UBER_BODA_EV">🔋 Uber Electric Boda (EV)</option>
                            <option value="BOLT_BODA">🛵 Bolt Boda (Motorbike)</option>
                            <option value="BOLT_BODA_EV">🔋 Bolt Electric Boda (EV)</option>
                            <option value="FARAS_BODA">🛵 Faras Boda (Motorbike)</option>
                            <option value="FARAS_BODA_EV">🔋 Faras Electric Boda (EV)</option>
                            <option value="YEGO_BODA">🛵 Yego Boda (Motorbike)</option>
                            <option value="YEGO_BODA_EV">🔋 Yego Electric Boda (EV)</option>
                            <option value="BODA">🛵 Stage / Private Boda (Motorbike / EV)</option>
                        </optgroup>
                        <optgroup label="💼 Offline &amp; Direct Clients">
                            <option value="PRIVATE">💼 Private Clients / Offline Fares</option>
                        </optgroup>
                    </select>
                </div>

                <div>
                    <label class="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Target Account (Sync Income & Expenses with Finance Hub)</label>
                    <select name="earnings_account_id" id="shift_earnings_account_select" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-base sm:text-sm font-medium text-emerald-600">
                        ${accounts.length > 0 ? accounts.map((a: any) => `<option value="${escapeHtml(a.id)}" ${String(savingsAccountId) === String(a.id) ? 'selected' : ''}>${escapeHtml(a.name)} (Bal: Ksh ${Number(a.balance || 0).toLocaleString()} • #${escapeHtml(a.account_number || a.account_type)})</option>`).join('') : '<option value="">-- No Accounts in Finance Hub --</option>'}
                        <option value="NONE">-- Don't Sync to Any Account --</option>
                    </select>
                </div>

                <!-- 📱 Optional Platform Split & Cash-in-Hand vs. App Wallet Reconciliation -->
                <details class="sm:col-span-2 lg:col-span-4 bg-gradient-to-r from-emerald-50/80 via-teal-50/60 to-indigo-50/80 dark:from-emerald-950/30 dark:via-slate-900 dark:to-indigo-950/30 p-4 rounded-2xl border border-emerald-300 dark:border-emerald-800/70 space-y-3">
                    <summary class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 cursor-pointer list-none select-none">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="px-2 py-0.5 bg-emerald-600 text-white text-[10px] font-black rounded-full uppercase tracking-wider">📱 PLATFORM &amp; WALLET RECONCILIATION</span>
                            <span class="text-xs font-extrabold text-gray-900 dark:text-white">Split Uber vs. Bolt vs. Cash Trips &amp; Track Cash-in-Hand vs. App Wallet Balance</span>
                        </div>
                        <span class="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">Click to Expand ▾</span>
                    </summary>

                    <div class="pt-3 border-t border-emerald-200/70 dark:border-emerald-900/50 space-y-3 text-xs">
                        <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                            <div>
                                <label class="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-0.5">🚗 Uber (Ksh)</label>
                                <input type="number" step="any" min="0" name="uber_earned" id="shift_uber_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-0.5">⚡ Bolt (Ksh)</label>
                                <input type="number" step="any" min="0" name="bolt_earned" id="shift_bolt_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-amber-600 dark:text-amber-400 mb-0.5">🛵 Glovo (Ksh)</label>
                                <input type="number" step="any" min="0" name="glovo_earned" id="shift_glovo_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-amber-300 dark:border-amber-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-cyan-600 dark:text-cyan-400 mb-0.5">🚗 Faras (Ksh)</label>
                                <input type="number" step="any" min="0" name="faras_earned" id="shift_faras_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-cyan-300 dark:border-cyan-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-purple-600 dark:text-purple-400 mb-0.5">🚗 Yego (Ksh)</label>
                                <input type="number" step="any" min="0" name="yego_earned" id="shift_yego_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-purple-300 dark:border-purple-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-0.5">🚕 Little / inDrive (Ksh)</label>
                                <input type="number" step="any" min="0" name="little_earned" id="shift_little_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-0.5">🤝 Direct Cash / Stage (Ksh)</label>
                                <input type="number" step="any" min="0" name="direct_cash_earned" id="shift_direct_cash_earned" oninput="syncPlatformSplitToGross()" placeholder="0" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-emerald-200/50 dark:border-gray-800">
                            <div>
                                <label class="block text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mb-0.5">💵 Cash &amp; M-Pesa Collected in Hand Today (Ksh)</label>
                                <input type="number" step="any" min="0" name="cash_in_hand" id="shift_cash_in_hand" oninput="syncCashVsWalletSplit('CASH')" placeholder="Liquid cash in pocket / M-Pesa" class="w-full p-2 bg-white dark:bg-gray-900 border border-emerald-300 dark:border-emerald-700 rounded-xl font-black text-emerald-600 dark:text-emerald-400">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-amber-700 dark:text-amber-300 mb-0.5">📱 Stuck in App Wallet / Card Trips Pending Payout (Ksh)</label>
                                <input type="number" step="any" min="0" name="app_wallet_balance" id="shift_app_wallet_balance" oninput="syncCashVsWalletSplit('WALLET')" placeholder="Card / corporate trips in app wallet" class="w-full p-2 bg-white dark:bg-gray-900 border border-amber-300 dark:border-amber-700 rounded-xl font-black text-amber-600 dark:text-amber-400">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-gray-200/50 dark:border-gray-800/80 bg-gray-50/50 dark:bg-slate-900/40 p-2.5 rounded-xl border">
                            <div>
                                <label class="block text-[10px] font-bold text-gray-700 dark:text-gray-300 mb-0.5">
                                    🚗 Unremitted Uber Cash Commission (Ksh)
                                    <span class="text-[9px] font-normal text-gray-500 block">Commission on cash trips held in hand (Ksh 6,000 lockout ceiling)</span>
                                </label>
                                <input type="number" step="any" min="0" name="unremitted_uber_commission" id="shift_unremitted_uber" oninput="syncCashVsWalletSplit(false); updateStrictSaverAudit()" placeholder="e.g. 400" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-gray-700 dark:text-gray-300 mb-0.5">
                                    ⚡ Unremitted Bolt Cash Commission (Ksh)
                                    <span class="text-[9px] font-normal text-gray-500 block">Bolt commission on cash trips held in pocket</span>
                                </label>
                                <input type="number" step="any" min="0" name="unremitted_bolt_commission" id="shift_unremitted_bolt" oninput="syncCashVsWalletSplit(false); updateStrictSaverAudit()" placeholder="e.g. 0" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            </div>
                        </div>

                        <div id="shift_wallet_reconcile_summary" class="p-2.5 rounded-xl bg-white/90 dark:bg-gray-900/90 border border-emerald-200 dark:border-gray-800 text-[11px] font-semibold text-gray-700 dark:text-gray-300">
                            💵 Liquid Cash in Pocket (After Expenses): <strong class="text-emerald-600 dark:text-emerald-400">Ksh 0</strong> • 📱 Stuck in App Wallet: <strong class="text-amber-600 dark:text-amber-400">Ksh 0</strong>
                        </div>
                    </div>
                </details>

                <!-- 🛡️ Live Post-Shift Strict Saver Audit & Expected Account Balance Bar -->
                <div class="sm:col-span-2 lg:col-span-4 p-4 bg-slate-900 dark:bg-slate-950 border-2 border-indigo-600/60 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 shadow-md">
                    <div class="space-y-1">
                        <p id="live-strict-net-verdict" class="text-xs font-extrabold text-indigo-300">
                            🎯 Strict Daily Contract: Ksh ${strictNetFloor.toLocaleString()} Net + Ksh ${strictFuelAllowance.toLocaleString()} Fuel + Ksh ${strictLunchAllowance.toLocaleString()} Lunch + Ksh ${strictAirtimeAllowance.toLocaleString()} Airtime • 🏦 Your ${savingsAccountName} in Finance Hub currently reads: Ksh ${expectedSavingsAccountBalance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                        </p>
                        <p id="live-strict-cap-verdict" class="text-[11px] font-bold text-emerald-300">
                            🟢 Standard Shift Budget: Fuel Ksh ${strictFuelAllowance} • Lunch Ksh ${strictLunchAllowance} (or click "🏠 Ate at Home" to save +Ksh ${strictLunchAllowance}) • Airtime Ksh ${strictAirtimeAllowance}
                        </p>
                    </div>
                    <a id="live-strict-split-link" href="/?pay_yourself_amount=${closeoutSplitAmount.toFixed(2)}#waterfall-card" class="px-3.5 py-2 bg-gradient-to-r from-amber-500 to-emerald-500 hover:from-amber-400 hover:to-emerald-400 text-slate-950 font-black rounded-xl text-[11px] shrink-0 transition active:scale-95">
                        👑 23:50 Split Ksh ${closeoutSplitAmount.toLocaleString()} →
                    </a>
                </div>

                <div class="sm:col-span-2 lg:col-span-4 space-y-3">
                    <label class="flex items-center gap-2.5 p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800/70 cursor-pointer select-none text-xs">
                        <input type="checkbox" name="queue_to_sunday_batch" value="1" checked class="w-4 h-4 rounded border-emerald-500 text-emerald-600 focus:ring-emerald-500">
                        <span class="font-bold text-gray-800 dark:text-emerald-200">
                            📦 Queue today's 23:50 net split to <strong>Sunday Batch Holding Pot</strong> <span class="text-gray-500 dark:text-gray-400 font-normal">(Avoid daily M-Pesa transfer fees — make 1 consolidated Sunday night disbursement)</span>
                        </span>
                    </label>

                    ${is_paystack_paywalled ? `
                    <div id="paystack-shift-gate" class="p-3.5 rounded-2xl ${paystack_server_configured ? 'bg-indigo-950/60 border-indigo-500/50' : 'bg-rose-950/70 border-rose-500/70'} border-2 space-y-3 text-xs shadow-md">
                        <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div class="flex items-center gap-2.5">
                                <span class="text-2xl p-2 ${paystack_server_configured ? 'bg-indigo-900/80 border-indigo-400/40' : 'bg-rose-900/80 border-rose-400/50'} rounded-xl border shrink-0">${paystack_server_configured ? '🔒' : '🚨'}</span>
                                <div>
                                    <div class="flex items-center gap-2 flex-wrap">
                                        <strong class="text-white text-sm">${paystack_server_configured ? 'Paystack Shift Gate (Live Mode)' : 'Checkout Paused — Server Secret Missing'}</strong>
                                        <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-indigo-500/30 text-indigo-200 border border-indigo-400/40">Strictly for ${escapeHtml(email || 'Verified Rider')}</span>
                                    </div>
                                    <p class="text-[11px] ${paystack_server_configured ? 'text-indigo-300' : 'text-rose-200'} mt-0.5">
                                        ${paystack_server_configured
                                          ? `Ksh ${paystack_shift_fee_kes} payment required before saving shift. Live M-Pesa / Card checkout active. Other users continue free.`
                                          : `Do NOT pay again! Add PAYSTACK_SECRET_KEY in Cloudflare Pages → Settings → Variables and Secrets (Production), then redeem your already-paid reference below.`}
                                    </p>
                                </div>
                            </div>
                            <div class="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                                <span id="paystack-status-pill" class="px-2.5 py-1 rounded-xl text-[11px] font-extrabold ${paystack_server_configured ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-rose-500/25 text-rose-200 border-rose-400/50'} border flex items-center gap-1">
                                    <span>${paystack_server_configured ? '⏳' : '⛔'}</span> ${paystack_server_configured ? 'Payment Required' : 'Checkout Paused (No Charge)'}
                                </span>
                                ${paystack_server_configured ? `
                                <button type="button" onclick="initiateShiftPaystackPayment()" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs shadow-md transition active:scale-95 flex items-center gap-1.5">
                                    <span>💳</span> Pay Ksh ${paystack_shift_fee_kes}
                                </button>` : ''}
                            </div>
                        </div>

                        <div class="pt-2.5 border-t border-white/10 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <input type="text" id="paystack-manual-ref-input" oninput="syncManualPaystackRef(this.value)" placeholder="Already paid? Paste Paystack Reference (no 2nd charge)" class="flex-1 px-3 py-2 rounded-xl bg-slate-950/90 border border-indigo-500/40 text-white text-xs font-mono placeholder-slate-400 focus:ring-2 focus:ring-emerald-400 outline-none">
                            <button type="button" onclick="clearPendingPaystackRef()" class="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-gray-200 font-bold text-xs shrink-0 transition">
                                Clear
                            </button>
                        </div>
                    </div>
                    ` : ''}

                    <button type="submit" id="btn-save-shift" class="w-full ${is_paystack_paywalled ? (paystack_server_configured ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-amber-600 hover:bg-amber-500') : 'bg-blue-600 hover:bg-blue-700'} active:scale-95 text-white font-bold py-3.5 rounded-xl text-sm transition shadow-md flex items-center justify-center gap-2">
                        <span>${is_paystack_paywalled ? (paystack_server_configured ? '🔒 Pay Ksh ' + paystack_shift_fee_kes + ' & Save Shift Record' : '♻️ Redeem Paid Reference & Save Shift (No New Charge)') : '🚀 Save Shift Record & Sync With Finance Ledger'}</span>
                    </button>
                </div>
            </form>
        </div>

        <!-- 🚗 Uber & Bolt Cash Remittance & Lockout Safety Tracker Card -->
        <div id="platform-remittance-card" class="bg-gradient-to-br from-slate-900 via-gray-950 to-slate-900 rounded-3xl p-6 shadow-xl border ${platIsCritical ? 'border-rose-500/80 ring-2 ring-rose-500/30' : platIsCaution ? 'border-amber-500/60' : 'border-emerald-600/40'} space-y-5 text-white">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-gray-800 pb-4">
                <div class="flex items-center space-x-3">
                    <div class="w-11 h-11 rounded-2xl ${platIsCritical ? 'bg-rose-600 animate-pulse' : platIsCaution ? 'bg-amber-600' : 'bg-emerald-600'} flex items-center justify-center text-2xl shadow-lg">
                        🚗
                    </div>
                    <div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <h2 class="text-lg font-black text-white">Uber &amp; Bolt Cash Remittance &amp; Lockout Safety</h2>
                            <span class="text-[10px] ${platStatusClass} font-black px-2.5 py-0.5 rounded-full uppercase tracking-wider border">
                                ${platIsCritical ? '🚨 CRITICAL LOCKOUT ALERT' : platIsCaution ? '⚠️ NEARING 6,000 LIMIT' : '🟢 SAFE BUFFER'}
                            </span>
                        </div>
                        <p class="text-xs text-gray-300 mt-0.5">
                            Uber allows cash trip commission to accrue up to <strong>Ksh ${platLockoutThreshold.toLocaleString()}</strong> before halting cash requests. Remit via M-Pesa Paybill <strong>898998</strong>.
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="document.getElementById('platform-remit-drawer')?.classList.toggle('hidden'); document.getElementById('platform-adjust-drawer')?.classList.add('hidden')" class="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-xs font-black rounded-xl transition shadow-xs flex items-center gap-1.5">
                        <span>💳 Remit via M-Pesa</span>
                    </button>
                    <button type="button" onclick="document.getElementById('platform-adjust-drawer')?.classList.toggle('hidden'); document.getElementById('platform-remit-drawer')?.classList.add('hidden')" class="px-3 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-gray-300 text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1.5 active:scale-95">
                        <span>⚙️ Adjust Balance</span>
                    </button>
                </div>
            </div>

            <!-- Banner Alert if Nearing or at Lockout Threshold -->
            ${platIsCritical ? `
            <div class="p-3.5 bg-rose-950/60 border border-rose-500/50 rounded-2xl flex items-start sm:items-center gap-3">
                <span class="text-2xl shrink-0">🚨</span>
                <div class="text-xs text-rose-200">
                    <strong class="text-white font-black text-sm block">Urgent Action Required: Cash Requests At Risk!</strong>
                    You owe <strong>Ksh ${platTotalOwed.toLocaleString()}</strong>. You only have <strong>Ksh ${platRemainingBuffer.toLocaleString()} buffer</strong> before Uber suspends cash trips. Remit Ksh ${(Math.min(platTotalOwed, 2000)).toLocaleString()} to Ksh ${platTotalOwed.toLocaleString()} to keep receiving cash passengers.
                </div>
            </div>
            ` : platIsCaution ? `
            <div class="p-3 bg-amber-950/50 border border-amber-500/40 rounded-2xl flex items-start sm:items-center gap-3">
                <span class="text-xl shrink-0">⚠️</span>
                <div class="text-xs text-amber-200">
                    <strong class="text-white font-bold block">Commission Balance Growing</strong>
                    You have reached <strong>${platThresholdPct}%</strong> of the Ksh ${platLockoutThreshold.toLocaleString()} cash lockout threshold. Remaining headroom: <strong>Ksh ${platRemainingBuffer.toLocaleString()}</strong>.
                </div>
            </div>
            ` : `
            <div class="p-3 bg-emerald-950/40 border border-emerald-500/30 rounded-2xl flex items-center gap-3">
                <span class="text-lg shrink-0">🛡️</span>
                <div class="text-xs text-emerald-200">
                    <strong class="text-white font-bold">Independent Platform Account:</strong> You have <strong>Ksh ${platRemainingBuffer.toLocaleString()} safe buffer</strong> remaining. This platform commission is kept distinct from your personal loans and won't penalize your Financial Health score.
                </div>
            </div>
            `}

            <!-- Gauges & Metrics Grid -->
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div class="bg-slate-950/70 p-3.5 rounded-2xl border border-gray-800 space-y-1">
                    <span class="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Running Platform Owed</span>
                    <div class="text-xl font-black ${platTotalOwed > 0 ? (platIsCritical ? 'text-rose-400' : 'text-amber-400') : 'text-emerald-400'}">
                        Ksh ${platTotalOwed.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                    </div>
                    <div class="text-[10px] text-gray-400 flex items-center justify-between">
                        <span>Uber: Ksh ${platUberOwed.toLocaleString()}</span>
                        <span>Bolt: Ksh ${platBoltOwed.toLocaleString()}</span>
                    </div>
                </div>

                <div class="bg-slate-950/70 p-3.5 rounded-2xl border border-gray-800 space-y-1">
                    <span class="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Remaining Buffer</span>
                    <div class="text-xl font-black ${platIsCritical ? 'text-rose-400' : 'text-emerald-400'}">
                        Ksh ${platRemainingBuffer.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                    </div>
                    <div class="text-[10px] text-gray-400">
                        Ceiling: Ksh ${platLockoutThreshold.toLocaleString()}
                    </div>
                </div>

                <div class="bg-slate-950/70 p-3.5 rounded-2xl border border-gray-800 space-y-1">
                    <span class="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Lockout Risk Meter</span>
                    <div class="text-xl font-black ${platIsCritical ? 'text-rose-400' : platIsCaution ? 'text-amber-400' : 'text-blue-400'}">
                        ${platThresholdPct}% Used
                    </div>
                    <div class="w-full bg-gray-800 h-2 rounded-full overflow-hidden mt-1">
                        <div class="h-full rounded-full transition-all duration-500 ${platIsCritical ? 'bg-rose-500' : platIsCaution ? 'bg-amber-500' : 'bg-emerald-500'}" style="width: ${platThresholdPct}%"></div>
                    </div>
                </div>

                <div class="bg-slate-950/70 p-3.5 rounded-2xl border border-gray-800 space-y-1">
                    <span class="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Last Remitted</span>
                    <div class="text-sm font-black text-emerald-400 truncate">
                        ${platRemit.last_remitted_amount ? `Ksh ${platRemit.last_remitted_amount.toLocaleString()} (${platRemit.last_remitted_platform || 'Uber'})` : 'No remittance recorded yet'}
                    </div>
                    <div class="text-[10px] text-gray-400">
                        ${platRemit.last_remitted_date ? `Date: ${platRemit.last_remitted_date}` : 'Remit via Paybill 898998'}
                    </div>
                </div>
            </div>

            <!-- Drawer 1: Record Remittance (Collapsible) -->
            <div id="platform-remit-drawer" class="hidden p-5 bg-slate-950 rounded-2xl border border-emerald-600/50 space-y-4">
                <div class="flex items-center justify-between border-b border-gray-800 pb-3">
                    <div class="flex items-center gap-2">
                        <span class="text-lg">💳</span>
                        <h3 class="text-sm font-black text-white">Record Remittance via M-Pesa Paybill</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('platform-remit-drawer')?.classList.add('hidden')" class="text-xs text-gray-400 hover:text-white">✕ Close</button>
                </div>

                <div class="p-3 bg-gray-900 rounded-xl border border-gray-800 text-[11px] text-gray-300 space-y-1">
                    <p class="font-bold text-emerald-400">📱 Kenya Paybill Instructions:</p>
                    <p>• <strong>Uber Paybill</strong>: <code class="bg-black px-1.5 py-0.5 rounded text-white font-mono font-bold">898998</code> | <strong>Account No</strong>: Your Driver Phone No or Partner ID</p>
                    <p>• <strong>Bolt</strong>: Use in-app M-Pesa STK push or Bolt Paybill from your Bolt Driver App</p>
                </div>

                <form action="/rider/platform-remittance/remit" method="POST" class="space-y-4 text-xs">
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Platform</label>
                            <select name="platform" class="w-full p-2.5 bg-slate-900 border border-gray-700 rounded-xl font-bold text-white">
                                <option value="uber" ${platUberOwed >= platBoltOwed ? 'selected' : ''}>🚗 Uber</option>
                                <option value="bolt" ${platBoltOwed > platUberOwed ? 'selected' : ''}>⚡ Bolt</option>
                                <option value="other">🚕 Other Platform</option>
                            </select>
                        </div>

                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Amount Remitted (Ksh)</label>
                            <input type="number" step="any" min="1" name="amount" id="platform_remit_amount_input" value="${platTotalOwed > 0 ? platTotalOwed : 500}" placeholder="Amount paid via M-Pesa" class="w-full p-2.5 bg-slate-900 border border-emerald-500 rounded-xl font-black text-emerald-400 text-sm" required>
                            <div class="flex gap-1.5 mt-1.5">
                                ${platTotalOwed > 0 ? `<button type="button" onclick="document.getElementById('platform_remit_amount_input').value = '${platTotalOwed}'" class="px-2 py-0.5 bg-gray-800 hover:bg-gray-700 text-[10px] font-bold text-emerald-300 rounded-md">Pay Full (Ksh ${platTotalOwed.toLocaleString()})</button>` : ''}
                                <button type="button" onclick="document.getElementById('platform_remit_amount_input').value = '1000'" class="px-2 py-0.5 bg-gray-800 hover:bg-gray-700 text-[10px] font-bold text-gray-300 rounded-md">1,000</button>
                                <button type="button" onclick="document.getElementById('platform_remit_amount_input').value = '2000'" class="px-2 py-0.5 bg-gray-800 hover:bg-gray-700 text-[10px] font-bold text-gray-300 rounded-md">2,000</button>
                            </div>
                        </div>

                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Payment Date</label>
                            <input type="date" name="payment_date" value="${today}" class="w-full p-2.5 bg-slate-900 border border-gray-700 rounded-xl font-bold text-white">
                        </div>
                    </div>

                    <div class="p-3 bg-slate-900/80 rounded-xl border border-gray-800 space-y-2">
                        <label class="block font-bold text-gray-300">
                            Sync with FinanceHub Ledger? (Optional)
                            <span class="block text-[10px] font-normal text-gray-400">If you paid from your M-Pesa account, selecting it will record an expense in your FinanceHub transactions ledger to keep your real bank/M-Pesa balance exact.</span>
                        </label>
                        <select name="account_id" class="w-full p-2.5 bg-slate-950 border border-indigo-700/60 rounded-xl text-white font-bold text-xs">
                            <option value="">📱 Paid via separate pocket cash / Do not touch bank ledger</option>
                            ${accounts.map((a: any) => `
                                <option value="${a.id}">💳 Deduct from ${a.name} (Current Bal: Ksh ${(Number(a.balance) || 0).toLocaleString()})</option>
                            `).join('')}
                        </select>
                    </div>

                    <div class="flex justify-end gap-2 pt-2">
                        <button type="button" onclick="document.getElementById('platform-remit-drawer')?.classList.add('hidden')" class="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-xl font-bold">Cancel</button>
                        <button type="submit" class="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white rounded-xl font-black shadow-md flex items-center gap-1.5">
                            <span>🚀 Confirm Remittance</span>
                        </button>
                    </div>
                </form>
            </div>

            <!-- Drawer 2: Adjust App Balance & Lockout Limit (Collapsible) -->
            <div id="platform-adjust-drawer" class="hidden p-5 bg-slate-950 rounded-2xl border border-slate-700 space-y-4">
                <div class="flex items-center justify-between border-b border-gray-800 pb-3">
                    <div class="flex items-center gap-2">
                        <span class="text-lg">⚙️</span>
                        <h3 class="text-sm font-black text-white">Sync Driver App Balance &amp; Lockout Ceiling</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('platform-adjust-drawer')?.classList.add('hidden')" class="text-xs text-gray-400 hover:text-white">✕ Close</button>
                </div>

                <form action="/rider/platform-remittance/update" method="POST" class="space-y-4 text-xs">
                    <p class="text-[11px] text-gray-300">
                        Check your Uber Driver or Bolt Driver app. Enter the exact figures shown so your buffer calculations match your app at all times.
                    </p>
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">🚗 Uber Balance Owed (Ksh)</label>
                            <input type="number" step="any" min="0" name="uber_owed" value="${platUberOwed}" placeholder="0" class="w-full p-2.5 bg-slate-900 border border-gray-700 rounded-xl font-bold text-white">
                        </div>
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">⚡ Bolt Balance Owed (Ksh)</label>
                            <input type="number" step="any" min="0" name="bolt_owed" value="${platBoltOwed}" placeholder="0" class="w-full p-2.5 bg-slate-900 border border-gray-700 rounded-xl font-bold text-white">
                        </div>
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">🛑 Cash Lockout Threshold (Ksh)</label>
                            <input type="number" step="any" min="500" name="lockout_threshold_kes" value="${platLockoutThreshold}" placeholder="6000" class="w-full p-2.5 bg-slate-900 border border-amber-600 rounded-xl font-black text-amber-400">
                            <span class="text-[9px] text-gray-400 mt-1 block">Default: 6,000 KES (Uber Kenya threshold)</span>
                        </div>
                    </div>

                    <div>
                        <label class="block font-bold text-gray-300 mb-1">Notes</label>
                        <input type="text" name="notes" value="${platRemit.notes || ''}" placeholder="e.g. Checked Uber balance after drop-off" class="w-full p-2 bg-slate-900 border border-gray-700 rounded-xl text-white">
                    </div>

                    <div class="flex justify-end gap-2 pt-2">
                        <button type="button" onclick="document.getElementById('platform-adjust-drawer')?.classList.add('hidden')" class="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-xl font-bold">Cancel</button>
                        <button type="submit" class="px-5 py-2 bg-blue-600 hover:bg-blue-500 active:scale-95 text-white rounded-xl font-bold shadow-md">
                            <span>💾 Save Adjustments</span>
                        </button>
                    </div>
                </form>
            </div>
        </div>

        <!-- 🤝 Owner Remittance & Daily Lease Tracker (Kodi / Hire-Purchase) Card -->
        <div id="remittance-card" class="bg-gradient-to-br from-indigo-950/40 via-slate-900 to-slate-950 rounded-3xl p-6 shadow-sm border border-indigo-800/50 space-y-5 text-white">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-indigo-800/60 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-xl shadow-md">
                        🤝
                    </div>
                    <div>
                        <h2 class="text-lg font-bold flex items-center gap-2">
                            <span>Owner Remittance & Daily Lease Tracker (Kodi)</span>
                            <span class="text-[10px] bg-indigo-500/30 text-indigo-200 border border-indigo-400/40 px-2 py-0.5 rounded-full font-bold">Fleet Partnership</span>
                        </h2>
                        <p class="text-xs text-indigo-200/80">Track daily owner lease targets (Ksh 500/day bike, Ksh 1,500/day car) and hire-purchase progress.</p>
                    </div>
                </div>

                <button type="button" onclick="document.getElementById('new-financing-form-container')?.classList.toggle('hidden')" class="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1.5">
                    <span>➕ Configure Lease / Kodi</span>
                </button>
            </div>

            <!-- Configure Lease Form (Collapsible) -->
            <div id="new-financing-form-container" class="hidden p-4 bg-slate-950/80 rounded-2xl border border-indigo-800/60 space-y-3">
                <form action="/rider/financing/create" method="POST" class="space-y-3 text-xs">
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Owner / Provider Name</label>
                            <input type="text" name="provider_name" placeholder="e.g. Mzee Mwangi (Owner) or Watu Credit" value="Owner Remittance" class="w-full p-2 bg-slate-900 border border-indigo-800 rounded-xl font-bold text-white" required>
                        </div>
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Daily Target / Kodi (<span class="curr-symbol-label">Ksh</span>)</label>
                            <input type="number" step="any" inputmode="decimal" name="daily_amount" placeholder="e.g. 500 (boda) or 1500 (car)" value="500" class="w-full p-2 bg-slate-900 border border-indigo-800 rounded-xl font-black text-emerald-400" required>
                        </div>
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Total Lease / Hire-Purchase (<span class="curr-symbol-label">Ksh</span>)</label>
                            <input type="number" step="any" inputmode="decimal" name="total_cost" placeholder="e.g. 180000" value="180000" class="w-full p-2 bg-slate-900 border border-indigo-800 rounded-xl font-bold text-white">
                        </div>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Vehicle</label>
                            <select name="bike_id" class="w-full p-2 bg-slate-900 border border-indigo-800 rounded-xl font-semibold text-white">
                                ${bikes.map((b: any) => `<option value="${b.id}">${b.plate_number} (${b.model_name || 'Vehicle'})</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="block font-bold text-gray-300 mb-1">Notes / Terms</label>
                            <input type="text" name="notes" placeholder="e.g. Due every night by 23:50 via M-Pesa" value="Daily kodi due by 23:50 to vehicle owner" class="w-full p-2 bg-slate-900 border border-indigo-800 rounded-xl font-medium text-white">
                        </div>
                    </div>
                    <div class="flex justify-end gap-2 pt-1">
                        <button type="button" onclick="document.getElementById('new-financing-form-container')?.classList.add('hidden')" class="px-3 py-1.5 bg-gray-800 text-gray-300 rounded-lg">Cancel</button>
                        <button type="submit" class="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 font-bold rounded-lg text-white">Save Lease Target</button>
                    </div>
                </form>
            </div>

            <!-- Active Lease / Kodi Displays -->
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <!-- Daily Kodi Status Card -->
                <div class="p-4 bg-slate-950/70 border border-indigo-900/60 rounded-2xl space-y-3">
                    <div class="flex justify-between items-center text-xs">
                        <span class="font-bold text-indigo-300">Today's Remittance Status</span>
                        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black ${todayNetEarned >= dailyTarget ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}">
                            ${todayNetEarned >= dailyTarget ? '✅ Target Met' : '⏳ In Progress'}
                        </span>
                    </div>
                    <div class="flex justify-between items-baseline">
                        <div>
                            <p class="text-[10px] text-gray-400 uppercase">Today's Net Take-Home</p>
                            <p class="text-2xl font-black text-cyan-400">Ksh ${todayNetEarned.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
                        </div>
                        <div class="text-right">
                            <p class="text-[10px] text-gray-400 uppercase">Target Kodi</p>
                            <p class="text-sm font-bold text-gray-300">Ksh ${dailyTarget.toLocaleString(undefined, {minimumFractionDigits: 2})}</p>
                        </div>
                    </div>
                    <div class="w-full bg-slate-900 h-2.5 rounded-full overflow-hidden border border-indigo-950">
                        <div class="h-full rounded-full transition-all duration-300 ${todayNetEarned >= dailyTarget ? 'bg-emerald-500' : 'bg-cyan-500'}" style="width: ${dailyTargetMetPct}%"></div>
                    </div>
                    <p class="text-[11px] text-gray-400">
                        ${todayNetEarned >= dailyTarget ? '🎉 You have covered your daily owner lease and generated profit!' : `Ksh ${(Math.max(0, dailyTarget - todayNetEarned)).toLocaleString(undefined, {minimumFractionDigits: 2})} remaining to clear owner remittance.`}
                    </p>
                    <div class="pt-2 border-t border-indigo-900/50 flex flex-wrap items-center justify-between gap-2">
                        <span class="text-[10px] font-bold text-amber-300">👑 23:50 Shift Closeout: Don't sleep with unsplit cash in M-Pesa</span>
                        <a href="/?pay_yourself_amount=${closeoutSplitAmount.toFixed(2)}#waterfall-card" class="px-3 py-1.5 bg-gradient-to-r from-amber-500 to-emerald-600 hover:from-amber-400 hover:to-emerald-500 text-slate-950 font-black rounded-xl text-[11px] transition shadow-sm active:scale-95">
                            🌊 Pay Yourself First (Split Ksh ${closeoutSplitAmount.toLocaleString()}) →
                        </a>
                    </div>
                </div>

                <!-- Hire-Purchase / Financing Cards List -->
                ${bike_financings.length > 0 ? bike_financings.map((f: any) => {
                    const tot = Number(f.total_cost || 1);
                    const pd = Number(f.paid_amount || 0);
                    const pct = Math.min(100, Math.round((pd / tot) * 100));
                    const rem = Math.max(0, tot - pd);
                    return `
                    <div class="p-4 bg-slate-950/70 border border-indigo-900/60 rounded-2xl space-y-3 flex flex-col justify-between">
                        <div class="space-y-2">
                            <div class="flex justify-between items-start">
                                <div>
                                    <h4 class="font-bold text-sm text-white">${escapeHtml(f.provider_name)}</h4>
                                    <span class="text-[10px] text-indigo-300">Target: Ksh ${Number(f.daily_amount || 500).toLocaleString()}/day</span>
                                </div>
                                <span class="text-[10px] font-black px-2 py-0.5 rounded-full ${pct >= 100 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-indigo-500/20 text-indigo-300'}">
                                    ${pct}% Paid
                                </span>
                            </div>
                            <div class="flex justify-between text-xs pt-1">
                                <span class="text-gray-400">Paid: <strong class="text-emerald-400 font-mono">Ksh ${pd.toLocaleString()}</strong></span>
                                <span class="text-gray-400">Rem: <strong class="text-amber-400 font-mono">Ksh ${rem.toLocaleString()}</strong></span>
                            </div>
                            <div class="w-full bg-slate-900 h-2 rounded-full overflow-hidden">
                                <div class="h-full rounded-full bg-gradient-to-r from-teal-500 to-emerald-500" style="width: ${pct}%"></div>
                            </div>
                        </div>

                        <form action="/rider/financing/pay/${escapeHtml(f.id)}" method="POST" class="flex gap-2 pt-2 border-t border-indigo-950">
                            <input type="number" step="any" name="amount" value="${f.daily_amount || 500}" class="w-24 p-1 bg-slate-900 border border-indigo-800 rounded-lg text-xs font-bold text-white text-center">
                            <button type="submit" class="flex-1 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-xs transition active:scale-95 shadow-xs">
                                💳 Log Kodi Remittance
                            </button>
                        </form>
                    </div>`;
                }).join('') : `
                <div class="p-4 bg-slate-950/40 border border-dashed border-indigo-900/60 rounded-2xl flex flex-col items-center justify-center text-center space-y-1">
                    <p class="text-xl">🤝</p>
                    <p class="text-xs font-bold text-indigo-200">No Hire-Purchase / Long-term Lease Configured</p>
                    <p class="text-[11px] text-gray-400">Click "➕ Configure Lease / Kodi" above if you are on a daily lease or hire-purchase agreement.</p>
                </div>`}
            </div>
        </div>

        <!-- 🛠️ Vehicle Maintenance & Service Log System -->
        <div id="maint-card" class="bg-white dark:bg-gray-900 rounded-3xl p-6 shadow-sm border border-gray-100 dark:border-gray-800 space-y-5">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b dark:border-gray-800 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 flex items-center justify-center text-xl shadow-xs">
                        🛠️
                    </div>
                    <div>
                        <h2 class="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                            <span>Vehicle Maintenance & Fleet Health (Car & Boda)</span>
                            <span class="text-[10px] bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-extrabold px-2 py-0.5 rounded-full uppercase tracking-wider">Fleet Health</span>
                        </h2>
                        <p class="text-xs text-gray-500 dark:text-gray-400">Record oil changes, brake pads, spark plugs, mechanic labor, and track cost per kilometer (CPK).</p>
                    </div>
                </div>

                <div class="flex items-center gap-2">
                    <button type="button" onclick="toggleMaintDrawer()" class="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1.5">
                        <span>➕ Log Service / Repair</span>
                    </button>
                </div>
            </div>

            <!-- 🚗 Odometer, CPK & Service Interval Tracker Box (Synced with Daily Shift Logger) -->
            <form id="odometer-card" action="/rider/odometer/update" method="POST" class="p-4 bg-slate-900 text-white rounded-2xl border border-indigo-900/60 space-y-3">
                <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                    <div class="flex items-center space-x-2">
                        <span class="text-xl">🚗</span>
                        <div>
                            <div class="flex flex-wrap items-center gap-2">
                                <h3 class="font-bold text-sm text-indigo-200">Odometer, Service Countdown & Real CPK</h3>
                                <span id="odo_shift_km_total_badge" class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
                                    Driven since service: ${kmSinceLastService.toLocaleString()} km
                                </span>
                            </div>
                            <p class="text-[11px] text-gray-400">Auto-increments from new Daily Shift <strong class="text-indigo-300">Kilometers Covered (KM)</strong> & calculates real fuel + maintenance CPK</p>
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <span id="odo_service_badge" class="px-2.5 py-1 rounded-full text-xs font-black ${remainingServiceKm <= 0 ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-300 animate-pulse' : remainingServiceKm <= 500 ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 border border-amber-300' : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300'}">
                            ${remainingServiceKm <= 0 ? `🚨 Overdue by ${Math.abs(remainingServiceKm).toLocaleString()} km!` : remainingServiceKm <= 500 ? `⚠️ Service Soon (${remainingServiceKm.toLocaleString()} km left)` : `✅ In Good Standing (${remainingServiceKm.toLocaleString()} km left)`}
                        </span>
                    </div>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div class="p-2.5 bg-slate-950/80 rounded-xl border border-indigo-950 space-y-1">
                        <div class="flex items-center justify-between">
                            <label class="block text-[10px] text-gray-400">Current Odometer (km)</label>
                            <span class="text-[9px] text-emerald-400 font-bold">Live Bike Odometer</span>
                        </div>
                        <input type="number" step="any" name="current_odometer" id="current_odometer_input" value="${currentOdometer}" oninput="calcOdometerServiceStatus(true)" class="w-full p-1.5 bg-slate-900 border border-indigo-800 rounded-lg font-black text-emerald-400 text-sm">
                        <p class="text-[9px] text-gray-400">Driven since service: <strong id="km_since_service_display" class="text-emerald-300">${kmSinceLastService.toLocaleString()} km</strong></p>
                    </div>
                    <div class="p-2.5 bg-slate-950/80 rounded-xl border border-indigo-950 space-y-1">
                        <label class="block text-[10px] text-gray-400">Last Service Odometer (km)</label>
                        <input type="number" step="any" name="last_service_odo" id="last_service_odo_input" value="${lastServiceOdo}" oninput="calcOdometerServiceStatus(false)" class="w-full p-1.5 bg-slate-900 border border-indigo-800 rounded-lg font-black text-white text-sm">
                        <button type="button" onclick="syncOdoFromLastService()" class="text-[9px] text-indigo-300 hover:text-indigo-200 underline font-semibold text-left">
                            🔄 Set Current = Last Service Odo
                        </button>
                    </div>
                    <div class="p-2.5 bg-slate-950/80 rounded-xl border border-indigo-950 space-y-1">
                        <label class="block text-[10px] text-gray-400">Service Interval</label>
                        <select name="service_interval_km" id="service_interval_km_select" onchange="calcOdometerServiceStatus(false)" class="w-full p-1.5 bg-slate-900 border border-indigo-800 rounded-lg font-bold text-white text-xs">
                            <option value="2000" ${serviceIntervalKm === 2000 ? 'selected' : ''}>2,000 km (Heavy Boda / Boxer)</option>
                            <option value="2500" ${serviceIntervalKm === 2500 ? 'selected' : ''}>2,500 km (Boda / Heavy Delivery)</option>
                            <option value="3000" ${serviceIntervalKm === 3000 ? 'selected' : ''}>3,000 km (Motorbike Standard)</option>
                            <option value="5000" ${serviceIntervalKm === 5000 ? 'selected' : ''}>5,000 km (Uber / Bolt Petrol Car)</option>
                            <option value="10000" ${serviceIntervalKm === 10000 ? 'selected' : ''}>10,000 km (Synthetic Oil / Major Service)</option>
                        </select>
                        <p class="text-[9px] text-gray-400">Next due at: <strong id="next_service_odo_display" class="text-indigo-200">${nextServiceOdo.toLocaleString()} km</strong></p>
                    </div>
                    <div class="p-2.5 bg-slate-950/80 rounded-xl border border-indigo-950 flex flex-col justify-between">
                        <div>
                            <div class="flex items-center justify-between">
                                <p class="text-[10px] text-indigo-300 font-bold uppercase">⛽ Real CPK</p>
                                <span class="text-[9px] text-cyan-300 font-semibold">${totalKmCovered > 0 ? `${totalKmCovered.toLocaleString()} km shifts` : 'Shift-synced'}</span>
                            </div>
                            <p id="real_cpk_display" class="text-base font-black text-cyan-400 mt-0.5">Ksh ${overallCpk} <span class="text-[10px] text-gray-400 font-normal">/ km</span></p>
                            <p id="real_all_in_cpk_display" class="text-[9px] text-gray-400">All-in (Fuel+Maint): Ksh ${allInCpk}/km</p>
                        </div>
                        <div class="pt-1.5 flex items-center justify-between gap-1.5">
                            <span class="text-[9px] text-gray-400">Fuel: Ksh ${totalFuelExp.toLocaleString()}</span>
                            <button type="submit" class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-bold rounded-lg text-[10px] transition shadow-xs">
                                💾 Save Odometer
                            </button>
                        </div>
                    </div>
                </div>
            </form>

            <!-- ➕ Log Service & Repair Collapsible Form -->
            <div id="maint-log-form-container" class="hidden bg-indigo-50/40 dark:bg-indigo-950/30 p-5 rounded-2xl border border-indigo-200 dark:border-indigo-900 shadow-md space-y-4">
                <div class="flex justify-between items-center border-b border-indigo-100 dark:border-indigo-900/60 pb-2">
                    <h3 class="text-sm font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-2">
                        <span>🔧 Record Bike / Vehicle Service &amp; Repair Details</span>
                    </h3>
                    <button type="button" onclick="toggleMaintDrawer(false)" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-sm">✕</button>
                </div>

                <!-- ⚡ 1-Tap Quick Repair & Service Presets -->
                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 mr-1">⚡ Quick Repair Presets:</span>
                    <button type="button" onclick="applyMaintRepairPreset('Engine Oil &amp; Filter Service', 500, 0, 0, 150, 0, 'Changed engine oil &amp; filter, paid mechanic labor.')" class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-white dark:bg-gray-900 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 transition cursor-pointer">
                        🛢️ Oil Change (Ksh 650)
                    </button>
                    <button type="button" onclick="applyMaintRepairPreset('Brake Pads / Shoes Replacement', 0, 350, 0, 150, 0, 'Replaced worn brake pads/shoes and adjusted braking system.')" class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-white dark:bg-gray-900 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 transition cursor-pointer">
                        🛑 Brake Pads (Ksh 500)
                    </button>
                    <button type="button" onclick="applyMaintRepairPreset('Oil Change, Brake Pads &amp; Labor Service', 500, 350, 0, 200, 0, 'Engine oil plus brake pads changed, inspected and in good condition, labor paid.')" class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-white dark:bg-gray-900 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-50 transition cursor-pointer">
                        🛢️+🛑 Full Oil &amp; Brakes (Ksh 1,050)
                    </button>
                    <button type="button" onclick="applyMaintRepairPreset('Chain, Sprocket / Drive Belt Repair', 0, 0, 0, 300, 1200, 'Replaced chain &amp; sprocket set / drive belt and tensioned.')" class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-white dark:bg-gray-900 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-50 transition cursor-pointer">
                        ⛓️ Chain / Sprocket (Ksh 1,500)
                    </button>
                    <button type="button" onclick="applyMaintRepairPreset('Tire / Tube Replacement &amp; Wheel Alignment', 0, 0, 0, 200, 2200, 'Replaced tire/tube and balanced wheel.')" class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-white dark:bg-gray-900 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 hover:bg-purple-50 transition cursor-pointer">
                        🛞 Tire / Tube (Ksh 2,400)
                    </button>
                    <button type="button" onclick="applyMaintRepairPreset('', 0, 0, 0, 0, 0, '')" class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-indigo-600 text-white hover:bg-indigo-500 transition cursor-pointer">
                        ✨ Custom Repair
                    </button>
                </div>

                <form action="/rider/maintenance/log" method="POST" onsubmit="calcServiceTotal()" class="space-y-4">
                    <input type="hidden" name="total_shift_km" value="${totalKmCovered}">
                    <div class="grid grid-cols-1 sm:grid-cols-4 gap-3">
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Service Date</label>
                            <input type="date" name="service_date" value="${today}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-semibold" required>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Vehicle / Bike</label>
                            <select name="bike_id" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-bold text-indigo-600 dark:text-indigo-400">
                                ${bikes.length > 0 ? bikes.map((b: any) => `<option value="${escapeHtml(b.id)}" ${b.is_active ? 'selected' : ''}>${escapeHtml(b.plate_number)} (${escapeHtml(b.model_name || 'Bike')})</option>`).join('') : '<option value="">-- Primary Fleet Vehicle --</option>'}
                            </select>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Odometer at Service (km)</label>
                            <input type="number" step="any" id="service_odometer_form_input" name="service_odometer" value="${currentOdometer}" oninput="this.dataset.touched='1'" placeholder="e.g. 12450" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-black text-emerald-600 dark:text-emerald-400">
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Service / Repair Summary Title</label>
                            <input type="text" id="service_type_input" name="service_type" value="Oil Change, Brake Pads & Labor Service" placeholder="e.g. Clutch Cable & Brake Repair" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-bold" required>
                        </div>
                    </div>

                    <!-- Itemized Cost Breakdown -->
                    <div class="bg-white dark:bg-gray-900 p-4 rounded-xl border border-indigo-100 dark:border-indigo-900/60 space-y-3">
                        <div class="flex justify-between items-center">
                            <span class="text-xs font-bold text-gray-700 dark:text-gray-300 uppercase tracking-wider">Itemized Costs (<span class="curr-symbol-label">Ksh</span>)</span>
                            <span class="text-xs text-gray-400">Enter itemized parts below OR type Total Cost directly</span>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
                            <div>
                                <label id="label_item_1" class="block font-semibold text-gray-600 dark:text-gray-400 mb-1">🛢️ Engine Oil & Filter</label>
                                <input type="number" step="any" inputmode="decimal" id="service_oil_cost" name="oil_cost" placeholder="e.g. 500" oninput="calcServiceTotal()" class="w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg font-bold">
                            </div>
                            <div>
                                <label id="label_item_2" class="block font-semibold text-gray-600 dark:text-gray-400 mb-1">🛑 Brake Pads / Shoes</label>
                                <input type="number" step="any" inputmode="decimal" id="service_brake_pad_cost" name="brake_pad_cost" placeholder="e.g. 350" oninput="calcServiceTotal()" class="w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg font-bold">
                            </div>
                            <div>
                                <label id="label_item_3" class="block font-semibold text-gray-600 dark:text-gray-400 mb-1">⚡ Spark Plug (0 if OK)</label>
                                <input type="number" step="any" inputmode="decimal" id="service_spark_plug_cost" name="spark_plug_cost" placeholder="0" oninput="calcServiceTotal()" class="w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg font-bold">
                            </div>
                            <div>
                                <label id="label_item_4" class="block font-semibold text-gray-600 dark:text-gray-400 mb-1">👨‍🔧 Mechanic Labor Fee</label>
                                <input type="number" step="any" inputmode="decimal" id="service_labor_cost" name="labor_cost" placeholder="e.g. 200" oninput="calcServiceTotal()" class="w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg font-bold">
                            </div>
                            <div>
                                <label id="label_item_5" class="block font-semibold text-gray-600 dark:text-gray-400 mb-1">🔩 Other Spares / Chain</label>
                                <input type="number" step="any" inputmode="decimal" id="service_other_cost" name="other_cost" placeholder="0" oninput="calcServiceTotal()" class="w-full p-2 border dark:border-gray-700 dark:bg-gray-800 rounded-lg font-bold">
                            </div>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Total Service / Repair Cost (<span class="curr-symbol-label">Ksh</span>)</label>
                            <div class="relative">
                                <input type="number" step="any" inputmode="decimal" id="service_total_cost" name="total_cost" placeholder="Auto-summed or type total" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-black text-rose-600 dark:text-rose-400">
                                <span id="service_total_badge" class="absolute right-3 top-2.5 text-xs font-extrabold text-rose-500 pointer-events-none"></span>
                            </div>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Deduct from Account (Optional)</label>
                            <select name="account_id" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-semibold">
                                <option value="">-- No Ledger Deduction (Cash / Outside) --</option>
                                ${accounts.map((a: any) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)} (Bal: ${formatKes(a.balance)})</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Next Service Interval</label>
                            <select name="interval_weeks" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-semibold">
                                <option value="3">Every 3 Weeks (~1,500 km - Boda / High Delivery)</option>
                                <option value="4">Every 4 Weeks (~2,000 km - Monthly)</option>
                                <option value="6" selected>Every 6 Weeks (~3,500 km - Ride-Hailing Car)</option>
                                <option value="8">Every 8 Weeks (~5,000 km - Standard Car Service)</option>
                                <option value="12">Every 12 Weeks (~7,500 km - Major Inspection)</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Service Notes & Part Details</label>
                        <input type="text" id="service_notes_input" name="notes" placeholder="e.g. Changed oil (5W-30 / 20W-50), oil filter & brake pads. Inspected suspension & tires." value="Engine oil plus brake pads changed, inspected and in good condition, labor paid." class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-900 rounded-xl text-xs font-medium">
                    </div>

                    <div class="flex justify-end gap-2 pt-1">
                        <button type="button" onclick="toggleMaintDrawer(false)" class="px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-xl text-xs font-semibold">Cancel</button>
                        <button type="submit" class="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-xl text-xs transition shadow-xs active:scale-95">💾 Save Service & Update Ledger</button>
                    </div>
                </form>
            </div>

            <!-- Active Maintenance Schedules Grid -->
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                ${maintenance_schedules.length > 0 ? maintenance_schedules.map((m: any) => {
                    const nextDiff = getDaysDiff(m.next_due_date);
                    const isUrgent = nextDiff.status === 'EXPIRED' || nextDiff.status === 'URGENT';
                    const loggedCost = Number(m.cost_kes || m.brake_pad_cost_last || 0);
                    return `
                    <div class="bg-white dark:bg-gray-800 p-4 rounded-2xl border ${isUrgent ? 'border-amber-300 dark:border-amber-700/80 bg-amber-50/20' : 'border-gray-200 dark:border-gray-700'} space-y-3 flex flex-col justify-between shadow-2xs">
                        <div class="space-y-2">
                            <div class="flex justify-between items-start gap-2">
                                <div>
                                    <h4 class="font-bold text-gray-900 dark:text-white text-sm">${escapeHtml(m.service_type)}</h4>
                                    <div class="flex flex-wrap items-center gap-1.5 mt-0.5">
                                        <span class="text-[10px] text-gray-500 dark:text-gray-400">Every ${m.interval_weeks || 3} Weeks</span>
                                        ${loggedCost > 0 ? `<span class="text-[10px] font-black text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-1.5 py-0.5 rounded">Ksh ${loggedCost.toLocaleString()}</span>` : ''}
                                        ${m.service_odometer ? `<span class="text-[10px] font-bold text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded">📍 ${Number(m.service_odometer).toLocaleString()} km</span>` : ''}
                                    </div>
                                </div>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${isUrgent ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 animate-pulse' : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'}">
                                    ${nextDiff.label}
                                </span>
                            </div>

                            <div class="grid grid-cols-2 gap-2 text-xs">
                                <div class="p-2 bg-gray-50 dark:bg-gray-900 rounded-xl">
                                    <p class="text-[10px] text-gray-400">Last Serviced</p>
                                    <p class="font-bold text-gray-800 dark:text-gray-200">${escapeHtml(m.last_service_date || 'N/A')}</p>
                                </div>
                                <div class="p-2 bg-gray-50 dark:bg-gray-900 rounded-xl">
                                    <p class="text-[10px] text-gray-400">Next Due Date</p>
                                    <p class="font-bold ${isUrgent ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}">${escapeHtml(m.next_due_date || 'N/A')}</p>
                                </div>
                            </div>

                            ${m.notes ? `<p class="text-[11px] text-gray-600 dark:text-gray-300 bg-gray-50/70 dark:bg-gray-900/70 p-2 rounded-lg border dark:border-gray-800 font-mono">📝 ${escapeHtml(m.notes)}</p>` : ''}
                        </div>

                        <div class="flex items-center justify-between pt-2 border-t dark:border-gray-700/60 text-xs">
                            <form action="/rider/maintenance/service/${escapeHtml(m.id)}" method="POST">
                                <button type="submit" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-xs transition active:scale-95">
                                    ✓ Done Today
                                </button>
                            </form>
                            <form action="/rider/maintenance/delete/${escapeHtml(m.id)}" method="POST" onsubmit="return confirm('Delete this maintenance schedule?');">
                                <button type="submit" class="text-gray-400 hover:text-rose-500 text-xs p-1">Delete</button>
                            </form>
                        </div>
                    </div>`;
                }).join('') : `
                <div class="col-span-full p-4 text-center rounded-xl bg-gray-50 dark:bg-gray-800/40 border border-dashed border-gray-300 dark:border-gray-700">
                    <p class="text-xs text-gray-500">No active maintenance records. <button type="button" onclick="toggleMaintDrawer(true)" class="text-indigo-600 dark:text-indigo-400 font-bold underline">Click here to Log Service / Repair</button></p>
                </div>`}
            </div>
        </div>

        <!-- 📜 Driver, Personal & Vehicle Compliance Documents Card -->
        <div id="compliance-card" class="bg-gradient-to-br from-amber-500/10 via-orange-500/5 to-transparent dark:from-amber-950/30 rounded-3xl p-6 shadow-sm border border-amber-200 dark:border-amber-900/50 space-y-4">
            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-amber-100 dark:border-amber-900/40 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 flex items-center justify-center text-xl shadow-xs">
                        📜
                    </div>
                    <div>
                        <h2 class="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2 flex-wrap">
                            <span>Driver, Personal &amp; Vehicle Documents</span>
                            <span class="text-[10px] bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-extrabold px-2 py-0.5 rounded-full uppercase tracking-wider">${compliance_deadlines.length} Documents Registered</span>
                        </h2>
                        <p class="text-xs text-gray-500 dark:text-gray-400">Track Certificate of Good Conduct (DCI), Driving License (DL), PSV Badge, Food Handler Cert, KRA TCC, Insurance, Inspections, or any custom document.</p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="openNewDocWithCamera()" class="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1 active:scale-95 cursor-pointer">
                        <span>📷 Take Picture</span>
                    </button>
                    <label class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1 active:scale-95 cursor-pointer">
                        <span>📁 Upload Image / PDF</span>
                        <input type="file" accept="image/*,application/pdf" class="sr-only" onchange="handleNewDocScanSelect(this)">
                    </label>
                    <button type="button" onclick="selectDocPresetQuick('GOOD_CONDUCT')" class="px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/70 hover:bg-indigo-100 dark:hover:bg-indigo-900 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-xs font-bold rounded-xl transition shadow-2xs flex items-center gap-1 active:scale-95 cursor-pointer">
                        <span>👮 + Good Conduct</span>
                    </button>
                    <button type="button" onclick="document.getElementById('new-comp-form-container')?.classList.toggle('hidden')" class="px-3.5 py-1.5 bg-gray-900 dark:bg-gray-800 hover:bg-black text-white text-xs font-bold rounded-xl transition shadow-xs flex items-center gap-1.5 active:scale-95 cursor-pointer">
                        <span>➕ Add Document</span>
                    </button>
                </div>
            </div>

            <!-- ⚡ 1-Tap Quick-Add Document Chips -->
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                <span class="text-[10px] font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-300 shrink-0 mr-1">⚡ Quick Add:</span>
                <button type="button" onclick="selectDocPresetQuick('GOOD_CONDUCT')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-bold text-gray-800 dark:text-gray-200 shrink-0 transition active:scale-95">
                    👮 Good Conduct (DCI)
                </button>
                <button type="button" onclick="selectDocPresetQuick('DL')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🪪 Driving License (DL)
                </button>
                <button type="button" onclick="selectDocPresetQuick('PSV_BADGE')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🪪 PSV Driver Badge
                </button>
                <button type="button" onclick="selectDocPresetQuick('INSURANCE_PSV')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🛡️ Vehicle / PSV Insurance
                </button>
                <button type="button" onclick="selectDocPresetQuick('UBER_INSPECT')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🚗 Uber / Bolt Inspection
                </button>
                <button type="button" onclick="selectDocPresetQuick('FOOD_HANDLER')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🏥 Food Handler Cert
                </button>
                <button type="button" onclick="selectDocPresetQuick('KRA_TCC')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🏛️ KRA Tax Compliance
                </button>
                <button type="button" onclick="selectDocPresetQuick('HEALTH_COVER')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🏥 SHA / NHIF Cover
                </button>
                <button type="button" onclick="selectDocPresetQuick('SACCO_ID')" class="px-2.5 py-1 bg-white dark:bg-gray-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 border border-amber-200 dark:border-gray-700 rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 shrink-0 transition active:scale-95">
                    🏍️ SACCO / Stage Permit
                </button>
                <button type="button" onclick="selectDocPresetQuick('CUSTOM')" class="px-2.5 py-1 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 border border-emerald-300 dark:border-emerald-800 rounded-xl text-[11px] font-bold text-emerald-700 dark:text-emerald-300 shrink-0 transition active:scale-95">
                    ✨ Custom Document
                </button>
            </div>

            <!-- ➕ Add New Statutory / Personal Document Form -->
            <div id="new-comp-form-container" class="hidden bg-white dark:bg-gray-900 p-5 rounded-2xl border border-amber-200 dark:border-amber-900 shadow-md space-y-4">
                <div class="flex justify-between items-center border-b dark:border-gray-800 pb-2">
                    <h3 class="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
                        <span>➕ Register Driver, Personal or Vehicle Document</span>
                    </h3>
                    <button type="button" onclick="document.getElementById('new-comp-form-container')?.classList.add('hidden')" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-sm">✕</button>
                </div>

                <!-- 📷 Dual-Side Document Scanner (🪪 Front for Details + 🔄 Back for Expiry Dates) -->
                <div class="p-3.5 rounded-xl border border-dashed border-amber-300 dark:border-amber-700/80 bg-amber-50/40 dark:bg-amber-950/20 space-y-3">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                            <span class="text-xs font-black text-amber-900 dark:text-amber-200 flex items-center gap-1.5 flex-wrap">
                                <span>📄</span> Digital Glovebox Scanner — Supports 1-Sided &amp; 2-Sided Documents (Front + Back)
                                <span class="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-extrabold">🛡️ Smart Birth-Date Filter Active</span>
                            </span>
                            <p class="text-[11px] text-gray-500 dark:text-gray-400">
                                For <strong>Driving License (DL)</strong> or <strong>ID Card</strong>: attach <strong>🪪 Front Side</strong> (details/ID#) and <strong>🔄 Back Side</strong> (expiry dates &amp; classes). Birth dates (DOB) are automatically ignored so they never overwrite your Expiry Date!
                            </p>
                        </div>
                    </div>

                    <!-- Side-by-Side Front & Back Upload/Camera Slots -->
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <!-- Slot 1: Front Side -->
                        <div class="p-3 rounded-xl bg-white dark:bg-gray-900 border border-amber-200 dark:border-amber-800/70 flex flex-col justify-between gap-2">
                            <div>
                                <div class="flex items-center justify-between">
                                    <span class="text-xs font-extrabold text-gray-900 dark:text-white">🪪 1. Front Side (Details / Photo)</span>
                                    <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">Primary</span>
                                </div>
                                <p class="text-[10px] text-gray-500 dark:text-gray-400 mt-0.5">Name, ID/DL Number, Policy Ref, or single-page certificate</p>
                            </div>
                            <div class="flex flex-wrap items-center gap-1.5 pt-1">
                                <button type="button" onclick="openDocCameraCapture(null, null, 'front')" class="flex-1 px-2.5 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-[11px] font-bold transition shadow-2xs flex items-center justify-center gap-1 active:scale-95 cursor-pointer">
                                    <span>📷 Snap Front</span>
                                </button>
                                <label class="flex-1 px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold transition shadow-2xs flex items-center justify-center gap-1 active:scale-95 cursor-pointer">
                                    <span>📁 Upload Front</span>
                                    <input type="file" id="new-doc-file-input" accept="image/*,application/pdf" multiple class="sr-only" onchange="handleNewDocScanSelect(this, 'front')">
                                </label>
                            </div>
                        </div>

                        <!-- Slot 2: Back Side -->
                        <div class="p-3 rounded-xl bg-white dark:bg-gray-900 border border-indigo-200 dark:border-indigo-800/70 flex flex-col justify-between gap-2">
                            <div>
                                <div class="flex items-center justify-between">
                                    <span class="text-xs font-extrabold text-gray-900 dark:text-white">🔄 2. Back Side (Expiry Dates / Classes)</span>
                                    <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">2-Sided Docs (DL / ID)</span>
                                </div>
                                <p class="text-[10px] text-gray-500 dark:text-gray-400 mt-0.5">Driving License back table (Expiry dates &amp; Class A2/B/C) or ID back</p>
                            </div>
                            <div class="flex flex-wrap items-center gap-1.5 pt-1">
                                <button type="button" onclick="openDocCameraCapture(null, null, 'back')" class="flex-1 px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold transition shadow-2xs flex items-center justify-center gap-1 active:scale-95 cursor-pointer">
                                    <span>📷 Snap Back</span>
                                </button>
                                <label class="flex-1 px-2.5 py-1.5 bg-purple-600 hover:bg-purple-500 text-white rounded-lg text-[11px] font-bold transition shadow-2xs flex items-center justify-center gap-1 active:scale-95 cursor-pointer">
                                    <span>📁 Upload Back</span>
                                    <input type="file" id="new-doc-back-file-input" accept="image/*,application/pdf" class="sr-only" onchange="handleNewDocScanSelect(this, 'back')">
                                </label>
                            </div>
                        </div>
                    </div>

                    <!-- Live Attached Front & Back Thumbnails & Smart OCR Trigger -->
                    <div id="new-doc-scan-preview-box" class="hidden p-3 bg-white dark:bg-gray-900 rounded-xl border-2 border-emerald-400 dark:border-emerald-700 text-xs shadow-sm space-y-2.5">
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <!-- Front Preview Slot -->
                            <div id="new-doc-front-preview-slot" class="p-2 rounded-lg bg-gray-50 dark:bg-gray-800/70 border border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2.5 min-w-0">
                                    <img id="new-doc-front-thumb" src="" alt="Front Thumbnail" class="hidden w-16 h-14 object-cover rounded-md border border-gray-300 dark:border-gray-600 bg-gray-900 shrink-0">
                                    <p id="new-doc-front-meta" class="text-[11px] text-gray-700 dark:text-gray-200 truncate">🪪 Front Side</p>
                                </div>
                                <button type="button" onclick="removePendingDocSide('front')" class="text-rose-500 hover:text-rose-700 text-[10px] font-bold px-2 py-1 rounded bg-rose-50 dark:bg-rose-950/50 shrink-0 cursor-pointer">✕</button>
                            </div>

                            <!-- Back Preview Slot -->
                            <div id="new-doc-back-preview-slot" class="p-2 rounded-lg bg-gray-50 dark:bg-gray-800/70 border border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2.5 min-w-0">
                                    <img id="new-doc-back-thumb" src="" alt="Back Thumbnail" class="hidden w-16 h-14 object-cover rounded-md border border-gray-300 dark:border-gray-600 bg-gray-900 shrink-0">
                                    <p id="new-doc-back-meta" class="text-[11px] text-gray-700 dark:text-gray-200 truncate">🔄 Back Side</p>
                                </div>
                                <button type="button" onclick="removePendingDocSide('back')" class="text-rose-500 hover:text-rose-700 text-[10px] font-bold px-2 py-1 rounded bg-rose-50 dark:bg-rose-950/50 shrink-0 cursor-pointer">✕</button>
                            </div>
                        </div>

                        <div id="new-doc-scan-ocr-status" class="pt-1 border-t border-gray-100 dark:border-gray-800"></div>
                    </div>
                </div>

                <form action="/rider/compliance/create" method="POST" onsubmit="savePendingDocScanOnCreate()" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div class="sm:col-span-2 lg:col-span-1">
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Document Preset / Category</label>
                        <select id="new-doc-category-select" onchange="onDocTypePresetChanged(this.value)" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs font-semibold cursor-pointer">
                            <optgroup label="👤 Driver &amp; Personal Documents">
                                <option value="GOOD_CONDUCT" selected>👮 Certificate of Good Conduct (DCI)</option>
                                <option value="DL">🪪 NTSA Driving License (Smart DL)</option>
                                <option value="PSV_BADGE">🪪 NTSA PSV Driver Badge / Endorsement</option>
                                <option value="FOOD_HANDLER">🏥 County Food Handler Medical Cert</option>
                                <option value="KRA_TCC">🏛️ KRA Tax Compliance Certificate (TCC)</option>
                                <option value="HEALTH_COVER">🏥 SHA / NHIF &amp; Personal Accident Cover</option>
                                <option value="SACCO_ID">🏍️ SACCO / Stage Membership Permit</option>
                                <option value="NATIONAL_ID">🪪 National ID / Passport</option>
                            </optgroup>
                            <optgroup label="🚗 Vehicle, Insurance &amp; Permits">
                                <option value="UBER_INSPECT">🚗 Uber / Bolt Vehicle Inspection Report</option>
                                <option value="INSURANCE_PSV">🛡️ Commercial PSV / Ride-Hail Insurance</option>
                                <option value="INSURANCE_COMP">🛡️ Comprehensive Vehicle / Bike Insurance</option>
                                <option value="INSURANCE_TP">🛡️ Third-Party Vehicle / Bike Insurance</option>
                                <option value="INSPECTION">🔍 NTSA Motor Vehicle Inspection Cert</option>
                                <option value="SPEED_GOVERNOR">⏱️ NTSA Speed Governor &amp; Limiter Cert</option>
                                <option value="PSV">🎫 County PSV Sticker / Parking Permit</option>
                                <option value="LOGBOOK">📖 Vehicle Logbook / Asset Registration</option>
                            </optgroup>
                            <optgroup label="✨ Custom Option">
                                <option value="CUSTOM">📋 Type Any Custom Document Name...</option>
                            </optgroup>
                        </select>
                    </div>
                    <div class="sm:col-span-2 lg:col-span-1">
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Document Name (Editable)</label>
                        <input type="text" id="new-doc-title-input" name="title" value="Certificate of Good Conduct (DCI Police Clearance)" placeholder="e.g. Certificate of Good Conduct, Driving License, Insurance..." class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs font-semibold" required>
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Expiry / Renewal Date</label>
                        <input type="date" id="new-doc-expiry-input" name="expiry_date" value="${(() => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); })()}" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs font-bold" required>
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Renewal Cycle</label>
                        <select id="new-doc-interval-select" name="interval_months" onchange="onDocIntervalChanged(this.value)" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs font-semibold">
                            <option value="1">1 Month (Monthly Cover / Sticker)</option>
                            <option value="3">3 Months (Quarterly)</option>
                            <option value="6">6 Months (Semi-Annual / Food Handler)</option>
                            <option value="12" selected>12 Months (Annual - Good Conduct / Insurance)</option>
                            <option value="24">24 Months (2 Years)</option>
                            <option value="36">36 Months (3 Years - Smart DL)</option>
                            <option value="60">60 Months (5 Years)</option>
                        </select>
                    </div>
                    <div class="sm:col-span-2 lg:col-span-2">
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Ref / Policy Number / Notes (Optional)</label>
                        <input type="text" id="new-doc-notes-input" name="notes" placeholder="e.g. eCitizen Ref #PCC-..., DCI / Huduma Centre, or Policy #..." class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs">
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Fee Paid (<span class="curr-symbol-label">Ksh</span>, Optional)</label>
                        <input type="number" step="any" inputmode="decimal" name="renewal_cost" placeholder="e.g. 1050 (0 if already paid)" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs font-bold">
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">Deduct Account (If Fee Paid)</label>
                        <select name="account_id" class="w-full p-2.5 border dark:border-gray-700 dark:bg-gray-800 rounded-xl text-xs font-semibold">
                            <option value="">-- Don't Deduct Account --</option>
                            ${accounts.map((a: any) => `<option value="${a.id}">${a.name} (Bal: ${formatKes(a.balance)})</option>`).join('')}
                        </select>
                    </div>
                    <div class="sm:col-span-2 lg:col-span-4 flex justify-end gap-2 pt-1">
                        <button type="button" onclick="document.getElementById('new-comp-form-container')?.classList.add('hidden')" class="px-4 py-2 bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-xl text-xs font-semibold">
                            Cancel
                        </button>
                        <button type="submit" class="px-6 py-2.5 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-xl text-xs transition shadow-xs active:scale-95">
                            💾 Save Document to Tracker
                        </button>
                    </div>
                </form>
            </div>

            <!-- Documents Grid -->
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                ${compliance_deadlines.length > 0 ? compliance_deadlines.map((c: any) => {
                    const diff = getDaysDiff(c.expiry_date);
                    const isUrgent = diff.status === 'EXPIRED' || diff.status === 'URGENT';
                    const isSoon = diff.status === 'SOON';
                    const badgeColor = isUrgent ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 font-black animate-pulse' : (isSoon ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-bold' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 font-semibold');
                    
                    const titleLower = (c.title || '').toLowerCase();
                    let docTypeLabel = 'Personal / Vehicle Doc';
                    let icon = '📋';
                    let typeBadgeClass = 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300';
                    if (titleLower.includes('good conduct') || titleLower.includes('police') || titleLower.includes('dci') || titleLower.includes('clearance')) {
                        docTypeLabel = 'Good Conduct (DCI)';
                        icon = '👮';
                        typeBadgeClass = 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300';
                    } else if (titleLower.includes('food') || titleLower.includes('medical') || titleLower.includes('health') || titleLower.includes('sha') || titleLower.includes('nhif')) {
                        docTypeLabel = 'Health & Medical';
                        icon = '🏥';
                        typeBadgeClass = 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300';
                    } else if (titleLower.includes('kra') || titleLower.includes('tax') || titleLower.includes('tcc')) {
                        docTypeLabel = 'KRA Tax Compliance';
                        icon = '🏛️';
                        typeBadgeClass = 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300';
                    } else if (titleLower.includes('badge')) {
                        docTypeLabel = 'PSV Driver Badge';
                        icon = '🪪';
                        typeBadgeClass = 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300';
                    } else if (titleLower.includes('insurance')) {
                        docTypeLabel = 'Vehicle Insurance';
                        icon = '🛡️';
                        typeBadgeClass = 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300';
                    } else if (titleLower.includes('license') || titleLower.includes('dl')) {
                        docTypeLabel = 'Driving License (DL)';
                        icon = '🪪';
                        typeBadgeClass = 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300';
                    } else if (titleLower.includes('sacco') || titleLower.includes('stage')) {
                        docTypeLabel = 'SACCO / Stage Permit';
                        icon = '🏍️';
                        typeBadgeClass = 'bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300';
                    } else if (titleLower.includes('psv') || titleLower.includes('permit') || titleLower.includes('sticker') || titleLower.includes('county')) {
                        docTypeLabel = 'County PSV Permit';
                        icon = '🎫';
                        typeBadgeClass = 'bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300';
                    } else if (titleLower.includes('governor') || titleLower.includes('limiter')) {
                        docTypeLabel = 'Speed Governor';
                        icon = '⏱️';
                        typeBadgeClass = 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300';
                    } else if (titleLower.includes('inspection') || titleLower.includes('ntsa') || titleLower.includes('uber') || titleLower.includes('bolt')) {
                        docTypeLabel = 'Vehicle Inspection';
                        icon = '🔍';
                        typeBadgeClass = 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300';
                    } else if (titleLower.includes('logbook')) {
                        docTypeLabel = 'Vehicle Logbook';
                        icon = '📖';
                        typeBadgeClass = 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300';
                    }

                    const safeTitle = escapeHtml(String(c.title || '').replace(/['\\]/g, ''));
                    const safeDocId = escapeHtml(String(c.id || '').replace(/[^a-zA-Z0-9_-]/g, ''));

                    return `
                    <div class="bg-white dark:bg-gray-900 p-4 rounded-2xl border ${isUrgent ? 'border-rose-300 dark:border-rose-900 shadow-sm' : (isSoon ? 'border-amber-300 dark:border-amber-900/60' : 'border-gray-200 dark:border-gray-800')} space-y-3 flex flex-col justify-between shadow-xs" data-comp-doc-id="${escapeHtml(c.id)}" data-comp-doc-title="${escapeHtml(c.title || '')}">
                        <div class="space-y-2.5">
                            <div class="flex justify-between items-start">
                                <div class="flex items-center space-x-2.5">
                                    <div class="w-10 h-10 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-600 text-white flex items-center justify-center text-xl shadow-xs shrink-0">
                                        ${icon}
                                    </div>
                                    <div>
                                        <div class="flex items-center gap-1.5 flex-wrap">
                                            <span class="text-[9px] font-extrabold px-2 py-0.5 rounded-md ${typeBadgeClass}">${docTypeLabel}</span>
                                        </div>
                                        <h3 class="font-bold text-gray-900 dark:text-white text-sm leading-snug mt-0.5">${escapeHtml(c.title)}</h3>
                                        <span class="text-[10px] text-gray-500 dark:text-gray-400">Renewal Cycle: ${Number(c.interval_months || 12)} Mos</span>
                                    </div>
                                </div>
                                <form action="/rider/compliance/delete/${escapeHtml(c.id)}" method="POST" onsubmit="return confirm('Delete this document record?');">
                                    <button type="submit" title="Delete" class="text-gray-400 hover:text-rose-500 text-xs p-1">✕</button>
                                </form>
                            </div>

                            <div class="p-2.5 bg-gray-50 dark:bg-gray-800 rounded-xl space-y-1.5">
                                <div class="flex justify-between items-center text-xs">
                                    <span class="text-gray-400 font-medium">Expiry Date:</span>
                                    <span class="font-extrabold text-gray-800 dark:text-gray-200">${escapeHtml(c.expiry_date || 'N/A')}</span>
                                </div>
                                <div class="text-center">
                                    <span class="inline-block px-2.5 py-1 rounded-lg text-xs ${badgeColor}">
                                        ${diff.label}
                                    </span>
                                </div>
                            </div>

                            <!-- 🖼️ Direct Visible Document Image Preview on Card (Supports Front + Back Split View) -->
                            <div onclick="showGloveboxModal('${safeDocId}', '${safeTitle}', 'both')" class="glovebox-card-preview hidden relative group cursor-pointer rounded-xl overflow-hidden border-2 border-emerald-400/80 dark:border-emerald-700 bg-slate-950 shadow-xs">
                                <div class="flex w-full h-36 divide-x divide-slate-800">
                                    <div class="relative flex-1 h-full overflow-hidden">
                                        <img src="" alt="Front Side" class="glovebox-card-preview-img w-full h-full object-cover group-hover:scale-105 transition-transform duration-200">
                                        <span class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-amber-300 text-[9px] font-extrabold">🪪 Front</span>
                                    </div>
                                    <div class="glovebox-card-preview-back-wrap hidden relative flex-1 h-full overflow-hidden">
                                        <img src="" alt="Back Side" class="glovebox-card-preview-back-img w-full h-full object-cover group-hover:scale-105 transition-transform duration-200">
                                        <span class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-indigo-300 text-[9px] font-extrabold">🔄 Back</span>
                                    </div>
                                </div>
                                <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent p-2 flex items-center justify-between text-[10px] text-white">
                                    <span class="glovebox-card-preview-label font-bold truncate">Attached Scan</span>
                                    <span class="px-2 py-0.5 bg-emerald-600 rounded-md font-extrabold shrink-0">👁️ View Full</span>
                                </div>
                            </div>

                            <!-- 📄 Digital Glovebox Status & Dual-Side Action Bar -->
                            <div class="flex flex-col gap-1.5 p-2.5 rounded-xl bg-amber-50/50 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-900/40 text-xs">
                                <div class="flex items-center justify-between">
                                    <span class="glovebox-status-badge text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
                                        📷 No Scan Attached
                                    </span>
                                    <button type="button" onclick="showGloveboxModal('${safeDocId}', '${safeTitle}', 'both')" class="glovebox-view-btn hidden px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[10px] font-bold transition active:scale-95 shadow-2xs cursor-pointer">
                                        👁️ View Scan(s)
                                    </button>
                                </div>
                                <div class="grid grid-cols-2 gap-1.5">
                                    <button type="button" onclick="openDocCameraCapture('${safeDocId}', '${safeTitle}', 'front')" class="px-2 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-[10px] font-bold transition active:scale-95 flex items-center justify-center gap-1 shadow-2xs cursor-pointer" title="Capture Front Side (Details)">
                                        <span>📷 Front Cam</span>
                                    </button>
                                    <label class="px-2 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[10px] font-bold transition active:scale-95 flex items-center justify-center gap-1 shadow-2xs cursor-pointer" title="Upload Front Side">
                                        <span>📁 Upload Front</span>
                                        <input type="file" id="doc-card-file-input-${escapeHtml(c.id)}" accept="image/*,application/pdf" multiple class="sr-only" onchange="attachScanToExistingDoc('${safeDocId}', '${safeTitle}', this, 'front')">
                                    </label>
                                    <button type="button" onclick="openDocCameraCapture('${safeDocId}', '${safeTitle}', 'back')" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-200 rounded-lg text-[10px] font-bold transition active:scale-95 flex items-center justify-center gap-1 cursor-pointer" title="Capture Back Side (Expiry Dates / DL Classes)">
                                        <span>📷 +Back Cam</span>
                                    </button>
                                    <label class="px-2 py-1 bg-purple-700 hover:bg-purple-600 text-white rounded-lg text-[10px] font-bold transition active:scale-95 flex items-center justify-center gap-1 cursor-pointer" title="Upload Back Side (Expiry Dates / DL Classes)">
                                        <span>📁 +Upload Back</span>
                                        <input type="file" accept="image/*,application/pdf" class="sr-only" onchange="attachScanToExistingDoc('${safeDocId}', '${safeTitle}', this, 'back')">
                                    </label>
                                </div>
                            </div>

                            ${c.notes ? `<p class="text-[11px] text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-800/60 p-2 rounded-lg font-mono">ℹ️ ${escapeHtml(c.notes)}</p>` : ''}
                        </div>

                        <!-- Action Drawers & Buttons -->
                        <div class="space-y-2 pt-1 border-t dark:border-gray-800">
                            <div class="flex gap-2">
                                <button type="button" onclick="toggleComplianceDrawer('${safeDocId}')" class="flex-1 py-1.5 bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900 text-amber-800 dark:text-amber-300 text-xs font-bold rounded-lg border border-amber-200 dark:border-amber-800 transition active:scale-95 flex items-center justify-center gap-1">
                                    <span>👁️ Edit / Renew Document</span>
                                </button>
                            </div>

                            <!-- Inline Renew Drawer -->
                            <div id="comp-drawer-${c.id}" class="hidden p-3 bg-amber-50/70 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-xl space-y-2 text-xs">
                                <div class="p-2 bg-white dark:bg-gray-900 rounded-lg border border-amber-200 dark:border-amber-800 space-y-1.5">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="text-[11px] font-bold text-gray-700 dark:text-gray-300">📎 Front &amp; Back Document Scans:</span>
                                        <button type="button" onclick="runOcrOnExistingDocScans('${c.id}', '${safeTitle}')" class="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold cursor-pointer">🔍 Auto-Read Expiry</button>
                                    </div>
                                    <div class="flex flex-wrap items-center gap-1.5">
                                        <button type="button" onclick="openDocCameraCapture('${c.id}', '${safeTitle}', 'front')" class="px-2 py-1 bg-amber-600 hover:bg-amber-500 text-white rounded-md text-[10px] font-bold cursor-pointer">📷 Front</button>
                                        <label class="px-2 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-md text-[10px] font-bold cursor-pointer">
                                            <span>📁 Front</span>
                                            <input type="file" accept="image/*,application/pdf" class="sr-only" onchange="attachScanToExistingDoc('${c.id}', '${safeTitle}', this, 'front')">
                                        </label>
                                        <button type="button" onclick="openDocCameraCapture('${c.id}', '${safeTitle}', 'back')" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-200 rounded-md text-[10px] font-bold cursor-pointer">📷 Back</button>
                                        <label class="px-2 py-1 bg-purple-700 hover:bg-purple-600 text-white rounded-md text-[10px] font-bold cursor-pointer">
                                            <span>📁 Back</span>
                                            <input type="file" accept="image/*,application/pdf" class="sr-only" onchange="attachScanToExistingDoc('${c.id}', '${safeTitle}', this, 'back')">
                                        </label>
                                    </div>
                                </div>
                                <form action="/rider/compliance/update/${c.id}" method="POST" class="space-y-2">
                                    <div>
                                        <label class="block font-bold text-amber-950 dark:text-amber-200 mb-0.5">Document Name</label>
                                        <input type="text" name="title" value="${c.title || ''}" class="w-full p-1.5 border border-amber-300 dark:border-amber-700 dark:bg-gray-900 rounded-lg font-bold" required>
                                    </div>
                                    <div>
                                        <label class="block font-bold text-amber-950 dark:text-amber-200 mb-0.5">New Expiry Date</label>
                                        <input type="date" name="expiry_date" value="${c.expiry_date || ''}" class="w-full p-1.5 border border-amber-300 dark:border-amber-700 dark:bg-gray-900 rounded-lg font-bold" required>
                                    </div>
                                    <div>
                                        <label class="block font-bold text-amber-950 dark:text-amber-200 mb-0.5">Renewal Cost (<span class="curr-symbol-label">Ksh</span>)</label>
                                        <input type="number" step="any" inputmode="decimal" name="renewal_cost" placeholder="0.00" class="w-full p-1.5 border border-amber-300 dark:border-amber-700 dark:bg-gray-900 rounded-lg font-bold">
                                    </div>
                                    <div>
                                        <label class="block font-bold text-amber-950 dark:text-amber-200 mb-0.5">Deduct Account (Optional)</label>
                                        <select name="account_id" class="w-full p-1.5 border border-amber-300 dark:border-amber-700 dark:bg-gray-900 rounded-lg">
                                            <option value="">-- No Ledger Deduction --</option>
                                            ${accounts.map((a: any) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)} (Bal: ${formatKes(a.balance)})</option>`).join('')}
                                        </select>
                                    </div>
                                    <div>
                                        <label class="block font-bold text-amber-950 dark:text-amber-200 mb-0.5">Ref / Policy / Notes</label>
                                        <input type="text" name="notes" value="${c.notes || ''}" placeholder="Reference number, provider details..." class="w-full p-1.5 border border-amber-300 dark:border-amber-700 dark:bg-gray-900 rounded-lg font-medium">
                                    </div>
                                    <div class="flex gap-2 pt-1">
                                        <button type="submit" class="flex-1 bg-amber-600 hover:bg-amber-700 text-white font-bold py-1.5 rounded-lg transition shadow-2xs active:scale-95">Save Update</button>
                                        <button type="button" onclick="toggleComplianceDrawer('${c.id}')" class="px-2.5 py-1.5 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg font-semibold">Cancel</button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    </div>`;
                }).join('') : `
                <div class="col-span-full p-5 text-center rounded-xl bg-white dark:bg-gray-900 border border-dashed border-amber-300 dark:border-gray-700 space-y-3">
                    <p class="text-xs text-gray-600 dark:text-gray-400 font-medium">No documents registered yet. Take a picture of your document or upload an image/PDF below!</p>
                    <div class="flex flex-wrap justify-center gap-2">
                        <button type="button" onclick="openNewDocWithCamera()" class="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl shadow-xs transition active:scale-95 cursor-pointer">
                            📷 Take Picture of Document
                        </button>
                        <label class="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-xs transition active:scale-95 cursor-pointer inline-flex items-center gap-1">
                            <span>📁 Upload Document Image / PDF</span>
                            <input type="file" accept="image/*,application/pdf" class="sr-only" onchange="handleNewDocScanSelect(this)">
                        </label>
                    </div>
                </div>`}
            </div>
        </div>

        <!-- 🚨 Roadside Emergency, Puncture & Fine Leak Logger Card -->
        ${(() => {
            const curMonthPrefix = today.slice(0, 7);
            const monthlyIncidents = (roadside_incidents || []).filter((inc: any) => String(inc.date || '').startsWith(curMonthPrefix));
            const monthlyLeakKes = monthlyIncidents.reduce((s: number, inc: any) => s + (Number(inc.amount) || 0), 0);
            const totalLeakKes = (roadside_incidents || []).reduce((s: number, inc: any) => s + (Number(inc.amount) || 0), 0);

            return `
        <div id="roadside-incidents-card" class="bg-white dark:bg-gray-900 rounded-3xl p-6 shadow-sm border border-rose-200 dark:border-rose-900/60 space-y-4">
            <div class="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 border-b border-gray-100 dark:border-gray-800 pb-3">
                <div class="flex items-center space-x-3">
                    <div class="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950 border border-rose-300 dark:border-rose-800 flex items-center justify-center text-xl">
                        🚨
                    </div>
                    <div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <h3 class="text-base sm:text-lg font-black text-gray-900 dark:text-white">Roadside Emergency, Puncture &amp; Fine Leak Tracker</h3>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800">
                                This Month: Ksh ${monthlyLeakKes.toLocaleString()}
                            </span>
                        </div>
                        <p class="text-xs text-gray-500 dark:text-gray-400">Track unexpected road money leaks (punctures, Kanjo/traffic fines, towing, emergency repairs) so you know where road cash disappears.</p>
                    </div>
                </div>

                <button type="button" onclick="document.getElementById('add-roadside-incident-drawer').classList.toggle('hidden')" class="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-extrabold transition active:scale-95 shrink-0">
                    🚨 + Log Roadside Leak
                </button>
            </div>

            <!-- 1-Tap Quick Incident Presets -->
            <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[10px] font-extrabold uppercase tracking-wider text-gray-400 mr-1">⚡ 1-Tap Presets:</span>
                <button type="button" onclick="applyRoadsidePreset('PUNCTURE_TIRE', 'Puncture / Tube Patch', 150)" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 transition">
                    🛞 Puncture / Tube (Ksh 150)
                </button>
                <button type="button" onclick="applyRoadsidePreset('KANJO_POLICE_FINE', 'Kanjo / Traffic Compliance Fine', 500)" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 transition">
                    🚓 Kanjo / Police Fine
                </button>
                <button type="button" onclick="applyRoadsidePreset('BREAKDOWN_TOW', 'Emergency Roadside Mechanic / Tow', 400)" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 transition">
                    🛠️ Emergency Breakdown / Cable
                </button>
                <button type="button" onclick="applyRoadsidePreset('EMERGENCY_RESCUE', 'Dead Battery / Rescue Swap', 300)" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition">
                    🔋 Emergency Rescue
                </button>
            </div>

            <!-- Collapsible Log Incident Form -->
            <div id="add-roadside-incident-drawer" class="hidden p-4 rounded-2xl bg-rose-50/50 dark:bg-slate-950/90 border border-rose-300 dark:border-rose-800 space-y-3">
                <form action="/rider/incidents/create" method="POST" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
                    <div>
                        <label class="block text-[10px] font-bold text-gray-500 mb-0.5">Incident Type</label>
                        <select name="incident_type" id="roadside_incident_type_select" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white">
                            <option value="PUNCTURE_TIRE">🛞 Puncture / Tire</option>
                            <option value="KANJO_POLICE_FINE">🚓 Kanjo / Traffic Fine</option>
                            <option value="BREAKDOWN_TOW">🛠️ Breakdown / Tow</option>
                            <option value="EMERGENCY_RESCUE">🔋 Emergency Rescue</option>
                            <option value="OTHER">⚠️ Other Road Leak</option>
                        </select>
                    </div>
                    <div class="lg:col-span-2">
                        <label class="block text-[10px] font-bold text-gray-500 mb-0.5">What Happened?</label>
                        <input type="text" name="title" id="roadside_incident_title_input" placeholder="e.g. Rear wheel puncture on Waiyaki Way" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-bold text-gray-900 dark:text-white" required>
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold text-gray-500 mb-0.5">Cost / Leak (Ksh)</label>
                        <input type="number" step="any" min="1" name="amount" id="roadside_incident_amount_input" placeholder="e.g. 200" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-black text-rose-600 dark:text-rose-400" required>
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold text-gray-500 mb-0.5">Deduct Account (Opt)</label>
                        <select name="account_id" class="w-full p-2 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-xl font-semibold text-gray-900 dark:text-white">
                            <option value="">-- Log Only --</option>
                            ${accounts.map((a: any) => `<option value="${a.id}">${a.name}</option>`).join('')}
                        </select>
                    </div>
                    <div class="flex items-end gap-1.5">
                        <input type="hidden" name="date" value="${today}">
                        <input type="hidden" name="bike_plate" value="${escapeHtml(active_bike ? active_bike.plate_number : '')}">
                        <button type="submit" class="w-full py-2 bg-rose-600 hover:bg-rose-700 text-white font-extrabold rounded-xl transition">
                            💾 Save Leak
                        </button>
                    </div>
                </form>
            </div>

            <!-- Incidents List -->
            ${(roadside_incidents || []).length === 0 ? `
            <div class="p-4 text-center rounded-2xl bg-gray-50/70 dark:bg-gray-800/40 border border-dashed border-gray-200 dark:border-gray-800 text-xs text-gray-500">
                🛡️ Zero roadside incidents or fines logged! Use the 1-tap presets above if a puncture, fine, or breakdown happens on the road.
            </div>
            ` : `
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                ${(roadside_incidents || []).slice(0, 9).map((inc: any) => {
                    const icon = inc.incident_type === 'PUNCTURE_TIRE' ? '🛞' : inc.incident_type === 'KANJO_POLICE_FINE' ? '🚓' : inc.incident_type === 'BREAKDOWN_TOW' ? '🛠️' : '🚨';
                    return `
                    <div class="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2 text-xs">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="text-lg shrink-0">${icon}</span>
                            <div class="min-w-0">
                                <p class="font-bold text-gray-900 dark:text-white truncate">${escapeHtml(inc.title)}</p>
                                <p class="text-[10px] text-gray-400">${escapeHtml(inc.date)}${inc.bike_plate ? ` • ${escapeHtml(inc.bike_plate)}` : ''}</p>
                            </div>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            <span class="font-black text-rose-600 dark:text-rose-400">-Ksh ${(Number(inc.amount) || 0).toLocaleString()}</span>
                            <form action="/rider/incidents/delete/${escapeHtml(inc.id)}" method="POST" class="inline">
                                <button type="submit" class="text-gray-400 hover:text-rose-500 font-bold">✕</button>
                            </form>
                        </div>
                    </div>`;
                }).join('')}
            </div>
            `}
        </div>`;
        })()}

        <!-- Shift History Log Table & Mobile Feed with 5-Row Pagination -->
        <div id="shift-history-card" class="bg-white dark:bg-gray-900 rounded-3xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden space-y-2">
            <div class="p-5 sm:p-6 border-b dark:border-gray-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div class="flex items-center gap-2">
                    <h3 class="font-bold text-gray-900 dark:text-white text-base">Shift History & Working Hour Yields</h3>
                    <span class="text-xs font-bold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
                        ${rider_logs.length} Shifts
                    </span>
                </div>

                <!-- Power System Filter Pills -->
                <div class="flex items-center gap-1 bg-gray-100 dark:bg-gray-800/80 p-1 rounded-xl text-xs font-semibold self-start sm:self-auto flex-wrap">
                    <button type="button" onclick="setShiftFilter('ALL')" id="shift-filter-btn-ALL" class="shift-filter-btn px-2.5 py-1 rounded-lg bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-xs font-bold transition cursor-pointer">
                        All (${rider_logs.length})
                    </button>
                    <button type="button" onclick="setShiftFilter('ELECTRIC')" id="shift-filter-btn-ELECTRIC" class="shift-filter-btn px-2.5 py-1 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition cursor-pointer">
                        Electric EV (${rider_logs.filter((l: any) => l.power_type === 'ELECTRIC').length})
                    </button>
                    <button type="button" onclick="setShiftFilter('PETROL')" id="shift-filter-btn-PETROL" class="shift-filter-btn px-2.5 py-1 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition cursor-pointer">
                        Petrol / ICE (${rider_logs.filter((l: any) => l.power_type !== 'ELECTRIC').length})
                    </button>
                </div>
            </div>

            ${unsynced_shifts_count > 0 ? `
            <div class="mx-4 sm:mx-6 mt-3 p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 text-xs">
                <div class="text-amber-900 dark:text-amber-200 font-semibold">
                    <strong class="font-black">⚠️ ${unsynced_shifts_count} shift${unsynced_shifts_count === 1 ? '' : 's'} not yet posted to Finance Hub &amp; ${escapeHtml(savingsAccountName)}.</strong>
                    <span class="block text-[11px] opacity-90">Tap once to create Finance transactions and credit your account balance safely (idempotent — won't double-count).</span>
                </div>
                <form action="/rider/logs/sync-all" method="POST" class="shrink-0">
                    <button type="submit" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black text-xs shadow-sm transition cursor-pointer">
                        🔄 Sync ${unsynced_shifts_count} Unsynced Shift${unsynced_shifts_count === 1 ? '' : 's'} to Finance Hub &amp; ${escapeHtml(savingsAccountName)}
                    </button>
                </form>
            </div>
            ` : ''}

            ${(() => {
                const totalShifts = rider_logs.length;
                const shiftLimit = 5;

                const formatChannelBadge = (ch: string) => {
                    if (!ch || ch === 'ALL') return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">🌐 Blended</span>';
                    const up = String(ch).toUpperCase();
                    if (up.includes('GLOVO')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">🛵 Glovo Delivery</span>';
                    if (up.includes('UBER_DELIVERY')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">🛵 Uber Delivery</span>';
                    if (up.includes('BOLT_DELIVERY')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800">🛵 Bolt Delivery</span>';
                    if (up.includes('FARAS_CAR')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-cyan-100 dark:bg-cyan-950 text-cyan-800 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800">🚗 Faras Car</span>';
                    if (up.includes('FARAS_BODA')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-cyan-100 dark:bg-cyan-950 text-cyan-800 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800">🛵 Faras Boda</span>';
                    if (up.includes('YEGO_CAR')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800">🚗 Yego Car</span>';
                    if (up.includes('YEGO_BODA')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800">🛵 Yego Boda</span>';
                    if (up.includes('UBER_CAR')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">🚗 Uber Car</span>';
                    if (up.includes('BOLT_CAR')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800">🚗 Bolt Car</span>';
                    if (up.includes('UBER_BODA')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">🛵 Uber Boda</span>';
                    if (up.includes('BOLT_BODA')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800">🛵 Bolt Boda</span>';
                    if (up.includes('LITTLE') || up.includes('INDRIVE')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">🚕 Little / inDrive</span>';
                    if (up.includes('BODA')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800">🛵 Stage Boda</span>';
                    if (up.includes('PRIVATE')) return '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700">💼 Private Fares</span>';
                    return `<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300">${ch}</span>`;
                };

                if (totalShifts === 0) {
                    return `
                    <div class="p-8 text-center text-gray-400">
                        <p class="text-xs">No shift records logged yet. Log your first shift above!</p>
                    </div>`;
                }

                return `
                <!-- Mobile Feed (Phone View: compact cards, max 5 per page) -->
                <div id="shift-mobile-container" class="block sm:hidden p-4 space-y-2.5">
                    ${rider_logs.map((l: any, idx: number) => {
                        const totalShiftExpenses = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
                        const netShiftRemittance = Number(l.total_earned || 0) - totalShiftExpenses;
                        const hrYield = Math.round(Number(l.total_earned) / (Number(l.shift_hours) || 1));
                        const isElectric = l.power_type === 'ELECTRIC';
                        const isHidden = idx >= shiftLimit;
                        return `
                        <div class="shift-item shift-mobile-item p-3.5 bg-gray-50 dark:bg-gray-800/60 hover:bg-gray-100/70 dark:hover:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-800 space-y-2.5 transition ${isHidden ? 'hidden' : ''}" data-power-type="${isElectric ? 'ELECTRIC' : 'PETROL'}">
                            <div class="flex items-center justify-between gap-2">
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    <span class="font-bold text-xs text-gray-900 dark:text-white">${l.date}</span>
                                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300">
                                        ⏰ ${l.start_time || '11:00'}–${l.end_time || '22:00'} (${l.shift_hours}h)
                                    </span>
                                    ${formatChannelBadge(l.channel || '')}
                                </div>
                                <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${isElectric ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'} shrink-0">
                                    ${isElectric ? `🔋 ${l.fuel_station || 'SPIRO'}` : `⛽ ${l.fuel_station || 'RUBIS'}`}
                                </span>
                            </div>

                            <div class="grid grid-cols-3 gap-2 p-2.5 bg-white dark:bg-gray-900/80 rounded-xl border border-gray-100 dark:border-gray-800/60 text-center">
                                <div>
                                    <p class="text-[9px] text-gray-400 uppercase font-semibold">Yield</p>
                                    <p class="text-xs font-black text-amber-600 dark:text-amber-400 mt-0.5">⚡ Ksh ${hrYield.toLocaleString()}/h</p>
                                </div>
                                <div>
                                    <p class="text-[9px] text-gray-400 uppercase font-semibold">Gross</p>
                                    <p class="text-xs font-black text-emerald-600 dark:text-emerald-400 mt-0.5 convertible-amount" data-kes="${l.total_earned}">+Ksh ${(Number(l.total_earned) || 0).toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
                                </div>
                                <div>
                                    <p class="text-[9px] text-gray-400 uppercase font-semibold">Net Profit</p>
                                    <p class="text-xs font-black text-blue-600 dark:text-blue-400 mt-0.5 convertible-amount" data-kes="${netShiftRemittance}">Ksh ${netShiftRemittance.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
                                </div>
                            </div>

                            ${totalShiftExpenses > 0 ? `
                            <div class="flex items-center justify-between text-[10px] text-gray-500 dark:text-gray-400 px-1">
                                <span>Expenses: <strong class="text-rose-500 font-bold">-Ksh ${totalShiftExpenses.toLocaleString()}</strong></span>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${Number(l.fuel_cost || 0) > 0 ? `<span class="bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded">⛽ ${l.fuel_cost}</span>` : ''}
                                    ${Number(l.food_spent || 0) > 0 ? `<span class="bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 px-1.5 py-0.5 rounded">🍲 ${l.food_spent}</span>` : ''}
                                    ${Number(l.airtime_spent || 0) > 0 ? `<span class="bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 px-1.5 py-0.5 rounded">📱 ${l.airtime_spent}</span>` : ''}
                                </div>
                            </div>
                            ` : ''}

                            <div class="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-gray-100 dark:border-gray-800/60">
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${l.finance_synced
                                      ? `<span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">✅ Synced${l.synced_account_name ? ' • ' + escapeHtml(l.synced_account_name) : ''}</span>`
                                      : `<form action="/rider/logs/sync/${escapeHtml(l.id)}" method="POST" class="inline"><button type="submit" class="px-2 py-0.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-full text-[10px] font-black transition active:scale-95 cursor-pointer">🔄 Sync to Finance</button></form>`}
                                    <button type="button" onclick="document.getElementById('shift-edit-date-m-${escapeHtml(String(l.id || '').replace(/[^a-zA-Z0-9_-]/g, ''))}')?.classList.toggle('hidden')" class="px-2 py-0.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 rounded-lg text-[10px] font-bold transition active:scale-95">
                                        ✏️ Date
                                    </button>
                                    <button type="button" onclick="shareStintWhatsApp('${escapeHtml(String(l.date || '').replace(/['\\]/g, ''))}', '${escapeHtml(String(l.start_time || '11:00').replace(/['\\]/g, ''))}', '${escapeHtml(String(l.end_time || '22:00').replace(/['\\]/g, ''))}', ${Number(l.shift_hours) || 8}, ${Number(l.trips_completed) || 0}, ${Number(l.total_earned) || 0}, ${Number(l.fuel_cost) || 0}, ${Number(l.food_spent) || 0}, ${Number(l.airtime_spent) || 0}, ${Number(l.misc_expenses) || 0}, ${Number(netShiftRemittance) || 0}, '${escapeHtml(String(l.power_type || 'PETROL').replace(/['\\]/g, ''))}', '${escapeHtml(String(active_bike ? active_bike.plate_number : '').replace(/['\\]/g, ''))}')" class="px-2.5 py-1 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 rounded-lg text-xs font-bold transition flex items-center gap-1 active:scale-95">
                                        <span>📲 Share Stint</span>
                                    </button>
                                </div>
                                <form action="/rider/logs/delete/${escapeHtml(l.id)}" method="POST" onsubmit="return confirm('Delete shift log?');">
                                    <button type="submit" class="text-rose-400 hover:text-rose-600 font-bold text-xs p-1">Delete ✕</button>
                                </form>
                            </div>
                            <form id="shift-edit-date-m-${escapeHtml(String(l.id || '').replace(/[^a-zA-Z0-9_-]/g, ''))}" action="/rider/logs/update-date/${escapeHtml(l.id)}" method="POST" class="hidden flex items-center gap-1.5 pt-1.5 border-t border-dashed border-indigo-200 dark:border-indigo-900">
                                <input type="date" name="date" value="${escapeHtml(String(l.date || '').slice(0, 10))}" class="flex-1 p-1.5 bg-white dark:bg-gray-900 border border-indigo-300 dark:border-indigo-700 rounded-lg text-xs font-bold text-gray-900 dark:text-white" required>
                                <button type="submit" class="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[10px] font-black transition active:scale-95">Save Date</button>
                            </form>
                        </div>`;
                    }).join('')}
                </div>

                <!-- Desktop Table View (Tablet & Laptop/Desktop) -->
                <div id="shift-desktop-container" class="hidden sm:block overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
                    <table class="w-full text-left text-xs">
                        <thead class="bg-gray-50 dark:bg-gray-800/60 uppercase text-gray-400 text-[10px]">
                            <tr>
                                <th class="p-4">Date</th>
                                <th class="p-4">Shift &amp; Platform</th>
                                <th class="p-4">Power &amp; Station</th>
                                <th class="p-4">Hourly Yield</th>
                                <th class="p-4">Gross Earned</th>
                                <th class="p-4">Energy &amp; Upkeep</th>
                                <th class="p-4">Net Remittance</th>
                                <th class="p-4 text-center">Action</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y dark:divide-gray-800">
                            ${rider_logs.map((l: any, idx: number) => {
                                const totalShiftExpenses = Number(l.fuel_cost || 0) + Number(l.food_spent || 0) + Number(l.airtime_spent || 0) + Number(l.misc_expenses || 0) + Number(l.maintenance_cost || 0);
                                const netShiftRemittance = Number(l.total_earned || 0) - totalShiftExpenses;
                                const isElectric = l.power_type === 'ELECTRIC';
                                const isHidden = idx >= shiftLimit;
                                return `
                            <tr class="shift-item shift-desktop-item hover:bg-gray-50 dark:hover:bg-gray-800/40 transition ${isHidden ? 'hidden' : ''}" data-power-type="${isElectric ? 'ELECTRIC' : 'PETROL'}">
                                <td class="p-4 font-medium">
                                    <div class="flex items-center gap-1.5">
                                        <span>${escapeHtml(String(l.date || '').slice(0, 10))}</span>
                                        <button type="button" onclick="document.getElementById('shift-edit-date-d-${escapeHtml(String(l.id || '').replace(/[^a-zA-Z0-9_-]/g, ''))}')?.classList.toggle('hidden')" title="Change shift date" class="text-[10px] text-indigo-600 dark:text-indigo-400 hover:underline font-bold">✏️</button>
                                    </div>
                                    <form id="shift-edit-date-d-${escapeHtml(String(l.id || '').replace(/[^a-zA-Z0-9_-]/g, ''))}" action="/rider/logs/update-date/${escapeHtml(l.id)}" method="POST" class="hidden flex items-center gap-1 mt-1.5">
                                        <input type="date" name="date" value="${escapeHtml(String(l.date || '').slice(0, 10))}" class="p-1 bg-white dark:bg-gray-900 border border-indigo-300 dark:border-indigo-700 rounded-md text-[11px] font-bold text-gray-900 dark:text-white" required>
                                        <button type="submit" class="px-2 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-md text-[10px] font-black transition">Save</button>
                                    </form>
                                </td>
                                <td class="p-4">
                                    <div class="flex flex-col gap-1 items-start">
                                        <span class="px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 font-bold whitespace-nowrap">
                                            ⏰ ${escapeHtml(l.start_time || '11:00')} – ${escapeHtml(l.end_time || '22:00')} (${Number(l.shift_hours)}h)
                                        </span>
                                        <div>${formatChannelBadge(l.channel || '')}</div>
                                    </div>
                                </td>
                                <td class="p-4">
                                    <span class="px-2 py-0.5 rounded-full font-bold text-[10px] ${isElectric ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}">
                                        ${isElectric ? `🔋 ${escapeHtml(l.fuel_station || 'SPIRO')}` : `⛽ ${escapeHtml(l.fuel_station || 'RUBIS')}`}
                                    </span>
                                </td>
                                <td class="p-4 font-bold text-amber-600 dark:text-amber-400">
                                    ⚡ <span class="convertible-amount" data-kes="${Math.round(Number(l.total_earned) / (Number(l.shift_hours) || 1))}">Ksh ${(Math.round(Number(l.total_earned) / (Number(l.shift_hours) || 1))).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>/hr
                                </td>
                                <td class="p-4 font-bold text-emerald-600 dark:text-emerald-400 convertible-amount" data-kes="${l.total_earned}">Ksh ${(Number(l.total_earned) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                                <td class="p-4 text-rose-500 font-medium">
                                    <div class="font-bold convertible-amount" data-kes="${totalShiftExpenses}">
                                        Ksh ${totalShiftExpenses.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                                    </div>
                                    <div class="text-[10px] text-gray-500 dark:text-gray-400 mt-0.5 flex flex-wrap gap-1">
                                        ${Number(l.fuel_cost || 0) > 0 ? `<span>⛽ ${l.fuel_cost}</span>` : ''}
                                        ${Number(l.food_spent || 0) > 0 ? `<span>🍲 ${l.food_spent}</span>` : ''}
                                        ${Number(l.airtime_spent || 0) > 0 ? `<span>📱 ${l.airtime_spent}</span>` : ''}
                                        ${Number(l.misc_expenses || 0) > 0 ? `<span>🛠️ ${l.misc_expenses}</span>` : ''}
                                    </div>
                                </td>
                                <td class="p-4 font-extrabold text-blue-600 dark:text-blue-400 convertible-amount" data-kes="${netShiftRemittance}">Ksh ${netShiftRemittance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                                <td class="p-4 text-center">
                                    <div class="flex flex-col items-center gap-1">
                                        ${l.finance_synced
                                          ? `<span class="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 whitespace-nowrap">✅ Synced${l.synced_account_name ? ' • ' + escapeHtml(l.synced_account_name) : ''}</span>`
                                          : `<form action="/rider/logs/sync/${escapeHtml(l.id)}" method="POST" class="inline"><button type="submit" class="px-2 py-0.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-full text-[9px] font-black transition active:scale-95 whitespace-nowrap cursor-pointer">🔄 Sync to Finance</button></form>`}
                                        <div class="flex items-center justify-center gap-1.5">
                                            <button type="button" onclick="shareStintWhatsApp('${escapeHtml(String(l.date || '').replace(/['\\]/g, ''))}', '${escapeHtml(String(l.start_time || '11:00').replace(/['\\]/g, ''))}', '${escapeHtml(String(l.end_time || '22:00').replace(/['\\]/g, ''))}', ${Number(l.shift_hours) || 8}, ${Number(l.trips_completed) || 0}, ${Number(l.total_earned) || 0}, ${Number(l.fuel_cost) || 0}, ${Number(l.food_spent) || 0}, ${Number(l.airtime_spent) || 0}, ${Number(l.misc_expenses) || 0}, ${Number(netShiftRemittance) || 0}, '${escapeHtml(String(l.power_type || 'PETROL').replace(/['\\]/g, ''))}', '${escapeHtml(String(active_bike ? active_bike.plate_number : '').replace(/['\\]/g, ''))}')" class="p-1.5 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900 text-emerald-600 dark:text-emerald-400 rounded-lg text-xs font-bold transition active:scale-95 shadow-2xs" title="Share Stint to WhatsApp">
                                                <span>📲</span>
                                            </button>
                                            <form action="/rider/logs/delete/${escapeHtml(l.id)}" method="POST" onsubmit="return confirm('Delete shift log?');">
                                                <button type="submit" class="text-rose-500 hover:text-rose-700 font-bold p-1 text-xs">Delete</button>
                                            </form>
                                        </div>
                                    </div>
                                </td>
                            </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>

                <!-- Shift Pagination Controls (5 per page) -->
                <div id="shift-pagination-controls" class="p-4 sm:p-5 border-t border-gray-100 dark:border-gray-800/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs ${totalShifts <= shiftLimit ? 'hidden' : ''}">
                    <div class="flex items-center gap-2 text-gray-500 dark:text-gray-400 text-xs text-center sm:text-left">
                        <span>Showing <span id="shift-visible-range" class="font-bold text-gray-800 dark:text-gray-200">${totalShifts === 0 ? '0' : `1–${Math.min(shiftLimit, totalShifts)}`}</span> of <span id="shift-total-filtered-count" class="font-bold text-gray-800 dark:text-gray-200">${totalShifts}</span> shifts</span>
                        <span class="text-gray-300 dark:text-gray-600">•</span>
                        <span id="shift-page-info" class="font-semibold text-blue-600 dark:text-blue-400">Page 1 of ${Math.max(1, Math.ceil(totalShifts / shiftLimit))}</span>
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap justify-center">
                        <button type="button" id="shift-prev-btn" onclick="shiftPrevPage()" class="px-3 py-1.5 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold rounded-xl transition flex items-center gap-1 active:scale-95 cursor-pointer opacity-40 cursor-not-allowed" disabled>
                            <span>‹ Prev</span>
                        </button>
                        <div id="shift-pagination-pages" class="flex items-center gap-1 flex-wrap">
                            ${Array.from({ length: Math.ceil(totalShifts / shiftLimit) }).map((_, i) => {
                                const pageNum = i + 1;
                                const isActive = pageNum === 1;
                                return `<button type="button" onclick="shiftGoToPage(${pageNum})" class="w-8 h-8 rounded-xl text-xs font-bold transition flex items-center justify-center cursor-pointer ${isActive ? 'bg-blue-600 text-white shadow-xs' : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'}">${pageNum}</button>`;
                            }).join('')}
                        </div>
                        <button type="button" id="shift-next-btn" onclick="shiftNextPage()" class="px-3 py-1.5 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold rounded-xl transition flex items-center gap-1 active:scale-95 cursor-pointer ${totalShifts <= shiftLimit ? 'opacity-40 cursor-not-allowed' : ''}" ${totalShifts <= shiftLimit ? 'disabled' : ''}>
                            <span>Next ›</span>
                        </button>
                    </div>
                </div>
                `;
            })()}
        </div>

        <!-- 🗑️ System Data Management & Clean Slate Reset -->
        <div class="bg-white dark:bg-gray-900 rounded-3xl p-5 sm:p-6 shadow-xs border border-gray-100 dark:border-gray-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
                <h3 class="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
                    <span>⚙️</span>
                    <span>Fleet Data Management &amp; Clean Slate Reset</span>
                </h3>
                <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Export your shift records to CSV or wipe all records to start completely afresh.</p>
            </div>
            <div class="flex flex-wrap items-center gap-3 w-full sm:w-auto">
                <a href="/rider/export/csv" class="flex-1 sm:flex-initial justify-center px-4 py-2.5 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 text-xs font-semibold rounded-xl transition flex items-center gap-1.5 active:scale-95">
                    <span>📥 Backup Shifts CSV</span>
                </a>
                <form action="/system/reset-data" method="POST" class="flex-1 sm:flex-initial" onsubmit="return confirm('⚠️ WARNING: This will permanently wipe all shifts, transactions, accounts, debts, bills, and odometer records so you can start completely clean. Are you sure?');">
                    <input type="hidden" name="return_to" value="/rider">
                    <button type="submit" class="w-full justify-center px-4 py-2.5 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-semibold rounded-xl transition flex items-center gap-1.5 active:scale-95 cursor-pointer">
                        <span>🗑️ Reset &amp; Clear All Data</span>
                    </button>
                </form>
            </div>
        </div>

    </main>

    <!-- 📄 Digital Glovebox Lightbox Modal (Full-Screen Roadside Document Viewer) -->
    <div id="doc-glovebox-modal" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-5 overflow-y-auto">
        <div class="bg-white dark:bg-gray-900 rounded-3xl p-5 sm:p-6 max-w-2xl w-full shadow-2xl border border-gray-200 dark:border-gray-800 space-y-4 my-auto">
            <div class="flex justify-between items-center border-b dark:border-gray-800 pb-3 gap-2">
                <div class="flex items-center space-x-2.5 min-w-0">
                    <span class="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950 text-amber-600 dark:text-amber-400 flex items-center justify-center text-xl shrink-0">📄</span>
                    <div class="min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">Digital Glovebox</span>
                        </div>
                        <h3 id="glovebox-modal-title" class="font-extrabold text-gray-900 dark:text-white text-base truncate">Document Copy</h3>
                    </div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <a id="glovebox-download-btn" href="#" download="document.jpg" class="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 text-xs font-bold transition flex items-center gap-1 active:scale-95 border border-indigo-200 dark:border-indigo-800">
                        <span>📥 Download</span>
                    <span class="text-base font-bold text-blue-600">2</span>
                    <p>Scroll down and tap <strong>"Add to Home Screen" ➕</strong>.</p>
                </div>
                <div class="flex items-start space-x-3 bg-gray-50 dark:bg-gray-800/60 p-3 rounded-xl">
                    <span class="text-base font-bold text-blue-600">3</span>
                    <p>Tap <strong>"Add"</strong> in the top-right corner to finish installing!</p>
                </div>
            </div>
            <button onclick="document.getElementById('ios-install-modal').classList.add('hidden')" class="w-full py-2.5 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold text-xs rounded-xl transition">
                Got It
            </button>
        </div>
    </div>

    <!-- Universal Profile Switcher Modal -->
    <div id="profile-switcher-modal" class="hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
        <div class="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div class="flex justify-between items-center border-b border-gray-100 dark:border-gray-800 pb-3">
                <div>
                    <h3 class="font-extrabold text-base text-gray-900 dark:text-white">Choose Your Finatrack Profile</h3>
                    <p class="text-xs text-gray-500">Switch between profiles anytime. All accounts, goals &amp; wealth data stay unified!</p>
                </div>
                <button type="button" onclick="closeProfileModal()" class="text-gray-400 hover:text-gray-600">✕</button>
            </div>

            <div class="grid grid-cols-1 gap-2.5 text-xs">
                <!-- 1. Rider Mode -->
                <form action="/profile/switch" method="POST">
                    <input type="hidden" name="profile_mode" value="RIDER">
                    <button type="submit" class="w-full p-3.5 rounded-2xl border ${activeProfileMode === 'RIDER' ? 'border-2 border-blue-500 bg-blue-50/60 dark:bg-blue-950/40' : 'border-gray-200 dark:border-gray-800 hover:border-blue-500 bg-white dark:bg-gray-800/80 hover:bg-blue-50/50 dark:hover:bg-blue-950/40'} text-left transition flex items-center justify-between group active:scale-98">
                        <div class="flex items-center space-x-3">
                            <span class="text-2xl p-2 bg-blue-100 dark:bg-blue-950 rounded-xl">🛵</span>
                            <div>
                                <span class="font-bold text-sm text-gray-900 dark:text-white block group-hover:text-blue-600">Mobility &amp; Rider Mode ${activeProfileMode === 'RIDER' ? '<span class="text-xs text-blue-600 font-extrabold ml-1">(Active)</span>' : ''}</span>
                                <span class="text-gray-500 dark:text-gray-400">Kilometers, Fuel, CPK &amp; 23:50 Shift Closeout Ritual</span>
                            </div>
                        </div>
                        <span class="text-blue-600 font-extrabold text-xs">${activeProfileMode === 'RIDER' ? '✓ Active' : 'Switch →'}</span>
                    </button>
                </form>

                <!-- 2. Mama Mboga Mode -->
                <form action="/profile/switch" method="POST">
                    <input type="hidden" name="profile_mode" value="TRADER">
                    <button type="submit" class="w-full p-3.5 rounded-2xl border ${activeProfileMode === 'TRADER' ? 'border-2 border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/40' : 'border-gray-200 dark:border-gray-800 hover:border-emerald-500 bg-white dark:bg-gray-800/80 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/40'} text-left transition flex items-center justify-between group active:scale-98">
                        <div class="flex items-center space-x-3">
                            <span class="text-2xl p-2 bg-emerald-100 dark:bg-emerald-950 rounded-xl">🥬</span>
                            <div>
                                <span class="font-bold text-sm text-gray-900 dark:text-white block group-hover:text-emerald-600">Mama Mboga &amp; Micro-Shop ${activeProfileMode === 'TRADER' ? '<span class="text-xs text-emerald-600 font-extrabold ml-1">(Active)</span>' : ''}</span>
                                <span class="text-gray-500 dark:text-gray-400">Marikiti Soko Restock, Kanjo Fees &amp; Daftari ya Mkopo</span>
                            </div>
                        </div>
                        <span class="text-emerald-600 font-extrabold text-xs">${activeProfileMode === 'TRADER' ? '✓ Active' : 'Switch →'}</span>
                    </button>
                </form>

                <!-- 3. Salaried Mode -->
                <form action="/profile/switch" method="POST">
                    <input type="hidden" name="profile_mode" value="SALARIED">
                    <button type="submit" class="w-full p-3.5 rounded-2xl border ${activeProfileMode === 'SALARIED' ? 'border-2 border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/40' : 'border-gray-200 dark:border-gray-800 hover:border-indigo-500 bg-white dark:bg-gray-800/80 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/40'} text-left transition flex items-center justify-between group active:scale-98">
                        <div class="flex items-center space-x-3">
                            <span class="text-2xl p-2 bg-indigo-100 dark:bg-indigo-950 rounded-xl">💼</span>
                            <div>
                                <span class="font-bold text-sm text-gray-900 dark:text-white block group-hover:text-indigo-600">Salaried &amp; Professional ${activeProfileMode === 'SALARIED' ? '<span class="text-xs text-indigo-600 font-extrabold ml-1">(Active)</span>' : ''}</span>
                                <span class="text-gray-500 dark:text-gray-400">Monthly Payday Waterfall &amp; Salary Runway Pacing</span>
                            </div>
                        </div>
                        <span class="text-indigo-600 font-extrabold text-xs">${activeProfileMode === 'SALARIED' ? '✓ Active' : 'Switch →'}</span>
                    </button>
                </form>
            </div>
        </div>
    </div>

    <!-- 📱 Native Mobile Bottom App Dock -->
    <nav class="fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-slate-950/95 backdrop-blur-xl border-t border-gray-200 dark:border-gray-800/80 px-4 py-2 flex justify-around items-center sm:hidden shadow-lg safe-area-bottom">
        <a href="/" class="flex flex-col items-center gap-0.5 text-gray-500 dark:text-gray-400 hover:text-emerald-500 active:scale-90 transition-transform font-medium">
            <span class="text-xl">⚡</span>
            <span class="text-[10px] tracking-tight">Finance</span>
        </a>
        <a href="/rider" class="flex flex-col items-center gap-0.5 text-blue-600 dark:text-blue-400 font-bold active:scale-90 transition-transform">
            <span class="text-xl">🛵</span>
            <span class="text-[10px] tracking-tight">Rider</span>
        </a>
        <a href="#shift-log-card" class="flex flex-col items-center gap-0.5 text-gray-500 dark:text-gray-400 hover:text-blue-500 active:scale-90 transition-transform font-medium">
            <span class="text-xl">⏱️</span>
            <span class="text-[10px] tracking-tight">Shift Log</span>
        </a>
        <a href="/#waterfall-card" class="flex flex-col items-center gap-0.5 text-gray-500 dark:text-gray-400 hover:text-indigo-500 active:scale-90 transition-transform font-medium">
            <span class="text-xl">🌊</span>
            <span class="text-[10px] tracking-tight">Split</span>
        </a>
        <button type="button" onclick="openProfileModal()" class="flex flex-col items-center gap-0.5 text-gray-500 dark:text-gray-400 hover:text-purple-500 active:scale-90 transition-transform font-medium">
            <span class="text-xl">🔄</span>
            <span class="text-[10px] tracking-tight">Profile</span>
        </button>
    </nav>

    <!-- 🔢 4-Digit Quick PIN (Roadside Helper Unlock & Setup) Modal -->
    <div id="rider-pin-modal" class="hidden fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4">
        <div class="bg-slate-900 border border-indigo-500/40 rounded-3xl max-w-sm w-full p-6 space-y-4 text-white shadow-2xl relative">
            <button type="button" onclick="closeRiderPinModal()" id="rider-pin-close-btn" class="absolute top-4 right-4 text-gray-400 hover:text-white text-xs font-bold px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700">
                ✕
            </button>

            <div class="text-center space-y-1">
                <div class="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 text-2xl">
                    🔢
                </div>
                <h3 id="rider-pin-title" class="text-lg font-extrabold text-white">4-Digit Quick PIN</h3>
                <p id="rider-pin-subtitle" class="text-xs text-slate-400">Unlock your Finatrack account in 2 seconds. Master Email + Password stays protected.</p>
            </div>

            <!-- Mode Switcher: Lock Keypad vs Set/Change PIN -->
            <div class="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800 text-xs font-bold">
                <button type="button" id="tab-pin-keypad" onclick="switchRiderPinTab('keypad')" class="py-1.5 rounded-lg bg-indigo-600 text-white transition">🔒 Quick Lock Keypad</button>
                <button type="button" id="tab-pin-setup" onclick="switchRiderPinTab('setup')" class="py-1.5 rounded-lg text-slate-400 hover:text-white transition">⚙️ Set / Confirm PIN</button>
            </div>

            <!-- Panel A: Big Numeric Keypad Lock Screen -->
            <div id="rider-pin-keypad-panel" class="space-y-4 text-center">
                <div class="flex items-center justify-center gap-4 my-3" id="rider-pin-dots">
                    <div class="r-pin-dot w-4 h-4 rounded-full border-2 border-indigo-400/60 bg-slate-950 transition-all"></div>
                    <div class="r-pin-dot w-4 h-4 rounded-full border-2 border-indigo-400/60 bg-slate-950 transition-all"></div>
                    <div class="r-pin-dot w-4 h-4 rounded-full border-2 border-indigo-400/60 bg-slate-950 transition-all"></div>
                    <div class="r-pin-dot w-4 h-4 rounded-full border-2 border-indigo-400/60 bg-slate-950 transition-all"></div>
                </div>

                <div id="rider-pin-error" class="hidden px-3 py-1.5 rounded-lg bg-rose-950/80 border border-rose-500/40 text-rose-300 text-xs font-bold"></div>
                <button type="button" id="rider-biometric-unlock-btn" onclick="triggerRiderBiometricUnlock()" class="${has_biometric ? '' : 'hidden'} w-full py-2.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-black text-xs shadow-lg transition active:scale-95 flex items-center justify-center gap-2">
                    <span class="text-base">👆</span> Unlock with Fingerprint
                </button>
                ${!has_biometric ? `
                <button type="button" onclick="switchRiderPinTab('setup')" class="w-full py-2 rounded-xl bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-500/40 text-emerald-300 text-[11px] font-extrabold transition">
                    👆 Set up 1-Touch Fingerprint Unlock →
                </button>` : ''}

                <div class="grid grid-cols-3 gap-2.5 select-none">
                    <button type="button" onclick="pressRiderPin('1')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">1</button>
                    <button type="button" onclick="pressRiderPin('2')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">2</button>
                    <button type="button" onclick="pressRiderPin('3')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">3</button>
                    <button type="button" onclick="pressRiderPin('4')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">4</button>
                    <button type="button" onclick="pressRiderPin('5')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">5</button>
                    <button type="button" onclick="pressRiderPin('6')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">6</button>
                    <button type="button" onclick="pressRiderPin('7')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">7</button>
                    <button type="button" onclick="pressRiderPin('8')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">8</button>
                    <button type="button" onclick="pressRiderPin('9')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">9</button>
                    <button type="button" onclick="clearRiderPin()" class="py-3.5 rounded-2xl bg-slate-950 hover:bg-slate-800 text-slate-400 text-xs font-extrabold border border-slate-800">CLR</button>
                    <button type="button" onclick="pressRiderPin('0')" class="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 active:bg-indigo-600 text-white text-xl font-black border border-slate-700 shadow">0</button>
                    <button type="button" onclick="backspaceRiderPin()" class="py-3.5 rounded-2xl bg-slate-950 hover:bg-slate-800 text-amber-400 text-base font-extrabold border border-slate-800">⌫</button>
                </div>

                <div class="pt-2 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
                    <span id="rider-pin-strikes-info">3 wrong tries → Master password</span>
                    <a href="/login?pin_fallback=1&redirect_to=/rider" class="text-indigo-400 hover:underline font-bold">Use Master Password</a>
                </div>
            </div>

            <!-- Panel B: Set, Confirm, & Save 4-Digit PIN -->
            <div id="rider-pin-setup-panel" class="hidden space-y-3">
                <form action="/auth/pin/set" method="POST" onsubmit="return saveRiderPinLocal(event)" class="space-y-3.5">
                    <input type="hidden" name="redirect_to" value="/rider">
                    <div>
                        <label class="block text-xs font-bold text-indigo-300 mb-1">1. Choose 4-Digit PIN</label>
                        <input type="password" inputmode="numeric" pattern="\\d{4}" maxlength="4" name="pin" id="new-rider-pin-input" placeholder="••••" required oninput="validatePinSetupMatch()" class="w-full p-2.5 bg-slate-950 border border-indigo-500/50 rounded-xl text-center text-xl font-black tracking-[0.4em] text-white focus:outline-none focus:border-indigo-400">
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-indigo-300 mb-1">2. Confirm 4-Digit PIN</label>
                        <input type="password" inputmode="numeric" pattern="\\d{4}" maxlength="4" name="confirm_pin" id="confirm-rider-pin-input" placeholder="••••" required oninput="validatePinSetupMatch()" class="w-full p-2.5 bg-slate-950 border border-indigo-500/50 rounded-xl text-center text-xl font-black tracking-[0.4em] text-emerald-400 focus:outline-none focus:border-emerald-400">
                    </div>
                    
                    <div id="pin-setup-match-msg" class="text-[11px] font-bold text-center py-1 text-slate-400">
                        Enter matching 4 digits in both fields
                    </div>

                    <button type="submit" id="save-rider-pin-btn" disabled class="w-full py-3 bg-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-emerald-500 text-white font-black rounded-xl text-xs shadow-lg transition active:scale-95">
                        💾 Confirm &amp; Save 4-Digit PIN
                    </button>
                </form>
                <form action="/auth/pin/clear" method="POST" onsubmit="try{localStorage.removeItem('finatrack_quick_pin');}catch(e){}">
                    <input type="hidden" name="redirect_to" value="/rider">
                    <button type="submit" class="w-full py-2 bg-slate-800 hover:bg-rose-950 text-slate-300 hover:text-rose-300 border border-slate-700 rounded-xl text-xs font-bold transition">
                        🗑️ Remove Quick PIN
                    </button>
                </form>
                <div id="rider-biometric-setup-box" class="pt-3 border-t border-slate-800 space-y-2">
                    <p class="text-xs font-extrabold text-emerald-300">👆 Fingerprint / Face Unlock (WebAuthn)</p>
                    <p id="rider-biometric-status" class="text-[11px] text-slate-400">${has_biometric ? '✅ Enabled on this device.' : 'Unlock FinaTrack in 1 touch using your phone fingerprint or Face ID.'}</p>
                    <button type="button" onclick="registerRiderBiometric()" class="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 text-xs font-black transition active:scale-95">
                        ${has_biometric ? '🔄 Re-Register Fingerprint' : '👆 Enable Fingerprint Unlock'}
                    </button>
                    ${has_biometric ? `
                    <form action="/auth/biometric/clear" method="POST">
                        <input type="hidden" name="redirect_to" value="/rider">
                        <button type="submit" class="w-full py-1.5 bg-slate-800 hover:bg-rose-950 text-slate-300 hover:text-rose-300 border border-slate-700 rounded-xl text-[11px] font-bold transition">
                            🗑️ Remove Fingerprint
                        </button>
                    </form>` : ''}
                </div>
            </div>
        </div>
    </div>

    <script>
        function rdB64uToBytes(b64u) {
            var pad = b64u.replace(/-/g, '+').replace(/_/g, '/');
            while (pad.length % 4) pad += '=';
            var bin = atob(pad);
            var out = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        }
        function rdBytesToB64u(buf) {
            var bytes = new Uint8Array(buf);
            var bin = '';
            for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
        }
        function registerRiderBiometric() {
            var st = document.getElementById('rider-biometric-status');
            if (!window.PublicKeyCredential || !navigator.credentials) {
                if (st) st.textContent = '⚠️ Fingerprint/biometrics not supported in this browser.';
                return;
            }
            if (st) st.textContent = '⏳ Starting fingerprint setup...';
            fetch('/auth/biometric/register/options', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: '{}'
            }).then(function(r) {
                return r.json().then(function(d) { return { ok: r.ok, data: d }; });
            }).then(function(res) {
                if (!res.ok || !res.data || !res.data.challenge) throw new Error((res.data && res.data.error) || 'Please log in with Email & Password first.');
                var o = res.data;
                return navigator.credentials.create({
                    publicKey: {
                        challenge: rdB64uToBytes(o.challenge),
                        rp: o.rp,
                        user: { id: rdB64uToBytes(o.user.id), name: o.user.name, displayName: o.user.displayName },
                        pubKeyCredParams: o.pubKeyCredParams,
                        authenticatorSelection: o.authenticatorSelection,
                        timeout: o.timeout || 60000,
                        attestation: 'none'
                    }
                });
            }).then(function(cred) {
                if (!cred || !cred.response) throw new Error('Setup cancelled.');
                var spki = typeof cred.response.getPublicKey === 'function' ? cred.response.getPublicKey() : null;
                return fetch('/auth/biometric/register/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                    body: JSON.stringify({
                        credentialId: rdBytesToB64u(cred.rawId),
                        clientDataJSON: rdBytesToB64u(cred.response.clientDataJSON),
                        authenticatorData: rdBytesToB64u(cred.response.getAuthenticatorData ? cred.response.getAuthenticatorData() : new ArrayBuffer(0)),
                        publicKeySpki: spki ? rdBytesToB64u(spki) : undefined
                    })
                });
            }).then(function(r) {
                return r.json().then(function(d) { return { ok: r.ok, data: d }; });
            }).then(function(res) {
                if (res.ok && res.data && res.data.success) {
                    if (st) st.textContent = '✅ Fingerprint Unlock enabled! Reloading...';
                    window.HAS_SERVER_BIOMETRIC = true;
                    setTimeout(function() { window.location.reload(); }, 600);
                } else {
                    if (st) st.textContent = '⚠️ ' + ((res.data && res.data.error) || 'Could not save fingerprint.');
                }
            }).catch(function(err) {
                if (st) st.textContent = '⚠️ ' + ((err && err.message) || 'Fingerprint setup cancelled.');
            });
        }
        function triggerRiderBiometricUnlock() {
            var errEl = document.getElementById('rider-pin-error');
            if (!window.PublicKeyCredential || !navigator.credentials) return;
            fetch('/auth/biometric/login/options', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: '{}'
            }).then(function(r) {
                return r.json().then(function(d) { return { ok: r.ok, data: d }; });
            }).then(function(res) {
                if (!res.ok || !res.data || !res.data.challenge) throw new Error((res.data && res.data.error) || 'Fingerprint not enabled yet.');
                var o = res.data;
                return navigator.credentials.get({
                    publicKey: {
                        challenge: rdB64uToBytes(o.challenge),
                        rpId: o.rpId,
                        allowCredentials: (o.allowCredentials || []).map(function(cr) { return { id: rdB64uToBytes(cr.id), type: 'public-key' }; }),
                        userVerification: 'required',
                        timeout: o.timeout || 60000
                    }
                });
            }).then(function(cred) {
                if (!cred || !cred.response) throw new Error('Scan cancelled.');
                return fetch('/auth/biometric/login/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                    body: JSON.stringify({
                        credentialId: rdBytesToB64u(cred.rawId),
                        clientDataJSON: rdBytesToB64u(cred.response.clientDataJSON),
                        authenticatorData: rdBytesToB64u(cred.response.authenticatorData),
                        signature: rdBytesToB64u(cred.response.signature),
                        redirect_to: '/rider'
                    })
                });
            }).then(function(r) {
                return r.json().then(function(d) { return { ok: r.ok, data: d }; });
            }).then(function(res) {
                if (res.ok && res.data && res.data.redirect_to) {
                    window.location.href = res.data.redirect_to;
                    return;
                }
                if (errEl) { errEl.textContent = (res.data && res.data.error) || 'Fingerprint failed.'; errEl.classList.remove('hidden'); }
            }).catch(function(err) {
                if (errEl) { errEl.textContent = (err && err.message) || 'Fingerprint cancelled.'; errEl.classList.remove('hidden'); }
            });
        }
        window.registerRiderBiometric = registerRiderBiometric;
        window.triggerRiderBiometricUnlock = triggerRiderBiometricUnlock;

        function openProfileModal() {
            document.getElementById('profile-switcher-modal')?.classList.remove('hidden');
        }
        function closeProfileModal() {
            document.getElementById('profile-switcher-modal')?.classList.add('hidden');
        }
        window.openProfileModal = openProfileModal;
        window.closeProfileModal = closeProfileModal;

        var riderPinBuf = '';
        var riderPinStrikes = 0;

        function hasStoredRiderPin() {
            try {
                try { localStorage.removeItem('finatrack_quick_pin'); } catch (e) {}
                return Boolean(window.HAS_SERVER_RIDER_PIN) || /(?:^|;\\s*)finatrack_has_pin=1/.test(document.cookie);
            } catch (e) { return Boolean(window.HAS_SERVER_RIDER_PIN); }
        }

        function validatePinSetupMatch() {
            var p1El = document.getElementById('new-rider-pin-input');
            var p2El = document.getElementById('confirm-rider-pin-input');
            var msgEl = document.getElementById('pin-setup-match-msg');
            var btnEl = document.getElementById('save-rider-pin-btn');
            if (!p1El || !p2El || !msgEl || !btnEl) return;

            var p1 = p1El.value.replace(/[^0-9]/g, '').slice(0, 4);
            var p2 = p2El.value.replace(/[^0-9]/g, '').slice(0, 4);
            p1El.value = p1;
            p2El.value = p2;

            if (p1.length === 0 && p2.length === 0) {
                msgEl.className = 'text-[11px] font-bold text-center py-1 text-slate-400';
                msgEl.textContent = 'Enter matching 4 digits in both fields';
                btnEl.disabled = true;
                return;
            }

            if (p1.length < 4 || p2.length < 4) {
                msgEl.className = 'text-[11px] font-bold text-center py-1 text-amber-400';
                msgEl.textContent = 'Enter all 4 digits in both fields (' + p1.length + '/4, ' + p2.length + '/4)';
                btnEl.disabled = true;
                return;
            }

            if (p1 === p2) {
                msgEl.className = 'text-[11px] font-bold text-center py-1 text-emerald-400';
                msgEl.textContent = '✓ PINs match! Ready to save.';
                btnEl.disabled = false;
            } else {
                msgEl.className = 'text-[11px] font-bold text-center py-1 text-rose-400';
                msgEl.textContent = '⚠️ PINs do not match. Please re-check.';
                btnEl.disabled = true;
            }
        }

        function saveRiderPinLocal(ev) {
            try {
                var inp1 = document.getElementById('new-rider-pin-input');
                var inp2 = document.getElementById('confirm-rider-pin-input');
                var val1 = inp1 ? inp1.value.replace(/[^0-9]/g, '').slice(0, 4) : '';
                var val2 = inp2 ? inp2.value.replace(/[^0-9]/g, '').slice(0, 4) : '';
                if (val1.length !== 4 || val1 !== val2) {
                    if (ev && ev.preventDefault) ev.preventDefault();
                    alert('⚠️ Please enter and confirm matching 4 digits before saving.');
                    return false;
                }
                try { localStorage.removeItem('finatrack_quick_pin'); } catch(e) {}
                return true;
            } catch (e) {
                return true;
            }
        }

        function switchRiderPinTab(tab) {
            var saved = hasStoredRiderPin();
            if (tab === 'keypad' && !saved) {
                tab = 'setup';
            }
            var kp = document.getElementById('rider-pin-keypad-panel');
            var sp = document.getElementById('rider-pin-setup-panel');
            var tk = document.getElementById('tab-pin-keypad');
            var ts = document.getElementById('tab-pin-setup');
            if (tab === 'setup') {
                if (kp) kp.classList.add('hidden');
                if (sp) sp.classList.remove('hidden');
                if (ts) ts.className = 'py-1.5 rounded-lg bg-indigo-600 text-white transition';
                if (tk) tk.className = 'py-1.5 rounded-lg text-slate-400 hover:text-white transition' + (!saved ? ' opacity-40 pointer-events-none' : '');
            } else {
                if (sp) sp.classList.add('hidden');
                if (kp) kp.classList.remove('hidden');
                if (tk) tk.className = 'py-1.5 rounded-lg bg-indigo-600 text-white transition';
                if (ts) ts.className = 'py-1.5 rounded-lg text-slate-400 hover:text-white transition';
            }
        }

        function openRiderPinModal() {
            var modal = document.getElementById('rider-pin-modal');
            if (!modal) return;
            riderPinBuf = '';
            renderRiderPinDots();
            var saved = hasStoredRiderPin();
            var kpTab = document.getElementById('tab-pin-keypad');
            if (kpTab) {
                if (!saved) {
                    kpTab.classList.add('opacity-40', 'pointer-events-none');
                    kpTab.setAttribute('title', 'Set a PIN first to enable quick lock keypad');
                } else {
                    kpTab.classList.remove('opacity-40', 'pointer-events-none');
                    kpTab.removeAttribute('title');
                }
            }
            switchRiderPinTab(saved ? 'keypad' : 'setup');
            modal.classList.remove('hidden');
        }

        function closeRiderPinModal() {
            document.getElementById('rider-pin-modal')?.classList.add('hidden');
        }

        function renderRiderPinDots() {
            var dots = document.querySelectorAll('#rider-pin-dots .r-pin-dot');
            for (var i = 0; i < dots.length; i++) {
                dots[i].className = i < riderPinBuf.length
                    ? 'r-pin-dot w-4 h-4 rounded-full border-2 border-emerald-400 bg-emerald-400 scale-110 transition-all'
                    : 'r-pin-dot w-4 h-4 rounded-full border-2 border-indigo-400/60 bg-slate-950 transition-all';
            }
        }

        function pressRiderPin(d) {
            if (riderPinBuf.length >= 4) return;
            riderPinBuf += String(d);
            renderRiderPinDots();
            if (riderPinBuf.length === 4) {
                setTimeout(verifyRiderPinModal, 100);
            }
        }

        function clearRiderPin() {
            riderPinBuf = '';
            renderRiderPinDots();
        }

        function backspaceRiderPin() {
            riderPinBuf = riderPinBuf.slice(0, -1);
            renderRiderPinDots();
        }

        function verifyRiderPinModal() {
            var errEl = document.getElementById('rider-pin-error');
            if (/^\\d{4}$/.test(riderPinBuf)) {
                var entered = riderPinBuf;
                if (errEl) errEl.classList.add('hidden');
                try { localStorage.removeItem('finatrack_quick_pin'); } catch(e) {}
                fetch('/auth/pin/verify', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'Accept': 'application/json',
                        'X-CSRF-Token': getCsrfToken()
                    },
                    body: 'pin=' + encodeURIComponent(entered) + '&redirect_to=' + encodeURIComponent('/rider')
                }).then(function(res) {
                    return res.json().then(function(data) { return { ok: res.ok, data: data }; });
                }).then(function(res) {
                    if (res.ok && res.data && res.data.success) {
                        riderPinStrikes = 0;
                        closeRiderPinModal();
                        window.location.href = res.data.redirect_to || '/rider';
                        return;
                    }
                    if (res.data && res.data.code === 'SESSION_EXPIRED') {
                        window.location.href = res.data.redirect_to || '/login?pin_fallback=1&redirect_to=/rider';
                        return;
                    }
                    riderPinStrikes += 1;
                    riderPinBuf = '';
                    renderRiderPinDots();
                    var rem = 3 - riderPinStrikes;
                    if (riderPinStrikes >= 3) {
                        window.location.href = '/login?pin_fallback=1&redirect_to=/rider';
                        return;
                    }
                    if (errEl) {
                        errEl.textContent = (res.data && res.data.error ? res.data.error : 'Incorrect 4-digit PIN.') + ' (' + rem + ' tries left)';
                        errEl.classList.remove('hidden');
                    }
                }).catch(function() {
                    if (errEl) { errEl.textContent = 'Network error verifying PIN. Try again.'; errEl.classList.remove('hidden'); }
                    riderPinBuf = '';
                    renderRiderPinDots();
                });
                return;
            }
            riderPinStrikes += 1;
            riderPinBuf = '';
            renderRiderPinDots();
            var rem = 3 - riderPinStrikes;
            if (riderPinStrikes >= 3) {
                window.location.href = '/login?pin_fallback=1';
                return;
            }
            if (errEl) {
                errEl.textContent = 'Wrong PIN (' + rem + ' attempt' + (rem === 1 ? '' : 's') + ' left before password fallback)';
                errEl.classList.remove('hidden');
            }
        }

        window.openRiderPinModal = openRiderPinModal;
        window.closeRiderPinModal = closeRiderPinModal;
        window.switchRiderPinTab = switchRiderPinTab;
        window.pressRiderPin = pressRiderPin;
        window.clearRiderPin = clearRiderPin;
        window.backspaceRiderPin = backspaceRiderPin;
        window.saveRiderPinLocal = saveRiderPinLocal;
        window.validatePinSetupMatch = validatePinSetupMatch;

        // -------------------------------------------------------------
        // 💳 PAYSTACK SHIFT GATE CONTROLLER (Strictly for dex@gmail.com)
        // -------------------------------------------------------------
        var PAYSTACK_SERVER_CONFIGURED = ${paystack_server_configured ? 'true' : 'false'};
        var PENDING_PAYSTACK_REF_KEY = 'finatrack_pending_paystack_ref';

        function applyPendingPaystackRefUI(ref) {
            var clean = String(ref || '').trim();
            var refInput = document.getElementById('shift_paystack_ref');
            var manualInput = document.getElementById('paystack-manual-ref-input');
            var pill = document.getElementById('paystack-status-pill');
            if (refInput) refInput.value = clean;
            if (manualInput && manualInput.value !== clean) manualInput.value = clean;
            if (pill) {
                if (clean) {
                    pill.className = 'px-2.5 py-1 rounded-xl text-[11px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1';
                    pill.innerHTML = '<span>✅</span> Paid Ref Ready (No 2nd Charge)';
                } else if (PAYSTACK_SERVER_CONFIGURED) {
                    pill.className = 'px-2.5 py-1 rounded-xl text-[11px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1';
                    pill.innerHTML = '<span>⏳</span> Payment Required';
                } else {
                    pill.className = 'px-2.5 py-1 rounded-xl text-[11px] font-extrabold bg-rose-500/25 text-rose-200 border border-rose-400/50 flex items-center gap-1';
                    pill.innerHTML = '<span>⛔</span> Checkout Paused (No Charge)';
                }
            }
        }

        function syncManualPaystackRef(val) {
            var clean = String(val || '').trim();
            try {
                if (clean) localStorage.setItem(PENDING_PAYSTACK_REF_KEY, clean);
                else localStorage.removeItem(PENDING_PAYSTACK_REF_KEY);
            } catch (e) {}
            applyPendingPaystackRefUI(clean);
        }

        function clearPendingPaystackRef() {
            try { localStorage.removeItem(PENDING_PAYSTACK_REF_KEY); } catch (e) {}
            applyPendingPaystackRefUI('');
        }

        function initiateShiftPaystackPayment() {
            if (!PAYSTACK_SERVER_CONFIGURED) {
                alert('Checkout is paused so you are NOT charged again: PAYSTACK_SECRET_KEY is missing in Cloudflare Pages Secrets. Add it in Cloudflare Pages → Settings → Variables and Secrets (Production), then paste your already-paid reference.');
                return;
            }
            var pk = ${safeJsonForScript(paystack_public_key)};
            var userEmail = ${safeJsonForScript(email || '')};
            var feeKes = ${Number(paystack_shift_fee_kes) || 0};
            var riderName = ${safeJsonForScript(username || 'Member')};
            var amountSubunits = Math.round(feeKes * 100);

            if (!userEmail) {
                alert('Verified account email is required to initiate Paystack checkout.');
                return;
            }

            if (typeof PaystackPop === 'undefined') {
                alert('Paystack SDK is loading or unavailable. Please check your internet connection.');
                return;
            }

            var pill = document.getElementById('paystack-status-pill');
            if (pill) {
                pill.className = 'px-2.5 py-1 rounded-xl text-[11px] font-extrabold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 flex items-center gap-1';
                pill.innerHTML = '<span>⚡</span> Opening Checkout...';
            }

            var handler = PaystackPop.setup({
                key: pk,
                email: userEmail,
                amount: amountSubunits,
                currency: 'KES',
                ref: 'FT_RIDER_' + Date.now() + '_' + Math.floor(Math.random() * 1000000),
                metadata: {
                    custom_fields: [
                        { display_name: "Service", variable_name: "service", value: "Finatrack Shift Unlock" },
                        { display_name: "Rider", variable_name: "rider", value: riderName }
                    ]
                },
                onClose: function() {
                    if (pill) {
                        pill.className = 'px-2.5 py-1 rounded-xl text-[11px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1';
                        pill.innerHTML = '<span>⏳</span> Payment Cancelled';
                    }
                },
                callback: function(response) {
                    var ref = response && response.reference ? String(response.reference).trim() : '';
                    if (ref) {
                        try { localStorage.setItem(PENDING_PAYSTACK_REF_KEY, ref); } catch (e) {}
                    }
                    applyPendingPaystackRefUI(ref);
                    var form = document.getElementById('rider-shift-log-form');
                    if (form) {
                        form.submit();
                    }
                }
            });
            handler.openIframe();
        }

        function handleShiftFormSubmit(e) {
            var isPaywalled = ${is_paystack_paywalled ? 'true' : 'false'};
            if (!isPaywalled) return true;

            var manualInput = document.getElementById('paystack-manual-ref-input');
            var refInput = document.getElementById('shift_paystack_ref');
            if (manualInput && manualInput.value && manualInput.value.trim().length > 0) {
                var cleanManual = manualInput.value.trim();
                try { localStorage.setItem(PENDING_PAYSTACK_REF_KEY, cleanManual); } catch (err) {}
                if (refInput) refInput.value = cleanManual;
            }
            if (refInput && refInput.value && refInput.value.trim().length > 0) {
                return true;
            }

            if (e && e.preventDefault) e.preventDefault();
            if (!PAYSTACK_SERVER_CONFIGURED) {
                var gateCard = document.getElementById('paystack-shift-gate');
                if (gateCard && gateCard.scrollIntoView) {
                    gateCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
                alert('Checkout is paused because PAYSTACK_SECRET_KEY is not configured on the server yet. Add it in Cloudflare Pages → Settings → Variables and Secrets (Production), then paste your already-paid reference (no new charge).');
                return false;
            }
            initiateShiftPaystackPayment();
            return false;
        }

        window.initiateShiftPaystackPayment = initiateShiftPaystackPayment;
        window.handleShiftFormSubmit = handleShiftFormSubmit;
        window.syncManualPaystackRef = syncManualPaystackRef;
        window.clearPendingPaystackRef = clearPendingPaystackRef;

        document.addEventListener('DOMContentLoaded', function() {
            var params = new URLSearchParams(window.location.search);
            if (params.get('paystack_redeemed') === '1') {
                try { localStorage.removeItem(PENDING_PAYSTACK_REF_KEY); } catch (e) {}
                applyPendingPaystackRefUI('');
            } else {
                var urlRef = (params.get('paystack_ref') || '').trim();
                var storedRef = '';
                try { storedRef = (localStorage.getItem(PENDING_PAYSTACK_REF_KEY) || '').trim(); } catch (e) {}
                var effectiveRef = urlRef || storedRef;
                if (effectiveRef) {
                    try { localStorage.setItem(PENDING_PAYSTACK_REF_KEY, effectiveRef); } catch (e) {}
                    applyPendingPaystackRefUI(effectiveRef);
                }
            }
            if (params.get('paystack_gate') === '1' && ${is_paystack_paywalled ? 'true' : 'false'}) {
                var gateCard = document.getElementById('paystack-shift-gate');
                if (gateCard) {
                    gateCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    gateCard.classList.add('ring-4', 'ring-indigo-500/50');
                }
            }
        });

        (function() {
            recalcStintsSummary();
        })();

        function toggleRiderNotifDropdown() {
            var el = document.getElementById('rider-notif-dropdown');
            if (el) el.classList.toggle('hidden');
        }
        window.toggleRiderNotifDropdown = toggleRiderNotifDropdown;

        document.addEventListener('click', function(e) {
            var wrapper = document.getElementById('rider-notif-wrapper');
            var dropdown = document.getElementById('rider-notif-dropdown');
            if (wrapper && dropdown && !dropdown.classList.contains('hidden') && !wrapper.contains(e.target)) {
                dropdown.classList.add('hidden');
            }
        });

        // ------------------------------------------------------------------
        // 🛵 LIVE ON-ROAD SHIFT MODE (localStorage: finatrack_live_shift_v1)
        // ------------------------------------------------------------------
        var LIVE_SHIFT_KEY = 'finatrack_live_shift_v1';
        var liveShiftTimerInterval = null;

        function loadLiveShift() {
            try {
                var raw = localStorage.getItem(LIVE_SHIFT_KEY);
                if (raw) {
                    var parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') return parsed;
                }
            } catch (e) {}
            return { active: false, startTs: 0, startTime: '', gross: 0, fuel: 0, food: 0, airtime: 0, trips: 0, history: [] };
        }

        function saveLiveShift(state) {
            try { localStorage.setItem(LIVE_SHIFT_KEY, JSON.stringify(state)); } catch (e) {}
        }

        function fmtHHMM(dateObj) {
            var hh = String(dateObj.getHours()).padStart(2, '0');
            var mm = String(dateObj.getMinutes()).padStart(2, '0');
            return hh + ':' + mm;
        }

        function renderLiveShift() {
            var s = loadLiveShift();
            var pill = document.getElementById('live-shift-status-pill');
            var timerEl = document.getElementById('live-shift-timer');
            var grossEl = document.getElementById('live-shift-gross');
            var expEl = document.getElementById('live-shift-exp');
            var remEl = document.getElementById('live-shift-remaining');
            var tripsEl = document.getElementById('live-shift-trips');
            var paceEl = document.getElementById('live-shift-pace');

            var totalExp = (Number(s.fuel) || 0) + (Number(s.food) || 0) + (Number(s.airtime) || 0);
            var target = Number(typeof STRICT_TODAY_GROSS_TARGET !== 'undefined' ? STRICT_TODAY_GROSS_TARGET : 0) || 1700;
            var remaining = target - (Number(s.gross) || 0);

            if (grossEl) grossEl.textContent = 'Ksh ' + (Number(s.gross) || 0).toLocaleString();
            if (expEl) expEl.textContent = 'Ksh ' + totalExp.toLocaleString();
            if (tripsEl) tripsEl.textContent = String(Number(s.trips) || 0);

            if (remEl) {
                if (remaining <= 0) {
                    remEl.textContent = '🎉 CARD CRUSHED!';
                    remEl.className = 'text-sm sm:text-base font-black text-emerald-400';
                } else {
                    remEl.textContent = 'Ksh ' + remaining.toLocaleString();
                    remEl.className = 'text-lg font-black text-amber-300';
                }
            }

            if (pill) {
                if (s.active) {
                    pill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-400/50 uppercase tracking-wider animate-pulse';
                    pill.textContent = '🟢 Shift Live';
                } else {
                    pill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-black bg-slate-800 text-slate-300 border border-slate-600 uppercase tracking-wider';
                    pill.textContent = '⚪ Standby';
                }
            }

            if (s.active && s.startTs > 0) {
                var elapsedMs = Math.max(1000, Date.now() - s.startTs);
                var elapsedMins = Math.floor(elapsedMs / 60000);
                var hrs = Math.floor(elapsedMins / 60);
                var mins = elapsedMins % 60;
                if (timerEl) timerEl.textContent = String(hrs).padStart(2, '0') + ':' + String(mins).padStart(2, '0');
                var elapsedHours = Math.max(1 / 60, elapsedMs / 3600000);
                var ratePerHr = Math.round((Number(s.gross) || 0) / elapsedHours);
                if (paceEl) {
                    if (remaining <= 0) {
                        paceEl.textContent = 'Ksh ' + ratePerHr.toLocaleString() + '/hr • Done!';
                    } else if (ratePerHr > 0) {
                        var etaHrs = (remaining / ratePerHr).toFixed(1);
                        paceEl.textContent = 'Ksh ' + ratePerHr.toLocaleString() + '/hr • ETA ' + etaHrs + 'h';
                    } else {
                        paceEl.textContent = 'Started ' + (s.startTime || '') + ' • Tap +200';
                    }
                }
            } else {
                if (timerEl) timerEl.textContent = '00:00';
                if (paceEl) paceEl.textContent = (Number(s.gross) || 0) > 0 ? 'Paused — Ready to Fill Form' : 'Tap Start to track';
            }
        }

        function startLiveShift() {
            var s = loadLiveShift();
            if (!s.active) {
                var now = new Date();
                s.active = true;
                s.startTs = s.startTs || now.getTime();
                s.startTime = s.startTime || fmtHHMM(now);
                saveLiveShift(s);
            }
            if (!liveShiftTimerInterval) {
                liveShiftTimerInterval = setInterval(renderLiveShift, 15000);
            }
            renderLiveShift();
        }

        function tapLiveShift(field, amount) {
            var s = loadLiveShift();
            if (!s.active) {
                var now = new Date();
                s.active = true;
                s.startTs = now.getTime();
                s.startTime = fmtHHMM(now);
            }
            var amt = Number(amount) || 0;
            if (!Array.isArray(s.history)) s.history = [];
            s.gross = Number(s.gross) || 0;
            s.fuel = Number(s.fuel) || 0;
            s.food = Number(s.food) || 0;
            s.airtime = Number(s.airtime) || 0;
            s.trips = Number(s.trips) || 0;

            if (field === 'gross') {
                s.gross += amt;
                s.trips += 1;
            } else if (field === 'fuel') {
                s.fuel += amt;
            } else if (field === 'food') {
                s.food += amt;
            } else if (field === 'airtime') {
                s.airtime += amt;
            }
            s.history.push({ field: field, amount: amt });
            if (s.history.length > 60) s.history.shift();
            saveLiveShift(s);
            renderLiveShift();
        }

        function undoLiveShiftTap() {
            var s = loadLiveShift();
            if (!Array.isArray(s.history) || s.history.length === 0) return;
            var last = s.history.pop();
            if (last.field === 'gross_set') {
                s.gross = Math.max(0, Number(last.prevGross) || 0);
                s.trips = Math.max(0, Number(last.prevTrips) || 0);
            } else if (last.field === 'gross') {
                s.gross = Math.max(0, (Number(s.gross) || 0) - last.amount);
                s.trips = Math.max(0, (Number(s.trips) || 0) - 1);
            } else if (last.field === 'fuel') {
                s.fuel = Math.max(0, (Number(s.fuel) || 0) - last.amount);
            } else if (last.field === 'food') {
                s.food = Math.max(0, (Number(s.food) || 0) - last.amount);
            } else if (last.field === 'airtime') {
                s.airtime = Math.max(0, (Number(s.airtime) || 0) - last.amount);
            }
            saveLiveShift(s);
            renderLiveShift();
        }

        function endLiveShift() {
            var s = loadLiveShift();
            var nowStr = fmtHHMM(new Date());
            var setVal = function(sel, val) { var el = document.querySelector(sel); if (el) el.value = String(val); };
            if (s.startTime) setVal('#input_start_time', s.startTime);
            setVal('#input_end_time', nowStr);
            if ((Number(s.gross) || 0) > 0) setVal('input[name="total_earned"]', s.gross);
            if ((Number(s.fuel) || 0) > 0) setVal('#shift_fuel_cost_input', s.fuel);
            if ((Number(s.food) || 0) > 0) setVal('input[name="food_spent"]', s.food);
            if ((Number(s.airtime) || 0) > 0) setVal('input[name="airtime_spent"]', s.airtime);
            if ((Number(s.trips) || 0) > 0) setVal('input[name="trips_completed"]', s.trips);

            s.active = false;
            saveLiveShift(s);
            if (typeof calcDuration === 'function') calcDuration();
            if (typeof updateStrictSaverAudit === 'function') updateStrictSaverAudit();
            renderLiveShift();

            var formEl = document.getElementById('rider-shift-log-form');
            var reminderEl = document.getElementById('live-shift-filled-reminder');
            if (reminderEl) {
                reminderEl.classList.remove('hidden');
            }
            if (formEl && formEl.scrollIntoView) {
                formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            var saveBtn = document.getElementById('btn-save-shift');
            if (saveBtn && saveBtn.focus) {
                setTimeout(function() { saveBtn.focus(); }, 300);
            }
        }

        window.startLiveShift = startLiveShift;
        window.tapLiveShift = tapLiveShift;
        window.undoLiveShiftTap = undoLiveShiftTap;
        window.endLiveShift = endLiveShift;

        // ------------------------------------------------------------------
        // 🎙️ VOICE-TO-ENTRY MIC (Safe textContent / input.value only)
        // ------------------------------------------------------------------
        function startVoiceSmartEntry(inputId, statusId) {
            var inputEl = document.getElementById(inputId);
            var statusEl = document.getElementById(statusId);
            var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!SpeechRec) {
                if (statusEl) statusEl.textContent = 'Voice input not supported on this browser.';
                return;
            }
            var rec = new SpeechRec();
            rec.lang = 'en-KE';
            rec.interimResults = false;
            rec.maxAlternatives = 1;
            if (statusEl) statusEl.textContent = '🎙️ Listening...';
            rec.onresult = function(event) {
                var transcript = event.results && event.results[0] && event.results[0][0] ? String(event.results[0][0].transcript || '').trim() : '';
                if (inputEl && transcript) {
                    inputEl.value = transcript;
                    inputEl.focus();
                    if (statusEl) statusEl.textContent = '✅ Heard: ' + transcript;
                }
            };
            rec.onerror = function() {
                if (statusEl) statusEl.textContent = '⚠️ Mic unavailable or permission denied.';
            };
            rec.onend = function() {
                setTimeout(function() {
                    if (statusEl && statusEl.textContent === '🎙️ Listening...') statusEl.textContent = '';
                }, 1500);
            };
            try { rec.start(); } catch (e) {
                if (statusEl) statusEl.textContent = '⚠️ Could not start microphone.';
            }
        }
        window.startVoiceSmartEntry = startVoiceSmartEntry;

        // ------------------------------------------------------------------
        // 📸 TEMPORARY ON-DEVICE SCREENSHOT / PHOTO EARNINGS SCANNER
        // Image is read in browser RAM via canvas + Tesseract.js and wiped immediately.
        // Zero images are uploaded or stored anywhere.
        // ------------------------------------------------------------------
        var _lastScanMeta = { platform: 'Detected', tripsCount: null };

        function triggerLiveShiftScan(useCamera) {
            var el = document.getElementById(useCamera ? 'live-shift-ocr-camera' : 'live-shift-ocr-file');
            if (el) el.click();
        }
        window.triggerLiveShiftScan = triggerLiveShiftScan;

        function clearLiveShiftScanResult() {
            var resEl = document.getElementById('live-shift-scan-result');
            var statusEl = document.getElementById('live-shift-scan-status');
            if (resEl) {
                while (resEl.firstChild) resEl.removeChild(resEl.firstChild);
                resEl.classList.add('hidden');
            }
            if (statusEl) {
                statusEl.textContent = '';
                statusEl.classList.add('hidden');
            }
            _lastScanMeta = { platform: 'Detected', tripsCount: null };
        }
        window.clearLiveShiftScanResult = clearLiveShiftScanResult;

        function parseScanAmountNum(raw) {
            var clean = String(raw || '').replace(/\\s+/g, '');
            if (/^\\d{1,3}(,\\d{3})+(\\.\\d{1,2})?$/.test(clean)) clean = clean.replace(/,/g, '');
            else if (/^\\d{1,3}(\\.\\d{3})+(,\\d{1,2})?$/.test(clean)) clean = clean.replace(/\\./g, '').replace(',', '.');
            else clean = clean.replace(/,/g, '');
            var n = parseFloat(clean);
            return isFinite(n) ? Math.round(n * 100) / 100 : 0;
        }

        function scoreScanContext(ctx, hasCurr, isNeg) {
            var lower = String(ctx || '').toLowerCase();
            var score = 0;
            if (/\\btoday(?:'s|s)?\\b/.test(lower)) score += 45;
            if (/\\bearnings?\\b|\\bearned\\b/.test(lower)) score += 50;
            if (/\\btotal\\b/.test(lower)) score += 20;
            if (/\\bgross\\b|\\bfare(?:s)?\\b|\\brevenue\\b|\\bincome\\b|\\bshift\\b/.test(lower)) score += 25;
            if (/\\bnet\\b/.test(lower)) score += 15;
            if (/\\breceived\\b/.test(lower)) score += 20;
            if (hasCurr) score += 15;

            if (/cash\\s+collected/.test(lower)) score -= 35;
            else if (/\\bcash\\b/.test(lower) && !/\\bearnings?\\b/.test(lower)) score -= 35;
            if (/m-?pesa\\s+balance|\\bbalance\\b|\\bwallet\\b/.test(lower)) score -= 55;
            if (/\\bowed\\b|\\bdebt\\b|\\bcommission\\b|\\bfee(?:s)?\\b|transaction\\s+cost|\\bdeduction\\b|\\bservice\\s+fee\\b/.test(lower)) score -= 60;
            if (/\\btarget\\b|\\bgoal\\b|\\bquest\\b|daily\\s+limit|\\blimit\\b|\\bwithdraw(?:al)?\\b|\\bpayout\\b|\\bpromotion\\b|\\bpromo\\b/.test(lower)) score -= 50;
            if (isNeg) score -= 70;
            return score;
        }

        function parseEarningsScreenshotClient(rawOcrText) {
            var text = String(rawOcrText || '');
            var lowerAll = text.toLowerCase();
            var platform = 'Detected';
            if (/\\bm-?pesa\\b|\\bsafaricom\\b/.test(lowerAll)) platform = 'M-Pesa';
            else if (/\\buber\\b/.test(lowerAll)) platform = 'Uber';
            else if (/\\bbolt\\b/.test(lowerAll)) platform = 'Bolt';
            else if (/\\bglovo\\b/.test(lowerAll)) platform = 'Glovo';
            else if (/\\blittle\\b/.test(lowerAll)) platform = 'Little';

            var tripsCount = null;
            var tp1 = text.match(/\\b(\\d{1,3})\\s*(?:trips?|rides?|deliveries|orders?|completed)\\b/i);
            var tp2 = text.match(/\\b(?:trips?|rides?|deliveries|orders?)\\s*[:\\-]?\\s*(\\d{1,3})\\b/i);
            var tpVal = tp1 ? Number(tp1[1]) : (tp2 ? Number(tp2[1]) : 0);
            if (tpVal >= 1 && tpVal <= 200) tripsCount = tpVal;

            var lines = text.split(/\\r?\\n+/).map(function(l) { return l.trim(); }).filter(function(l) { return l.length > 0; });
            var bestMap = {};
            var currRe = /(-)?\\s*(?:K(?:sh|ES|Sh|5h|E5)|Sh)\\.?\\s*([0-9]{1,3}(?:[,.][0-9]{3})*(?:\\.[0-9]{1,2})?|[0-9]+(?:\\.[0-9]{1,2})?)/gi;
            var standRe = /(-)?\\b([0-9]{1,3}(?:,[0-9]{3})+(?:\\.[0-9]{1,2})?|[0-9]{2,6}(?:\\.[0-9]{1,2})?)\\b/g;
            var earnRe = /\\b(today|earnings?|earned|total|gross|fare|revenue|income|shift|net|received)\\b/i;
            var negLabelRe = /\\b(balance|wallet|owed|debt|commission|fee|target|goal|quest|withdraw|payout|cash\\s+collected|transaction\\s+cost)\\b/i;

            var consider = function(amt, label, score) {
                if (!isFinite(amt) || amt < 20 || amt > 100000) return;
                var key = String(Math.round(amt));
                if (!bestMap[key] || score > bestMap[key].score) {
                    bestMap[key] = { amount: amt, label: String(label || '').slice(0, 60), score: score };
                }
            };

            for (var i = 0; i < lines.length; i++) {
                var line = lines[i];
                var prev = i > 0 ? lines[i - 1] : '';
                var ctx = negLabelRe.test(line) ? line : (prev + ' ' + line).trim();
                var foundCurr = false;
                currRe.lastIndex = 0;
                var m;
                while ((m = currRe.exec(line)) !== null) {
                    foundCurr = true;
                    consider(parseScanAmountNum(m[2]), ctx.replace(/\\s+/g, ' ').trim(), scoreScanContext(ctx, true, Boolean(m[1])));
                }
                if (!foundCurr && (earnRe.test(line) || (earnRe.test(prev) && !negLabelRe.test(line)))) {
                    standRe.lastIndex = 0;
                    var sm;
                    while ((sm = standRe.exec(line)) !== null) {
                        var before = line.slice(Math.max(0, sm.index - 10), sm.index);
                        var after = line.slice(sm.index + sm[0].length, sm.index + sm[0].length + 14);
                        var digits = sm[2].replace(/\\D/g, '');
                        if (/[\\/:]\\s*$/.test(before) || /^\\s*[\\/:]/.test(after)) continue;
                        if (/^(07|01|254)\\d{6,}$/.test(digits)) continue;
                        if (/^20[2-3]\\d$/.test(digits) && !/ksh|kes|k5h|ke5|sh/i.test(before)) continue;
                        if (/^\\s*(?:trips?|rides?|deliveries|orders?|hrs?|hours?|mins?|min|km|kms|%)\\b/i.test(after)) continue;
                        consider(parseScanAmountNum(sm[2]), ctx.replace(/\\s+/g, ' ').trim(), scoreScanContext(ctx, false, Boolean(sm[1])));
                    }
                }
            }

            var list = Object.keys(bestMap).map(function(k) { return bestMap[k]; }).sort(function(a, b) {
                return b.score !== a.score ? b.score - a.score : b.amount - a.amount;
            });
            var top = null;
            for (var j = 0; j < list.length; j++) {
                if (list[j].score >= 10) { top = list[j]; break; }
            }
            if (!top && list.length > 0) top = list[0];
            var confidence = top && top.score >= 55 ? 'HIGH' : (top && top.score >= 20 ? 'MEDIUM' : 'LOW');
            return {
                platform: platform,
                grossKes: top ? top.amount : null,
                tripsCount: tripsCount,
                candidates: list.slice(0, 4),
                confidence: confidence
            };
        }

        function updateScanRemainingPreview() {
            var amtEl = document.getElementById('scan-detected-amount');
            var remBox = document.getElementById('scan-remaining-preview');
            if (!amtEl || !remBox) return;
            var scanned = Math.max(0, Number(amtEl.value) || 0);
            var target = Number(typeof STRICT_TODAY_GROSS_TARGET !== 'undefined' ? STRICT_TODAY_GROSS_TARGET : 0) || 1700;
            var diff = target - scanned;
            if (diff <= 0) {
                remBox.className = 'text-xs sm:text-sm font-black text-emerald-300';
                remBox.textContent = '🎉 CARD CRUSHED! +Ksh ' + Math.round(Math.abs(diff)).toLocaleString() + ' extra above your Ksh ' + target.toLocaleString() + ' target!';
            } else {
                remBox.className = 'text-xs sm:text-sm font-black text-amber-300';
                remBox.textContent = 'Remaining to hit Ksh ' + target.toLocaleString() + ' card: Ksh ' + Math.round(diff).toLocaleString() + ' left';
            }
        }
        window.updateScanRemainingPreview = updateScanRemainingPreview;

        function applyScannedGross(mode) {
            var amtEl = document.getElementById('scan-detected-amount');
            var scanned = Math.max(0, Number(amtEl ? amtEl.value : 0) || 0);
            if (scanned <= 0) return;

            var s = loadLiveShift();
            if (!s.active) {
                var now = new Date();
                s.active = true;
                s.startTs = s.startTs || now.getTime();
                s.startTime = s.startTime || fmtHHMM(now);
            }
            if (!Array.isArray(s.history)) s.history = [];
            var prevGross = Number(s.gross) || 0;
            var prevTrips = Number(s.trips) || 0;
            s.history.push({ field: 'gross_set', prevGross: prevGross, prevTrips: prevTrips, amount: scanned });
            if (s.history.length > 60) s.history.shift();

            s.gross = mode === 'ADD' ? Math.round((prevGross + scanned) * 100) / 100 : Math.round(scanned * 100) / 100;
            if (_lastScanMeta.tripsCount && _lastScanMeta.tripsCount > 0) {
                s.trips = mode === 'ADD' ? prevTrips + _lastScanMeta.tripsCount : Math.max(prevTrips, _lastScanMeta.tripsCount);
            }
            saveLiveShift(s);
            renderLiveShift();
            clearLiveShiftScanResult();

            var statusEl = document.getElementById('live-shift-scan-status');
            if (statusEl) {
                statusEl.classList.remove('hidden');
                statusEl.textContent = '✅ Updated live gross to Ksh ' + Number(s.gross).toLocaleString() + ' (picture was never saved).';
            }
        }
        window.applyScannedGross = applyScannedGross;

        function renderScanResultCard(parsed) {
            var resEl = document.getElementById('live-shift-scan-result');
            if (!resEl) return;
            while (resEl.firstChild) resEl.removeChild(resEl.firstChild);

            _lastScanMeta = { platform: parsed.platform || 'Detected', tripsCount: parsed.tripsCount || null };

            var header = document.createElement('div');
            header.className = 'flex flex-wrap items-center justify-between gap-2';
            var title = document.createElement('span');
            title.className = 'text-xs font-black text-cyan-200';
            var tripsTxt = parsed.tripsCount ? (' • ' + parsed.tripsCount + ' trips') : '';
            title.textContent = '📸 ' + parsed.platform + ' Scan (' + parsed.confidence + ' confidence)' + tripsTxt;
            header.appendChild(title);

            var discardTop = document.createElement('button');
            discardTop.type = 'button';
            discardTop.className = 'text-[11px] font-bold text-slate-400 hover:text-rose-300';
            discardTop.textContent = '✕ Discard';
            discardTop.onclick = clearLiveShiftScanResult;
            header.appendChild(discardTop);
            resEl.appendChild(header);

            var inputRow = document.createElement('div');
            inputRow.className = 'flex flex-wrap items-center gap-2';
            var lbl = document.createElement('label');
            lbl.className = 'text-[11px] font-bold text-slate-300';
            lbl.textContent = 'Detected Gross (Ksh):';
            inputRow.appendChild(lbl);

            var amtInput = document.createElement('input');
            amtInput.type = 'number';
            amtInput.step = 'any';
            amtInput.min = '0';
            amtInput.id = 'scan-detected-amount';
            amtInput.value = parsed.grossKes !== null ? String(parsed.grossKes) : '';
            amtInput.placeholder = 'Enter amount';
            amtInput.className = 'w-32 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-cyan-500/60 text-white font-black text-sm';
            amtInput.addEventListener('input', updateScanRemainingPreview);
            inputRow.appendChild(amtInput);
            resEl.appendChild(inputRow);

            var remBox = document.createElement('p');
            remBox.id = 'scan-remaining-preview';
            remBox.className = 'text-xs sm:text-sm font-black text-amber-300';
            resEl.appendChild(remBox);

            if (Array.isArray(parsed.candidates) && parsed.candidates.length > 1) {
                var pillsWrap = document.createElement('div');
                pillsWrap.className = 'flex flex-wrap items-center gap-1.5';
                var pLbl = document.createElement('span');
                pLbl.className = 'text-[10px] font-bold text-slate-400';
                pLbl.textContent = 'Other amounts found:';
                pillsWrap.appendChild(pLbl);
                parsed.candidates.forEach(function(c) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'px-2 py-0.5 rounded-full bg-slate-800 hover:bg-cyan-900 border border-slate-600 text-[10px] font-bold text-cyan-200';
                    b.textContent = 'Ksh ' + Number(c.amount).toLocaleString();
                    b.onclick = function() {
                        amtInput.value = String(c.amount);
                        updateScanRemainingPreview();
                    };
                    pillsWrap.appendChild(b);
                });
                resEl.appendChild(pillsWrap);
            }

            var btnRow = document.createElement('div');
            btnRow.className = 'flex flex-wrap gap-2 pt-1';
            var setBtn = document.createElement('button');
            setBtn.type = 'button';
            setBtn.className = 'px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition active:scale-95';
            setBtn.textContent = '✅ Set as Today\\'s Total';
            setBtn.onclick = function() { applyScannedGross('REPLACE'); };
            btnRow.appendChild(setBtn);

            var addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-black transition active:scale-95';
            addBtn.textContent = '➕ Add to Total';
            addBtn.onclick = function() { applyScannedGross('ADD'); };
            btnRow.appendChild(addBtn);

            var discBtn = document.createElement('button');
            discBtn.type = 'button';
            discBtn.className = 'px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs font-bold';
            discBtn.textContent = '✕ Discard';
            discBtn.onclick = clearLiveShiftScanResult;
            btnRow.appendChild(discBtn);

            resEl.appendChild(btnRow);
            resEl.classList.remove('hidden');
            updateScanRemainingPreview();
        }

        async function handleLiveShiftScanFile(file) {
            var statusEl = document.getElementById('live-shift-scan-status');
            var fileInp = document.getElementById('live-shift-ocr-file');
            var camInp = document.getElementById('live-shift-ocr-camera');
            if (!file) return;
            if (!file.type || !/^image\\//i.test(file.type)) {
                if (statusEl) { statusEl.classList.remove('hidden'); statusEl.textContent = '⚠️ Please choose an image screenshot or photo.'; }
                return;
            }
            if (file.size > 15 * 1024 * 1024) {
                if (statusEl) { statusEl.classList.remove('hidden'); statusEl.textContent = '⚠️ Image too large (max 15 MB).'; }
                return;
            }

            if (statusEl) {
                statusEl.classList.remove('hidden');
                statusEl.textContent = '🔍 Preparing temporary scan on your device...';
            }

            var objUrl = null;
            var canvas = document.createElement('canvas');
            var ctx = null;
            try {
                objUrl = URL.createObjectURL(file);
                var img = await new Promise(function(resolve, reject) {
                    var im = new Image();
                    im.onload = function() { resolve(im); };
                    im.onerror = function() { reject(new Error('Could not read image')); };
                    im.src = objUrl;
                });
                URL.revokeObjectURL(objUrl);
                objUrl = null;
                if (fileInp) fileInp.value = '';
                if (camInp) camInp.value = '';

                var maxW = 1200;
                var scale = img.naturalWidth > maxW ? (maxW / img.naturalWidth) : 1;
                canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
                canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
                ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                    // Convert to high-contrast grayscale in memory for sharper OCR on dark/light driver apps
                    var imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    var d = imgData.data;
                    for (var i = 0; i < d.length; i += 4) {
                        var lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                        var v = lum > 140 ? Math.min(255, lum * 1.15) : Math.max(0, lum * 0.85);
                        d[i] = v; d[i + 1] = v; d[i + 2] = v;
                    }
                    ctx.putImageData(imgData, 0, 0);
                }

                var Tesseract = await loadGloveboxTesseract();
                var result = await Tesseract.recognize(canvas, 'eng', {
                    logger: function(m) {
                        if (statusEl && m && m.status === 'recognizing text' && typeof m.progress === 'number') {
                            statusEl.textContent = '🔍 Scanning picture on your phone... ' + Math.round(m.progress * 100) + '%';
                        }
                    }
                });
                var ocrText = result && result.data && result.data.text ? String(result.data.text) : '';
                var parsed = parseEarningsScreenshotClient(ocrText);
                if (statusEl) {
                    statusEl.textContent = parsed.grossKes !== null
                        ? '✅ Found Ksh ' + Number(parsed.grossKes).toLocaleString() + ' — image discarded from memory.'
                        : '⚠️ Could not spot a clear total — enter it below (image discarded).';
                }
                renderScanResultCard(parsed);
            } catch (err) {
                if (statusEl) {
                    statusEl.classList.remove('hidden');
                    statusEl.textContent = '⚠️ On-device scan failed — please check your connection once to load OCR, or tap amounts manually.';
                }
            } finally {
                if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (e) {} }
                if (fileInp) fileInp.value = '';
                if (camInp) camInp.value = '';
                canvas.width = 0;
                canvas.height = 0;
                ctx = null;
            }
        }

        // ------------------------------------------------------------------
        // ⏰ PHONE ALARM & REMINDER CENTER (Chime + Vibrate + Snooze + Offline Sync)
        // ------------------------------------------------------------------
        var NUDGES_KEY = 'finatrack_nudges_enabled';
        var ALARM_PREFS_KEY = 'finatrack_alarm_prefs_v1';
        var NUDGE_SENT_PREFIX = 'finatrack_nudge_sent_';
        var RIDER_OFF_DAY = ${safeJsonForScript(preferredOffDay)};
        var _activeAlarmCtx = { title: '', body: '', url: '/rider#morning-quest-card', tag: 'finatrack-alarm' };
        var _snoozeTimeout = null;
        var _alarmCheckInterval = null;

        function getDefaultAlarmPrefs() {
            return {
                amEnabled: true,
                amTime: '07:00',
                midEnabled: true,
                midTime: '14:00',
                pmEnabled: true,
                pmTime: '20:30',
                soundEnabled: true
            };
        }

        function loadAlarmPrefs() {
            var d = getDefaultAlarmPrefs();
            try {
                var raw = localStorage.getItem(ALARM_PREFS_KEY);
                if (raw) {
                    var p = JSON.parse(raw);
                    if (p && typeof p === 'object') {
                        d.amEnabled = p.amEnabled !== false;
                        d.amTime = /^\\d{2}:\\d{2}$/.test(String(p.amTime || '')) ? p.amTime : d.amTime;
                        d.midEnabled = p.midEnabled !== false;
                        d.midTime = /^\\d{2}:\\d{2}$/.test(String(p.midTime || '')) ? p.midTime : d.midTime;
                        d.pmEnabled = p.pmEnabled !== false;
                        d.pmTime = /^\\d{2}:\\d{2}$/.test(String(p.pmTime || '')) ? p.pmTime : d.pmTime;
                        d.soundEnabled = p.soundEnabled !== false;
                    }
                }
            } catch (e) {}
            return d;
        }

        function saveAlarmPrefs(prefs) {
            try { localStorage.setItem(ALARM_PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
        }

        function format12h(hhmm) {
            var parts = String(hhmm || '07:00').split(':');
            var h = Number(parts[0]) || 0;
            var m = Number(parts[1]) || 0;
            var ampm = h >= 12 ? 'PM' : 'AM';
            var h12 = h % 12 === 0 ? 12 : h % 12;
            return h12 + ':' + String(m).padStart(2, '0') + ' ' + ampm;
        }

        function buildAndroidClockIntent(hhmm, msg) {
            var parts = String(hhmm || '07:00').split(':');
            var h = Math.min(23, Math.max(0, Number(parts[0]) || 0));
            var m = Math.min(59, Math.max(0, Number(parts[1]) || 0));
            return 'intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=' + h + ';i.android.intent.extra.alarm.MINUTES=' + m + ';S.android.intent.extra.alarm.MESSAGE=' + encodeURIComponent(msg) + ';end';
        }

        function updateAlarmSyncLinks() {
            var amEl = document.getElementById('alarm-am-time');
            var midEl = document.getElementById('alarm-mid-time');
            var pmEl = document.getElementById('alarm-pm-time');
            var am = amEl && /^\\d{2}:\\d{2}$/.test(amEl.value) ? amEl.value : '07:00';
            var mid = midEl && /^\\d{2}:\\d{2}$/.test(midEl.value) ? midEl.value : '14:00';
            var pm = pmEl && /^\\d{2}:\\d{2}$/.test(pmEl.value) ? pmEl.value : '20:30';
            var target = Math.round(Number(typeof STRICT_TODAY_GROSS_TARGET !== 'undefined' ? STRICT_TODAY_GROSS_TARGET : 0) || 0);

            var icsLink = document.getElementById('alarm-ics-download-link');
            if (icsLink) {
                icsLink.href = '/rider/alarms.ics?am=' + encodeURIComponent(am) + '&mid=' + encodeURIComponent(mid) + '&pm=' + encodeURIComponent(pm) + '&off=' + encodeURIComponent(String(RIDER_OFF_DAY || 'TUESDAY')) + (target > 0 ? '&target=' + target : '');
            }
            var cAm = document.getElementById('alarm-clock-am');
            if (cAm) { cAm.href = buildAndroidClockIntent(am, 'FinaTrack Morning Card'); cAm.textContent = format12h(am); }
            var cMid = document.getElementById('alarm-clock-mid');
            if (cMid) { cMid.href = buildAndroidClockIntent(mid, 'FinaTrack Mid-Shift Check'); cMid.textContent = format12h(mid); }
            var cPm = document.getElementById('alarm-clock-pm');
            if (cPm) { cPm.href = buildAndroidClockIntent(pm, 'FinaTrack Evening Shift Log'); cPm.textContent = format12h(pm); }
        }
        window.updateAlarmSyncLinks = updateAlarmSyncLinks;

        function hydrateAlarmPanel() {
            var p = loadAlarmPrefs();
            var setChk = function(id, v) { var el = document.getElementById(id); if (el) el.checked = Boolean(v); };
            var setVal = function(id, v) { var el = document.getElementById(id); if (el) el.value = v; };
            setChk('alarm-am-enabled', p.amEnabled);
            setVal('alarm-am-time', p.amTime);
            setChk('alarm-mid-enabled', p.midEnabled);
            setVal('alarm-mid-time', p.midTime);
            setChk('alarm-pm-enabled', p.pmEnabled);
            setVal('alarm-pm-time', p.pmTime);
            setChk('alarm-sound-enabled', p.soundEnabled);
            updateAlarmSyncLinks();
        }

        function toggleAlarmPanel() {
            var el = document.getElementById('rider-alarm-panel');
            if (el) el.classList.toggle('hidden');
        }
        window.toggleAlarmPanel = toggleAlarmPanel;

        function updateNudgeBtnLabel() {
            var btn = document.getElementById('quest-nudge-btn');
            if (!btn) return;
            var on = localStorage.getItem(NUDGES_KEY) === '1';
            btn.textContent = on ? '⏰ Phone Alarms: ON' : '⏰ Phone Alarms: Off';
        }

        function playAlarmChime() {
            var p = loadAlarmPrefs();
            if (!p.soundEnabled) return;
            try {
                var AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;
                var ac = new AudioCtx();
                var notes = [880, 1174.66, 880, 1174.66];
                notes.forEach(function(freq, idx) {
                    var osc = ac.createOscillator();
                    var gain = ac.createGain();
                    osc.type = 'triangle';
                    osc.frequency.value = freq;
                    gain.gain.setValueAtTime(0.001, ac.currentTime + idx * 0.22);
                    gain.gain.exponentialRampToValueAtTime(0.22, ac.currentTime + idx * 0.22 + 0.03);
                    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + idx * 0.22 + 0.2);
                    osc.connect(gain);
                    gain.connect(ac.destination);
                    osc.start(ac.currentTime + idx * 0.22);
                    osc.stop(ac.currentTime + idx * 0.22 + 0.21);
                });
            } catch (e) {}
        }

        function sendNudgeNotification(title, body, url, tag) {
            if (navigator.serviceWorker && navigator.serviceWorker.controller) {
                navigator.serviceWorker.controller.postMessage({
                    type: 'SHOW_NUDGE',
                    title: title,
                    body: body,
                    url: url || '/rider#morning-quest-card',
                    tag: tag || 'finatrack-nudge'
                });
                return;
            }
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                try {
                    new Notification(title, {
                        body: body,
                        icon: '/static/icons/icon-192.png',
                        requireInteraction: true,
                        vibrate: [300, 150, 300, 150, 450]
                    });
                } catch (e) {}
            }
        }

        function showInPageAlarmBanner(title, body, url, tag) {
            _activeAlarmCtx = { title: title, body: body, url: url || '/rider#morning-quest-card', tag: tag || 'finatrack-alarm' };
            var modal = document.getElementById('rider-alarm-ring-modal');
            var tEl = document.getElementById('rider-alarm-ring-title');
            var bEl = document.getElementById('rider-alarm-ring-body');
            if (tEl) tEl.textContent = String(title || '⏰ FinaTrack Alarm');
            if (bEl) bEl.textContent = String(body || '');
            if (modal) modal.classList.remove('hidden');
        }

        function triggerRiderAlarm(title, body, url, tag, forcePlay) {
            playAlarmChime();
            if (navigator.vibrate) {
                try { navigator.vibrate([300, 150, 300, 150, 450]); } catch (e) {}
            }
            showInPageAlarmBanner(title, body, url, tag);
            if (forcePlay || (typeof Notification !== 'undefined' && Notification.permission === 'granted')) {
                sendNudgeNotification(title, body, url, tag);
            }
        }
        window.triggerRiderAlarm = triggerRiderAlarm;

        function dismissActiveAlarm() {
            var modal = document.getElementById('rider-alarm-ring-modal');
            if (modal) modal.classList.add('hidden');
        }
        window.dismissActiveAlarm = dismissActiveAlarm;

        function snoozeActiveAlarm(minutes) {
            var mins = Math.max(1, Number(minutes) || 15);
            dismissActiveAlarm();
            if (_snoozeTimeout) clearTimeout(_snoozeTimeout);
            var ctx = Object.assign({}, _activeAlarmCtx);
            _snoozeTimeout = setTimeout(function() {
                triggerRiderAlarm('⏰ Snoozed: ' + (ctx.title || 'FinaTrack Alarm'), ctx.body || 'Time to check your FinaTrack shift target.', ctx.url, (ctx.tag || 'finatrack-alarm') + '-snooze', true);
            }, mins * 60 * 1000);
            var statusEl = document.getElementById('alarm-save-status');
            if (statusEl) statusEl.textContent = '⏰ Snoozed for ' + mins + ' min';
        }
        window.snoozeActiveAlarm = snoozeActiveAlarm;

        function saveAlarmPrefsAndEnable() {
            var readChk = function(id) { var el = document.getElementById(id); return el ? Boolean(el.checked) : true; };
            var readVal = function(id, fb) { var el = document.getElementById(id); return (el && /^\\d{2}:\\d{2}$/.test(el.value)) ? el.value : fb; };
            var prefs = {
                amEnabled: readChk('alarm-am-enabled'),
                amTime: readVal('alarm-am-time', '07:00'),
                midEnabled: readChk('alarm-mid-enabled'),
                midTime: readVal('alarm-mid-time', '14:00'),
                pmEnabled: readChk('alarm-pm-enabled'),
                pmTime: readVal('alarm-pm-time', '20:30'),
                soundEnabled: readChk('alarm-sound-enabled')
            };
            saveAlarmPrefs(prefs);
            updateAlarmSyncLinks();
            localStorage.setItem(NUDGES_KEY, '1');
            updateNudgeBtnLabel();
            var statusEl = document.getElementById('alarm-save-status');
            if (statusEl) statusEl.textContent = '✅ Saved!';

            if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
                Notification.requestPermission().then(function(perm) {
                    if (perm === 'granted') {
                        triggerRiderAlarm('⏰ FinaTrack Alarms Active', 'Reminders set for ' + format12h(prefs.amTime) + ', ' + format12h(prefs.midTime) + ' & ' + format12h(prefs.pmTime) + '.', '/rider#morning-quest-card', 'finatrack-nudge-welcome', true);
                    }
                });
            }
        }
        window.saveAlarmPrefsAndEnable = saveAlarmPrefsAndEnable;

        function toggleQuestNudges() {
            var enabled = localStorage.getItem(NUDGES_KEY) === '1';
            if (enabled) {
                localStorage.setItem(NUDGES_KEY, '0');
                updateNudgeBtnLabel();
                return;
            }
            if (typeof Notification === 'undefined') {
                localStorage.setItem(NUDGES_KEY, '1');
                updateNudgeBtnLabel();
                return;
            }
            Notification.requestPermission().then(function(perm) {
                if (perm === 'granted') {
                    localStorage.setItem(NUDGES_KEY, '1');
                    updateNudgeBtnLabel();
                    triggerRiderAlarm('⏰ FinaTrack Phone Alarms ON', 'We will chime & remind you at your Morning, Mid-Shift & Evening times.', '/rider#morning-quest-card', 'finatrack-nudge-welcome', true);
                }
            });
        }
        window.toggleQuestNudges = toggleQuestNudges;

        function parseHHMMToMins(hhmm) {
            var parts = String(hhmm || '').split(':');
            if (parts.length !== 2) return -1;
            return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
        }

        function checkScheduledQuestNudge() {
            if (localStorage.getItem(NUDGES_KEY) !== '1') return;
            var now = new Date();
            var todayKey = now.toISOString().slice(0, 10);
            var mins = now.getHours() * 60 + now.getMinutes();
            var prefs = loadAlarmPrefs();
            var unrevealed = ${daily_quest && daily_quest.mode === 'FLEX_RANDOM' && !daily_quest.isRevealedToday ? 'true' : 'false'};
            var todayGross = ${Number(todayGrossEarned || 0)};
            var amMins = parseHHMMToMins(prefs.amTime);
            var midMins = parseHHMMToMins(prefs.midTime);
            var pmMins = parseHHMMToMins(prefs.pmTime);

            if (prefs.amEnabled && amMins >= 0 && mins >= amMins && mins < amMins + 240 && unrevealed && !localStorage.getItem(NUDGE_SENT_PREFIX + todayKey + '_am')) {
                localStorage.setItem(NUDGE_SENT_PREFIX + todayKey + '_am', '1');
                triggerRiderAlarm('☀️ Morning Alarm: Mystery Card Ready', 'Tap to flip today\\'s exact quest target on FinaTrack!', '/rider#morning-quest-card', 'finatrack-am-' + todayKey, false);
            } else if (prefs.midEnabled && midMins >= 0 && mins >= midMins && mins < midMins + 180 && !localStorage.getItem(NUDGE_SENT_PREFIX + todayKey + '_mid')) {
                localStorage.setItem(NUDGE_SENT_PREFIX + todayKey + '_mid', '1');
                var s = loadLiveShift();
                var curG = Math.max(todayGross, Number(s.gross) || 0);
                var target = Number(typeof STRICT_TODAY_GROSS_TARGET !== 'undefined' ? STRICT_TODAY_GROSS_TARGET : 0) || 1700;
                var left = Math.max(0, Math.round(target - curG));
                var midBody = left <= 0 ? 'Card already crushed! Keep banking extra profit.' : 'Quick check: Ksh ' + left.toLocaleString() + ' left today. Scan a screenshot to update fast!';
                triggerRiderAlarm('⚡ Mid-Shift Pace Check', midBody, '/rider#live-shift-card', 'finatrack-mid-' + todayKey, false);
            } else if (prefs.pmEnabled && pmMins >= 0 && mins >= pmMins && todayGross <= 0 && !localStorage.getItem(NUDGE_SENT_PREFIX + todayKey + '_pm')) {
                localStorage.setItem(NUDGE_SENT_PREFIX + todayKey + '_pm', '1');
                triggerRiderAlarm('🌙 Evening Alarm: Shift Check-In', 'No shift logged yet today — save your earnings to protect your streak!', '/rider#live-shift-card', 'finatrack-pm-' + todayKey, false);
            }
        }

        // ------------------------------------------------------------------
        // 📶 OFFLINE PWA SMART-ENTRY QUEUE (finatrack_offline_queue_v1)
        // ------------------------------------------------------------------
        var OFFLINE_QUEUE_KEY = 'finatrack_offline_queue_v1';

        function readOfflineQueue() {
            try {
                var arr = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
                return Array.isArray(arr) ? arr : [];
            } catch (e) { return []; }
        }

        function writeOfflineQueue(arr) {
            try { localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(arr)); } catch (e) {}
            renderOfflineQueueBanner();
        }

        function renderOfflineQueueBanner() {
            var banner = document.getElementById('rider-offline-queue-banner');
            if (!banner) return;
            var q = readOfflineQueue();
            if (q.length > 0) {
                banner.classList.remove('hidden');
                banner.textContent = '📶 ' + q.length + ' offline log' + (q.length === 1 ? '' : 's') + ' queued — will auto-sync when back online.';
            } else {
                banner.classList.add('hidden');
                banner.textContent = '';
            }
        }

        function flushOfflineSmartQueue() {
            if (!navigator.onLine) return;
            var q = readOfflineQueue();
            if (q.length === 0) return;
            var csrf = typeof getCsrfToken === 'function' ? getCsrfToken() : '';
            var remaining = [];
            Promise.all(q.map(function(item) {
                var body = new URLSearchParams({
                    smart_input: String(item.text || ''),
                    redirect_to: String(item.redirect_to || '/rider'),
                    _csrf: csrf
                }).toString();
                return fetch('/smart-entry', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'X-CSRF-Token': csrf
                    },
                    body: body
                }).then(function(res) {
                    if (!res.ok && res.status !== 303) remaining.push(item);
                }).catch(function() {
                    remaining.push(item);
                });
            })).then(function() {
                writeOfflineQueue(remaining);
            });
        }

        document.addEventListener('DOMContentLoaded', function() {
            renderLiveShift();
            var s = loadLiveShift();
            if (s.active && !liveShiftTimerInterval) {
                liveShiftTimerInterval = setInterval(renderLiveShift, 15000);
            }
            hydrateAlarmPanel();
            updateNudgeBtnLabel();
            checkScheduledQuestNudge();
            if (!_alarmCheckInterval) {
                _alarmCheckInterval = setInterval(checkScheduledQuestNudge, 30000);
            }

            // Wire temporary on-device screenshot/camera inputs
            var ocrFileInp = document.getElementById('live-shift-ocr-file');
            if (ocrFileInp) {
                ocrFileInp.addEventListener('change', function(ev) {
                    var f = ev.target && ev.target.files ? ev.target.files[0] : null;
                    if (f) handleLiveShiftScanFile(f);
                });
            }
            var ocrCamInp = document.getElementById('live-shift-ocr-camera');
            if (ocrCamInp) {
                ocrCamInp.addEventListener('change', function(ev) {
                    var f = ev.target && ev.target.files ? ev.target.files[0] : null;
                    if (f) handleLiveShiftScanFile(f);
                });
            }

            // Handle ?snooze=15, ?auto_scan=1 shortcut & ?shared_scan=1 Android Share Target
            try {
                var qs = new URLSearchParams(window.location.search);
                var snoozeMins = Number(qs.get('snooze') || 0);
                if (snoozeMins > 0 && snoozeMins <= 120) {
                    _activeAlarmCtx = { title: 'FinaTrack Reminder', body: 'Snoozed alarm — check your target & progress!', url: '/rider#morning-quest-card', tag: 'finatrack-snooze' };
                    snoozeActiveAlarm(snoozeMins);
                }

                if (qs.get('auto_scan') === '1') {
                    var scanCard = document.getElementById('live-shift-card');
                    var stEl = document.getElementById('live-shift-scan-status');
                    if (scanCard && scanCard.scrollIntoView) scanCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    if (stEl) {
                        stEl.classList.remove('hidden');
                        stEl.textContent = '📸 Ready! Tap Scan Screenshot or Snap Photo below to check your remaining amount.';
                    }
                    qs.delete('auto_scan');
                    window.history.replaceState({}, '', window.location.pathname + (qs.toString() ? '?' + qs.toString() : '') + window.location.hash);
                }

                if (qs.get('shared_scan') === '1') {
                    qs.delete('shared_scan');
                    window.history.replaceState({}, '', window.location.pathname + (qs.toString() ? '?' + qs.toString() : '') + window.location.hash);
                    var liveCard = document.getElementById('live-shift-card');
                    if (liveCard && liveCard.scrollIntoView) liveCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    fetch('/_share_tmp/latest').then(function(res) {
                        if (!res.ok) throw new Error('No shared image found');
                        return res.blob();
                    }).then(function(blob) {
                        if (window.caches) { try { caches.delete('finatrack-share-tmp'); } catch (ce) {} }
                        var f = new File([blob], 'shared-screenshot.png', { type: blob.type || 'image/png' });
                        handleLiveShiftScanFile(f);
                    }).catch(function() {
                        var st = document.getElementById('live-shift-scan-status');
                        if (st) { st.classList.remove('hidden'); st.textContent = '📸 Shared image expired — tap Scan Screenshot to pick it again.'; }
                    });
                }
            } catch (e) {}

            // Listen for SW snooze message when app tab is already open
            if (navigator.serviceWorker) {
                navigator.serviceWorker.addEventListener('message', function(ev) {
                    var msg = ev && ev.data ? ev.data : {};
                    if (msg.type === 'ALARM_SNOOZED') {
                        _activeAlarmCtx = { title: msg.title || 'FinaTrack Alarm', body: msg.body || '', url: msg.url || '/rider#morning-quest-card', tag: 'finatrack-sw-snooze' };
                        snoozeActiveAlarm(Number(msg.minutes) || 15);
                    }
                });
            }

            renderOfflineQueueBanner();
            if (navigator.onLine) flushOfflineSmartQueue();

            var riderSmartForm = document.getElementById('rider-smart-entry-form');
            if (riderSmartForm) {
                riderSmartForm.addEventListener('submit', function(ev) {
                    if (!navigator.onLine) {
                        ev.preventDefault();
                        var inp = document.getElementById('rider-smart-input');
                        var txt = inp ? String(inp.value || '').trim() : '';
                        if (txt) {
                            var q = readOfflineQueue();
                            q.push({ text: txt, redirect_to: '/rider', ts: Date.now() });
                            writeOfflineQueue(q);
                            if (inp) inp.value = '';
                        }
                    }
                });
            }
        });
        // ------------------------------------------------------------------
        // 🏆 WEEKLY HUSTLE SCORECARD COPY & PRIVACY-SAFE SHARE
        // ------------------------------------------------------------------
        var WEEKLY_SCORECARD_DATA = ${safeJsonForScript({ THIS: weeklyScorecardThis, LAST: weeklyScorecardLast, active: defaultScorecardWeek })};

        function setScorecardWeek(wk) {
            WEEKLY_SCORECARD_DATA.active = wk === 'LAST' ? 'LAST' : 'THIS';
            var bThis = document.getElementById('scorecard-wk-this');
            var bLast = document.getElementById('scorecard-wk-last');
            if (bThis) bThis.className = 'px-2 py-0.5 rounded-md transition ' + (WEEKLY_SCORECARD_DATA.active === 'THIS' ? 'bg-purple-600 text-white' : 'text-purple-300 hover:text-white');
            if (bLast) bLast.className = 'px-2 py-0.5 rounded-md transition ' + (WEEKLY_SCORECARD_DATA.active === 'LAST' ? 'bg-purple-600 text-white' : 'text-purple-300 hover:text-white');
            renderWeeklyScorecardPreview();
        }
        window.setScorecardWeek = setScorecardWeek;

        function getActiveScorecardText() {
            var chk = document.getElementById('scorecard-privacy-toggle');
            var cur = WEEKLY_SCORECARD_DATA[WEEKLY_SCORECARD_DATA.active] || WEEKLY_SCORECARD_DATA.THIS;
            return (chk && chk.checked) ? cur.privacyText : cur.fullText;
        }

        function renderWeeklyScorecardPreview() {
            var pre = document.getElementById('weekly-scorecard-preview');
            if (pre) pre.textContent = getActiveScorecardText();
        }
        window.renderWeeklyScorecardPreview = renderWeeklyScorecardPreview;

        function copyWeeklyScorecard() {
            var text = getActiveScorecardText();
            var st = document.getElementById('scorecard-copy-status');
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(function() {
                    if (st) { st.classList.remove('hidden'); st.textContent = '✅ Copied! Ready to paste into WhatsApp or Notes.'; }
                }).catch(function() {
                    if (st) { st.classList.remove('hidden'); st.textContent = '⚠️ Press & hold preview text to copy.'; }
                });
            } else if (st) {
                st.classList.remove('hidden');
                st.textContent = '⚠️ Press & hold preview text to copy.';
            }
        }
        window.copyWeeklyScorecard = copyWeeklyScorecard;

        function shareWeeklyScorecard() {
            var text = getActiveScorecardText();
            if (navigator.share) {
                navigator.share({ title: 'FinaTrack Weekly Hustle Scorecard', text: text }).catch(function() {});
            } else {
                copyWeeklyScorecard();
            }
        }
        window.shareWeeklyScorecard = shareWeeklyScorecard;

        window.addEventListener('online', flushOfflineSmartQueue);
    </script>
    ${renderGlobalSearchModal({ currentHub: '/rider', accounts })}
</body>
</html>`;
}
