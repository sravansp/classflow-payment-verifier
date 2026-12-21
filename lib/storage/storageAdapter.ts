/**
 * ClassFlow Payment Verifier — Multi-Tenant Storage Adapter Interface
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 */

import type {
  AcademyPaymentConfig,
  ActivityLog,
  PaymentOrder,
  ProcessedEmailRecord,
  WebhookDeliveryRecord,
} from '../engine/types';

export interface ClaimUtrResult {
  ok: boolean;
  existingOrderId?: string;
  existingState?: 'CLAIMED' | 'VERIFIED';
}

export interface StorageAdapter {
  /** Academy configuration */
  getAcademyConfig(academyId: string): Promise<AcademyPaymentConfig | undefined>;
  upsertAcademyConfig(
    config: Partial<AcademyPaymentConfig> & { academyId: string }
  ): Promise<AcademyPaymentConfig>;
  claimDueAcademiesForSync(limit: number, lockSeconds: number): Promise<AcademyPaymentConfig[]>;
  updateAcademySyncState(
    academyId: string,
    state: {
      syncStatus: 'IDLE' | 'SYNCING' | 'OK' | 'ERROR';
      lastSyncedAt?: string;
      lastSyncError?: string | null;
      syncLockedUntil?: string | null;
    }
  ): Promise<void>;

  /** Orders (strictly tenant-scoped except public lookup by unguessable orderId) */
  getOrderById(orderId: string): Promise<PaymentOrder | undefined>;
  getOrder(academyId: string, orderId: string): Promise<PaymentOrder | undefined>;
  getOrderByIdempotencyKey(academyId: string, key: string): Promise<PaymentOrder | undefined>;
  getOrdersByAcademy(academyId: string, limit?: number): Promise<PaymentOrder[]>;
  getActiveOrders(academyId: string): Promise<PaymentOrder[]>;
  getExpiredPendingOrders(limit?: number): Promise<PaymentOrder[]>;
  saveOrder(order: PaymentOrder): Promise<void>;

  /** Global UTR deduplication */
  getUtrOwner(utr: string): Promise<{ academyId: string; orderId: string; state: 'CLAIMED' | 'VERIFIED' } | undefined>;
  claimUtrAtomic(utr: string, academyId: string, orderId: string): Promise<ClaimUtrResult>;
  verifyUtr(utr: string, academyId: string, orderId: string): Promise<void>;

  /** Processed IMAP emails (persistent across serverless invocations) */
  isEmailProcessed(academyId: string, mailboxUid: string): Promise<boolean>;
  markEmailProcessed(record: ProcessedEmailRecord): Promise<void>;

  /** Append-only audit logs */
  addLog(log: ActivityLog): Promise<void>;
  getRecentLogs(academyId: string, limit?: number): Promise<ActivityLog[]>;

  /** Webhook delivery queue */
  enqueueWebhookDelivery(
    delivery: Omit<WebhookDeliveryRecord, 'id' | 'attempts' | 'status' | 'nextRetryAt'> & {
      nextRetryAt?: string;
    }
  ): Promise<WebhookDeliveryRecord | null>;
  getDueWebhookDeliveries(limit?: number): Promise<WebhookDeliveryRecord[]>;
  updateWebhookDelivery(
    id: string,
    patch: Partial<
      Pick<
        WebhookDeliveryRecord,
        'status' | 'attempts' | 'nextRetryAt' | 'lastHttpStatus' | 'lastError' | 'deliveredAt'
      >
    >
  ): Promise<void>;
}

/**
 * In-memory adapter strictly for unit tests. Never used in production.
 */
export class MemoryAdapter implements StorageAdapter {
  private configs = new Map<string, AcademyPaymentConfig>();
  private orders = new Map<string, PaymentOrder>();
  private utrs = new Map<string, { academyId: string; orderId: string; state: 'CLAIMED' | 'VERIFIED' }>();
  private processedEmails = new Set<string>();
  private logs: ActivityLog[] = [];
  private webhookDeliveries = new Map<string, WebhookDeliveryRecord>();

  async getAcademyConfig(academyId: string): Promise<AcademyPaymentConfig | undefined> {
    return this.configs.get(academyId);
  }

  async upsertAcademyConfig(
    config: Partial<AcademyPaymentConfig> & { academyId: string }
  ): Promise<AcademyPaymentConfig> {
    const existing = this.configs.get(config.academyId);
    const now = new Date().toISOString();
    const merged: AcademyPaymentConfig = {
      academyId: config.academyId,
      merchantUpiId: config.merchantUpiId ?? existing?.merchantUpiId ?? 'academy@upi',
      merchantName: config.merchantName ?? existing?.merchantName ?? 'Demo Academy',
      useMicroOffsetDefault: config.useMicroOffsetDefault ?? existing?.useMicroOffsetDefault ?? true,
      orderTtlMinutes: config.orderTtlMinutes ?? existing?.orderTtlMinutes ?? 15,
      gmailAddress: config.gmailAddress ?? existing?.gmailAddress ?? null,
      gmailAppPasswordEnc: config.gmailAppPasswordEnc ?? existing?.gmailAppPasswordEnc ?? null,
      imapEnabled: config.imapEnabled ?? existing?.imapEnabled ?? false,
      keyVersion: config.keyVersion ?? existing?.keyVersion ?? 1,
      webhookUrl: config.webhookUrl ?? existing?.webhookUrl ?? null,
      webhookSecretEnc: config.webhookSecretEnc ?? existing?.webhookSecretEnc ?? null,
      webhookEnabled: config.webhookEnabled ?? existing?.webhookEnabled ?? false,
      syncLockedUntil: config.syncLockedUntil ?? existing?.syncLockedUntil ?? null,
      lastSyncedAt: config.lastSyncedAt ?? existing?.lastSyncedAt ?? null,
      syncStatus: config.syncStatus ?? existing?.syncStatus ?? 'IDLE',
      lastSyncError: config.lastSyncError ?? existing?.lastSyncError ?? null,
      isActive: config.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.configs.set(config.academyId, merged);
    return merged;
  }

  async claimDueAcademiesForSync(limit: number): Promise<AcademyPaymentConfig[]> {
    return Array.from(this.configs.values())
      .filter((c) => c.isActive && c.imapEnabled && c.gmailAddress && c.gmailAppPasswordEnc)
      .slice(0, limit);
  }

  async updateAcademySyncState(
    academyId: string,
    state: {
      syncStatus: 'IDLE' | 'SYNCING' | 'OK' | 'ERROR';
      lastSyncedAt?: string;
      lastSyncError?: string | null;
      syncLockedUntil?: string | null;
    }
  ): Promise<void> {
    const existing = this.configs.get(academyId);
    if (!existing) return;
    this.configs.set(academyId, { ...existing, ...state });
  }

  async getOrderById(orderId: string): Promise<PaymentOrder | undefined> {
    return this.orders.get(orderId);
  }

  async getOrder(academyId: string, orderId: string): Promise<PaymentOrder | undefined> {
    const order = this.orders.get(orderId);
    return order && order.academyId === academyId ? order : undefined;
  }

  async getOrderByIdempotencyKey(academyId: string, key: string): Promise<PaymentOrder | undefined> {
    return Array.from(this.orders.values()).find(
      (o) => o.academyId === academyId && o.idempotencyKey === key
    );
  }

  async getOrdersByAcademy(academyId: string, limit = 100): Promise<PaymentOrder[]> {
    return Array.from(this.orders.values())
      .filter((o) => o.academyId === academyId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  async getActiveOrders(academyId: string): Promise<PaymentOrder[]> {
    return Array.from(this.orders.values()).filter(
      (o) =>
        o.academyId === academyId &&
        (o.status === 'PENDING' || o.status === 'PENDING_CONFIRMATION')
    );
  }

  async getExpiredPendingOrders(limit = 100): Promise<PaymentOrder[]> {
    const now = Date.now();
    return Array.from(this.orders.values())
      .filter((o) => o.status === 'PENDING' && o.expiresAt < now)
      .slice(0, limit);
  }

  async saveOrder(order: PaymentOrder): Promise<void> {
    this.orders.set(order.id, { ...order });
  }

  async getUtrOwner(utr: string) {
    return this.utrs.get(utr);
  }

  async claimUtrAtomic(utr: string, academyId: string, orderId: string): Promise<ClaimUtrResult> {
    const existing = this.utrs.get(utr);
    if (!existing) {
      this.utrs.set(utr, { academyId, orderId, state: 'CLAIMED' });
      return { ok: true, existingOrderId: orderId, existingState: 'CLAIMED' };
    }
    if (existing.orderId === orderId && existing.academyId === academyId) {
      return { ok: true, existingOrderId: existing.orderId, existingState: existing.state };
    }
    return { ok: false, existingOrderId: existing.orderId, existingState: existing.state };
  }

  async verifyUtr(utr: string, academyId: string, orderId: string): Promise<void> {
    this.utrs.set(utr, { academyId, orderId, state: 'VERIFIED' });
  }

  async isEmailProcessed(academyId: string, mailboxUid: string): Promise<boolean> {
    return this.processedEmails.has(`${academyId}:${mailboxUid}`);
  }

  async markEmailProcessed(record: ProcessedEmailRecord): Promise<void> {
    this.processedEmails.add(`${record.academyId}:${record.mailboxUid}`);
  }

  async addLog(log: ActivityLog): Promise<void> {
    this.logs.unshift(log);
    if (this.logs.length > 500) this.logs.pop();
  }

  async getRecentLogs(academyId: string, limit = 50): Promise<ActivityLog[]> {
    return this.logs.filter((l) => l.academyId === academyId).slice(0, limit);
  }

  async enqueueWebhookDelivery(
    delivery: Omit<WebhookDeliveryRecord, 'id' | 'attempts' | 'status' | 'nextRetryAt'> & {
      nextRetryAt?: string;
    }
  ): Promise<WebhookDeliveryRecord | null> {
    for (const existing of this.webhookDeliveries.values()) {
      if (existing.idempotencyKey === delivery.idempotencyKey) return null;
    }
    const record: WebhookDeliveryRecord = {
      ...delivery,
      id: `wh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      attempts: 0,
      status: 'PENDING',
      nextRetryAt: delivery.nextRetryAt ?? new Date().toISOString(),
    };
    this.webhookDeliveries.set(record.id, record);
    return record;
  }

  async getDueWebhookDeliveries(limit = 20): Promise<WebhookDeliveryRecord[]> {
    const now = Date.now();
    return Array.from(this.webhookDeliveries.values())
      .filter(
        (d) =>
          (d.status === 'PENDING' || d.status === 'FAILED') &&
          new Date(d.nextRetryAt).getTime() <= now
      )
      .slice(0, limit);
  }

  async updateWebhookDelivery(
    id: string,
    patch: Partial<
      Pick<
        WebhookDeliveryRecord,
        'status' | 'attempts' | 'nextRetryAt' | 'lastHttpStatus' | 'lastError' | 'deliveredAt'
      >
    >
  ): Promise<void> {
    const existing = this.webhookDeliveries.get(id);
    if (!existing) return;
    this.webhookDeliveries.set(id, { ...existing, ...patch });
  }
}
