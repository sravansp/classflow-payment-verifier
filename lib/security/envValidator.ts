/**
 * ClassFlow Payment Verifier — Runtime Environment Validator
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 */

export interface EnvValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const MIN_SECRET_LENGTH = 32;

const KNOWN_INSECURE_SECRETS = new Set([
  'upilerify_secret_key',
  'whsec_your_custom_secret_key_here',
  'whsec_your_custom_secret_key',
]);

export function checkEnvironment(): EnvValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!process.env.SUPABASE_URL?.trim()) {
    errors.push('SUPABASE_URL is not set.');
  }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    errors.push('SUPABASE_SERVICE_ROLE_KEY is not set (server-only).');
  }
  if (!process.env.SUPABASE_ANON_KEY?.trim()) {
    warnings.push('SUPABASE_ANON_KEY is not set. Supabase JWT admin auth will be unavailable.');
  }

  const encKey = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (!encKey) {
    errors.push(
      'CREDENTIAL_ENCRYPTION_KEY is not set. Generate with: openssl rand -hex 32'
    );
  } else if (!/^[0-9a-fA-F]{64}$/.test(encKey) && Buffer.from(encKey, 'base64').length !== 32) {
    errors.push('CREDENTIAL_ENCRYPTION_KEY must be a 32-byte hex (64 chars) or base64 key.');
  }

  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    errors.push('CRON_SECRET is not set. Scheduled sync endpoint will reject requests.');
  } else if (cronSecret.length < MIN_SECRET_LENGTH) {
    warnings.push(`CRON_SECRET is shorter than ${MIN_SECRET_LENGTH} characters.`);
  }

  const platformKey = process.env.PLATFORM_ADMIN_KEY?.trim();
  if (!platformKey) {
    errors.push('PLATFORM_ADMIN_KEY is not set. Academy onboarding endpoints will refuse requests.');
  } else if (platformKey.length < MIN_SECRET_LENGTH) {
    warnings.push(`PLATFORM_ADMIN_KEY is shorter than ${MIN_SECRET_LENGTH} characters.`);
  }

  const webhookSecret = process.env.WEBHOOK_SECRET?.trim();
  if (webhookSecret && KNOWN_INSECURE_SECRETS.has(webhookSecret)) {
    errors.push('WEBHOOK_SECRET is set to a known insecure example value.');
  }

  if (process.env.NODE_ENV === 'production') {
    if (process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS === 'true') {
      warnings.push('ALLOW_PRIVATE_WEBHOOK_TARGETS=true should NEVER be enabled in production.');
    }
    if (process.env.ALLOW_UNAUTHENTICATED_EMAILS === 'true') {
      warnings.push('ALLOW_UNAUTHENTICATED_EMAILS=true should NEVER be enabled in production.');
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateEnvironment(): void {
  const result = checkEnvironment();

  for (const warning of result.warnings) {
    console.warn(`[ClassFlowVerifier][ENV WARNING] ${warning}`);
  }

  if (!result.valid) {
    const details = result.errors.map((e) => `  - ${e}`).join('\n');
    console.error(
      `[ClassFlowVerifier] Environment validation errors:\n${details}\n` +
        'Copy .env.example to .env.local and fill in required secrets.'
    );
    // Do not hard-throw during Vercel build phase where runtime secrets may not be injected yet.
    if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') {
      throw new Error('ClassFlow Payment Verifier environment validation failed.');
    }
  } else {
    console.log('[ClassFlowVerifier] Environment validation passed.');
  }
}
