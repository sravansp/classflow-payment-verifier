import { NextRequest, NextResponse } from 'next/server';
import { extractBearerToken, hashApiKey } from '@/lib/security/auth';
import { createSupabaseAuthVerifier, getSupabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

/**
 * Returns ONLY the academies the authenticated caller is authorized to access.
 * - For `cf_live_` API keys: returns the single academy bound to that key.
 * - For Supabase user JWTs: queries `payment_academy_admins` for that user.
 *
 * Never exposes service-role keys, encrypted credentials, or other tenants.
 */
export async function GET(req: NextRequest) {
  const token = extractBearerToken(req);
  if (!token) {
    return NextResponse.json(
      { success: false, error: 'Authentication required. Provide Authorization: Bearer <token>.' },
      { status: 401 }
    );
  }

  try {
    const db = getSupabaseAdmin();

    // 1. Per-academy API key path
    if (token.startsWith('cf_live_')) {
      const keyHash = hashApiKey(token);
      const { data: keyRow, error } = await db
        .from('academy_api_keys')
        .select('academy_id, scopes, revoked_at')
        .eq('key_hash', keyHash)
        .maybeSingle();

      if (error || !keyRow || keyRow.revoked_at) {
        return NextResponse.json(
          { success: false, error: 'Invalid or revoked API key.' },
          { status: 401 }
        );
      }

      const { data: config } = await db
        .from('academy_payment_configs')
        .select('merchant_name')
        .eq('academy_id', keyRow.academy_id)
        .maybeSingle();

      return NextResponse.json({
        success: true,
        authType: 'API_KEY',
        academies: [
          {
            academyId: keyRow.academy_id,
            merchantName: config?.merchant_name ?? 'Academy',
            role: 'api_key',
          },
        ],
      });
    }

    // 2. Supabase user JWT path
    const authClient = createSupabaseAuthVerifier();
    const { data: userData, error: userErr } = await authClient.auth.getUser(token);
    if (userErr || !userData?.user) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Invalid or expired token. Use an academy API key (cf_live_...) or a valid Supabase user JWT.',
        },
        { status: 401 }
      );
    }

    const { data: memberships, error: memberErr } = await db
      .from('payment_academy_admins')
      .select('academy_id, role')
      .eq('user_id', userData.user.id);

    if (memberErr) {
      return NextResponse.json(
        { success: false, error: 'Failed to load academy memberships.' },
        { status: 500 }
      );
    }

    const rows = memberships ?? [];
    if (rows.length === 0) {
      return NextResponse.json({
        success: true,
        authType: 'ADMIN',
        academies: [],
        error: 'No authorized academies found for this user in payment_academy_admins.',
      });
    }

    const academyIds = rows.map((r) => r.academy_id);
    const { data: configs } = await db
      .from('academy_payment_configs')
      .select('academy_id, merchant_name')
      .in('academy_id', academyIds);

    const nameMap = new Map(
      (configs ?? []).map((c) => [c.academy_id as string, c.merchant_name as string])
    );

    return NextResponse.json({
      success: true,
      authType: 'ADMIN',
      academies: rows.map((r) => ({
        academyId: r.academy_id,
        merchantName: nameMap.get(r.academy_id) ?? 'Academy',
        role: r.role,
      })),
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to resolve authorized academies.' },
      { status: 500 }
    );
  }
}
