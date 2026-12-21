import { NextResponse } from 'next/server';

/**
 * Legacy in-memory SSE stream removed for Vercel serverless compatibility.
 * Use GET /api/orders/[orderId]/status polling or Supabase Realtime on
 * public.payment_orders (RLS-scoped to academy admins).
 */
export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error:
        'SSE stream is disabled in serverless mode. Poll /api/orders/[orderId]/status or subscribe via Supabase Realtime.',
    },
    { status: 410 }
  );
}
