import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { setCookie } from 'hono/cookie';
import { Database } from '../types/database';
import { buildCookieOptions, getSigningSecret, verifySignedValue } from '../utils/security';

export interface AppEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SESSION_SECRET?: string;
  APP_SECRET?: string;
  ENVIRONMENT?: string;
  PAYSTACK_PUBLIC_KEY?: string;
  PAYSTACK_SECRET_KEY?: string;
  PAYSTACK_PAYWALL_EMAIL?: string;
  PAYSTACK_SHIFT_FEE_KES?: string;
}

/**
 * Enforces strict tenant/owner isolation on every Supabase/mock query.
 * Authenticated users only see rows with user_id = userId; guests only see user_id IS NULL.
 */
export function scopeQueryByOwner<T = any>(query: T, userId: string | null): T {
  const q: any = query;
  if (!q) return query;
  return userId ? q.eq('user_id', userId) : q.is('user_id', null);
}

// In-memory store for local testing when cloud Supabase credentials are not yet supplied
export const inMemoryStore: Record<string, any[]> = {
  users: [],
  accounts: [],
  transactions: [],
  goals: [],
  budgets: [],
  debts: [],
  bills: [],
  bikes: [],
  rider_logs: [],
  maintenance_schedules: [],
  compliance_deadlines: [],
  bike_financings: [],
  user_preferences: [],
  allocation_rules: [
    { id: '1', bucket_name: 'Ziidi MMF (Safaricom)', target_type: 'ACCOUNT', percentage: 20.0, icon: '📈', is_active: 1 },
    { id: '2', bucket_name: 'Lock / Sacco Savings', target_type: 'ACCOUNT', percentage: 20.0, icon: '🔒', is_active: 1 },
    { id: '3', bucket_name: 'Savings Goals', target_type: 'GOAL', percentage: 15.0, icon: '🎯', is_active: 1 },
    { id: '4', bucket_name: 'Recurring Bills Reserve', target_type: 'ACCOUNT', percentage: 15.0, icon: '⚡', is_active: 1 },
    { id: '5', bucket_name: 'Daily Living Expenses', target_type: 'CASH', percentage: 30.0, icon: '💵', is_active: 1 }
  ],
};

function matchesFilters(row: any, filters: Array<(r: any) => boolean>): boolean {
  return filters.every((fn) => fn(row));
}

export function createMockClient() {
  return {
    __isMock: true,
    auth: {
      async signUp({ email, password, options }: any) {
        const normEmail = String(email || '').toLowerCase().trim();
        const existing = (inMemoryStore.users || []).find((u: any) => u.email.toLowerCase() === normEmail);
        if (existing) {
          return { data: { user: null, session: null }, error: { message: 'Unable to create account with this email.' } };
        }
        const user = {
          id: `usr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          email: normEmail,
          password,
          user_metadata: options?.data || { full_name: normEmail.split('@')[0] },
          created_at: new Date().toISOString(),
        };
        inMemoryStore.users.push(user);
        const session = { access_token: `mock-token-${user.id}`, expires_in: 3600 };
        return { data: { user, session }, error: null };
      },
      async signInWithPassword({ email, password }: any) {
        const normEmail = String(email || '').toLowerCase().trim();
        const user = (inMemoryStore.users || []).find((u: any) => u.email.toLowerCase() === normEmail);
        if (!user || !user.password || user.password !== password) {
          return { data: { user: null, session: null }, error: { message: 'Invalid email or password.' } };
        }
        const session = { access_token: `mock-token-${user.id}`, expires_in: 3600 };
        return { data: { user, session }, error: null };
      },
      async getUser(token: string) {
        if (!token || !token.startsWith('mock-token-')) {
          return { data: { user: null }, error: { message: 'Invalid token' } };
        }
        const userId = token.slice('mock-token-'.length);
        const user = (inMemoryStore.users || []).find((u: any) => u.id === userId);
        if (user) {
          return { data: { user }, error: null };
        }
        return { data: { user: null }, error: { message: 'User not found' } };
      },
      async signOut() {
        return { error: null };
      },
    },
    from(table: string) {
      if (!inMemoryStore[table]) inMemoryStore[table] = [];
      let mode: 'select' | 'update' | 'delete' = 'select';
      let updateValues: any = null;
      const filters: Array<(r: any) => boolean> = [];
      let orderConfig: { col: string; ascending: boolean } | null = null;
      let limitCount: number | null = null;
      let wantSelectAfterMutate = false;

      const executeSelect = () => {
        let rows = inMemoryStore[table].filter((r) => matchesFilters(r, filters)).map((r) => ({ ...r }));
        if (orderConfig) {
          const { col, ascending } = orderConfig;
          rows.sort((a, b) => {
            if (a[col] < b[col]) return ascending ? -1 : 1;
            if (a[col] > b[col]) return ascending ? 1 : -1;
            return 0;
          });
        }
        if (limitCount !== null) {
          rows = rows.slice(0, limitCount);
        }
        return rows;
      };

      const executeMutation = () => {
        if (mode === 'update') {
          const updatedRows: any[] = [];
          inMemoryStore[table] = inMemoryStore[table].map((r) => {
            if (matchesFilters(r, filters)) {
              const next = { ...r, ...updateValues };
              updatedRows.push(next);
              return next;
            }
            return r;
          });
          return { data: wantSelectAfterMutate ? updatedRows : null, error: null };
        }
        if (mode === 'delete') {
          const deletedRows: any[] = [];
          inMemoryStore[table] = inMemoryStore[table].filter((r) => {
            if (matchesFilters(r, filters)) {
              deletedRows.push(r);
              return false;
            }
            return true;
          });
          return { data: wantSelectAfterMutate ? deletedRows : null, error: null };
        }
        return { data: executeSelect(), error: null };
      };

      const builder: any = {
        select(_cols = '*') {
          if (mode === 'update' || mode === 'delete') {
            wantSelectAfterMutate = true;
          }
          return builder;
        },
        order(col: string, { ascending = true } = {}) {
          orderConfig = { col, ascending };
          return builder;
        },
        limit(n: number) {
          limitCount = n;
          return builder;
        },
        eq(col: string, val: any) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        neq(col: string, val: any) {
          filters.push((r) => r[col] !== val);
          return builder;
        },
        is(col: string, val: any) {
          filters.push((r) => r[col] === val || (val === null && (r[col] === null || r[col] === undefined)));
          return builder;
        },
        in(col: string, vals: any[]) {
          const set = new Set(vals || []);
          filters.push((r) => set.has(r[col]));
          return builder;
        },
        async single() {
          const res = executeMutation();
          const list = Array.isArray(res.data) ? res.data : [];
          return { data: list[0] || null, error: null };
        },
        insert(items: any) {
          const list = Array.isArray(items) ? items : [items];
          const created = list.map((item) => ({
            id: item.id || `mock-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            created_at: new Date().toISOString(),
            ...item,
          }));
          inMemoryStore[table].push(...created);
          return {
            select(_cols?: string) {
              return {
                single: async () => ({ data: created[0] || null, error: null }),
                then: (resolve: any) => resolve({ data: created, error: null })
              };
            },
            single: async () => ({ data: created[0] || null, error: null }),
            then: (resolve: any) => resolve({ data: Array.isArray(items) ? created : created[0], error: null })
          };
        },
        update(values: any) {
          mode = 'update';
          updateValues = values;
          return builder;
        },
        delete() {
          mode = 'delete';
          return builder;
        },
        upsert(values: any, opts?: { onConflict?: string }) {
          const list = Array.isArray(values) ? values : [values];
          const conflictCols = opts?.onConflict
            ? String(opts.onConflict).split(',').map((s) => s.trim()).filter(Boolean)
            : [];
          const upserted: any[] = [];
          for (const val of list) {
            const item = {
              id: val.id || `mock-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
              ...val,
            };
            const idx = inMemoryStore[table].findIndex((r) => {
              if (conflictCols.length > 0) {
                return conflictCols.every((col) => (r[col] ?? null) === (val[col] ?? null));
              }
              return (
                r.category &&
                r.category === val.category &&
                (r.user_id ?? null) === (val.user_id ?? null)
              );
            });
            if (idx >= 0) {
              inMemoryStore[table][idx] = { ...inMemoryStore[table][idx], ...item };
              upserted.push(inMemoryStore[table][idx]);
            } else {
              inMemoryStore[table].push(item);
              upserted.push(item);
            }
          }
          return {
            select(_cols?: string) {
              return {
                single: async () => ({ data: upserted[0] || null, error: null }),
                then: (resolve: any) => resolve({ data: upserted, error: null }),
              };
            },
            single: async () => ({ data: upserted[0] || null, error: null }),
            then: (resolve: any) => resolve({ data: Array.isArray(values) ? upserted : upserted[0], error: null })
          };
        },
        then(resolve: any, reject?: any) {
          try {
            resolve(executeMutation());
          } catch (err) {
            if (reject) reject(err);
          }
        }
      };

      return builder;
    }
  };
}

let isSupabaseHealthy = true;
let lastHealthCheck = 0;

export function markSupabaseUnhealthy() {
  isSupabaseHealthy = false;
  lastHealthCheck = Date.now();
}

export function getSupabaseClient(env?: AppEnv, authHeader?: string): SupabaseClient<any> {
  const envObj = env || {};
  const procEnv = typeof process !== 'undefined' && process.env ? process.env : ({} as Record<string, string | undefined>);
  let url = envObj.SUPABASE_URL || procEnv.SUPABASE_URL;
  const key = envObj.SUPABASE_ANON_KEY || procEnv.SUPABASE_ANON_KEY;

  if (!url || !key || url.includes('placeholder')) {
    return createMockClient() as any;
  }

  // Strip trailing /rest/v1 or trailing slash so createClient gets the proper base URL
  url = url.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: authHeader ? { Authorization: authHeader } : {},
      fetch: (input: any, init: any) => {
        // 8s timeout so mobile/edge Supabase Auth token refreshes never abort prematurely
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => {
          controller.abort();
        }, 8000) : null;
        const fetchOpts = controller && init ? { ...init, signal: controller.signal } : init;
        return fetch(input, fetchOpts)
          .finally(() => {
            if (timer) clearTimeout(timer);
          });
      }
    },
  });
}

export async function getRequestContext(c: any) {
  const env = c.env || {};
  const cookieHeader = c.req.header('cookie') || '';
  const cookies: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) cookies[k] = v;
    }
  }

  const rawToken = cookies['sb-access-token'] || c.req.header('authorization')?.replace(/^Bearer\s+/i, '') || '';
  let token = rawToken;
  try {
    token = decodeURIComponent(rawToken);
  } catch {
    token = rawToken;
  }

  const isMockToken = token.startsWith('mock-token-');
  const authHeader = token && !isMockToken ? `Bearer ${token}` : undefined;
  let supabase = getSupabaseClient(env, authHeader);
  const isMockClient = Boolean((supabase as any)?.__isMock);

  let user: any = null;
  let username = '';
  let email = '';
  let isLoggedIn = false;
  let verified = false;
  let refreshedRefreshToken = '';

  if (token) {
    // 1. Remote Supabase JWT verification (only when not a mock token and not mock client)
    if (!isMockToken && !isMockClient) {
      try {
        const { data: userData, error } = await supabase.auth.getUser(token);
        if (!error && userData?.user) {
          user = userData.user;
          isLoggedIn = true;
          email = userData.user.email || '';
          username = userData.user.user_metadata?.full_name || email.split('@')[0] || 'Member';
          verified = true;
        }
      } catch {
        // Handled below via refresh token if available
      }
    }

    // 2. Mock client verification: ONLY allowed when Supabase client is mock AND token has a valid HMAC signature
    if (!verified && isMockClient && isMockToken) {
      let sigCookie = cookies['finatrack_session_sig'] || '';
      try {
        if (sigCookie) sigCookie = decodeURIComponent(sigCookie);
      } catch {}
      const signedPayload = sigCookie ? await verifySignedValue(sigCookie, getSigningSecret(env)) : null;
      if (signedPayload && signedPayload === token) {
        const { data: mockData } = await supabase.auth.getUser(token);
        if (mockData?.user) {
          user = mockData.user;
          isLoggedIn = true;
          email = mockData.user.email || '';
          username = mockData.user.user_metadata?.full_name || email.split('@')[0] || 'Member';
          verified = true;
        }
      }
    }
  }

  // 3. Proactively refresh expired/absent real Supabase session via refresh token (even when sb-access-token cookie expired!)
  if (!verified && !isMockClient) {
    const decodeSafe = (raw?: string) => {
      if (!raw) return '';
      try { return decodeURIComponent(raw); } catch { return raw; }
    };
    const refreshCandidates = Array.from(
      new Set([decodeSafe(cookies['sb-refresh-token']), decodeSafe(cookies['finatrack_pin_refresh_token'])].filter(Boolean))
    );
    for (const refreshToken of refreshCandidates) {
      try {
        const rawClient = getSupabaseClient(env);
        if ((rawClient as any).__isMock) break;
        const { data: refData, error: refError } = await rawClient.auth.refreshSession({ refresh_token: refreshToken });
        if (!refError && refData?.session && refData?.user) {
          user = refData.user;
          isLoggedIn = true;
          email = user.email || '';
          username = user.user_metadata?.full_name || email.split('@')[0] || 'Member';
          verified = true;
          token = refData.session.access_token;
          supabase = getSupabaseClient(env, `Bearer ${token}`);
          const maxAgeAccess = Math.min(refData.session.expires_in || 3600, 86400);
          try {
            setCookie(c, 'sb-access-token', token, buildCookieOptions(c, { maxAge: maxAgeAccess }));
            setCookie(c, 'finatrack_user', username, buildCookieOptions(c, { maxAge: maxAgeAccess }));
            setCookie(c, 'finatrack_email', email, buildCookieOptions(c, { maxAge: maxAgeAccess }));
            if (refData.session.refresh_token) {
              refreshedRefreshToken = refData.session.refresh_token;
              setCookie(c, 'sb-refresh-token', refreshedRefreshToken, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
              setCookie(c, 'finatrack_pin_refresh_token', refreshedRefreshToken, buildCookieOptions(c, { maxAge: 60 * 60 * 24 * 30 }));
            }
          } catch {}
          break;
        }
      } catch {}
    }
  }

  const rawId = isLoggedIn && user?.id ? String(user.id) : null;
  const isValidUuid = rawId ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId) : false;
  const effectiveUserId = isLoggedIn ? (isValidUuid ? rawId : (isMockClient ? rawId : null)) : null;

  return {
    supabase,
    user,
    userId: effectiveUserId,
    isLoggedIn: Boolean(isLoggedIn && effectiveUserId),
    username: isLoggedIn ? (username || 'Member') : 'Guest',
    email: isLoggedIn ? email : '',
    token: isLoggedIn ? token : '',
    refreshedRefreshToken,
  };
}
