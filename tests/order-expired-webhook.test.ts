import test from 'node:test';
import assert from 'node:assert/strict';
import { OrderManager } from '../lib/engine/orderManager';
import { MemoryAdapter } from '../lib/storage/storageAdapter';

test('expireOverdueOrders marks expired PENDING orders and ignores PENDING_CONFIRMATION', async () => {
  const storage = new MemoryAdapter();
  const academyId = '11111111-1111-4111-8111-111111111111';
  await storage.upsertAcademyConfig({
    academyId,
    merchantUpiId: 'school@upi',
    merchantName: 'Test School',
    orderTtlMinutes: 5,
  });

  const manager = new OrderManager(storage);
  const { order: pendingOrder } = await manager.createOrder({ academyId, amount: 250 });
  const { order: claimedOrder } = await manager.createOrder({ academyId, amount: 300 });
  await manager.claimUtr(claimedOrder.id, '111222333444');

  // Force both orders past expiresAt
  pendingOrder.expiresAt = Date.now() - 10_000;
  await storage.saveOrder(pendingOrder);

  const savedClaimed = await storage.getOrder(academyId, claimedOrder.id);
  assert.ok(savedClaimed);
  savedClaimed.expiresAt = Date.now() - 10_000;
  await storage.saveOrder(savedClaimed);

  const expiredCount = await manager.expireOverdueOrders(10);
  assert.equal(expiredCount, 1);

  const afterPending = await storage.getOrder(academyId, pendingOrder.id);
  const afterClaimed = await storage.getOrder(academyId, claimedOrder.id);
  assert.equal(afterPending?.status, 'EXPIRED');
  assert.equal(afterClaimed?.status, 'PENDING_CONFIRMATION');
});
