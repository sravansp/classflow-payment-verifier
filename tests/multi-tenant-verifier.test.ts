import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { OrderManager } from '../lib/engine/orderManager';
import { MemoryAdapter } from '../lib/storage/storageAdapter';
import { encryptSecret, decryptSecret } from '../lib/security/encryption';
import { WebhookDispatcher } from '../lib/webhooks/webhookDispatcher';

const ACADEMY_A = '11111111-1111-4111-8111-111111111111';
const ACADEMY_B = '22222222-2222-4222-8222-222222222222';

test('AES-256-GCM encryption round-trips and uses unique IVs', () => {
  const key = crypto.randomBytes(32).toString('hex');
  const secret = 'abcd efgh ijkl mnop';
  const c1 = encryptSecret(secret, { key, keyVersion: 1 });
  const c2 = encryptSecret(secret, { key, keyVersion: 1 });

  assert.notEqual(c1, c2);
  assert.ok(c1.startsWith('v1:'));
  assert.equal(decryptSecret(c1, { key }), secret);
  assert.equal(decryptSecret(c2, { key }), secret);
});

test('WebhookDispatcher timestamped HMAC verifies and rejects expired/tampered payloads', () => {
  const secret = crypto.randomBytes(32).toString('hex');
  const body = JSON.stringify({ event: 'payment.verified', order: { id: 'ord_1' } });
  const now = Date.now();
  const sig = WebhookDispatcher.signPayload(now, body, secret);

  assert.equal(WebhookDispatcher.verifySignature(`t=${now},v1=${sig}`, body, secret), true);
  assert.equal(WebhookDispatcher.verifySignature(`t=${now},v1=${sig}`, `${body} `, secret), false);

  const stale = now - 600_000;
  const staleSig = WebhookDispatcher.signPayload(stale, body, secret);
  assert.equal(WebhookDispatcher.verifySignature(`t=${stale},v1=${staleSig}`, body, secret), false);
});

test('Multi-tenant order isolation, idempotency, UTR dedup, and pending confirmation policy', async () => {
  const storage = new MemoryAdapter();
  await storage.upsertAcademyConfig({
    academyId: ACADEMY_A,
    merchantUpiId: 'academya@upi',
    merchantName: 'Academy A',
    useMicroOffsetDefault: true,
    orderTtlMinutes: 15,
  });
  await storage.upsertAcademyConfig({
    academyId: ACADEMY_B,
    merchantUpiId: 'academyb@upi',
    merchantName: 'Academy B',
    useMicroOffsetDefault: true,
    orderTtlMinutes: 15,
  });

  const manager = new OrderManager(storage);

  // Idempotent creation
  const created1 = await manager.createOrder({
    academyId: ACADEMY_A,
    amount: 500,
    idempotencyKey: 'fee_inv_101',
  });
  const created2 = await manager.createOrder({
    academyId: ACADEMY_A,
    amount: 500,
    idempotencyKey: 'fee_inv_101',
  });
  assert.equal(created1.order.id, created2.order.id);
  assert.equal(created2.deduplicated, true);
  assert.equal(created1.order.expectedAmountPaise, 50001);

  // Second concurrent order gets next micro-offset
  const orderB = await manager.createOrder({ academyId: ACADEMY_B, amount: 500 });
  assert.equal(orderB.order.merchantUpiId, 'academyb@upi');

  // Tenant isolation check
  assert.equal(await manager.getOrder(ACADEMY_B, created1.order.id), undefined);

  // Student submits UTR -> stays PENDING_CONFIRMATION (never VERIFIED)
  const claimA = await manager.claimUtr(created1.order.id, '123456789012', {
    actorType: 'STUDENT',
  });
  assert.equal(claimA.success, true);
  assert.equal(claimA.status, 'PENDING_CONFIRMATION');

  // Duplicate UTR rejected across tenants
  const dupClaim = await manager.claimUtr(orderB.order.id, '123456789012', {
    actorType: 'STUDENT',
  });
  assert.equal(dupClaim.success, false);

  // Bank alert on Academy B MUST NOT verify Academy A's order
  const crossMatch = await manager.processBankAlert(ACADEMY_B, {
    bank: 'HDFC Bank',
    amount: 500.01,
    utr: '123456789012',
    sender: 'Student Parent',
    date: '2026-12-21',
    receivedAt: Date.now(),
    rawSnippet: '',
    isValid: true,
  });
  assert.equal(crossMatch.matched, false);

  // Bank alert with exact UTR + amount on Academy A confirms verification
  const realMatch = await manager.processBankAlert(ACADEMY_A, {
    bank: 'HDFC Bank',
    amount: 500.01,
    utr: '123456789012',
    sender: 'Student Parent',
    date: '2026-12-21',
    receivedAt: Date.now(),
    rawSnippet: '',
    isValid: true,
  });
  assert.equal(realMatch.matched, true);
  assert.equal(realMatch.order?.status, 'VERIFIED');
  assert.equal(realMatch.order?.verifiedBy, 'BANK_ALERT');

  // Replay of already-verified UTR is blocked
  const replay = await manager.processBankAlert(ACADEMY_A, {
    bank: 'HDFC Bank',
    amount: 500.01,
    utr: '123456789012',
    sender: 'Attacker',
    date: '2026-12-21',
    receivedAt: Date.now(),
    rawSnippet: '',
    isValid: true,
  });
  assert.equal(replay.matched, false);
});

test('Bank alert amount mismatch transitions claimed order to NEEDS_REVIEW', async () => {
  const storage = new MemoryAdapter();
  await storage.upsertAcademyConfig({
    academyId: ACADEMY_A,
    merchantUpiId: 'academya@upi',
    merchantName: 'Academy A',
    useMicroOffsetDefault: false,
    orderTtlMinutes: 15,
  });

  const manager = new OrderManager(storage);
  const { order } = await manager.createOrder({ academyId: ACADEMY_A, amount: 1000 });
  await manager.claimUtr(order.id, '987654321098');

  const mismatch = await manager.processBankAlert(ACADEMY_A, {
    bank: 'ICICI Bank',
    amount: 950,
    utr: '987654321098',
    sender: 'Parent',
    date: '2026-12-21',
    receivedAt: Date.now(),
    rawSnippet: '',
    isValid: true,
  });

  assert.equal(mismatch.matched, false);
  assert.equal(mismatch.needsReview, true);
  assert.equal(mismatch.order?.status, 'NEEDS_REVIEW');

  // Admin explicitly confirms after manual review
  const adminConfirm = await manager.adminConfirmOrder({
    academyId: ACADEMY_A,
    orderId: order.id,
    adminUserId: '33333333-3333-4333-8333-333333333333',
    note: 'Verified partial fee balance in bank statement',
  });
  assert.equal(adminConfirm.success, true);
  assert.equal(adminConfirm.order?.status, 'VERIFIED');
  assert.equal(adminConfirm.order?.verifiedBy, 'ADMIN');
});
