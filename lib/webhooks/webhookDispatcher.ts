/**
 * ClassFlow Payment Verifier — HMAC-SHA256 Webhook Dispatcher
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Security features:
 *  - Timestamp-bound HMAC-SHA256: signs `${timestamp}.${rawJsonBody}` so
 *    captured requests cannot be replayed outside the receiver's tolerance window.
 *  - Delivery ID & Idempotency-Key headers for safe receiver deduplication.
 *  - SSRF validation + `redirect: 'error'` + response body discard.
 */

import crypto from 'crypto';
import { validateWebhookUrl } from '../security/urlValidator';

export type WebhookEventType =
  | 'payment.pending_confirmation'
  | 'payment.verified'
  | 'payment.needs_review'
  | 'payment.rejected'
  | 'order.expired'
  | 'webhook.test';

export interface WebhookPayload {
  event: WebhookEventType;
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

export interface WebhookDispatchResult {
  success: boolean;
  statusCode?: number;
  error?: string;
}

export const WEBHOOK_REPLAY_TOLERANCE_SECONDS = 300;

export class WebhookDispatcher {
  /**
   * Computes HMAC-SHA256 over `${timestamp}.${rawBody}`.
   */
  public static signPayload(timestamp: number, rawBody: string, secret: string): string {
    return crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`, 'utf8')
      .digest('hex');
  }

  /**
   * Helper for webhook receivers / tests to verify timestamped HMAC signatures.
   */
  public static verifySignature(
    signatureHeader: string,
    rawBody: string,
    secret: string,
    toleranceSeconds = WEBHOOK_REPLAY_TOLERANCE_SECONDS
  ): boolean {
    const parts = Object.fromEntries(
      signatureHeader.split(',').map((kv) => {
        const [k, v] = kv.trim().split('=');
        return [k, v];
      })
    );

    const timestamp = Number(parts.t);
    const providedHex = parts.v1;
    if (!Number.isFinite(timestamp) || !providedHex) return false;

    const ageSeconds = Math.abs(Date.now() - timestamp) / 1000;
    if (ageSeconds > toleranceSeconds) return false;

    const expectedHex = this.signPayload(timestamp, rawBody, secret);
    const a = Buffer.from(providedHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    if (a.length !== b.length) return false;

    return crypto.timingSafeEqual(a, b);
  }

  public static async dispatch(options: {
    webhookUrl: string;
    payload: WebhookPayload;
    secret?: string;
    deliveryId?: string;
    idempotencyKey?: string;
  }): Promise<WebhookDispatchResult> {
    const signingSecret = options.secret || process.env.WEBHOOK_SECRET;
    if (!signingSecret) {
      return { success: false, error: 'Webhook signing secret is not configured.' };
    }

    const urlCheck = await validateWebhookUrl(options.webhookUrl);
    if (!urlCheck.valid) {
      return { success: false, error: urlCheck.error };
    }

    const timestamp = Date.now();
    const deliveryId = options.deliveryId ?? crypto.randomUUID();
    const idempotencyKey =
      options.idempotencyKey ?? `${options.payload.order.id}:${options.payload.event}`;
    const rawBody = JSON.stringify(options.payload);
    const signature = this.signPayload(timestamp, rawBody, signingSecret);

    try {
      const response = await fetch(options.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ClassFlow-Payment-Verifier/1.0',
          'X-ClassFlow-Signature': `t=${timestamp},v1=${signature}`,
          'X-ClassFlow-Timestamp': String(timestamp),
          'X-ClassFlow-Event': options.payload.event,
          'X-ClassFlow-Delivery-Id': deliveryId,
          'X-ClassFlow-Idempotency-Key': idempotencyKey,
        },
        body: rawBody,
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });

      // Discard response body to prevent SSRF exfiltration oracle
      await response.text().catch(() => '');

      return {
        success: response.ok,
        statusCode: response.status,
        ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Network error delivering webhook',
      };
    }
  }
}
