-- ClassFlow Payment Verifier — Multi-Tenant Supabase PostgreSQL Schema
-- Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
--
-- Note: academy_id is standalone so this service can run against either a
-- dedicated Supabase project or the existing ClassFlow Supabase project.
-- If sharing the ClassFlow database, you may optionally add:
--   alter table public.academy_payment_configs
--     add constraint fk_academy_payment_configs_academy
--     foreign key (academy_id) references public.academies(id) on delete cascade;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Enums
-- ---------------------------------------------------------------------------
do $$ begin
  create type public.payment_order_status as enum (
    'PENDING',
    'PENDING_CONFIRMATION',
    'VERIFIED',
    'NEEDS_REVIEW',
    'REJECTED',
    'EXPIRED'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.utr_state as enum ('CLAIMED', 'VERIFIED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.webhook_delivery_status as enum ('PENDING', 'SENT', 'FAILED', 'DEAD');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- 2. Academy Payment & Gmail IMAP Configuration (1 row per academy)
-- ---------------------------------------------------------------------------
create table if not exists public.academy_payment_configs (
  academy_id uuid primary key,
  merchant_upi_id text not null,
  merchant_name text not null,
  use_micro_offset_default boolean not null default true,
  order_ttl_minutes integer not null default 15 check (order_ttl_minutes between 5 and 120),

  -- Encrypted Gmail IMAP credentials (AES-256-GCM envelope: v1:iv:tag:cipher)
  gmail_address text,
  gmail_app_password_enc text,
  imap_enabled boolean not null default false,
  key_version integer not null default 1,

  -- Encrypted webhook config
  webhook_url text,
  webhook_secret_enc text,
  webhook_enabled boolean not null default false,

  -- Cron lease & sync health
  sync_locked_until timestamptz,
  last_synced_at timestamptz,
  sync_status text not null default 'IDLE' check (sync_status in ('IDLE', 'SYNCING', 'OK', 'ERROR')),
  last_sync_error text,

  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_academy_configs_imap_due
  on public.academy_payment_configs (last_synced_at asc nulls first)
  where is_active = true and imap_enabled = true;

-- ---------------------------------------------------------------------------
-- 3. Academy Membership Mapping (for Supabase JWT admin auth)
-- ---------------------------------------------------------------------------
create table if not exists public.payment_academy_admins (
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete cascade,
  user_id uuid not null,
  role text not null default 'admin' check (role in ('owner', 'admin', 'accountant')),
  created_at timestamptz not null default now(),
  primary key (academy_id, user_id)
);

create index if not exists idx_payment_academy_admins_user
  on public.payment_academy_admins (user_id);

-- ---------------------------------------------------------------------------
-- 4. Per-Academy Hashed API Keys (server-to-server ClassFlow integration)
-- ---------------------------------------------------------------------------
create table if not exists public.academy_api_keys (
  id uuid primary key default gen_random_uuid(),
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete cascade,
  name text not null,
  key_prefix text not null,
  key_hash text not null unique,
  scopes text[] not null default array['orders:create', 'orders:read', 'orders:confirm'],
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_academy_api_keys_academy
  on public.academy_api_keys (academy_id)
  where revoked_at is null;

-- ---------------------------------------------------------------------------
-- 5. Payment Orders (strictly scoped by academy_id; integer paise amounts)
-- ---------------------------------------------------------------------------
create table if not exists public.payment_orders (
  id text primary key,
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete restrict,
  idempotency_key text,

  merchant_upi_id text not null,
  merchant_name text not null,
  base_amount_paise bigint not null check (base_amount_paise > 0),
  expected_amount_paise bigint not null check (expected_amount_paise > 0),
  ref_note text not null,

  status public.payment_order_status not null default 'PENDING',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),

  -- Student claim (NEVER implies VERIFIED)
  claimed_utr text check (claimed_utr is null or claimed_utr ~ '^[0-9]{12}$'),
  claimed_at timestamptz,

  -- Independent confirmation (bank alert OR explicit admin action)
  verified_at timestamptz,
  verified_by text check (verified_by is null or verified_by in ('BANK_ALERT', 'ADMIN')),
  verified_by_user_id uuid,
  matched_utr text check (matched_utr is null or matched_utr ~ '^[0-9]{12}$'),
  matched_bank text,
  matched_sender text,
  match_tier text,
  review_reason text,
  rejected_at timestamptz,
  rejected_by_user_id uuid,

  webhook_url text,
  redirect_url text,
  webhook_status text check (webhook_status is null or webhook_status in ('PENDING', 'SENT', 'FAILED')),
  customer_email text,
  metadata jsonb not null default '{}'::jsonb
);

create unique index if not exists idx_payment_orders_idempotency
  on public.payment_orders (academy_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists idx_payment_orders_academy_created
  on public.payment_orders (academy_id, created_at desc);

create index if not exists idx_payment_orders_active_offset
  on public.payment_orders (academy_id, base_amount_paise, expected_amount_paise)
  where status in ('PENDING', 'PENDING_CONFIRMATION');

create index if not exists idx_payment_orders_expiring
  on public.payment_orders (expires_at asc)
  where status = 'PENDING';

-- ---------------------------------------------------------------------------
-- 6. Global UTR Deduplication Registry (blocks replay across orders & tenants)
-- ---------------------------------------------------------------------------
create table if not exists public.verified_utrs (
  utr text primary key check (utr ~ '^[0-9]{12}$'),
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete restrict,
  order_id text not null references public.payment_orders(id) on delete restrict,
  state public.utr_state not null default 'CLAIMED',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_verified_utrs_academy
  on public.verified_utrs (academy_id);

create index if not exists idx_verified_utrs_order
  on public.verified_utrs (order_id);

-- ---------------------------------------------------------------------------
-- 7. Processed Gmail IMAP Messages (replaces in-memory Set)
-- ---------------------------------------------------------------------------
create table if not exists public.processed_emails (
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete cascade,
  mailbox_uid text not null,
  message_id text,
  bank_domain text,
  auth_passed boolean not null default false,
  parsed_utr text,
  processed_at timestamptz not null default now(),
  primary key (academy_id, mailbox_uid)
);

create index if not exists idx_processed_emails_processed_at
  on public.processed_emails (processed_at desc);

-- ---------------------------------------------------------------------------
-- 8. Webhook Deliveries & Retry Queue (idempotency + replay protection)
-- ---------------------------------------------------------------------------
create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete cascade,
  order_id text not null references public.payment_orders(id) on delete cascade,
  event text not null,
  idempotency_key text not null unique,
  target_url text not null,
  payload jsonb not null,
  status public.webhook_delivery_status not null default 'PENDING',
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  next_retry_at timestamptz not null default now(),
  last_http_status integer,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_webhook_deliveries_due
  on public.webhook_deliveries (next_retry_at asc)
  where status in ('PENDING', 'FAILED');

create index if not exists idx_webhook_deliveries_academy_order
  on public.webhook_deliveries (academy_id, order_id);

-- ---------------------------------------------------------------------------
-- 9. Append-Only Payment Audit Logs
-- ---------------------------------------------------------------------------
create table if not exists public.payment_audit_logs (
  seq bigint generated always as identity primary key,
  id uuid not null default gen_random_uuid(),
  academy_id uuid not null references public.academy_payment_configs(academy_id) on delete restrict,
  order_id text references public.payment_orders(id) on delete set null,
  event_type text not null,
  actor_type text not null check (actor_type in ('SYSTEM', 'API_KEY', 'ADMIN', 'STUDENT', 'CRON')),
  actor_id text,
  previous_status public.payment_order_status,
  new_status public.payment_order_status,
  message text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_payment_audit_logs_academy_time
  on public.payment_audit_logs (academy_id, created_at desc);

create index if not exists idx_payment_audit_logs_order
  on public.payment_audit_logs (order_id, created_at desc)
  where order_id is not null;

create or replace function public.prevent_audit_log_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'payment_audit_logs is append-only';
end;
$$;

drop trigger if exists trg_payment_audit_logs_immutable on public.payment_audit_logs;
create trigger trg_payment_audit_logs_immutable
  before update or delete on public.payment_audit_logs
  for each row execute function public.prevent_audit_log_mutation();

-- ---------------------------------------------------------------------------
-- 10. Serverless Sliding-Window Rate Limiter
-- ---------------------------------------------------------------------------
create table if not exists public.rate_limit_buckets (
  bucket_key text primary key,
  window_start timestamptz not null,
  hit_count integer not null default 1
);

create or replace function public.check_rate_limit(
  p_key text,
  p_max_requests integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_count integer;
begin
  insert into public.rate_limit_buckets (bucket_key, window_start, hit_count)
  values (p_key, v_now, 1)
  on conflict (bucket_key) do update set
    hit_count = case
      when public.rate_limit_buckets.window_start + make_interval(secs => p_window_seconds) <= v_now
        then 1
      else public.rate_limit_buckets.hit_count + 1
    end,
    window_start = case
      when public.rate_limit_buckets.window_start + make_interval(secs => p_window_seconds) <= v_now
        then v_now
      else public.rate_limit_buckets.window_start
    end
  returning hit_count into v_count;

  return v_count <= p_max_requests;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Atomic Cron Lease & UTR Claim RPCs
-- ---------------------------------------------------------------------------
create or replace function public.claim_due_academies_for_sync(
  p_limit integer default 5,
  p_lock_seconds integer default 90
)
returns setof public.academy_payment_configs
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select academy_id
    from public.academy_payment_configs
    where is_active = true
      and imap_enabled = true
      and gmail_address is not null
      and gmail_app_password_enc is not null
      and (sync_locked_until is null or sync_locked_until < now())
    order by last_synced_at asc nulls first
    limit p_limit
    for update skip locked
  )
  update public.academy_payment_configs c
  set sync_locked_until = now() + make_interval(secs => p_lock_seconds),
      sync_status = 'SYNCING'
  from due
  where c.academy_id = due.academy_id
  returning c.*;
end;
$$;

create or replace function public.claim_utr_atomic(
  p_utr text,
  p_academy_id uuid,
  p_order_id text
)
returns table(ok boolean, existing_order_id text, existing_state text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.verified_utrs%rowtype;
begin
  insert into public.verified_utrs (utr, academy_id, order_id, state)
  values (p_utr, p_academy_id, p_order_id, 'CLAIMED')
  on conflict (utr) do nothing
  returning * into v_row;

  if found then
    return query select true, v_row.order_id, v_row.state::text;
    return;
  end if;

  select * into v_row from public.verified_utrs where utr = p_utr;
  if v_row.order_id = p_order_id and v_row.academy_id = p_academy_id then
    return query select true, v_row.order_id, v_row.state::text;
    return;
  end if;

  return query select false, v_row.order_id, v_row.state::text;
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. updated_at Triggers
-- ---------------------------------------------------------------------------
create or replace function public.updated_at_trigger()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_academy_configs_updated on public.academy_payment_configs;
create trigger trg_academy_configs_updated
  before update on public.academy_payment_configs
  for each row execute function public.updated_at_trigger();

drop trigger if exists trg_payment_orders_updated on public.payment_orders;
create trigger trg_payment_orders_updated
  before update on public.payment_orders
  for each row execute function public.updated_at_trigger();

drop trigger if exists trg_webhook_deliveries_updated on public.webhook_deliveries;
create trigger trg_webhook_deliveries_updated
  before update on public.webhook_deliveries
  for each row execute function public.updated_at_trigger();

-- ---------------------------------------------------------------------------
-- 13. Row Level Security (Deny by default for anon; tenant-scoped for admins)
-- ---------------------------------------------------------------------------
alter table public.academy_payment_configs enable row level security;
alter table public.payment_academy_admins enable row level security;
alter table public.academy_api_keys enable row level security;
alter table public.payment_orders enable row level security;
alter table public.verified_utrs enable row level security;
alter table public.processed_emails enable row level security;
alter table public.webhook_deliveries enable row level security;
alter table public.payment_audit_logs enable row level security;
alter table public.rate_limit_buckets enable row level security;

create policy "academy_admins_select_own_orders"
  on public.payment_orders
  for select
  to authenticated
  using (
    exists (
      select 1 from public.payment_academy_admins m
      where m.academy_id = payment_orders.academy_id
        and m.user_id = (select auth.uid())
    )
  );

create policy "academy_admins_select_own_audit_logs"
  on public.payment_audit_logs
  for select
  to authenticated
  using (
    exists (
      select 1 from public.payment_academy_admins m
      where m.academy_id = payment_audit_logs.academy_id
        and m.user_id = (select auth.uid())
    )
  );

-- Lock down RPC execution to service_role only
revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

revoke all on function public.claim_due_academies_for_sync(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_due_academies_for_sync(integer, integer) to service_role;

revoke all on function public.claim_utr_atomic(text, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_utr_atomic(text, uuid, text) to service_role;
