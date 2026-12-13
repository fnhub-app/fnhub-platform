-- ============================================================================
-- FN Hub CONTROL PLANE -- Document library (Dashboard -> System -> Document library).
-- Runs on the "fnhub-platform" project. Super-admins only. Run in the platform
-- SQL Editor. Re-running is idempotent.
--
-- A private store for reference documents kept for future use: audits, test
-- checklists, SOPs, guides, specifications and reports. Files live in the
-- control-plane 'nation-docs' storage bucket under reference/; this table holds
-- the metadata. The browser reads/writes directly as a verified super-admin, so
-- the single `for all` policy also covers inserts (same pattern as
-- platform_corporate_docs in corporate_docs.sql).
-- ============================================================================

create table if not exists public.platform_reference_docs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  category    text not null default 'other',  -- audit | checklist | sop | guide | spec | report | other
  description text,
  path        text not null,                  -- storage path in the nation-docs bucket (reference/...)
  mime        text,
  size_bytes  bigint,
  uploaded_by text,
  uploaded_at timestamptz not null default now()
);
create index if not exists platform_reference_docs_idx on public.platform_reference_docs (category, uploaded_at desc);

alter table public.platform_reference_docs enable row level security;
drop policy if exists platform_reference_docs_all on public.platform_reference_docs;
create policy platform_reference_docs_all on public.platform_reference_docs for all
  using (public.is_super_admin()) with check (public.is_super_admin());
