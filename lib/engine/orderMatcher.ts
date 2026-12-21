/**
 * ClassFlow Payment Verifier — Tenant-Scoped Bank Alert Order Matcher
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Uses exact integer paise comparisons and enforces tenant isolation.
 */

import { rupeesToPaise, type MatchTier, type PaymentOrder } from './types';
import type { ParsedUPIAlert } from '../parser/multiBankParser';

export interface MatchResult {
  matched: boolean;
  needsReview?: boolean;
  order?: PaymentOrder;
  tier?: MatchTier;
  replayed?: boolean;
  unmatchedReason?: string;
}

export class OrderMatcher {
  public static matchAlert(
    academyId: string,
    alert: ParsedUPIAlert,
    academyOrders: PaymentOrder[],
    utrOwner?: { academyId: string; orderId: string; state: 'CLAIMED' | 'VERIFIED' }
  ): MatchResult {
    // 1. Block replay of any already-verified UTR (global across all orders/academies)
    if (utrOwner && utrOwner.state === 'VERIFIED') {
      return { matched: false, replayed: true };
    }

    // 2. Block cross-tenant hijack of a UTR already claimed by another academy
    if (utrOwner && utrOwner.academyId !== academyId) {
      return {
        matched: false,
        unmatchedReason: `UTR ${alert.utr} is already claimed by another academy.`,
      };
    }

    let alertAmountPaise: number;
    try {
      alertAmountPaise = rupeesToPaise(alert.amount);
    } catch {
      return { matched: false, unmatchedReason: `Invalid alert amount: ${alert.amount}` };
    }

    const pendingOrders = academyOrders.filter((o) => o.status === 'PENDING');
    const claimedOrders = academyOrders.filter((o) => o.status === 'PENDING_CONFIRMATION');

    // Tier 0: Exact match against a student-claimed order (PENDING_CONFIRMATION)
    if (alert.utr) {
      const claimedOrder = claimedOrders.find((o) => o.claimedUtr === alert.utr);
      if (claimedOrder) {
        if (claimedOrder.expectedAmountPaise === alertAmountPaise) {
          return { matched: true, order: claimedOrder, tier: 'TIER_0_CLAIMED_CONFIRMED' };
        }
        return {
          matched: false,
          needsReview: true,
          order: claimedOrder,
          unmatchedReason: `UTR ${alert.utr} matched order ${claimedOrder.id}, but bank amount ₹${alert.amount} != expected ₹${claimedOrder.expectedAmount}.`,
        };
      }
    }

    // Tier 1: Exact remark match (e.g. ORD-XXXXX)
    if (alert.remark) {
      const remarkMatches = pendingOrders.filter(
        (o) => o.refNote.toLowerCase() === alert.remark?.toLowerCase()
      );
      if (remarkMatches.length === 1) {
        const order = remarkMatches[0];
        if (order.expectedAmountPaise === alertAmountPaise) {
          return { matched: true, order, tier: 'TIER_1_REMARK' };
        }
        return {
          matched: false,
          needsReview: true,
          order,
          unmatchedReason: `Remark ${alert.remark} matched order ${order.id}, but bank amount ₹${alert.amount} != expected ₹${order.expectedAmount}.`,
        };
      }
    }

    // Tier 2: Exact micro-offset expectedAmountPaise match (must be unique!)
    const microMatches = pendingOrders.filter(
      (o) => o.expectedAmountPaise === alertAmountPaise
    );
    if (microMatches.length === 1) {
      return { matched: true, order: microMatches[0], tier: 'TIER_2_MICRO_OFFSET' };
    }
    if (microMatches.length > 1) {
      return {
        matched: false,
        unmatchedReason: `Ambiguous alert for ₹${alert.amount}: matched ${microMatches.length} pending orders.`,
      };
    }

    // Tier 3: Unique baseAmountPaise match (only if single pending order exists)
    const baseMatches = pendingOrders.filter(
      (o) => o.baseAmountPaise === alertAmountPaise
    );
    if (baseMatches.length === 1) {
      return { matched: true, order: baseMatches[0], tier: 'TIER_3_BASE_AMOUNT_UNIQUE' };
    }

    return { matched: false };
  }
}
