-- ============================================================================
-- Per-user Platform User Agreement acceptances (nation DB).
-- Run per-nation in the Supabase SQL Editor, or fleet-wide via the admin
-- control plane's Migrations tab: 20261201_user_agreements.sql
--
-- One row per staff user per agreement version they accept (e-signed by drawing
-- or by typing their name). The signed PDF is filed in Storage and its path is
-- recorded here. Re-signing a new version adds a new row; history is kept.
-- ============================================================================
create table if not exists public.user_agreements (
  id              uuid primary key default gen_random_uuid(),
  user_email      text not null,
  user_name       text,
  role            text,
  version         text not null,
  signature_type  text,                              -- 'draw' | 'type'
  signature_data  text,                              -- PNG data URL (draw) or typed name (type)
  pdf_path        text,
  signed_at       timestamptz not null default now()
);
create index if not exists user_agreements_email_ver_idx
  on public.user_agreements (user_email, version, signed_at desc);

alter table public.user_agreements enable row level security;

-- Any signed-in (authenticated) user may record their own acceptance and read
-- acceptances. Rows carry no third-party personal data (just the signer's own
-- name/role/signature), and management may review who has accepted.
drop policy if exists user_agreements_sel on public.user_agreements;
create policy user_agreements_sel on public.user_agreements
  for select using (auth.role() = 'authenticated');

drop policy if exists user_agreements_ins on public.user_agreements;
create policy user_agreements_ins on public.user_agreements
  for insert with check (auth.role() = 'authenticated');

drop policy if exists user_agreements_upd on public.user_agreements;
create policy user_agreements_upd on public.user_agreements
  for update using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
