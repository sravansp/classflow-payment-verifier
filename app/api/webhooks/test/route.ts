import { NextRequest, NextResponse } from 'next/server';
import { authenticateAcademyRequest } from '@/lib/security/auth';
import { decryptSecret } from '@/lib/security/encryption';
import { rateLimiters } from '@/lib/security/rateLimiter';
import { SupabaseStorageAdapter } from '@/lib/storage/supabaseAdapter';
import { WebhookDispatcher } from '@/lib/webhooks/webhookDispatcher';

export async function POST(req: NextRequest) {
  const auth = await authenticateAcademyRequest(req, { requiredScope: 'config:write' });
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const rate = await rateLimiters.webhookTest.checkAsync(`webhook-test:${auth.value.academyId}`);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'Too many webhook test attempts. Please wait a minute.' },
      { status: 429 }
    );
  }

  try {
    const storage = new SupabaseStorageAdapter();
    const config = await storage.getAcademyConfig(auth.value.academyId);
    if (!config?.webhookUrl) {
      return NextResponse.json(
        { success: false, error: 'No webhook URL configured for this academy.' },
        { status: 400 }
      );
    }

    const secret = config.webhookSecretEnc ? decryptSecret(config.webhookSecretEnc) : undefined;
    const result = await WebhookDispatcher.dispatch({
      webhookUrl: config.webhookUrl,
      secret,
      payload: {
        event: 'webhook.test',
        academyId: auth.value.academyId,
        timestamp: Date.now(),
        order: {
          id: `ord_test_${Date.now().toString(36)}`,
          amount: 499,
          amountPaise: 49900,
          expectedAmount: 499,
          expectedAmountPaise: 49900,
          refNote: 'CF-TEST',
          status: 'VERIFIED',
          utr: '499012345678',
          bank: 'HDFC Bank',
          verifiedBy: 'BANK_ALERT',
          verifiedAt: Date.now(),
          metadata: { source: 'classflow_payment_verifier_test' },
        },
      },
    });

    return NextResponse.json({
      success: result.success,
      statusCode: result.statusCode,
      error: result.error,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
