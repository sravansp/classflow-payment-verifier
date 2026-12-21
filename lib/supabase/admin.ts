/**
 * ClassFlow Payment Verifier — Server-Only Supabase Clients
 *
 * SECURITY: Never import this module from client components ('use client').
 * SUPABASE_SERVICE_ROLE_KEY bypasses RLS and must stay strictly server-side.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedAdminClient: SupabaseClient | null = null;

function assertServerOnly(): void {
  if (typeof window !== 'undefined') {
    throw new Error('SECURITY VIOLATION: lib/supabase/admin.ts cannot be imported in the browser.');
  }
}

export function getSupabaseAdmin(): SupabaseClient {
  assertServerOnly();

  if (cachedAdminClient) return cachedAdminClient;

  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Configure server-only Supabase environment variables.'
    );
  }

  cachedAdminClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return cachedAdminClient;
}

export function createSupabaseAuthVerifier(): SupabaseClient {
  assertServerOnly();

  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_ANON_KEY.');
  }

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
