-- ============================================================================
-- FN Hub CONTROL PLANE -- Corporate documents repository (Business profile).
-- Runs on the "fnhub-platform" project. Super-admins only. Run in the platform
-- SQL Editor. Re-running is idempotent.
--
-- A private store for the owner business's corporate records (minute book,
-- articles of incorporation, bylaws, GST/HST registration, shareholder
-- register, tax filings, insurance, banking), kept alongside the Business
-- profile. Files live in the control-plane 'nation-docs' storage bucket under
-- corporate/; this table holds the metadata. The browser reads/writes directly
-- as a verified super-admin, so the single `for all` policy also covers inserts.
-- ============================================================================

-- Registration / tax fields on the owner record (Business profile form).
alter table public.platform_owner add column if not exists incorporation_date date;
alter table public.platform_owner add column if not exists fiscal_year_end    text;

create table if not exists public.platform_corporate_docs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  category    text not null default 'other',  -- minute_book | articles | bylaws | gst_hst | shareholder | tax | insurance | banking | other
  path        text not null,                  -- storage path in the nation-docs bucket (corporate/...)
  size_bytes  bigint,
  uploaded_by text,
  uploaded_at timestamptz not null default now()
);
create index if not exists platform_corporate_docs_idx on public.platform_corporate_docs (category, uploaded_at desc);

alter table public.platform_corporate_docs enable row level security;
drop policy if exists platform_corporate_docs_all on public.platform_corporate_docs;
create policy platform_corporate_docs_all on public.platform_corporate_docs for all
  using (public.is_super_admin()) with check (public.is_super_admin());
