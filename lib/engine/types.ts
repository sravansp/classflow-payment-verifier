/**
 * ClassFlow Payment Verifier — Multi-Tenant Domain Types
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 */

export type OrderStatus =
  | 'PENDING'
  | 'PENDING_CONFIRMATION'
  | 'VERIFIED'
  | 'NEEDS_REVIEW'
  | 'REJECTED'
  | 'EXPIRED';

export type MatchTier =
  | 'TIER_0_CLAIMED_CONFIRMED'
  | 'TIER_1_REMARK'
  | 'TIER_2_MICRO_OFFSET'
  | 'TIER_3_BASE_AMOUNT_UNIQUE'
  | 'ADMIN_MANUAL_CONFIRM';

export type VerifiedBySource = 'BANK_ALERT' | 'ADMIN';

export type ActorType = 'SYSTEM' | 'API_KEY' | 'ADMIN' | 'STUDENT' | 'CRON';

export type AuditEventType =
  | 'ORDER_CREATED'
  | 'ALERT_RECEIVED'
  | 'UTR_CLAIMED'
  | 'UTR_DUPLICATE_REJECTED'
  | 'NEEDS_REVIEW'
  | 'VERIFIED'
  | 'ADMIN_CONFIRMED'
  | 'ADMIN_REJECTED'
  | 'ORDER_EXPIRED'
  | 'WEBHOOK_ENQUEUED'
  | 'WEBHOOK_SENT'
  | 'WEBHOOK_FAILED'
  | 'CONFIG_UPDATED'
  | 'API_KEY_CREATED'
  | 'API_KEY_REVOKED'
  | 'UNMATCHED';

export interface AcademyPaymentConfig {
  academyId: string;
  merchantUpiId: string;
  merchantName: string;
  useMicroOffsetDefault: boolean;
  orderTtlMinutes: number;
  gmailAddress?: string | null;
  gmailAppPasswordEnc?: string | null;
  imapEnabled: boolean;
  keyVersion: number;
  webhookUrl?: string | null;
  webhookSecretEnc?: string | null;
  webhookEnabled: boolean;
  syncLockedUntil?: string | null;
  lastSyncedAt?: string | null;
  syncStatus: 'IDLE' | 'SYNCING' | 'OK' | 'ERROR';
  lastSyncError?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentOrder {
  id: string;
  academyId: string;
  idempotencyKey?: string;
  merchantUpiId: string;
  merchantName: string;
  /** Exact integer paise (e.g. ₹499.50 = 49950). */
  baseAmountPaise: number;
  expectedAmountPaise: number;
  /** Derived rupee numbers for API convenience. */
  baseAmount: number;
  expectedAmount: number;
  refNote: string;
  status: OrderStatus;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
  claimedUtr?: string;
  claimedAt?: number;
  verifiedAt?: number;
  verifiedBy?: VerifiedBySource;
  verifiedByUserId?: string;
  matchedUtr?: string;
  matchedBank?: string;
  matchedSender?: string;
  matchTier?: MatchTier;
  reviewReason?: string;
  rejectedAt?: number;
  rejectedByUserId?: string;
  webhookUrl?: string;
  redirectUrl?: string;
  webhookStatus?: 'PENDING' | 'SENT' | 'FAILED';
  metadata?: Record<string, unknown>;
  customerEmail?: string;
}

export interface ActivityLog {
  id: string;
  academyId: string;
  orderId?: string;
  timestamp: number;
  type: AuditEventType;
  actorType: ActorType;
  actorId?: string;
  previousStatus?: OrderStatus;
  newStatus?: OrderStatus;
  message: string;
  details?: Record<string, unknown>;
}

export interface CreateOrderParams {
  academyId: string;
  amount: number;
  useMicroOffset?: boolean;
  idempotencyKey?: string;
  webhookUrl?: string;
  redirectUrl?: string;
  metadata?: Record<string, unknown>;
  customNote?: string;
  customerEmail?: string;
  actorType?: ActorType;
  actorId?: string;
}

export interface WebhookDeliveryRecord {
  id: string;
  academyId: string;
  orderId: string;
  event: string;
  idempotencyKey: string;
  targetUrl: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'DEAD';
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string;
  lastHttpStatus?: number | null;
  lastError?: string | null;
  deliveredAt?: string | null;
}

export interface ProcessedEmailRecord {
  academyId: string;
  mailboxUid: string;
  messageId?: string;
  bankDomain?: string;
  authPassed: boolean;
  parsedUtr?: string;
}

export function rupeesToPaise(amountRupees: number): number {
  if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
    throw new Error('Amount must be a positive finite number.');
  }
  return Math.round(amountRupees * 100);
}

export function paiseToRupees(paise: number): number {
  return Number((paise / 100).toFixed(2));
}
