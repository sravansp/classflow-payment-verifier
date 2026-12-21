import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  authenticateAcademyRequest,
  generateAcademyApiKey,
  verifyPlatformAdminAuth,
} from '@/lib/security/auth';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { SupabaseStorageAdapter } from '@/lib/storage/supabaseAdapter';

const createKeySchema = z.object({
  name: z.string().min(2).max(80),
  scopes: z
    .array(z.enum(['orders:create', 'orders:read', 'orders:confirm', 'config:write', '*']))
    .min(1)
    .optional(),
});

async function authorize(req: NextRequest, academyId: string) {
  const platform = verifyPlatformAdminAuth(req);
  if (platform.ok) return { ok: true as const, actorType: 'SYSTEM' as const, actorId: 'platform-admin' };

  const admin = await authenticateAcademyRequest(req, {
    targetAcademyId: academyId,
    requiredScope: 'config:write',
  });
  if (!admin.ok) return admin;
  return {
    ok: true as const,
    actorType: admin.value.kind,
    actorId: admin.value.kind === 'API_KEY' ? admin.value.keyId : admin.value.userId,
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;
  const auth = await authorize(req, academyId);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const db = getSupabaseAdmin();
  const { data, error } = await db
    .from('academy_api_keys')
    .select('id, name, key_prefix, scopes, last_used_at, revoked_at, created_at')
    .eq('academy_id', academyId)
    .order('created_at', { ascending: false });

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, keys: data ?? [] });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;
  const auth = await authorize(req, academyId);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const body = await req.json().catch(() => ({}));
  const parsed = createKeySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'Invalid API key payload.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { rawKey, keyPrefix, keyHash } = generateAcademyApiKey();
  const scopes = parsed.data.scopes ?? ['orders:create', 'orders:read', 'orders:confirm'];

  const db = getSupabaseAdmin();
  const { data, error } = await db
    .from('academy_api_keys')
    .insert({
      academy_id: academyId,
      name: parsed.data.name,
      key_prefix: keyPrefix,
      key_hash: keyHash,
      scopes,
    })
    .select('id, name, key_prefix, scopes, created_at')
    .single();

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });

  const storage = new SupabaseStorageAdapter();
  await storage.addLog({
    id: crypto.randomUUID(),
    academyId,
    timestamp: Date.now(),
    type: 'API_KEY_CREATED',
    actorType: auth.actorType,
    actorId: auth.actorId,
    message: `Created API key "${parsed.data.name}" (${keyPrefix}...).`,
  });

  // Raw API key is returned ONCE upon creation and never stored in plaintext.
  return NextResponse.json({ success: true, apiKey: rawKey, metadata: data }, { status: 201 });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;
  const auth = await authorize(req, academyId);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const keyId = req.nextUrl.searchParams.get('keyId');
  if (!keyId) {
    return NextResponse.json({ success: false, error: 'keyId query parameter is required.' }, { status: 400 });
  }

  const db = getSupabaseAdmin();
  const { error } = await db
    .from('academy_api_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('academy_id', academyId)
    .eq('id', keyId);

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });

  const storage = new SupabaseStorageAdapter();
  await storage.addLog({
    id: crypto.randomUUID(),
    academyId,
    timestamp: Date.now(),
    type: 'API_KEY_REVOKED',
    actorType: auth.actorType,
    actorId: auth.actorId,
    message: `Revoked API key ${keyId}.`,
  });

  return NextResponse.json({ success: true });
}
