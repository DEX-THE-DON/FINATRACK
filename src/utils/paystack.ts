export interface PaystackVerifyResult {
  success: boolean;
  amountKes?: number;
  reference?: string;
  channel?: string;
  message?: string;
  raw?: any;
}

export interface PaystackConfig {
  publicKey: string;
  secretKey: string;
  paywallEmail: string;
  shiftFeeKes: number;
}

export interface PaystackVerifyOptions {
  allowTestMock?: boolean;
  expectedAmountKes?: number;
}

const usedPaystackReferences = new Set<string>();

export function isPaystackReferenceUsed(reference: string): boolean {
  return usedPaystackReferences.has(String(reference || '').trim());
}

export function markPaystackReferenceUsed(reference: string): void {
  const cleanRef = String(reference || '').trim();
  if (!cleanRef) return;
  if (usedPaystackReferences.size > 5000) {
    usedPaystackReferences.clear();
  }
  usedPaystackReferences.add(cleanRef);
}

export function clearUsedPaystackReferences(): void {
  usedPaystackReferences.clear();
}

export function getPaystackConfig(c?: any): PaystackConfig {
  const env = c?.env || {};
  const procEnv = typeof process !== 'undefined' && process.env ? process.env : ({} as Record<string, string | undefined>);
  return {
    publicKey: String(env.PAYSTACK_PUBLIC_KEY || procEnv.PAYSTACK_PUBLIC_KEY || 'pk_live_b022e1dacdacdeebb08984a294e68edf3ed1c4ea').trim(),
    secretKey: String(env.PAYSTACK_SECRET_KEY || procEnv.PAYSTACK_SECRET_KEY || '').trim(),
    paywallEmail: String(env.PAYSTACK_PAYWALL_EMAIL || procEnv.PAYSTACK_PAYWALL_EMAIL || 'dex@gmail.com').toLowerCase().trim(),
    shiftFeeKes: Number(env.PAYSTACK_SHIFT_FEE_KES || procEnv.PAYSTACK_SHIFT_FEE_KES || 100),
  };
}

export function isPaystackServerConfigured(config?: PaystackConfig): boolean {
  const cfg = config || getPaystackConfig();
  return Boolean(cfg.secretKey && cfg.secretKey.trim().length >= 10 && cfg.publicKey && cfg.publicKey.trim().length >= 10);
}

export function isUserPaywalled(emailOrUser: string | null | undefined, config?: PaystackConfig): boolean {
  if (!emailOrUser) return false;
  const cfg = config || getPaystackConfig();
  const normalized = emailOrUser.toLowerCase().trim();
  // Strictly dex@gmail.com (or username 'dex')
  return normalized === cfg.paywallEmail || normalized === 'dex';
}

export async function verifyPaystackPayment(
  secretKey: string,
  reference: string,
  options: PaystackVerifyOptions = {}
): Promise<PaystackVerifyResult> {
  const cleanRef = String(reference || '').trim();
  if (!cleanRef) {
    return { success: false, message: 'Missing payment reference' };
  }

  if (!/^[A-Za-z0-9._-]{4,120}$/.test(cleanRef)) {
    return { success: false, message: 'Invalid payment reference format' };
  }

  if (isPaystackReferenceUsed(cleanRef)) {
    return { success: false, message: 'Payment reference has already been redeemed' };
  }

  const expectedAmount = Math.max(1, Number(options.expectedAmountKes || 1));

  // Mock test bypass ONLY allowed when explicitly opted in by unit tests
  if (cleanRef.startsWith('FT_TEST_MOCK_')) {
    if (options.allowTestMock === true) {
      markPaystackReferenceUsed(cleanRef);
      return {
        success: true,
        amountKes: Math.max(100, expectedAmount),
        reference: cleanRef,
        channel: 'test_mock',
        message: 'Mock verification successful',
      };
    }
    return { success: false, message: 'Test payment references are not accepted in live verification' };
  }

  // Fail closed when secret key is missing
  const cleanSecret = String(secretKey || '').trim();
  if (!cleanSecret) {
    return { success: false, message: 'Payment verification is not configured on the server (add PAYSTACK_SECRET_KEY in Cloudflare Pages Secrets)' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;

  try {
    const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(cleanRef)}`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${cleanSecret}`,
        'Content-Type': 'application/json',
      },
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!res.ok) {
      return {
        success: false,
        message: res.status === 401
          ? 'Paystack rejected server secret key (HTTP 401 — verify PAYSTACK_SECRET_KEY in Cloudflare Pages)'
          : `Paystack verification rejected (HTTP ${res.status})`,
      };
    }

    const json = (await res.json()) as any;
    if (json?.status === true && json?.data?.status === 'success') {
      const currency = String(json.data.currency || 'KES').toUpperCase();
      if (currency !== 'KES') {
        return { success: false, message: 'Invalid payment currency' };
      }
      const rawAmountSubunit = Number(json.data.amount);
      if (!Number.isFinite(rawAmountSubunit) || rawAmountSubunit <= 0) {
        return { success: false, message: 'Invalid verified payment amount' };
      }
      const amountKes = rawAmountSubunit / 100;
      if (amountKes < expectedAmount) {
        return {
          success: false,
          amountKes,
          message: `Verified payment amount (Ksh ${amountKes}) is less than required Ksh ${expectedAmount}`,
        };
      }
      markPaystackReferenceUsed(cleanRef);
      return {
        success: true,
        amountKes,
        reference: cleanRef,
        channel: json.data.channel || 'mpesa',
        message: 'Transaction successfully verified',
        raw: json.data,
      };
    }

    return {
      success: false,
      message: 'Transaction was not successful on Paystack',
    };
  } catch {
    return {
      success: false,
      message: 'Payment verification network timeout or failure',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
