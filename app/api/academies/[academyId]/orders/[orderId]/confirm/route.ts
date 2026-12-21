import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createOrderManager } from '@/lib/engine/orderManager';
import { authenticateAcademyRequest } from '@/lib/security/auth';
import { sanitizeOrder } from '@/lib/security/sanitize';

const confirmSchema = z.object({
  utr: z.string().regex(/^\d{12}$/).optional(),
  note: z.string().max(300).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string; orderId: string }> }
) {
  const { academyId, orderId } = await params;
  const auth = await authenticateAcademyRequest(req, {
    targetAcademyId: academyId,
    requiredScope: 'orders:confirm',
  });
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const body = await req.json().catch(() => ({}));
  const parsed = confirmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'Invalid confirmation payload.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const orderManager = createOrderManager();
  const result = await orderManager.adminConfirmOrder({
    academyId,
    orderId,
    adminUserId: auth.value.kind === 'ADMIN' ? auth.value.userId : auth.value.keyId,
    utr: parsed.data.utr,
    note: parsed.data.note,
  });

  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  }

  return NextResponse.json({
    success: true,
    order: result.order ? sanitizeOrder(result.order) : undefined,
  });
}
