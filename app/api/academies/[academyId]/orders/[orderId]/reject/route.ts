import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createOrderManager } from '@/lib/engine/orderManager';
import { authenticateAcademyRequest } from '@/lib/security/auth';
import { sanitizeOrder } from '@/lib/security/sanitize';

const rejectSchema = z.object({
  reason: z.string().min(3).max(300),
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
  const parsed = rejectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'Rejection reason (3–300 chars) is required.' },
      { status: 400 }
    );
  }

  const orderManager = createOrderManager();
  const result = await orderManager.adminRejectOrder({
    academyId,
    orderId,
    adminUserId: auth.value.kind === 'ADMIN' ? auth.value.userId : auth.value.keyId,
    reason: parsed.data.reason,
  });

  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  }

  return NextResponse.json({
    success: true,
    order: result.order ? sanitizeOrder(result.order) : undefined,
  });
}
