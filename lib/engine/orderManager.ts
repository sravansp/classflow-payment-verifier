/**
 * ClassFlow Payment Verifier — Stateless Multi-Tenant Order Manager
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Vercel Serverless Compliant:
 *  - Zero background intervals or in-memory listener Maps.
 *  - Strict academy_id tenant scoping on all reads, writes, and matching.
 *  - Orders remain PENDING_CONFIRMATION until independently confirmed by a
 *    bank alert OR explicit authenticated admin action.
 */

import crypto from 'crypto';
import type { ParsedUPIAlert } from '../parser/multiBankParser';
import { buildUpiIntentUri } from '../payments/upiIntent';
import type { StorageAdapter } from '../storage/storageAdapter';
import { SupabaseStorageAdapter } from '../storage/supabaseAdapter';
import { enqueueOrderWebhook } from '../webhooks/orderWebhook';
import { MicroOffsetManager } from './microOffsetManager';
import { OrderMatcher } from './orderMatcher';
import {
  paiseToRupees,
  rupeesToPaise,
  type ActivityLog,
  type CreateOrderParams,
  type MatchTier,
  type OrderStatus,
  type PaymentOrder,
} from './types';

export * from './types';

export class OrderManager {
  private storage: StorageAdapter;

  constructor(storage?: StorageAdapter) {
    this.storage = storage ?? new SupabaseStorageAdapter();
  }

  private generateRefId(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let result = '';
    for (let i = 0; i < 6; i++) {
      result += chars.charAt(crypto.randomInt(0, chars.length));
    }
    return result;
  }

  private generateOrderId(): string {
    return `ord_${crypto.randomBytes(12).toString('hex')}`;
  }

  public async createOrder(
    params: CreateOrderParams
  ): Promise<{ order: PaymentOrder; upiIntentUri: string; deduplicated: boolean }> {
    const config = await this.storage.getAcademyConfig(params.academyId);
    if (!config || !config.isActive) {
      throw new Error('Academy payment configuration not found or inactive.');
    }

    // Idempotency check: safe retries from ClassFlow/Flutter
    if (params.idempotencyKey) {
      const existing = await this.storage.getOrderByIdempotencyKey(
        params.academyId,
        params.idempotencyKey
      );
      if (existing) {
        const upiIntentUri = buildUpiIntentUri({
          merchantUpiId: existing.merchantUpiId,
          merchantName: existing.merchantName,
          amount: existing.expectedAmount,
          refNote: existing.refNote,
        });
        return { order: existing, upiIntentUri, deduplicated: true };
      }
    }

    const baseAmountPaise = rupeesToPaise(params.amount);
    const useMicroOffset = params.useMicroOffset ?? config.useMicroOffsetDefault;
    const expectedAmountPaise = await MicroOffsetManager.calculateExpectedAmountPaise(
      params.academyId,
      baseAmountPaise,
      useMicroOffset,
      this.storage
    );

    const now = Date.now();
    const ttlMs = (config.orderTtlMinutes || 15) * 60 * 1000;
    const refNote = params.customNote?.trim() || `CF-${this.generateRefId()}`;

    const order: PaymentOrder = {
      id: this.generateOrderId(),
      academyId: params.academyId,
      idempotencyKey: params.idempotencyKey,
      // Always enforce the server-configured academy UPI destination
      merchantUpiId: config.merchantUpiId,
      merchantName: config.merchantName,
      baseAmountPaise,
      expectedAmountPaise,
      baseAmount: paiseToRupees(baseAmountPaise),
      expectedAmount: paiseToRupees(expectedAmountPaise),
      refNote,
      status: 'PENDING',
      createdAt: now,
      expiresAt: now + ttlMs,
      updatedAt: now,
      webhookUrl: params.webhookUrl ?? (config.webhookEnabled ? config.webhookUrl ?? undefined : undefined),
      redirectUrl: params.redirectUrl,
      metadata: params.metadata,
      customerEmail: params.customerEmail,
    };

    await this.storage.saveOrder(order);

    const upiIntentUri = buildUpiIntentUri({
      merchantUpiId: order.merchantUpiId,
      merchantName: order.merchantName,
      amount: order.expectedAmount,
      refNote: order.refNote,
    });

    await this.addLog({
      academyId: order.academyId,
      orderId: order.id,
      type: 'ORDER_CREATED',
      actorType: params.actorType ?? 'API_KEY',
      actorId: params.actorId,
      newStatus: 'PENDING',
      message: `Created order ${order.id} for ₹${order.expectedAmount.toFixed(2)} (Ref: ${refNote})`,
      details: {
        expectedAmountPaise,
        useMicroOffset,
        idempotencyKey: params.idempotencyKey,
      },
    });

    return { order, upiIntentUri, deduplicated: false };
  }

  public async getOrderById(orderId: string): Promise<PaymentOrder | undefined> {
    return this.storage.getOrderById(orderId);
  }

  public async getOrder(academyId: string, orderId: string): Promise<PaymentOrder | undefined> {
    return this.storage.getOrder(academyId, orderId);
  }

  public async getOrdersByAcademy(academyId: string, limit = 100): Promise<PaymentOrder[]> {
    return this.storage.getOrdersByAcademy(academyId, limit);
  }

  public async getLogs(academyId: string, limit = 50): Promise<ActivityLog[]> {
    return this.storage.getRecentLogs(academyId, limit);
  }

  /**
   * Student submits an 8–30 character alphanumeric UTR / UPI reference.
   * SECURITY (Req 10 & 15):
   *  - Atomically claims UTR globally to prevent duplicate verification.
   *  - Transitions to PENDING_CONFIRMATION — NEVER marks as VERIFIED.
   */
  public async claimUtr(
    orderId: string,
    rawUtr: string,
    options?: { academyId?: string; actorType?: 'STUDENT' | 'API_KEY' | 'ADMIN'; actorId?: string }
  ): Promise<{ success: boolean; order?: PaymentOrder; message: string; status?: OrderStatus }> {
    const cleanUtr = (rawUtr || '').replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z0-9]{8,30}$/.test(cleanUtr) || /^(.)\1+$/.test(cleanUtr)) {
      return {
        success: false,
        message: 'Invalid UTR format. Enter 8 to 30 letters and digits with no symbols.',
      };
    }

    const order = options?.academyId
      ? await this.storage.getOrder(options.academyId, orderId)
      : await this.storage.getOrderById(orderId);

    if (!order) return { success: false, message: 'Order not found.' };
    if (order.status === 'VERIFIED') {
      return { success: true, order, message: 'Order is already verified.', status: 'VERIFIED' };
    }
    if (order.status === 'EXPIRED' || order.status === 'REJECTED') {
      return {
        success: false,
        message: `Order is ${order.status} and cannot accept a UTR submission.`,
      };
    }
    if (order.status === 'PENDING_CONFIRMATION' && order.claimedUtr === cleanUtr) {
      return {
        success: true,
        order,
        message: 'UTR already submitted. Pending bank or admin confirmation.',
        status: 'PENDING_CONFIRMATION',
      };
    }

    const claim = await this.storage.claimUtrAtomic(cleanUtr, order.academyId, order.id);
    if (!claim.ok) {
      await this.addLog({
        academyId: order.academyId,
        orderId: order.id,
        type: 'UTR_DUPLICATE_REJECTED',
        actorType: options?.actorType ?? 'STUDENT',
        actorId: options?.actorId,
        previousStatus: order.status,
        newStatus: order.status,
        message: `Duplicate UTR ${cleanUtr} rejected for order ${order.id}.`,
        details: { existingState: claim.existingState },
      });
      return {
        success: false,
        message:
          claim.existingState === 'VERIFIED'
            ? 'This UTR has already been verified for another order.'
            : 'This UTR has already been claimed for another order.',
      };
    }

    const previousStatus = order.status;
    order.status = 'PENDING_CONFIRMATION';
    order.claimedUtr = cleanUtr;
    order.claimedAt = Date.now();
    order.updatedAt = Date.now();
    await this.storage.saveOrder(order);

    await this.addLog({
      academyId: order.academyId,
      orderId: order.id,
      type: 'UTR_CLAIMED',
      actorType: options?.actorType ?? 'STUDENT',
      actorId: options?.actorId,
      previousStatus,
      newStatus: 'PENDING_CONFIRMATION',
      message: `UTR ${cleanUtr} submitted on order ${order.id}. Pending bank or admin confirmation.`,
      details: { claimedUtr: cleanUtr, expectedAmountPaise: order.expectedAmountPaise },
    });

    await enqueueOrderWebhook(order, 'payment.pending_confirmation', this.storage, (log) =>
      this.addLog(log)
    );

    return {
      success: true,
      order,
      message: 'UTR submitted. Payment is pending bank or admin confirmation.',
      status: 'PENDING_CONFIRMATION',
    };
  }

  /**
   * Processes a verified inbound bank email alert STRICTLY within one academyId.
   */
  public async processBankAlert(
    academyId: string,
    alert: ParsedUPIAlert
  ): Promise<{ matched: boolean; needsReview?: boolean; order?: PaymentOrder; tier?: MatchTier }> {
    await this.addLog({
      academyId,
      type: 'ALERT_RECEIVED',
      actorType: 'CRON',
      message: `Received ${alert.bank} alert: ₹${alert.amount} (UTR: ${alert.utr || 'N/A'})`,
      details: {
        bank: alert.bank,
        amount: alert.amount,
        utr: alert.utr,
        remark: alert.remark,
      },
    });

    const utrOwner = alert.utr ? await this.storage.getUtrOwner(alert.utr) : undefined;
    const activeOrders = await this.storage.getActiveOrders(academyId);
    const result = OrderMatcher.matchAlert(academyId, alert, activeOrders, utrOwner);

    if (result.replayed) {
      await this.addLog({
        academyId,
        type: 'UTR_DUPLICATE_REJECTED',
        actorType: 'CRON',
        message: `Blocked replay of already-verified UTR ${alert.utr}.`,
      });
      return { matched: false };
    }

    if (result.matched && result.order && result.tier) {
      return this.confirmByBankAlert(result.order, alert, result.tier);
    }

    if (result.needsReview && result.order) {
      const previousStatus = result.order.status;
      result.order.status = 'NEEDS_REVIEW';
      result.order.reviewReason = result.unmatchedReason;
      result.order.updatedAt = Date.now();
      await this.storage.saveOrder(result.order);

      await this.addLog({
        academyId,
        orderId: result.order.id,
        type: 'NEEDS_REVIEW',
        actorType: 'CRON',
        previousStatus,
        newStatus: 'NEEDS_REVIEW',
        message: result.unmatchedReason ?? 'Bank alert flagged for manual admin review.',
        details: { utr: alert.utr, bank: alert.bank, alertAmount: alert.amount },
      });

      await enqueueOrderWebhook(result.order, 'payment.needs_review', this.storage, (log) =>
        this.addLog(log)
      );

      return { matched: false, needsReview: true, order: result.order };
    }

    await this.addLog({
      academyId,
      type: 'UNMATCHED',
      actorType: 'CRON',
      message: result.unmatchedReason ?? `Unmatched bank alert for ₹${alert.amount} (UTR: ${alert.utr}).`,
      details: { bank: alert.bank, amount: alert.amount, utr: alert.utr },
    });

    return { matched: false };
  }

  private async confirmByBankAlert(
    order: PaymentOrder,
    alert: ParsedUPIAlert,
    tier: MatchTier
  ): Promise<{ matched: true; order: PaymentOrder; tier: MatchTier }> {
    const previousStatus = order.status;
    order.status = 'VERIFIED';
    order.verifiedAt = Date.now();
    order.verifiedBy = 'BANK_ALERT';
    order.matchedUtr = alert.utr;
    order.matchedBank = alert.bank;
    order.matchedSender = alert.sender;
    order.matchTier = tier;
    order.updatedAt = Date.now();

    await this.storage.saveOrder(order);
    if (alert.utr) {
      await this.storage.verifyUtr(alert.utr, order.academyId, order.id);
    }

    await this.addLog({
      academyId: order.academyId,
      orderId: order.id,
      type: 'VERIFIED',
      actorType: 'CRON',
      previousStatus,
      newStatus: 'VERIFIED',
      message: `Verified order ${order.id} for ₹${order.expectedAmount.toFixed(2)} via ${alert.bank} (${tier}).`,
      details: { utr: alert.utr, bank: alert.bank, tier },
    });

    await enqueueOrderWebhook(order, 'payment.verified', this.storage, (log) =>
      this.addLog(log)
    );

    return { matched: true, order, tier };
  }

  /**
   * Explicit authenticated academy admin confirmation (audited).
   */
  public async adminConfirmOrder(params: {
    academyId: string;
    orderId: string;
    adminUserId: string;
    utr?: string;
    note?: string;
  }): Promise<{ success: boolean; order?: PaymentOrder; error?: string }> {
    const order = await this.storage.getOrder(params.academyId, params.orderId);
    if (!order) return { success: false, error: 'Order not found.' };
    if (order.status === 'VERIFIED') return { success: true, order };
    if (order.status === 'REJECTED') {
      return { success: false, error: 'Cannot confirm a rejected order.' };
    }

    const effectiveUtr = (params.utr ?? order.claimedUtr ?? '').replace(/\D/g, '');
    if (effectiveUtr) {
      if (effectiveUtr.length !== 12) {
        return { success: false, error: 'UTR must be exactly 12 digits.' };
      }
      const claim = await this.storage.claimUtrAtomic(effectiveUtr, order.academyId, order.id);
      if (!claim.ok) {
        return { success: false, error: 'This UTR is already assigned to another order.' };
      }
      await this.storage.verifyUtr(effectiveUtr, order.academyId, order.id);
      order.matchedUtr = effectiveUtr;
    }

    const previousStatus = order.status;
    order.status = 'VERIFIED';
    order.verifiedAt = Date.now();
    order.verifiedBy = 'ADMIN';
    order.verifiedByUserId = params.adminUserId;
    order.matchTier = 'ADMIN_MANUAL_CONFIRM';
    order.updatedAt = Date.now();

    await this.storage.saveOrder(order);

    await this.addLog({
      academyId: order.academyId,
      orderId: order.id,
      type: 'ADMIN_CONFIRMED',
      actorType: 'ADMIN',
      actorId: params.adminUserId,
      previousStatus,
      newStatus: 'VERIFIED',
      message: `Admin confirmed order ${order.id}${params.note ? `: ${params.note}` : '.'}`,
      details: { utr: effectiveUtr || undefined, note: params.note },
    });

    await enqueueOrderWebhook(order, 'payment.verified', this.storage, (log) =>
      this.addLog(log)
    );

    return { success: true, order };
  }

  /**
   * Explicit authenticated academy admin rejection (audited).
   */
  public async adminRejectOrder(params: {
    academyId: string;
    orderId: string;
    adminUserId: string;
    reason: string;
  }): Promise<{ success: boolean; order?: PaymentOrder; error?: string }> {
    const order = await this.storage.getOrder(params.academyId, params.orderId);
    if (!order) return { success: false, error: 'Order not found.' };
    if (order.status === 'VERIFIED') {
      return { success: false, error: 'Cannot reject an already verified order.' };
    }

    const previousStatus = order.status;
    order.status = 'REJECTED';
    order.reviewReason = params.reason;
    order.rejectedAt = Date.now();
    order.rejectedByUserId = params.adminUserId;
    order.updatedAt = Date.now();

    await this.storage.saveOrder(order);

    await this.addLog({
      academyId: order.academyId,
      orderId: order.id,
      type: 'ADMIN_REJECTED',
      actorType: 'ADMIN',
      actorId: params.adminUserId,
      previousStatus,
      newStatus: 'REJECTED',
      message: `Admin rejected order ${order.id}: ${params.reason}`,
      details: { reason: params.reason },
    });

    await enqueueOrderWebhook(order, 'payment.rejected', this.storage, (log) =>
      this.addLog(log)
    );

    return { success: true, order };
  }

  /**
   * Expires overdue PENDING orders (called from Vercel Cron).
   */
  public async expireOverdueOrders(limit = 100): Promise<number> {
    const overdue = await this.storage.getExpiredPendingOrders(limit);
    let expiredCount = 0;

    for (const candidate of overdue) {
      const fresh = await this.storage.getOrder(candidate.academyId, candidate.id);
      if (!fresh || fresh.status !== 'PENDING' || fresh.expiresAt >= Date.now()) continue;

      fresh.status = 'EXPIRED';
      fresh.updatedAt = Date.now();
      await this.storage.saveOrder(fresh);

      await this.addLog({
        academyId: fresh.academyId,
        orderId: fresh.id,
        type: 'ORDER_EXPIRED',
        actorType: 'CRON',
        previousStatus: 'PENDING',
        newStatus: 'EXPIRED',
        message: `Order ${fresh.id} expired without payment.`,
      });

      await enqueueOrderWebhook(fresh, 'order.expired', this.storage, (log) =>
        this.addLog(log)
      );

      expiredCount++;
    }

    return expiredCount;
  }

  private async addLog(log: Omit<ActivityLog, 'id' | 'timestamp'>): Promise<void> {
    const fullLog: ActivityLog = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      ...log,
    };
    await this.storage.addLog(fullLog);
  }
}

export function createOrderManager(storage?: StorageAdapter): OrderManager {
  return new OrderManager(storage);
}
