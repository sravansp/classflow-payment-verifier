import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json(
    {
      success: false,
      error:
        'Use the tenant-scoped endpoint POST /api/academies/[academyId]/config/test-imap instead.',
    },
    { status: 410 }
  );
}
