import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createOrderManager } from '@/lib/engine/orderManager';
import { MicroOffsetCapacityError } from '@/lib/engine/microOffsetManager';
import { buildUpiAppLinks } from '@/lib/payments/upiIntent';
import { isValidRedirectUrl } from '@/lib/payments/redirect';
import { authenticateAcademyRequest, signCheckoutToken } from '@/lib/security/auth';
import { rateLimiters } from '@/lib/security/rateLimiter';
import { validateWebhookUrl } from '@/lib/security/urlValidator';

const createOrderSchema = z.object({
  amount: z.number().positive().max(10_000_000),
  useMicroOffset: z.boolean().optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
  webhookUrl: z.string().url().optional(),
  redirectUrl: z.string().url().optional(),
  customNote: z.string().min(2).max(40).optional(),
  customerEmail: z.string().email().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export async function POST(req: NextRequest) {
  const auth = await authenticateAcademyRequest(req, { requiredScope: 'orders:create' });
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const rate = await rateLimiters.orderCreate.checkAsync(`order-create:${auth.value.academyId}`);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'Too many order creation requests. Please slow down.' },
      { status: 429 }
    );
  }

  try {
    const raw = await req.json().catch(() => ({}));
    const parsed = createOrderSchema.safeParse({
      ...raw,
      amount: raw?.amount !== undefined ? Number(raw.amount) : undefined,
    });

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid request body.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (input.redirectUrl && !isValidRedirectUrl(input.redirectUrl)) {
      return NextResponse.json(
        { success: false, error: 'redirectUrl must be an absolute HTTP/HTTPS URL without credentials.' },
        { status: 400 }
      );
    }

    if (input.webhookUrl) {
      const urlCheck = await validateWebhookUrl(input.webhookUrl);
      if (!urlCheck.valid) {
        return NextResponse.json({ success: false, error: urlCheck.error }, { status: 400 });
      }
    }

    const headerIdempotencyKey = req.headers.get('idempotency-key')?.trim() || undefined;
    const orderManager = createOrderManager();
    const { order, upiIntentUri, deduplicated } = await orderManager.createOrder({
      academyId: auth.value.academyId,
      amount: input.amount,
      useMicroOffset: input.useMicroOffset,
      idempotencyKey: input.idempotencyKey ?? headerIdempotencyKey,
      webhookUrl: input.webhookUrl,
      redirectUrl: input.redirectUrl,
      customNote: input.customNote,
      customerEmail: input.customerEmail,
      metadata: input.metadata,
      actorType: auth.value.kind,
      actorId: auth.value.kind === 'API_KEY' ? auth.value.keyId : auth.value.userId,
    });

    const appLinks = buildUpiAppLinks({
      merchantUpiId: order.merchantUpiId,
      merchantName: order.merchantName,
      amount: order.expectedAmount,
      refNote: order.refNote,
    });

    const checkoutToken = signCheckoutToken(order.id);
    const checkoutUrl = checkoutToken
      ? `/pay/${order.id}?token=${encodeURIComponent(checkoutToken)}`
      : `/pay/${order.id}`;

    return NextResponse.json(
      {
        success: true,
        deduplicated,
        order: {
          id: order.id,
          merchantUpiId: order.merchantUpiId,
          merchantName: order.merchantName,
          baseAmount: order.baseAmount,
          expectedAmount: order.expectedAmount,
          refNote: order.refNote,
          status: order.status,
          createdAt: order.createdAt,
          expiresAt: order.expiresAt,
          redirectUrl: order.redirectUrl,
        },
        upiIntentUri,
        appLinks: appLinks.apps,
        checkoutUrl,
      },
      { status: deduplicated ? 200 : 201 }
    );
  } catch (err: any) {
    if (err instanceof MicroOffsetCapacityError || err?.name === 'MicroOffsetCapacityError') {
      return NextResponse.json({ success: false, error: err.message }, { status: 429 });
    }
    console.error('[API /api/orders/create] Error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to create order.' },
      { status: 500 }
    );
  }
}
