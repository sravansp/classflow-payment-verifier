import { NextRequest, NextResponse } from 'next/server';
import { runScheduledSync } from '@/lib/imap/syncCoordinator';
import { verifyCronAuth } from '@/lib/security/auth';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

async function handleSync(req: NextRequest) {
  const auth = verifyCronAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const summary = await runScheduledSync();
    return NextResponse.json({ success: true, ...summary });
  } catch (err: any) {
    console.error('[API /api/cron/sync-payments] Error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Scheduled sync failed.' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}
