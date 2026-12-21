/**
 * ClassFlow Payment Verifier — Micro-Offset Collision Avoidance (Paise-Exact)
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Dynamically leases 1–99 paise offsets strictly within the same academyId so
 * concurrent orders with identical base fees have unique payable amounts.
 */

import type { StorageAdapter } from '../storage/storageAdapter';
import { paiseToRupees } from './types';

export class MicroOffsetCapacityError extends Error {
  constructor(baseAmountPaise: number) {
    super(
      `All 99 micro-offset slots for ₹${paiseToRupees(baseAmountPaise).toFixed(2)} are currently leased by active orders. Please try again shortly.`
    );
    this.name = 'MicroOffsetCapacityError';
  }
}

export class MicroOffsetManager {
  public static async calculateExpectedAmountPaise(
    academyId: string,
    baseAmountPaise: number,
    useMicroOffset: boolean,
    storage: StorageAdapter
  ): Promise<number> {
    if (!useMicroOffset) {
      return baseAmountPaise;
    }

    const now = Date.now();
    const activeOrders = await storage.getActiveOrders(academyId);

    const reservedPaise = new Set<number>();
    for (const order of activeOrders) {
      if (order.expiresAt > now && order.baseAmountPaise === baseAmountPaise) {
        reservedPaise.add(order.expectedAmountPaise);
      }
    }

    for (let offsetPaise = 1; offsetPaise <= 99; offsetPaise++) {
      const candidate = baseAmountPaise + offsetPaise;
      if (!reservedPaise.has(candidate)) {
        return candidate;
      }
    }

    throw new MicroOffsetCapacityError(baseAmountPaise);
  }
}
