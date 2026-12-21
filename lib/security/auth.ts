/**
 * ClassFlow Payment Verifier — Multi-Tenant Authentication & Authorization
 *
 * Supports four strictly separated auth tiers:
 *  1. Academy API Key   (`Authorization: Bearer cf_live_...`) — server-to-server
 *  2. Academy Admin JWT (`Authorization: Bearer <supabase_jwt>`) — verified via Supabase
 *  3. Cron Secret       (`Authorization: Bearer <CRON_SECRET>`) — scheduled sync
 *  4. Platform Admin    (`Authorization: Bearer <PLATFORM_ADMIN_KEY>`) — academy onboarding
 *
 * Tenant isolation rule: `academyId` is ALWAYS derived from or validated against
 * the authenticated credential, never trusted blindly from request bodies.
 */

import crypto from 'crypto';
import type { NextRequest } from 'next/server';
import { getSupabaseAdmin, createSupabaseAuthVerifier } from '../supabase/admin';

export type AuthActor =
  | {
      kind: 'API_KEY';
      academyId: string;
      keyId: string;
      scopes: string[];
    }
  | {
      kind: 'ADMIN';
      academyId: string;
      userId: string;
      role: string;
    };

export type AuthResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 401 | 403 | 503; error: string };

export function secureCompare(provided: string, expected: string): boolean {
  const hash = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest();
  return crypto.timingSafeEqual(hash(provided), hash(expected));
}

export function extractBearerToken(req: NextRequest): string | null {
  const header = req.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export function generateAcademyApiKey(): { rawKey: string; keyPrefix: string; keyHash: string } {
  const random = crypto.randomBytes(24).toString('hex');
  const rawKey = `cf_live_${random}`;
  return {
    rawKey,
    keyPrefix: rawKey.slice(0, 14),
    keyHash: hashApiKey(rawKey),
  };
}

/**
 * Verifies Vercel Cron secret (`CRON_SECRET`).
 */
export function verifyCronAuth(req: NextRequest): AuthResult<{ kind: 'CRON' }> {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return { ok: false, status: 503, error: 'CRON_SECRET is not configured on the server.' };
  }
  const token = extractBearerToken(req);
  if (!token || !secureCompare(token, expected)) {
    return { ok: false, status: 401, error: 'Invalid cron authorization token.' };
  }
  return { ok: true, value: { kind: 'CRON' } };
}

/**
 * Verifies platform super-admin key (`PLATFORM_ADMIN_KEY`).
 */
export function verifyPlatformAdminAuth(req: NextRequest): AuthResult<{ kind: 'PLATFORM_ADMIN' }> {
  const expected = process.env.PLATFORM_ADMIN_KEY;
  if (!expected) {
    return { ok: false, status: 503, error: 'PLATFORM_ADMIN_KEY is not configured on the server.' };
  }
  const token = extractBearerToken(req);
  if (!token || !secureCompare(token, expected)) {
    return { ok: false, status: 401, error: 'Invalid platform admin authorization key.' };
  }
  return { ok: true, value: { kind: 'PLATFORM_ADMIN' } };
}

/**
 * Authenticates an academy-scoped request using either:
 *  - A per-academy API key (`cf_live_...`), OR
 *  - A Supabase user JWT belonging to `payment_academy_admins` for `targetAcademyId`.
 *
 * When `targetAcademyId` is provided, tenant membership is strictly enforced.
 */
export async function authenticateAcademyRequest(
  req: NextRequest,
  options?: { targetAcademyId?: string; requiredScope?: string }
): Promise<AuthResult<AuthActor>> {
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication required. Provide Authorization: Bearer <token>.',
    };
  }

  const db = getSupabaseAdmin();

  // 1. Per-academy API key path
  if (token.startsWith('cf_live_')) {
    const keyHash = hashApiKey(token);
    const { data, error } = await db
      .from('academy_api_keys')
      .select('id, academy_id, scopes, revoked_at')
      .eq('key_hash', keyHash)
      .maybeSingle();

    if (error || !data || data.revoked_at) {
      return { ok: false, status: 401, error: 'Invalid or revoked API key.' };
    }

    if (options?.targetAcademyId && data.academy_id !== options.targetAcademyId) {
      return { ok: false, status: 403, error: 'API key is not authorized for this academy.' };
    }

    const scopes: string[] = Array.isArray(data.scopes) ? data.scopes : [];
    if (options?.requiredScope && !scopes.includes(options.requiredScope) && !scopes.includes('*')) {
      return {
        ok: false,
        status: 403,
        error: `API key missing required scope: ${options.requiredScope}.`,
      };
    }

    // Best-effort last_used_at update (non-blocking for latency)
    void db
      .from('academy_api_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', data.id);

    return {
      ok: true,
      value: {
        kind: 'API_KEY',
        academyId: data.academy_id,
        keyId: data.id,
        scopes,
      },
    };
  }

  // 2. Supabase Admin JWT path
  if (!options?.targetAcademyId) {
    const headerAcademyId = req.headers.get('x-academy-id')?.trim();
    if (!headerAcademyId) {
      return {
        ok: false,
        status: 403,
        error: 'x-academy-id header is required when authenticating with a user JWT.',
      };
    }
    return verifySupabaseAdminForAcademy(token, headerAcademyId);
  }

  return verifySupabaseAdminForAcademy(token, options.targetAcademyId);
}

async function verifySupabaseAdminForAcademy(
  jwt: string,
  academyId: string
): Promise<AuthResult<AuthActor>> {
  const authClient = createSupabaseAuthVerifier();
  const { data: userData, error: userErr } = await authClient.auth.getUser(jwt);

  if (userErr || !userData?.user) {
    return { ok: false, status: 401, error: 'Invalid or expired authentication token.' };
  }

  const db = getSupabaseAdmin();
  const { data: membership, error: memberErr } = await db
    .from('payment_academy_admins')
    .select('role')
    .eq('academy_id', academyId)
    .eq('user_id', userData.user.id)
    .maybeSingle();

  if (memberErr || !membership) {
    return { ok: false, status: 403, error: 'You are not an authorized admin for this academy.' };
  }

  return {
    ok: true,
    value: {
      kind: 'ADMIN',
      academyId,
      userId: userData.user.id,
      role: membership.role,
    },
  };
}

/**
 * Generates and verifies HMAC-SHA256 checkout tokens for optional extra
 * protection on public `/pay/[orderId]?token=...` pages.
 */
export function signCheckoutToken(orderId: string): string {
  const secret = process.env.CHECKOUT_TOKEN_SECRET;
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update(`checkout:${orderId}`, 'utf8').digest('hex').slice(0, 32);
}

export function verifyCheckoutToken(orderId: string, token: string | null): boolean {
  const secret = process.env.CHECKOUT_TOKEN_SECRET;
  // If CHECKOUT_TOKEN_SECRET is not configured, rely on unguessable orderId alone.
  if (!secret) return true;
  if (!token) return false;
  const expected = signCheckoutToken(orderId);
  return secureCompare(token, expected);
}
