import { NextRequest, NextResponse } from 'next/server';
import { createOrderManager } from '@/lib/engine/orderManager';
import { authenticateAcademyRequest } from '@/lib/security/auth';
import { sanitizeActivityLog, sanitizeOrder } from '@/lib/security/sanitize';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await authenticateAcademyRequest(req, { requiredScope: 'orders:read' });
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const orderManager = createOrderManager();
    const orders = await orderManager.getOrdersByAcademy(auth.value.academyId, 100);
    const logs = await orderManager.getLogs(auth.value.academyId, 50);

    const verifiedCount = orders.filter((o) => o.status === 'VERIFIED').length;
    const pendingConfirmationCount = orders.filter(
      (o) => o.status === 'PENDING_CONFIRMATION'
    ).length;
    const needsReviewCount = orders.filter((o) => o.status === 'NEEDS_REVIEW').length;
    const totalVolume = orders
      .filter((o) => o.status === 'VERIFIED')
      .reduce((sum, o) => sum + o.expectedAmount, 0);

    return NextResponse.json({
      success: true,
      academyId: auth.value.academyId,
      metrics: {
        totalOrders: orders.length,
        verifiedOrders: verifiedCount,
        pendingConfirmationOrders: pendingConfirmationCount,
        needsReviewOrders: needsReviewCount,
        pendingOrders: orders.filter((o) => o.status === 'PENDING').length,
        totalVolume: Number(totalVolume.toFixed(2)),
        successRate: orders.length > 0 ? Math.round((verifiedCount / orders.length) * 100) : 0,
      },
      orders: orders.map(sanitizeOrder),
      logs: logs.map(sanitizeActivityLog),
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
