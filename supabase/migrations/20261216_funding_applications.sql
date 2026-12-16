-- ============================================================================
-- Funding module (Phase FN 1): funding applications + reusable nation profile.
-- Run fleet-wide via the admin control plane's Migrations tab, or per nation in
-- the SQL Editor: 20261216_funding_applications.sql   (re-runnable)
--
--   housing_funding_applications  one row per application to a funding program.
--     data jsonb: { program: {snapshot of the program when started},
--                   checklist: { "<requirement>": true }, contact, notes }
--   housing_funding_profile       ONE row of answers reused on every application
--     (legal name, business number, population, signing officers, contacts).
--
-- Never store bank account details here: staff type those into the funder's own
-- portal. Reference numbers are FA-YYYY-NN, assigned client-side against the
-- unique constraint with a collision retry (same pattern as CP- numbers).
--
-- Read/write is limited to the roles that handle funding. Who may EDIT is the
-- manageFunding approval authority, enforced in the app like manageProjects.
-- Applications are soft-archived, so there is no DELETE policy.
-- ============================================================================

create table if not exists public.housing_funding_applications (
  id                 uuid primary key default gen_random_uuid(),
  application_number text not null unique,
  program_id         text not null,
  program_name       text not null,
  funder             text,
  title              text not null,
  status             text not null default 'draft'
    check (status in ('draft','in_review','approved','submitted','awarded','declined','withdrawn')),
  deadline           date,
  amount_requested   numeric(14,2) check (amount_requested is null or amount_requested >= 0),
  archived           boolean not null default false,
  data               jsonb not null default '{}'::jsonb,
  created_by         text,
  created_at         timestamptz not null default now(),
  updated_by         text,
  updated_at         timestamptz not null default now()
);
create index if not exists idx_funding_applications_open
  on public.housing_funding_applications (archived, created_at desc);

create table if not exists public.housing_funding_profile (
  id         smallint primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);

create or replace function public.can_access_funding() returns boolean
  language sql stable set search_path = public, pg_temp
  as $$ select coalesce(public.get_my_role() in
        ('ed','super_user','housing_manager','housing_employee_l2','cfo','finance_l1'), false) $$;

alter table public.housing_funding_applications enable row level security;
alter table public.housing_funding_profile      enable row level security;

drop policy if exists funding_applications_select on public.housing_funding_applications;
create policy funding_applications_select on public.housing_funding_applications
  for select to authenticated using (public.can_access_funding());
drop policy if exists funding_applications_insert on public.housing_funding_applications;
create policy funding_applications_insert on public.housing_funding_applications
  for insert to authenticated with check (public.can_access_funding());
drop policy if exists funding_applications_update on public.housing_funding_applications;
create policy funding_applications_update on public.housing_funding_applications
  for update to authenticated using (public.can_access_funding()) with check (public.can_access_funding());

drop policy if exists funding_profile_select on public.housing_funding_profile;
create policy funding_profile_select on public.housing_funding_profile
  for select to authenticated using (public.can_access_funding());
drop policy if exists funding_profile_insert on public.housing_funding_profile;
create policy funding_profile_insert on public.housing_funding_profile
  for insert to authenticated with check (public.can_access_funding());
drop policy if exists funding_profile_update on public.housing_funding_profile;
create policy funding_profile_update on public.housing_funding_profile
  for update to authenticated using (public.can_access_funding()) with check (public.can_access_funding());

revoke all on public.housing_funding_applications, public.housing_funding_profile from anon;
grant select, insert, update on public.housing_funding_applications, public.housing_funding_profile to authenticated;
grant all on public.housing_funding_applications, public.housing_funding_profile to service_role;

notify pgrst, 'reload schema';
