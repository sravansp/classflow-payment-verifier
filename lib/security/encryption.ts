/**
 * ClassFlow Payment Verifier — Server-Side Credential Encryption
 *
 * Uses AES-256-GCM with a random 12-byte IV per secret and a versioned
 * envelope format: `v<version>:<iv_b64>:<auth_tag_b64>:<ciphertext_b64>`.
 *
 * Supports key rotation via CREDENTIAL_ENCRYPTION_KEY_VERSION.
 */

import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;

function parseEncryptionKey(rawKey?: string): Buffer {
  const keyStr = (rawKey ?? process.env.CREDENTIAL_ENCRYPTION_KEY ?? '').trim();
  if (!keyStr) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY is not set. Generate a 32-byte key with: openssl rand -hex 32'
    );
  }

  // 64 hex chars -> 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(keyStr)) {
    return Buffer.from(keyStr, 'hex');
  }

  // Base64 decoding -> must be exactly 32 bytes
  const buf = Buffer.from(keyStr, 'base64');
  if (buf.length === KEY_LENGTH_BYTES) {
    return buf;
  }

  throw new Error(
    'CREDENTIAL_ENCRYPTION_KEY must be a 32-byte key (64 hex characters or 44-char base64).'
  );
}

export function getCurrentKeyVersion(): number {
  const v = Number(process.env.CREDENTIAL_ENCRYPTION_KEY_VERSION || '1');
  return Number.isInteger(v) && v >= 1 ? v : 1;
}

/**
 * Encrypts a plaintext secret using AES-256-GCM.
 */
export function encryptSecret(
  plaintext: string,
  options?: { key?: string; keyVersion?: number }
): string {
  if (!plaintext || typeof plaintext !== 'string') {
    throw new Error('Cannot encrypt an empty secret.');
  }

  const key = parseEncryptionKey(options?.key);
  const version = options?.keyVersion ?? getCurrentKeyVersion();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    `v${version}`,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a versioned AES-256-GCM envelope.
 */
export function decryptSecret(
  envelope: string,
  options?: { key?: string }
): string {
  if (!envelope || typeof envelope !== 'string') {
    throw new Error('Cannot decrypt an empty envelope.');
  }

  const parts = envelope.split(':');
  if (parts.length !== 4 || !parts[0].startsWith('v')) {
    throw new Error('Invalid encrypted secret format.');
  }

  const [, ivB64, tagB64, cipherB64] = parts;
  const key = parseEncryptionKey(options?.key);
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/**
 * Masks a sensitive identifier (e.g. email address) for safe API display.
 */
export function maskEmail(email?: string | null): string | null {
  if (!email) return null;
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}
