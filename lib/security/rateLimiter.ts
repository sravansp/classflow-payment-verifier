/**
 * ClassFlow Payment Verifier — Serverless Sliding-Window Rate Limiter
 *
 * Uses the PostgreSQL `check_rate_limit` RPC so limits hold across ephemeral
 * Vercel serverless instances. Falls back cleanly to in-memory only if called
 * in unit tests without Supabase configured.
 */

import { getSupabaseAdmin } from '../supabase/admin';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs?: number;
}

export class RateLimiter {
  private memoryHits = new Map<string, number[]>();

  constructor(
    private maxRequests: number,
    private windowSeconds: number
  ) {}

  /**
   * Checks and records a rate-limit hit via Postgres RPC.
   */
  public async checkAsync(key: string): Promise<RateLimitResult> {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return this.checkMemory(key);
    }

    try {
      const db = getSupabaseAdmin();
      const { data, error } = await db.rpc('check_rate_limit', {
        p_key: key,
        p_max_requests: this.maxRequests,
        p_window_seconds: this.windowSeconds,
      });

      if (error) {
        console.error('[RateLimiter] RPC error, failing open:', error.message);
        return { allowed: true };
      }

      return data
        ? { allowed: true }
        : { allowed: false, retryAfterMs: this.windowSeconds * 1000 };
    } catch (err: any) {
      console.error('[RateLimiter] Unexpected error, failing open:', err?.message);
      return { allowed: true };
    }
  }

  /** Local in-memory check (used only when Supabase env is absent, e.g. unit tests). */
  public checkMemory(key: string): RateLimitResult {
    const now = Date.now();
    const windowMs = this.windowSeconds * 1000;
    const timestamps = (this.memoryHits.get(key) ?? []).filter((t) => now - t < windowMs);

    if (timestamps.length >= this.maxRequests) {
      const retryAfterMs = Math.max(windowMs - (now - timestamps[0]), 1000);
      this.memoryHits.set(key, timestamps);
      return { allowed: false, retryAfterMs };
    }

    timestamps.push(now);
    this.memoryHits.set(key, timestamps);
    return { allowed: true };
  }

  public reset(): void {
    this.memoryHits.clear();
  }
}

export const rateLimiters = {
  orderCreate: new RateLimiter(30, 60),
  verifyUtr: new RateLimiter(10, 60),
  imapTest: new RateLimiter(3, 60),
  webhookTest: new RateLimiter(5, 60),
};
