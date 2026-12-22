import { NextRequest, NextResponse } from 'next/server';
import { createOrderManager } from '@/lib/engine/orderManager';
import { verifyCheckoutToken } from '@/lib/security/auth';
import { rateLimiters } from '@/lib/security/rateLimiter';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  try {
    const { orderId } = await params;
    const token = req.nextUrl.searchParams.get('token');
    if (!verifyCheckoutToken(orderId, token)) {
      return NextResponse.json({ success: false, error: 'Invalid checkout token.' }, { status: 403 });
    }

    const forwarded = req.headers.get('x-forwarded-for');
    const clientIp =
      (forwarded ? forwarded.split(',')[0].trim() : '') ||
      req.headers.get('x-real-ip') ||
      'unknown';

    const rate = await rateLimiters.verifyUtr.checkAsync(`claim-utr:${clientIp}`);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many UTR submission attempts. Please wait a moment.' },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const utr = body?.utr;
    if (!utr || typeof utr !== 'string') {
      return NextResponse.json(
        { success: false, error: 'A valid UTR / UPI reference (8 to 30 letters and digits) is required.' },
        { status: 400 }
      );
    }

    const orderManager = createOrderManager();
    const result = await orderManager.claimUtr(orderId, utr, { actorType: 'STUDENT' });

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.message }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      message: result.message,
      status: result.status,
      order: {
        id: result.order?.id,
        status: result.order?.status,
        claimedUtr: result.order?.claimedUtr,
        claimedAt: result.order?.claimedAt,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
