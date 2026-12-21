import { NextRequest, NextResponse } from 'next/server';
import { createOrderManager } from '@/lib/engine/orderManager';
import { authenticateAcademyRequest } from '@/lib/security/auth';
import { sanitizeActivityLog } from '@/lib/security/sanitize';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ academyId: string }> }
) {
  const { academyId } = await params;
  const auth = await authenticateAcademyRequest(req, {
    targetAcademyId: academyId,
    requiredScope: 'orders:read',
  });
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  const limitParam = Number(req.nextUrl.searchParams.get('limit') || '50');
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 200) : 50;

  try {
    const orderManager = createOrderManager();
    const logs = await orderManager.getLogs(academyId, limit);
    return NextResponse.json({
      success: true,
      academyId,
      logs: logs.map(sanitizeActivityLog),
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
