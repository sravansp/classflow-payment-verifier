import test from 'node:test';
import assert from 'node:assert/strict';
import type { NextRequest } from 'next/server';
import {
  authenticateAcademyRequest,
  extractBearerToken,
  generateAcademyApiKey,
  hashApiKey,
  secureCompare,
  signCheckoutToken,
  verifyCheckoutToken,
} from '../lib/security/auth';

function mockRequest(headers: Record<string, string>): NextRequest {
  const h = new Headers(headers);
  return { headers: h } as unknown as NextRequest;
}

test('extractBearerToken parses Authorization Bearer headers strictly', () => {
  assert.equal(extractBearerToken(mockRequest({ authorization: 'Bearer abc123' })), 'abc123');
  assert.equal(extractBearerToken(mockRequest({ authorization: 'Basic abc123' })), null);
  assert.equal(extractBearerToken(mockRequest({ authorization: 'Bearer   ' })), null);
  assert.equal(extractBearerToken(mockRequest({})), null);
});

test('generateAcademyApiKey creates cf_live_ keys with matching SHA-256 hash', () => {
  const generated = generateAcademyApiKey();
  assert.ok(generated.rawKey.startsWith('cf_live_'));
  assert.equal(generated.keyPrefix, generated.rawKey.slice(0, 14));
  assert.equal(generated.keyHash, hashApiKey(generated.rawKey));
});

test('secureCompare matches equal strings and rejects different values/lengths', () => {
  assert.equal(secureCompare('secret-value', 'secret-value'), true);
  assert.equal(secureCompare('secret-value', 'secret-valuE'), false);
  assert.equal(secureCompare('short', 'much-longer-value'), false);
});

test('checkout token signing and verification enforce CHECKOUT_TOKEN_SECRET', () => {
  const prev = process.env.CHECKOUT_TOKEN_SECRET;
  try {
    process.env.CHECKOUT_TOKEN_SECRET = 'test-checkout-secret-32-bytes-long-value';
    const token = signCheckoutToken('ord_abc123');
    assert.ok(token.length > 0);
    assert.equal(verifyCheckoutToken('ord_abc123', token), true);
    assert.equal(verifyCheckoutToken('ord_abc123', 'tampered'), false);
    assert.equal(verifyCheckoutToken('ord_abc123', null), false);
    assert.equal(verifyCheckoutToken('ord_other', token), false);

    delete process.env.CHECKOUT_TOKEN_SECRET;
    assert.equal(verifyCheckoutToken('ord_abc123', null), true);
  } finally {
    if (prev === undefined) delete process.env.CHECKOUT_TOKEN_SECRET;
    else process.env.CHECKOUT_TOKEN_SECRET = prev;
  }
});

test('authenticateAcademyRequest rejects missing Authorization header with 401', async () => {
  const result = await authenticateAcademyRequest(mockRequest({}), {
    requiredScope: 'orders:create',
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
  }
});

test('authenticateAcademyRequest rejects non-cf_live_ JWT without x-academy-id with 403', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-test-key-never-called';

    const result = await authenticateAcademyRequest(
      mockRequest({ authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.dummy.jwt' }),
      { requiredScope: 'orders:create' }
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 403);
      assert.equal(result.error, 'x-academy-id header is required when authenticating with a user JWT.');
    }
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }
});
