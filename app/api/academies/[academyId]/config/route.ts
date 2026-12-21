import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateAcademyRequest, verifyPlatformAdminAuth } from '@/lib/security/auth';
import { encryptSecret, getCurrentKeyVersion } from '@/lib/security/encryption';
import { sanitizeAcademyConfig } from '@/lib/security/sanitize';
import { validateWebhookUrl } from '@/lib/security/urlValidator';
import { SupabaseStorageAdapter } from '@/lib/storage/supabaseAdapter';

const updateConfigSchema = z.object({
  merchantUpiId: z.string().min(3).max(100).regex(/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/).optional(),
  merchantName: z.string().min(1).max(100).optional(),
  useMicroOffsetDefault: z.boolean().optional(),
  orderTtlMinutes: z.number().int().min(5).max(120).optional(),
  gmailAddress: z.string().email().nullable().optional(),
  gmailAppPassword: z.string().min(12).max(64).optional(),
  imapEnabled: z.boolean().optional(),
  webhookUrl: z.string().url().nullable().optional(),
  webhookSecret: z.string().min(16).max(256).optional(),
  webhookEnabled: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

async function authorizeAcademyOrPlatform(req: NextRequest, academyId: string) {
  const platformAuth = verifyPlatformAdminAuth(req);
  if (platformAuth.ok) return { ok: true as const, actorType: 'SYSTEM' as const, actorId: 'platform-admin' };

  const academyAuth = await authenticateAcademyRequest(req, {
    targetAcademyId: academyId,
    requiredScope: 'config:write',
  });
  if (!academyAuth.ok) return academyAuth;

  return {
    ok: true as const,
    actorType: academyAuth.value.kind,
    actorId:
      academyAuth.value.kind === 'API_KEY' ? academyAuth.value.keyId : academyAuth.value.userId,
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;
  const auth = await authorizeAcademyOrPlatform(req, academyId);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const storage = new SupabaseStorageAdapter();
    const config = await storage.getAcademyConfig(academyId);
    if (!config) {
      return NextResponse.json({ success: false, error: 'Academy config not found.' }, { status: 404 });
    }
    return NextResponse.json({ success: true, config: sanitizeAcademyConfig(config) });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;
  const auth = await authorizeAcademyOrPlatform(req, academyId);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = updateConfigSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid configuration payload.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (input.webhookUrl) {
      const urlCheck = await validateWebhookUrl(input.webhookUrl);
      if (!urlCheck.valid) {
        return NextResponse.json({ success: false, error: urlCheck.error }, { status: 400 });
      }
    }

    const storage = new SupabaseStorageAdapter();
    const patch: Record<string, any> = {
      academyId,
      keyVersion: getCurrentKeyVersion(),
    };

    if (input.merchantUpiId !== undefined) patch.merchantUpiId = input.merchantUpiId.trim();
    if (input.merchantName !== undefined) patch.merchantName = input.merchantName.trim();
    if (input.useMicroOffsetDefault !== undefined) patch.useMicroOffsetDefault = input.useMicroOffsetDefault;
    if (input.orderTtlMinutes !== undefined) patch.orderTtlMinutes = input.orderTtlMinutes;
    if (input.gmailAddress !== undefined) patch.gmailAddress = input.gmailAddress;
    if (input.gmailAppPassword !== undefined) {
      patch.gmailAppPasswordEnc = encryptSecret(input.gmailAppPassword.replace(/\s+/g, ''));
    }
    if (input.imapEnabled !== undefined) patch.imapEnabled = input.imapEnabled;
    if (input.webhookUrl !== undefined) patch.webhookUrl = input.webhookUrl;
    if (input.webhookSecret !== undefined) {
      patch.webhookSecretEnc = encryptSecret(input.webhookSecret);
    }
    if (input.webhookEnabled !== undefined) patch.webhookEnabled = input.webhookEnabled;
    if (input.isActive !== undefined) patch.isActive = input.isActive;

    const updated = await storage.upsertAcademyConfig(patch as any);

    await storage.addLog({
      id: crypto.randomUUID(),
      academyId,
      timestamp: Date.now(),
      type: 'CONFIG_UPDATED',
      actorType: auth.actorType,
      actorId: auth.actorId,
      message: 'Updated academy payment verification configuration.',
      details: {
        updatedFields: Object.keys(input).filter(
          (k) => k !== 'gmailAppPassword' && k !== 'webhookSecret'
        ),
        rotatedGmailPassword: Boolean(input.gmailAppPassword),
        rotatedWebhookSecret: Boolean(input.webhookSecret),
      },
    });

    return NextResponse.json({ success: true, config: sanitizeAcademyConfig(updated) });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
