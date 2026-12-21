import { NextRequest, NextResponse } from 'next/server';
import { createOrderManager } from '@/lib/engine/orderManager';
import { authenticateAcademyRequest } from '@/lib/security/auth';
import { sanitizeOrder } from '@/lib/security/sanitize';

export async function POST(req: NextRequest) {
  const auth = await authenticateAcademyRequest(req, { requiredScope: 'orders:create' });
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const { orderId, utr } = body;

    if (!orderId || !utr) {
      return NextResponse.json(
        { success: false, error: 'Both orderId and 12-digit UTR are required.' },
        { status: 400 }
      );
    }

    const orderManager = createOrderManager();
    const result = await orderManager.claimUtr(orderId, utr, {
      academyId: auth.value.academyId,
      actorType: auth.value.kind,
      actorId: auth.value.kind === 'API_KEY' ? auth.value.keyId : auth.value.userId,
    });

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.message }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      message: result.message,
      status: result.status,
      order: result.order ? sanitizeOrder(result.order) : undefined,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
