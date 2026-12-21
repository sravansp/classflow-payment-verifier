/**
 * ClassFlow Payment Verifier — Security Headers Proxy (Next.js 16)
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Authentication & tenant authorization are enforced inside every route handler
 * using lib/security/auth.ts (per-academy hashed API keys, Supabase Admin JWTs,
 * CRON_SECRET, or PLATFORM_ADMIN_KEY).
 *
 * Only public customer checkout routes operate without bearer auth:
 *  - GET  /api/orders/[orderId]/status
 *  - POST /api/orders/[orderId]/claim-utr
 *  - GET  /pay/*
 */

import { NextRequest, NextResponse } from 'next/server';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-DNS-Prefetch-Control': 'off',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
};

export function proxy(_req: NextRequest) {
  const response = NextResponse.next();
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(key, value);
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
