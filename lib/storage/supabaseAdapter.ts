/**
 * ClassFlow Payment Verifier — Supabase PostgreSQL Storage Adapter
 * Replaces the legacy SQLite adapter for Vercel serverless compatibility.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '../supabase/admin';
import {
  paiseToRupees,
  type AcademyPaymentConfig,
  type ActivityLog,
  type PaymentOrder,
  type ProcessedEmailRecord,
  type WebhookDeliveryRecord,
} from '../engine/types';
import type { ClaimUtrResult, StorageAdapter } from './storageAdapter';

function mapConfigRow(row: Record<string, any>): AcademyPaymentConfig {
  return {
    academyId: row.academy_id,
    merchantUpiId: row.merchant_upi_id,
    merchantName: row.merchant_name,
    useMicroOffsetDefault: Boolean(row.use_micro_offset_default),
    orderTtlMinutes: Number(row.order_ttl_minutes),
    gmailAddress: row.gmail_address,
    gmailAppPasswordEnc: row.gmail_app_password_enc,
    imapEnabled: Boolean(row.imap_enabled),
    keyVersion: Number(row.key_version ?? 1),
    webhookUrl: row.webhook_url,
    webhookSecretEnc: row.webhook_secret_enc,
    webhookEnabled: Boolean(row.webhook_enabled),
    syncLockedUntil: row.sync_locked_until,
    lastSyncedAt: row.last_synced_at,
    syncStatus: row.sync_status,
    lastSyncError: row.last_sync_error,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapOrderRow(row: Record<string, any>): PaymentOrder {
  const basePaise = Number(row.base_amount_paise);
  const expectedPaise = Number(row.expected_amount_paise);
  return {
    id: row.id,
    academyId: row.academy_id,
    idempotencyKey: row.idempotency_key ?? undefined,
    merchantUpiId: row.merchant_upi_id,
    merchantName: row.merchant_name,
    baseAmountPaise: basePaise,
    expectedAmountPaise: expectedPaise,
    baseAmount: paiseToRupees(basePaise),
    expectedAmount: paiseToRupees(expectedPaise),
    refNote: row.ref_note,
    status: row.status,
    createdAt: new Date(row.created_at).getTime(),
    expiresAt: new Date(row.expires_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
    claimedUtr: row.claimed_utr ?? undefined,
    claimedAt: row.claimed_at ? new Date(row.claimed_at).getTime() : undefined,
    verifiedAt: row.verified_at ? new Date(row.verified_at).getTime() : undefined,
    verifiedBy: row.verified_by ?? undefined,
    verifiedByUserId: row.verified_by_user_id ?? undefined,
    matchedUtr: row.matched_utr ?? undefined,
    matchedBank: row.matched_bank ?? undefined,
    matchedSender: row.matched_sender ?? undefined,
    matchTier: row.match_tier ?? undefined,
    reviewReason: row.review_reason ?? undefined,
    rejectedAt: row.rejected_at ? new Date(row.rejected_at).getTime() : undefined,
    rejectedByUserId: row.rejected_by_user_id ?? undefined,
    webhookUrl: row.webhook_url ?? undefined,
    redirectUrl: row.redirect_url ?? undefined,
    webhookStatus: row.webhook_status ?? undefined,
    metadata: row.metadata ?? undefined,
    customerEmail: row.customer_email ?? undefined,
  };
}

function mapLogRow(row: Record<string, any>): ActivityLog {
  return {
    id: row.id,
    academyId: row.academy_id,
    orderId: row.order_id ?? undefined,
    timestamp: new Date(row.created_at).getTime(),
    type: row.event_type,
    actorType: row.actor_type,
    actorId: row.actor_id ?? undefined,
    previousStatus: row.previous_status ?? undefined,
    newStatus: row.new_status ?? undefined,
    message: row.message,
    details: row.details ?? undefined,
  };
}

function mapWebhookDeliveryRow(row: Record<string, any>): WebhookDeliveryRecord {
  return {
    id: row.id,
    academyId: row.academy_id,
    orderId: row.order_id,
    event: row.event,
    idempotencyKey: row.idempotency_key,
    targetUrl: row.target_url,
    payload: row.payload,
    status: row.status,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    nextRetryAt: row.next_retry_at,
    lastHttpStatus: row.last_http_status,
    lastError: row.last_error,
    deliveredAt: row.delivered_at,
  };
}

export class SupabaseStorageAdapter implements StorageAdapter {
  private clientOverride?: SupabaseClient;

  constructor(client?: SupabaseClient) {
    this.clientOverride = client;
  }

  private get db(): SupabaseClient {
    return this.clientOverride ?? getSupabaseAdmin();
  }

  async getAcademyConfig(academyId: string): Promise<AcademyPaymentConfig | undefined> {
    const { data, error } = await this.db
      .from('academy_payment_configs')
      .select('*')
      .eq('academy_id', academyId)
      .maybeSingle();

    if (error) throw new Error(`Failed to fetch academy config: ${error.message}`);
    return data ? mapConfigRow(data) : undefined;
  }

  async upsertAcademyConfig(
    config: Partial<AcademyPaymentConfig> & { academyId: string }
  ): Promise<AcademyPaymentConfig> {
    const row: Record<string, unknown> = { academy_id: config.academyId };
    if (config.merchantUpiId !== undefined) row.merchant_upi_id = config.merchantUpiId;
    if (config.merchantName !== undefined) row.merchant_name = config.merchantName;
    if (config.useMicroOffsetDefault !== undefined) row.use_micro_offset_default = config.useMicroOffsetDefault;
    if (config.orderTtlMinutes !== undefined) row.order_ttl_minutes = config.orderTtlMinutes;
    if (config.gmailAddress !== undefined) row.gmail_address = config.gmailAddress;
    if (config.gmailAppPasswordEnc !== undefined) row.gmail_app_password_enc = config.gmailAppPasswordEnc;
    if (config.imapEnabled !== undefined) row.imap_enabled = config.imapEnabled;
    if (config.keyVersion !== undefined) row.key_version = config.keyVersion;
    if (config.webhookUrl !== undefined) row.webhook_url = config.webhookUrl;
    if (config.webhookSecretEnc !== undefined) row.webhook_secret_enc = config.webhookSecretEnc;
    if (config.webhookEnabled !== undefined) row.webhook_enabled = config.webhookEnabled;
    if (config.isActive !== undefined) row.is_active = config.isActive;

    const { data, error } = await this.db
      .from('academy_payment_configs')
      .upsert(row, { onConflict: 'academy_id' })
      .select('*')
      .single();

    if (error) throw new Error(`Failed to save academy config: ${error.message}`);
    return mapConfigRow(data);
  }

  async claimDueAcademiesForSync(limit: number, lockSeconds: number): Promise<AcademyPaymentConfig[]> {
    const { data, error } = await this.db.rpc('claim_due_academies_for_sync', {
      p_limit: limit,
      p_lock_seconds: lockSeconds,
    });
    if (error) throw new Error(`Failed to claim due academies: ${error.message}`);
    return (data ?? []).map(mapConfigRow);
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
    const patch: Record<string, unknown> = { sync_status: state.syncStatus };
    if (state.lastSyncedAt !== undefined) patch.last_synced_at = state.lastSyncedAt;
    if (state.lastSyncError !== undefined) patch.last_sync_error = state.lastSyncError;
    if (state.syncLockedUntil !== undefined) patch.sync_locked_until = state.syncLockedUntil;

    const { error } = await this.db
      .from('academy_payment_configs')
      .update(patch)
      .eq('academy_id', academyId);

    if (error) throw new Error(`Failed to update academy sync state: ${error.message}`);
  }

  async getOrderById(orderId: string): Promise<PaymentOrder | undefined> {
    const { data, error } = await this.db
      .from('payment_orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();

    if (error) throw new Error(`Failed to fetch order: ${error.message}`);
    return data ? mapOrderRow(data) : undefined;
  }

  async getOrder(academyId: string, orderId: string): Promise<PaymentOrder | undefined> {
    const { data, error } = await this.db
      .from('payment_orders')
      .select('*')
      .eq('academy_id', academyId)
      .eq('id', orderId)
      .maybeSingle();

    if (error) throw new Error(`Failed to fetch order: ${error.message}`);
    return data ? mapOrderRow(data) : undefined;
  }

  async getOrderByIdempotencyKey(academyId: string, key: string): Promise<PaymentOrder | undefined> {
    const { data, error } = await this.db
      .from('payment_orders')
      .select('*')
      .eq('academy_id', academyId)
      .eq('idempotency_key', key)
      .maybeSingle();

    if (error) throw new Error(`Failed to check idempotency key: ${error.message}`);
    return data ? mapOrderRow(data) : undefined;
  }

  async getOrdersByAcademy(academyId: string, limit = 100): Promise<PaymentOrder[]> {
    const { data, error } = await this.db
      .from('payment_orders')
      .select('*')
      .eq('academy_id', academyId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw new Error(`Failed to list orders: ${error.message}`);
    return (data ?? []).map(mapOrderRow);
  }

  async getActiveOrders(academyId: string): Promise<PaymentOrder[]> {
    const { data, error } = await this.db
      .from('payment_orders')
      .select('*')
      .eq('academy_id', academyId)
      .in('status', ['PENDING', 'PENDING_CONFIRMATION'])
      .order('created_at', { ascending: false });

    if (error) throw new Error(`Failed to fetch active orders: ${error.message}`);
    return (data ?? []).map(mapOrderRow);
  }

  async getExpiredPendingOrders(limit = 100): Promise<PaymentOrder[]> {
    const { data, error } = await this.db
      .from('payment_orders')
      .select('*')
      .eq('status', 'PENDING')
      .lt('expires_at', new Date().toISOString())
      .order('expires_at', { ascending: true })
      .limit(limit);

    if (error) throw new Error(`Failed to fetch expired orders: ${error.message}`);
    return (data ?? []).map(mapOrderRow);
  }

  async saveOrder(order: PaymentOrder): Promise<void> {
    const { error } = await this.db.from('payment_orders').upsert(
      {
        id: order.id,
        academy_id: order.academyId,
        idempotency_key: order.idempotencyKey ?? null,
        merchant_upi_id: order.merchantUpiId,
        merchant_name: order.merchantName,
        base_amount_paise: order.baseAmountPaise,
        expected_amount_paise: order.expectedAmountPaise,
        ref_note: order.refNote,
        status: order.status,
        created_at: new Date(order.createdAt).toISOString(),
        expires_at: new Date(order.expiresAt).toISOString(),
        claimed_utr: order.claimedUtr ?? null,
        claimed_at: order.claimedAt ? new Date(order.claimedAt).toISOString() : null,
        verified_at: order.verifiedAt ? new Date(order.verifiedAt).toISOString() : null,
        verified_by: order.verifiedBy ?? null,
        verified_by_user_id: order.verifiedByUserId ?? null,
        matched_utr: order.matchedUtr ?? null,
        matched_bank: order.matchedBank ?? null,
        matched_sender: order.matchedSender ?? null,
        match_tier: order.matchTier ?? null,
        review_reason: order.reviewReason ?? null,
        rejected_at: order.rejectedAt ? new Date(order.rejectedAt).toISOString() : null,
        rejected_by_user_id: order.rejectedByUserId ?? null,
        webhook_url: order.webhookUrl ?? null,
        redirect_url: order.redirectUrl ?? null,
        webhook_status: order.webhookStatus ?? null,
        customer_email: order.customerEmail ?? null,
        metadata: order.metadata ?? {},
      },
      { onConflict: 'id' }
    );

    if (error) throw new Error(`Failed to save order: ${error.message}`);
  }

  async getUtrOwner(utr: string) {
    const { data, error } = await this.db
      .from('verified_utrs')
      .select('academy_id, order_id, state')
      .eq('utr', utr)
      .maybeSingle();

    if (error) throw new Error(`Failed to query UTR owner: ${error.message}`);
    if (!data) return undefined;
    return {
      academyId: data.academy_id as string,
      orderId: data.order_id as string,
      state: data.state as 'CLAIMED' | 'VERIFIED',
    };
  }

  async claimUtrAtomic(utr: string, academyId: string, orderId: string): Promise<ClaimUtrResult> {
    const { data, error } = await this.db.rpc('claim_utr_atomic', {
      p_utr: utr,
      p_academy_id: academyId,
      p_order_id: orderId,
    });
    if (error) throw new Error(`Failed to claim UTR atomically: ${error.message}`);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      ok: Boolean(row?.ok),
      existingOrderId: row?.existing_order_id ?? undefined,
      existingState: row?.existing_state ?? undefined,
    };
  }

  async verifyUtr(utr: string, academyId: string, orderId: string): Promise<void> {
    const { error } = await this.db.from('verified_utrs').upsert(
      {
        utr,
        academy_id: academyId,
        order_id: orderId,
        state: 'VERIFIED',
      },
      { onConflict: 'utr' }
    );
    if (error) throw new Error(`Failed to verify UTR: ${error.message}`);
  }

  async isEmailProcessed(academyId: string, mailboxUid: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('processed_emails')
      .select('mailbox_uid')
      .eq('academy_id', academyId)
      .eq('mailbox_uid', mailboxUid)
      .maybeSingle();

    if (error) throw new Error(`Failed to check processed email: ${error.message}`);
    return Boolean(data);
  }

  async markEmailProcessed(record: ProcessedEmailRecord): Promise<void> {
    const { error } = await this.db.from('processed_emails').upsert(
      {
        academy_id: record.academyId,
        mailbox_uid: record.mailboxUid,
        message_id: record.messageId ?? null,
        bank_domain: record.bankDomain ?? null,
        auth_passed: record.authPassed,
        parsed_utr: record.parsedUtr ?? null,
      },
      { onConflict: 'academy_id,mailbox_uid' }
    );
    if (error) throw new Error(`Failed to mark email processed: ${error.message}`);
  }

  async addLog(log: ActivityLog): Promise<void> {
    const { error } = await this.db.from('payment_audit_logs').insert({
      id: log.id,
      academy_id: log.academyId,
      order_id: log.orderId ?? null,
      event_type: log.type,
      actor_type: log.actorType,
      actor_id: log.actorId ?? null,
      previous_status: log.previousStatus ?? null,
      new_status: log.newStatus ?? null,
      message: log.message,
      details: log.details ?? {},
      created_at: new Date(log.timestamp).toISOString(),
    });
    if (error) throw new Error(`Failed to write audit log: ${error.message}`);
  }

  async getRecentLogs(academyId: string, limit = 50): Promise<ActivityLog[]> {
    const { data, error } = await this.db
      .from('payment_audit_logs')
      .select('*')
      .eq('academy_id', academyId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw new Error(`Failed to load audit logs: ${error.message}`);
    return (data ?? []).map(mapLogRow);
  }

  async enqueueWebhookDelivery(
    delivery: Omit<WebhookDeliveryRecord, 'id' | 'attempts' | 'status' | 'nextRetryAt'> & {
      nextRetryAt?: string;
    }
  ): Promise<WebhookDeliveryRecord | null> {
    const { data, error } = await this.db
      .from('webhook_deliveries')
      .insert({
        academy_id: delivery.academyId,
        order_id: delivery.orderId,
        event: delivery.event,
        idempotency_key: delivery.idempotencyKey,
        target_url: delivery.targetUrl,
        payload: delivery.payload,
        status: 'PENDING',
        attempts: 0,
        max_attempts: delivery.maxAttempts,
        next_retry_at: delivery.nextRetryAt ?? new Date().toISOString(),
      })
      .select('*')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') return null; // duplicate idempotency_key
      throw new Error(`Failed to enqueue webhook delivery: ${error.message}`);
    }
    return data ? mapWebhookDeliveryRow(data) : null;
  }

  async getDueWebhookDeliveries(limit = 20): Promise<WebhookDeliveryRecord[]> {
    const { data, error } = await this.db
      .from('webhook_deliveries')
      .select('*')
      .in('status', ['PENDING', 'FAILED'])
      .lte('next_retry_at', new Date().toISOString())
      .order('next_retry_at', { ascending: true })
      .limit(limit);

    if (error) throw new Error(`Failed to fetch due webhook deliveries: ${error.message}`);
    return (data ?? []).map(mapWebhookDeliveryRow);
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
    const row: Record<string, unknown> = {};
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.attempts !== undefined) row.attempts = patch.attempts;
    if (patch.nextRetryAt !== undefined) row.next_retry_at = patch.nextRetryAt;
    if (patch.lastHttpStatus !== undefined) row.last_http_status = patch.lastHttpStatus;
    if (patch.lastError !== undefined) row.last_error = patch.lastError;
    if (patch.deliveredAt !== undefined) row.delivered_at = patch.deliveredAt;

    const { error } = await this.db
      .from('webhook_deliveries')
      .update(row)
      .eq('id', id);

    if (error) throw new Error(`Failed to update webhook delivery: ${error.message}`);
  }
}
