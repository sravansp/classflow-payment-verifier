/**
 * ClassFlow Payment Verifier — Order Webhook Enqueue & Retry Processor
 */

import type { ActivityLog, PaymentOrder } from '../engine/types';
import { decryptSecret } from '../security/encryption';
import type { StorageAdapter } from '../storage/storageAdapter';
import {
  WebhookDispatcher,
  type WebhookEventType,
  type WebhookPayload,
} from './webhookDispatcher';

const RETRY_BACKOFF_SECONDS = [30, 120, 600, 1800, 3600];

export function buildOrderWebhookPayload(
  order: PaymentOrder,
  event: WebhookEventType
): WebhookPayload {
  return {
    event,
    academyId: order.academyId,
    timestamp: Date.now(),
    order: {
      id: order.id,
      amount: order.baseAmount,
      amountPaise: order.baseAmountPaise,
      expectedAmount: order.expectedAmount,
      expectedAmountPaise: order.expectedAmountPaise,
      refNote: order.refNote,
      status: order.status,
      utr: order.matchedUtr ?? order.claimedUtr,
      bank: order.matchedBank,
      verifiedBy: order.verifiedBy,
      verifiedAt: order.verifiedAt,
      reviewReason: order.reviewReason,
      metadata: order.metadata,
    },
  };
}

export async function enqueueOrderWebhook(
  order: PaymentOrder,
  event: WebhookEventType,
  storage: StorageAdapter,
  addLog: (log: Omit<ActivityLog, 'id' | 'timestamp'>) => Promise<void>
): Promise<void> {
  if (!order.webhookUrl) return;

  const payload = buildOrderWebhookPayload(order, event);
  const idempotencyKey = `${order.id}:${event}`;

  const delivery = await storage.enqueueWebhookDelivery({
    academyId: order.academyId,
    orderId: order.id,
    event,
    idempotencyKey,
    targetUrl: order.webhookUrl,
    payload: payload as unknown as Record<string, unknown>,
    maxAttempts: RETRY_BACKOFF_SECONDS.length,
  });

  if (!delivery) return;

  // Attempt immediate delivery once; failures remain queued for cron retry.
  await attemptWebhookDelivery(delivery.id, order.academyId, order.id, delivery.targetUrl, payload, idempotencyKey, 0, delivery.maxAttempts, storage, addLog);
}

async function attemptWebhookDelivery(
  deliveryId: string,
  academyId: string,
  orderId: string,
  targetUrl: string,
  payload: WebhookPayload,
  idempotencyKey: string,
  previousAttempts: number,
  maxAttempts: number,
  storage: StorageAdapter,
  addLog?: (log: Omit<ActivityLog, 'id' | 'timestamp'>) => Promise<void>
): Promise<boolean> {
  const config = await storage.getAcademyConfig(academyId);
  let secret: string | undefined;

  if (config?.webhookSecretEnc) {
    try {
      secret = decryptSecret(config.webhookSecretEnc);
    } catch (err: any) {
      await storage.updateWebhookDelivery(deliveryId, {
        status: 'DEAD',
        attempts: previousAttempts + 1,
        lastError: `Failed to decrypt academy webhook secret: ${err?.message}`,
      });
      return false;
    }
  }

  const attempts = previousAttempts + 1;
  const result = await WebhookDispatcher.dispatch({
    webhookUrl: targetUrl,
    payload,
    secret,
    deliveryId,
    idempotencyKey,
  });

  if (result.success) {
    await storage.updateWebhookDelivery(deliveryId, {
      status: 'SENT',
      attempts,
      lastHttpStatus: result.statusCode ?? 200,
      lastError: null,
      deliveredAt: new Date().toISOString(),
    });

    const currentOrder = await storage.getOrder(academyId, orderId);
    if (currentOrder) {
      currentOrder.webhookStatus = 'SENT';
      await storage.saveOrder(currentOrder);
    }

    if (addLog) {
      await addLog({
        academyId,
        orderId,
        type: 'WEBHOOK_SENT',
        actorType: 'SYSTEM',
        message: `Webhook ${payload.event} delivered for order ${orderId} (HTTP ${result.statusCode}).`,
        details: { event: payload.event, statusCode: result.statusCode, attempts },
      });
    }
    return true;
  }

  const exhausted = attempts >= maxAttempts;
  const backoffSec = RETRY_BACKOFF_SECONDS[Math.min(attempts - 1, RETRY_BACKOFF_SECONDS.length - 1)];
  await storage.updateWebhookDelivery(deliveryId, {
    status: exhausted ? 'DEAD' : 'FAILED',
    attempts,
    lastHttpStatus: result.statusCode ?? null,
    lastError: result.error ?? 'Unknown delivery failure',
    nextRetryAt: new Date(Date.now() + backoffSec * 1000).toISOString(),
  });

  const currentOrder = await storage.getOrder(academyId, orderId);
  if (currentOrder) {
    currentOrder.webhookStatus = 'FAILED';
    await storage.saveOrder(currentOrder);
  }

  if (addLog) {
    await addLog({
      academyId,
      orderId,
      type: 'WEBHOOK_FAILED',
      actorType: 'SYSTEM',
      message: `Webhook ${payload.event} failed for order ${orderId} (attempt ${attempts}/${maxAttempts}).`,
      details: { event: payload.event, statusCode: result.statusCode, error: result.error, exhausted },
    });
  }
  return false;
}

export async function processDueWebhookDeliveries(
  storage: StorageAdapter,
  limit = 20
): Promise<{ processed: number; succeeded: number; failed: number }> {
  const due = await storage.getDueWebhookDeliveries(limit);
  let succeeded = 0;
  let failed = 0;

  for (const delivery of due) {
    const ok = await attemptWebhookDelivery(
      delivery.id,
      delivery.academyId,
      delivery.orderId,
      delivery.targetUrl,
      delivery.payload as unknown as WebhookPayload,
      delivery.idempotencyKey,
      delivery.attempts,
      delivery.maxAttempts,
      storage
    );
    if (ok) succeeded++;
    else failed++;
  }

  return { processed: due.length, succeeded, failed };
}
