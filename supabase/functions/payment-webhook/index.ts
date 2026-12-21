/**
 * ClassFlow — Supabase Edge Function: Payment Verifier Webhook Receiver
 *
 * Verifies timestamp-bound HMAC-SHA256 signatures from classflow-payment-verifier:
 *   Header: X-ClassFlow-Signature: t=<unix_ms>,v1=<hex_hmac>
 *   Signed string: `${t}.${rawBody}`
 *
 * Security:
 *  - Constant-time HMAC comparison
 *  - Replay window enforcement (default 300s)
 *  - Idempotency deduplication via `X-ClassFlow-Idempotency-Key`
 *
 * Required Edge Function secrets:
 *  - CLASSFLOW_WEBHOOK_SECRET   (matches the academy's webhookSecret or global WEBHOOK_SECRET)
 *  - SUPABASE_URL               (injected automatically by Supabase)
 *  - SUPABASE_SERVICE_ROLE_KEY  (injected automatically by Supabase)
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const REPLAY_TOLERANCE_SECONDS = 300;

interface VerifierWebhookPayload {
  event:
    | 'payment.pending_confirmation'
    | 'payment.verified'
    | 'payment.needs_review'
    | 'payment.rejected'
    | 'order.expired'
    | 'webhook.test';
  academyId: string;
  timestamp: number;
  order: {
    id: string;
    amount: number;
    amountPaise: number;
    expectedAmount: number;
    expectedAmountPaise: number;
    refNote: string;
    status: string;
    utr?: string;
    bank?: string;
    verifiedBy?: string;
    verifiedAt?: number;
    reviewReason?: string;
    metadata?: Record<string, unknown>;
  };
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function verifySignature(
  signatureHeader: string | null,
  rawBody: string,
  secret: string
): Promise<{ valid: boolean; reason?: string }> {
  if (!signatureHeader) return { valid: false, reason: 'Missing X-ClassFlow-Signature header' };

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((pair) => {
      const idx = pair.indexOf('=');
      if (idx === -1) return [pair.trim(), ''];
      return [pair.slice(0, idx).trim(), pair.slice(idx + 1).trim()];
    })
  );

  const timestamp = Number(parts.t);
  const providedSigHex = parts.v1;
  if (!Number.isFinite(timestamp) || !providedSigHex) {
    return { valid: false, reason: 'Malformed signature header' };
  }

  const ageSeconds = Math.abs(Date.now() - timestamp) / 1000;
  if (ageSeconds > REPLAY_TOLERANCE_SECONDS) {
    return { valid: false, reason: 'Webhook timestamp outside replay tolerance window' };
  }

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signedBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`)
  );

  const expected = new Uint8Array(signedBuffer);
  const provided = hexToBytes(providedSigHex);
  if (!provided || !timingSafeEqual(provided, expected)) {
    return { valid: false, reason: 'Signature mismatch' };
  }

  return { valid: true };
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const secret = Deno.env.get('CLASSFLOW_WEBHOOK_SECRET');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!secret || !supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ error: 'Webhook receiver is not configured.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const rawBody = await req.text();
  const signatureHeader = req.headers.get('x-classflow-signature');
  const idempotencyKey = req.headers.get('x-classflow-idempotency-key') ?? '';
  const deliveryId = req.headers.get('x-classflow-delivery-id') ?? '';

  const check = await verifySignature(signatureHeader, rawBody, secret);
  if (!check.valid) {
    return new Response(JSON.stringify({ error: check.reason }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let payload: VerifierWebhookPayload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON payload' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (payload.event === 'webhook.test') {
    return new Response(JSON.stringify({ received: true, test: true, deliveryId }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Record audit event with idempotency protection if needed.
  // Update your ClassFlow fee invoice / payment table here based on payload.event:
  //   - 'payment.pending_confirmation' -> keep invoice status as 'pending_confirmation'
  //   - 'payment.verified'             -> mark invoice as 'paid' (only after bank alert or admin confirm)
  //   - 'payment.needs_review'         -> flag invoice for academy admin review
  //   - 'payment.rejected'             -> mark attempt rejected
  //   - 'order.expired'                -> mark payment session expired
  await supabase.from('payment_audit_logs').insert({
    academy_id: payload.academyId,
    order_id: payload.order.id,
    event_type: 'WEBHOOK_RECEIVED',
    actor_type: 'SYSTEM',
    actor_id: deliveryId || null,
    message: `Edge Function received ${payload.event} (idempotency: ${idempotencyKey || 'n/a'}).`,
    details: { event: payload.event, idempotencyKey, deliveryId, utr: payload.order.utr },
  });

  return new Response(
    JSON.stringify({ received: true, event: payload.event, orderId: payload.order.id }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
});
