/**
 * ClassFlow Payment Verifier — Multi-Academy Cron Sync Coordinator
 *
 * Replaces the legacy background `PollingDaemon` (incompatible with Vercel).
 * Designed to be triggered by Vercel Cron or Supabase `pg_cron` + `pg_net`.
 */

import { OrderManager } from '../engine/orderManager';
import { decryptSecret } from '../security/encryption';
import { SupabaseStorageAdapter } from '../storage/supabaseAdapter';
import type { StorageAdapter } from '../storage/storageAdapter';
import { processDueWebhookDeliveries } from '../webhooks/orderWebhook';
import { imapService } from './imapService';

export interface AcademySyncSummary {
  academyId: string;
  status: 'OK' | 'ERROR';
  scannedCount: number;
  matchedCount: number;
  needsReviewCount: number;
  error?: string;
}

export interface FullSyncSummary {
  academiesProcessed: number;
  academies: AcademySyncSummary[];
  expiredOrders: number;
  webhooks: { processed: number; succeeded: number; failed: number };
}

export async function runScheduledSync(options?: {
  storage?: StorageAdapter;
  maxAcademies?: number;
  lockSeconds?: number;
  sinceMinutes?: number;
}): Promise<FullSyncSummary> {
  const storage = options?.storage ?? new SupabaseStorageAdapter();
  const orderManager = new OrderManager(storage);

  const maxAcademies =
    options?.maxAcademies ?? Number(process.env.IMAP_SYNC_MAX_ACADEMIES_PER_RUN || '5');
  const lockSeconds =
    options?.lockSeconds ?? Number(process.env.IMAP_SYNC_LOCK_SECONDS || '90');
  const sinceMinutes =
    options?.sinceMinutes ?? Number(process.env.IMAP_SYNC_LOOKBACK_MINUTES || '30');

  // 1. Atomically lease due academies so overlapping cron runs never collide
  const dueAcademies = await storage.claimDueAcademiesForSync(maxAcademies, lockSeconds);
  const summaries: AcademySyncSummary[] = [];

  for (const academy of dueAcademies) {
    let scannedCount = 0;
    let matchedCount = 0;
    let needsReviewCount = 0;

    try {
      if (!academy.gmailAddress || !academy.gmailAppPasswordEnc) {
        throw new Error('Missing Gmail credentials.');
      }

      const appPassword = decryptSecret(academy.gmailAppPasswordEnc);
      const alerts = await imapService.fetchRecentAlertsForAcademy({
        academyId: academy.academyId,
        email: academy.gmailAddress,
        appPassword,
        storage,
        sinceMinutes,
      });

      scannedCount = alerts.length;
      for (const item of alerts) {
        const result = await orderManager.processBankAlert(academy.academyId, item.alert);
        if (result.matched) matchedCount++;
        if (result.needsReview) needsReviewCount++;
      }

      await storage.updateAcademySyncState(academy.academyId, {
        syncStatus: 'OK',
        lastSyncedAt: new Date().toISOString(),
        lastSyncError: null,
        syncLockedUntil: null,
      });

      summaries.push({
        academyId: academy.academyId,
        status: 'OK',
        scannedCount,
        matchedCount,
        needsReviewCount,
      });
    } catch (err: any) {
      const errorMsg = err?.message || 'Unknown sync error';
      await storage.updateAcademySyncState(academy.academyId, {
        syncStatus: 'ERROR',
        lastSyncedAt: new Date().toISOString(),
        lastSyncError: errorMsg.slice(0, 500),
        syncLockedUntil: null,
      });

      summaries.push({
        academyId: academy.academyId,
        status: 'ERROR',
        scannedCount,
        matchedCount,
        needsReviewCount,
        error: errorMsg,
      });
    }
  }

  // 2. Expire overdue PENDING orders
  const expiredOrders = await orderManager.expireOverdueOrders(100);

  // 3. Retry due webhook deliveries
  const webhooks = await processDueWebhookDeliveries(storage, 25);

  return {
    academiesProcessed: summaries.length,
    academies: summaries,
    expiredOrders,
    webhooks,
  };
}
