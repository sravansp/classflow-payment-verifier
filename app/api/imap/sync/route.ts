import { NextRequest, NextResponse } from 'next/server';
import { runScheduledSync } from '@/lib/imap/syncCoordinator';
import { verifyCronAuth, verifyPlatformAdminAuth } from '@/lib/security/auth';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const cronAuth = verifyCronAuth(req);
  const platformAuth = verifyPlatformAdminAuth(req);
  if (!cronAuth.ok && !platformAuth.ok) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Provide CRON_SECRET or PLATFORM_ADMIN_KEY.' },
      { status: 401 }
    );
  }

  try {
    const summary = await runScheduledSync();
    return NextResponse.json({ success: true, ...summary });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 });
  }
}
