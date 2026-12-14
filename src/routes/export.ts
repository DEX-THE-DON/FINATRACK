import { Hono } from 'hono';
import { AppEnv, getRequestContext } from '../db/supabase';
import { sortTransactionsLatestFirst } from '../utils/math';
import { sanitizeCsvCell } from '../utils/security';

export const exportRoutes = new Hono<{ Bindings: AppEnv }>();

exportRoutes.get('/finance/export/csv', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  if (!userId) {
    return c.redirect('/login?toast=Please+log+in+to+export+your+financial+data', 303);
  }

  const txQuery = supabase.from('transactions').select('*').eq('user_id', userId).order('date', { ascending: false }).order('created_at', { ascending: false });
  const accQuery = supabase.from('accounts').select('id, name').eq('user_id', userId);

  const [{ data: txs }, { data: accounts }] = await Promise.all([txQuery, accQuery]);

  const accMap = new Map((accounts || []).map((a: any) => [a.id, a.name]));
  const liveRate = 129.0; // Standard USD to KES rate

  let csvContent = 'ID,Date,Account,Type,Category,Amount_KES,Amount_USD,Description\n';

  const sortedTxs = sortTransactionsLatestFirst(txs || []);

  for (const t of sortedTxs) {
    const amtKes = Number(t.amount || 0);
    const amtUsd = (amtKes / liveRate).toFixed(2);
    const accName = accMap.get(t.account_id || '') || 'Unknown';
    const dateStr = (t.date || '').slice(0, 10);

    csvContent += [
      sanitizeCsvCell(t.id),
      sanitizeCsvCell(dateStr),
      sanitizeCsvCell(accName),
      sanitizeCsvCell(t.transaction_type),
      sanitizeCsvCell(t.category),
      amtKes.toFixed(2),
      amtUsd,
      sanitizeCsvCell(t.description || ''),
    ].join(',') + '\n';
  }

  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return c.text(csvContent, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="Finatrack_Ledger_${today}.csv"`,
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'X-Content-Type-Options': 'nosniff',
  });
});

exportRoutes.get('/rider/export/csv', async (c) => {
  const { supabase, userId } = await getRequestContext(c);
  if (!userId) {
    return c.redirect('/login?toast=Please+log+in+to+export+your+shift+logs', 303);
  }

  const logQuery = supabase.from('rider_logs').select('*').eq('user_id', userId).order('date', { ascending: false });
  const bikeQuery = supabase.from('bikes').select('id, plate_number, model_name').eq('user_id', userId);

  const [{ data: logs }, { data: bikes }] = await Promise.all([logQuery, bikeQuery]);

  const bikeMap = new Map((bikes || []).map((b: any) => [b.id, `${b.plate_number} (${b.model_name || 'Bike'})`]));

  let csvContent = 'ID,Date,Bike,Power_Type,Start_Time,End_Time,Hours,Trips,Distance_Km,Station,Swaps_Count,Fuel_Litres,Energy_Cost_KES,Food_KES,Airtime_KES,Maintenance_KES,Misc_KES,Total_Earned_KES,Total_Expenses_KES,Net_Remittance_KES\n';

  for (const l of logs || []) {
    const bikeStr = bikeMap.get(l.bike_id || '') || 'Default Bike';
    const powerType = l.power_type || 'PETROL';
    const earnedKes = Number(l.total_earned || 0).toFixed(2);
    const fuelKes = Number(l.fuel_cost || 0).toFixed(2);
    const foodKes = Number(l.food_spent || 0).toFixed(2);
    const airtimeKes = Number(l.airtime_spent || 0).toFixed(2);
    const maintKes = Number(l.maintenance_cost || 0).toFixed(2);
    const miscKes = Number(l.misc_expenses || 0).toFixed(2);

    const totalExpKes = (
      Number(fuelKes) +
      Number(foodKes) +
      Number(airtimeKes) +
      Number(maintKes) +
      Number(miscKes)
    ).toFixed(2);

    const netRemitKes = (Number(earnedKes) - Number(totalExpKes)).toFixed(2);

    csvContent += [
      sanitizeCsvCell(l.id),
      sanitizeCsvCell(l.date),
      sanitizeCsvCell(bikeStr),
      sanitizeCsvCell(powerType),
      sanitizeCsvCell(l.start_time || ''),
      sanitizeCsvCell(l.end_time || ''),
      Number(l.shift_hours || 0),
      Number(l.trips_completed || 0),
      Number(l.kilometers || 0),
      sanitizeCsvCell(l.fuel_station || (powerType === 'ELECTRIC' ? 'SPIRO' : 'RUBIS')),
      Number(l.swaps_count || 0),
      Number(l.fuel_litres || 0),
      fuelKes,
      foodKes,
      airtimeKes,
      maintKes,
      miscKes,
      earnedKes,
      totalExpKes,
      netRemitKes,
    ].join(',') + '\n';
  }

  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return c.text(csvContent, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="Finatrack_Rider_Shifts_${today}.csv"`,
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'X-Content-Type-Options': 'nosniff',
  });
});
