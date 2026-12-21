/**
 * ClassFlow Payment Verifier — Server Instrumentation Hook
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Vercel Serverless Compliant: no background polling daemon is started here.
 * Scheduled IMAP sync runs via /api/cron/sync-payments.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateEnvironment } = await import('./lib/security/envValidator');
    validateEnvironment();
  }
}
