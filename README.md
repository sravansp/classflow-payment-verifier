# ClassFlow Payment Verifier

Multi-tenant UPI payment verification microservice for **ClassFlow** (Flutter + Supabase), hosted on **Vercel** serverless functions.

> **Attribution & License:** Customized from [UPILerify](https://github.com/harshavarma02/UPILerify) by **Sri Harsha and UPIlerify Contributors**. The original **MIT License** is preserved verbatim in [LICENSE](./LICENSE).

---

## Key Features

- **Multi-tenant by `academy_id`** — independent UPI ID, Gmail bank alert IMAP credentials, webhook URL/secret, and API keys per academy.
- **Supabase PostgreSQL storage** — replaces local SQLite for Vercel serverless compatibility.
- **Server-side AES-256-GCM encryption** — Gmail App Passwords and webhook secrets are encrypted at rest with versioned envelopes (`v1:iv:tag:cipher`) and never returned by APIs.
- **Global UTR deduplication** — atomic PostgreSQL RPC blocks duplicate UTR submission and replay across orders and academies.
- **Pending Admin Confirmation policy** — student UTR submissions transition orders to `PENDING_CONFIRMATION` (never `VERIFIED`) until an authenticated bank alert confirms exact UTR + amount OR an academy admin explicitly confirms.
- **Timestamp-bound HMAC-SHA256 webhooks** — signs `${timestamp}.${rawBody}` with replay protection (`X-ClassFlow-Signature: t=<ms>,v1=<hex>`), `X-ClassFlow-Delivery-Id`, `X-ClassFlow-Idempotency-Key`, SSRF validation, and retry queue.
- **Append-only audit logs** — PostgreSQL trigger prevents `UPDATE` or `DELETE` on `payment_audit_logs`.
- **Stateless Vercel serverless architecture** — no background intervals or in-memory daemons; scheduled IMAP sync, order expiry, and webhook retries run via `/api/cron/sync-payments`.

---

## Setup

### 1. Database Migration

Run [supabase/migrations/20261221000000_init_multi_tenant_verifier.sql](./supabase/migrations/20261221000000_init_multi_tenant_verifier.sql) in your Supabase SQL Editor or via `supabase db push`.

### 2. Environment Variables

Copy `.env.example` to `.env.local` and configure the same secrets in **Vercel Project Settings -> Environment Variables**:

- `SUPABASE_URL` (server-only)
- `SUPABASE_SERVICE_ROLE_KEY` (server-only — never expose to Flutter or browser)
- `SUPABASE_ANON_KEY` (server-only, verifies incoming Supabase Admin JWTs)
- `CREDENTIAL_ENCRYPTION_KEY` (32-byte key: `openssl rand -hex 32`)
- `CRON_SECRET` (`openssl rand -hex 32`)
- `PLATFORM_ADMIN_KEY` (`openssl rand -hex 32`)
- `CHECKOUT_TOKEN_SECRET` (`openssl rand -hex 32`)
- `NEXT_PUBLIC_APP_URL`

### 3. Onboard an Academy

1. Configure UPI & encrypted Gmail IMAP credentials:
   ```http
   PUT /api/academies/{academyId}/config
   Authorization: Bearer <PLATFORM_ADMIN_KEY>
   Content-Type: application/json

   {
     "merchantUpiId": "school@okaxis",
     "merchantName": "Sunrise Academy",
     "gmailAddress": "alerts@school.edu",
     "gmailAppPassword": "xxxx xxxx xxxx xxxx",
     "imapEnabled": true,
     "webhookUrl": "https://<project>.supabase.co/functions/v1/payment-webhook",
     "webhookSecret": "<academy-specific-hmac-secret>",
     "webhookEnabled": true
   }
   ```
2. Test Gmail IMAP connection:
   `POST /api/academies/{academyId}/config/test-imap`
3. Issue a per-academy hashed API key (returned once):
   `POST /api/academies/{academyId}/api-keys`

### 4. Scheduled Sync on Vercel

- `vercel.json` ships with a daily cron (`0 0 * * *`) so deployments succeed on both **Vercel Hobby** and **Pro**.
- **Vercel Pro:** update `schedule` in `vercel.json` to `* * * * *` (every minute) or `*/2 * * * *`.
- **Vercel Hobby:** keep `vercel.json` daily and trigger `POST https://<your-app>.vercel.app/api/cron/sync-payments` with `Authorization: Bearer <CRON_SECRET>` every 1–5 minutes from Supabase `pg_cron` + `pg_net` or an external scheduler.

---

## API Overview

| Method | Route | Auth | Description |
|---|---|---|---|
| `PUT/GET` | `/api/academies/[academyId]/config` | Platform / Admin | Manage UPI, Gmail IMAP & webhook config (secrets encrypted) |
| `POST` | `/api/academies/[academyId]/config/test-imap` | Platform / Admin | Test encrypted Gmail IMAP credentials |
| `GET/POST/DELETE` | `/api/academies/[academyId]/api-keys` | Platform / Admin | Manage per-academy hashed API keys |
| `GET` | `/api/academies/[academyId]/audit-logs` | Academy API Key / Admin | Fetch tenant-scoped append-only audit trail |
| `POST` | `/api/academies/[academyId]/orders/[orderId]/confirm` | Academy API Key / Admin | Explicitly confirm a pending/review order |
| `POST` | `/api/academies/[academyId]/orders/[orderId]/reject` | Academy API Key / Admin | Reject a claimed/review order with reason |
| `POST` | `/api/orders/create` | Academy API Key / Admin | Create idempotent order; returns `upiIntentUri`, `appLinks`, `checkoutUrl` |
| `GET` | `/api/orders` | Academy API Key / Admin | List orders & metrics for authenticated academy |
| `GET` | `/api/orders/[orderId]/status` | Public (+ optional `?token=`) | Sanitized order status for checkout polling |
| `POST` | `/api/orders/[orderId]/claim-utr` | Public (+ optional `?token=`) | Submit 12-digit UTR -> `PENDING_CONFIRMATION` |
| `POST/GET` | `/api/cron/sync-payments` | `CRON_SECRET` | Lease-locked IMAP sync + expire orders + retry webhooks |
| `POST` | `/api/webhooks/test` | Academy API Key / Admin | Dispatch signed test webhook |

---

## License

MIT License — see [LICENSE](./LICENSE). Original copyright (c) 2026 Sri Harsha and UPIlerify Contributors.
