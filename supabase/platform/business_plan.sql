-- ============================================================================
-- FN Hub CONTROL PLANE -- Business plan (Dashboard -> Business plan).
-- Runs on the "fnhub-platform" project. Super-admins only. Run in the platform
-- SQL Editor.
--
-- One evolving business-plan document for Proctor Solutions: the narrative
-- sections, the financial assumptions (revenue / expense lines, starting cash),
-- and the last budget-vs-actual snapshot - all in a single `data` jsonb blob so
-- the shape can grow without migrations. The admin panel loads the most recent
-- row and upserts it on save; the projections, cash flow and budget-vs-actual
-- are computed client-side (the actuals come from the bookkeeping ledger).
-- The browser reads/writes directly as a verified super-admin, so the single
-- `for all` policy below also covers inserts.
-- ============================================================================
create table if not exists public.ps_business_plan (
  id          uuid primary key default gen_random_uuid(),
  title       text not null default 'Business plan',
  data        jsonb not null default '{}',
  updated_by  text,
  updated_at  timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
create index if not exists ps_business_plan_updated_idx on public.ps_business_plan (updated_at desc);

alter table public.ps_business_plan enable row level security;
drop policy if exists ps_business_plan_all on public.ps_business_plan;
create policy ps_business_plan_all on public.ps_business_plan for all
  using (public.is_super_admin()) with check (public.is_super_admin());
