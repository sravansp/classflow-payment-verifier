import { NextRequest, NextResponse } from 'next/server';
import { createOrderManager } from '@/lib/engine/orderManager';
import { verifyCheckoutToken } from '@/lib/security/auth';
import { sanitizePublicOrder } from '@/lib/security/sanitize';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  try {
    const { orderId } = await params;
    const token = req.nextUrl.searchParams.get('token');
    if (!verifyCheckoutToken(orderId, token)) {
      return NextResponse.json({ success: false, error: 'Invalid checkout token.' }, { status: 403 });
    }

    const orderManager = createOrderManager();
    const order = await orderManager.getOrderById(orderId);
    if (!order) {
      return NextResponse.json({ success: false, error: 'Order not found.' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      status: order.status,
      order: sanitizePublicOrder(order),
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
