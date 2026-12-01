-- ============================================================================
-- FN Hub CONTROL PLANE -- NJC Travel Directive rate schedule (single row).
-- Runs on the "fnhub-platform" project. Super-admins only. Run in the platform
-- SQL Editor (NOT the Fleet Migrations tool -- this is a platform table).
--
-- The rate schedule that drives travel billing on the Time & activities log:
--   - kilometric : per-jurisdiction mileage rate (cents/km) -- amount = km x rate
--   - meals      : daily per-diem (breakfast/lunch/dinner/incidentals) -- amount
--                  = days x the daily total
-- These are the Provider's contract rates (shown in the consulting agreement's
-- Schedule A), kept current from the National Joint Council (NJC) Travel
-- Directive. ONE row (id = 'current') holds the whole schedule as jsonb, plus
-- the effective date, source URL and when it was last edited / scraped.
--
-- The admin browser reads/writes directly as a verified super-admin (no
-- service-role / Edge Function), so the single `for all` policy also covers the
-- upsert -- same pattern as platform_build_tickets. Re-running is idempotent.
-- A built-in default schedule lives in admin.js, so the app works before this
-- table is created or a scrape is run; saving here persists an override.
-- ============================================================================
create table if not exists public.platform_travel_rates (
  id            text primary key default 'current',   -- always the single 'current' row
  kilometric    jsonb not null default '[]'::jsonb,   -- [{jurisdiction, cents_per_km}]
  meals         jsonb not null default '{}'::jsonb,   -- {breakfast, lunch, dinner, incidentals}
  effective_date text,                                -- e.g. '2026-10-01' (as published)
  source_url    text,                                 -- NJC appendix the figures came from
  notes         text,
  scraped_at    timestamptz,                          -- set when last filled by the scrape function
  updated_by    text,
  updated_at    timestamptz not null default now()
);

alter table public.platform_travel_rates enable row level security;

drop policy if exists platform_travel_rates_all on public.platform_travel_rates;
create policy platform_travel_rates_all on public.platform_travel_rates for all
  using (public.is_super_admin()) with check (public.is_super_admin());
