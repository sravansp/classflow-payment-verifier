import { NextRequest, NextResponse } from 'next/server';
import { imapService } from '@/lib/imap/imapService';
import { authenticateAcademyRequest, verifyPlatformAdminAuth } from '@/lib/security/auth';
import { decryptSecret } from '@/lib/security/encryption';
import { rateLimiters } from '@/lib/security/rateLimiter';
import { SupabaseStorageAdapter } from '@/lib/storage/supabaseAdapter';

export const maxDuration = 30;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;

  const platformAuth = verifyPlatformAdminAuth(req);
  if (!platformAuth.ok) {
    const auth = await authenticateAcademyRequest(req, {
      targetAcademyId: academyId,
      requiredScope: 'config:write',
    });
    if (!auth.ok) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }
  }

  const rate = await rateLimiters.imapTest.checkAsync(`imap-test:${academyId}`);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'Too many IMAP test attempts. Please wait a minute.' },
      { status: 429 }
    );
  }

  try {
    const storage = new SupabaseStorageAdapter();
    const config = await storage.getAcademyConfig(academyId);
    if (!config?.gmailAddress || !config?.gmailAppPasswordEnc) {
      return NextResponse.json(
        { success: false, error: 'Gmail credentials are not configured for this academy.' },
        { status: 400 }
      );
    }

    const appPassword = decryptSecret(config.gmailAppPasswordEnc);
    const result = await imapService.testConnection(config.gmailAddress, appPassword);
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
