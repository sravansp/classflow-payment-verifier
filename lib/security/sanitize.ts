/**
 * ClassFlow Payment Verifier — Response & Log Sanitizers
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 */

import type { AcademyPaymentConfig, ActivityLog, PaymentOrder } from '../engine/types';
import type { ParsedUPIAlert } from '../parser/multiBankParser';
import { maskEmail } from './encryption';

const SENSITIVE_KEYS = new Set([
  'customerEmail',
  'customer_email',
  'webhookUrl',
  'webhook_url',
  'webhookSecret',
  'webhook_secret',
  'webhookSecretEnc',
  'webhook_secret_enc',
  'redirectUrl',
  'redirect_url',
  'appPassword',
  'gmailAppPassword',
  'gmailAppPasswordEnc',
  'gmail_app_password_enc',
  'password',
  'secret',
  'rawSnippet',
  'authorization',
  'keyHash',
  'key_hash',
]);

export function stripSensitiveFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => stripSensitiveFields(v)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key)) continue;
      out[key] = stripSensitiveFields(val);
    }
    return out as T;
  }
  return value;
}

export function sanitizeOrder(order: PaymentOrder) {
  return {
    id: order.id,
    academyId: order.academyId,
    merchantName: order.merchantName,
    baseAmount: order.baseAmount,
    expectedAmount: order.expectedAmount,
    refNote: order.refNote,
    status: order.status,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    claimedUtr: order.claimedUtr,
    claimedAt: order.claimedAt,
    verifiedAt: order.verifiedAt,
    verifiedBy: order.verifiedBy,
    matchedUtr: order.matchedUtr,
    matchedBank: order.matchedBank,
    matchTier: order.matchTier,
    reviewReason: order.reviewReason,
    webhookStatus: order.webhookStatus,
    metadata: order.metadata,
  };
}

/** Public checkout view — omits internal academyId, metadata, customerEmail, webhookUrl. */
export function sanitizePublicOrder(order: PaymentOrder) {
  return {
    id: order.id,
    amount: order.baseAmount,
    expectedAmount: order.expectedAmount,
    refNote: order.refNote,
    merchantUpiId: order.merchantUpiId,
    merchantName: order.merchantName,
    status: order.status,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    claimedUtr: order.claimedUtr,
    claimedAt: order.claimedAt,
    verifiedAt: order.verifiedAt,
    matchedUtr: order.matchedUtr,
    matchedBank: order.matchedBank,
    redirectUrl: order.redirectUrl,
  };
}

export function sanitizeAcademyConfig(config: AcademyPaymentConfig) {
  return {
    academyId: config.academyId,
    merchantUpiId: config.merchantUpiId,
    merchantName: config.merchantName,
    useMicroOffsetDefault: config.useMicroOffsetDefault,
    orderTtlMinutes: config.orderTtlMinutes,
    gmailAddressMasked: maskEmail(config.gmailAddress),
    hasGmailPassword: Boolean(config.gmailAppPasswordEnc),
    imapEnabled: config.imapEnabled,
    webhookUrl: config.webhookUrl ?? null,
    hasWebhookSecret: Boolean(config.webhookSecretEnc),
    webhookEnabled: config.webhookEnabled,
    lastSyncedAt: config.lastSyncedAt ?? null,
    syncStatus: config.syncStatus,
    lastSyncError: config.lastSyncError ?? null,
    isActive: config.isActive,
    updatedAt: config.updatedAt,
  };
}

export function sanitizeAlert(alert: ParsedUPIAlert) {
  return {
    bank: alert.bank,
    amount: alert.amount,
    utr: alert.utr,
    remark: alert.remark,
    date: alert.date,
    receivedAt: alert.receivedAt,
    isValid: alert.isValid,
  };
}

export function sanitizeActivityLog(log: ActivityLog): ActivityLog {
  return {
    ...log,
    details: log.details ? stripSensitiveFields(log.details) : undefined,
  };
}
