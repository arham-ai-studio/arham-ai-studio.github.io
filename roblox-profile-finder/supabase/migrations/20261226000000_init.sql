-- Roblox Profile Finder — database setup
-- Run once in Supabase SQL Editor (or `supabase db push`).
-- Tables are reachable ONLY from Edge Functions via the service role key.
-- Row Level Security is on with no anon/authenticated policies, so the
-- public anon key in the frontend cannot read or write any table directly.

create extension if not exists pgcrypto;

-- Cache of public Roblox profiles (reused for 10 minutes)
create table if not exists public.profiles_cache (
  roblox_id     bigint primary key,
  username      text not null,
  username_lower text not null unique,
  display_name  text not null,
  avatar_url    text,
  fetched_at    timestamptz not null default now()
);

-- 2-minute queue sessions. ready_at is set by the server, so refreshing
-- the page resumes the same session instead of restarting the timer.
create table if not exists public.sessions (
  id           uuid primary key default gen_random_uuid(),
  roblox_id    bigint not null,
  status       text not null default 'waiting'
               check (status in ('waiting', 'done', 'expired')),
  started_at   timestamptz not null default now(),
  ready_at     timestamptz not null,
  resume_token uuid not null unique default gen_random_uuid()
);

create index if not exists sessions_resume_token_idx
  on public.sessions (resume_token);

-- Basic per-IP rate limiting for the Edge Functions (hashed IPs only)
create table if not exists public.rate_limits (
  ip_hash      text not null,
  bucket       text not null,
  window_start timestamptz not null,
  count        integer not null default 0,
  primary key (ip_hash, bucket, window_start)
);

alter table public.profiles_cache enable row level security;
alter table public.sessions       enable row level security;
alter table public.rate_limits    enable row level security;

-- No policies on purpose: anon/authenticated get nothing.
-- Edge Functions use the service role key, which bypasses RLS.
revoke all on public.profiles_cache from anon, authenticated;
revoke all on public.sessions       from anon, authenticated;
revoke all on public.rate_limits    from anon, authenticated;

-- Edge Functions connect as service_role; grant it table privileges
-- explicitly (newer projects do not always grant these by default,
-- which shows up as 42501 permission denied inside functions).
grant all on public.profiles_cache to service_role;
grant all on public.sessions       to service_role;
grant all on public.rate_limits    to service_role;
