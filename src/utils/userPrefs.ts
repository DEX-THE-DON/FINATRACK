// ==============================================================================
// FINATRACK — CLOUD-SYNCED USER PREFERENCES (RLS-protected `user_preferences`)
// Keeps Mystery Deck, Trader config, and Webhook rotation nonce synced across
// Phone & PC while degrading cleanly when unauthenticated or on older schemas.
// ==============================================================================

export interface UserPreferencesRecord {
  user_id: string;
  strict_saver_json: Record<string, any>;
  trader_config_json: Record<string, any>;
  webhook_nonce: number;
  updated_at?: string;
}

export async function loadUserPreferences(
  supabase: any,
  userId: string | null | undefined
): Promise<UserPreferencesRecord | null> {
  if (!supabase || !userId) return null;
  try {
    const { data, error } = await supabase
      .from('user_preferences')
      .select('user_id, strict_saver_json, trader_config_json, webhook_nonce, updated_at')
      .eq('user_id', userId)
      .single();
    if (error || !data) return null;
    return {
      user_id: String(data.user_id || userId),
      strict_saver_json: data.strict_saver_json && typeof data.strict_saver_json === 'object' ? data.strict_saver_json : {},
      trader_config_json: data.trader_config_json && typeof data.trader_config_json === 'object' ? data.trader_config_json : {},
      webhook_nonce: Number.isFinite(Number(data.webhook_nonce)) ? Math.max(1, Math.floor(Number(data.webhook_nonce))) : 1,
      updated_at: data.updated_at ? String(data.updated_at) : undefined,
    };
  } catch {
    return null;
  }
}

export async function saveUserPreferences(
  supabase: any,
  userId: string | null | undefined,
  patch: {
    strict_saver_json?: Record<string, any>;
    trader_config_json?: Record<string, any>;
    webhook_nonce?: number;
  }
): Promise<UserPreferencesRecord | null> {
  if (!supabase || !userId) return null;
  try {
    const existing = await loadUserPreferences(supabase, userId);
    const nextRecord: UserPreferencesRecord = {
      user_id: userId,
      strict_saver_json: patch.strict_saver_json !== undefined
        ? { ...(existing?.strict_saver_json || {}), ...patch.strict_saver_json }
        : (existing?.strict_saver_json || {}),
      trader_config_json: patch.trader_config_json !== undefined
        ? { ...(existing?.trader_config_json || {}), ...patch.trader_config_json }
        : (existing?.trader_config_json || {}),
      webhook_nonce: patch.webhook_nonce !== undefined
        ? Math.max(1, Math.floor(patch.webhook_nonce))
        : (existing?.webhook_nonce || 1),
      updated_at: new Date().toISOString(),
    };
    await supabase.from('user_preferences').upsert(nextRecord, { onConflict: 'user_id' });
    return nextRecord;
  } catch {
    return null;
  }
}
