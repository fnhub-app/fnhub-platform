-- ============================================================================
-- FN Hub CONTROL PLANE -- Marketing portal (nations directory + CRM).
-- Run ONCE in the fnhub-platform SQL Editor (NOT Fleet Migrations: these are
-- platform tables). Re-running is safe. Super-admins only.
--
--   crm_accounts     one row per First Nation, tribal council or governing body.
--                    Official columns are refreshed monthly from Indigenous
--                    Services Canada; relationship columns (stage, owner, notes,
--                    next step) are only ever changed by a person in the panel.
--   crm_contacts     people (housing, public works, administration). Only
--                    publicly posted business details, each with its source.
--   crm_activities   calls, emails, meetings, visits, notes and follow-ups.
--   crm_suggestions  what the monthly agent found. Contact changes wait here for
--                    review; official directory changes are logged as 'applied'.
--   crm_refresh_runs one row per month the agent runs.
--
-- Names are data from the directory file, never literals in code. Contact
-- records must never be committed to the repo: import them in the panel.
-- ============================================================================

create table if not exists public.crm_accounts (
  id                 text primary key,                  -- fn-<band no.> | tc-<no.> | org-<no.> | x-<uuid>
  kind               text not null default 'nation' check (kind in ('nation','tribal_council','governing_body','other')),
  -- official columns (directory load + monthly agent)
  band_number        integer,
  name               text not null,
  province           text,
  tribal_council     text,
  governing_bodies   text[] not null default '{}',      -- regional political organizations
  election_system    text,
  chief              text,
  chief_term_end     date,
  address            text,
  postal_code        text,
  phone              text,
  website            text,
  registered_total   integer,
  on_reserve         integer,
  homes              integer,                           -- private dwellings on reserve, 2021 Census
  member_count       integer,                           -- councils / governing bodies
  longitude          double precision,
  latitude           double precision,
  source_url         text,
  -- relationship columns (people only)
  stage              text not null default 'none' check (stage in ('none','researching','contacted','engaged','demo','proposal','customer','paused','not_interested')),
  owner              text,
  subdomain          text references public.nations(subdomain) on delete set null,
  do_not_contact     boolean not null default false,
  estimated_value    numeric(12,2),
  referred_by        text,
  notes              text,
  -- agent bookkeeping
  directory_checked_at timestamptz,
  contacts_checked_at  timestamptz,
  contacts_hash        text,
  contacts_check_note  text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index if not exists crm_accounts_band_idx on public.crm_accounts (band_number) where band_number is not null;
create index if not exists crm_accounts_checked_idx on public.crm_accounts (kind, directory_checked_at);

create table if not exists public.crm_contacts (
  id            uuid primary key default gen_random_uuid(),
  account_id    text not null references public.crm_accounts(id) on delete cascade,
  name          text,                                   -- null = a department inbox / line
  title         text,
  role          text not null default 'other' check (role in ('housing_director','housing_manager','housing_staff','public_works','administration','leadership','other')),
  email         text,
  phone         text,
  status        text not null default 'unverified' check (status in ('verified','unverified','left')),
  consent       text not null default 'published' check (consent in ('published','express','none','opted_out')),
  consent_note  text,
  source_url    text,
  notes         text,
  verified_on   date,                                   -- last seen at the source, or confirmed by a person
  created_by    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (coalesce(name, email, phone) is not null)
);
create index if not exists crm_contacts_account_idx on public.crm_contacts (account_id);

create table if not exists public.crm_activities (
  id            uuid primary key default gen_random_uuid(),
  account_id    text not null references public.crm_accounts(id) on delete cascade,
  contact_id    uuid references public.crm_contacts(id) on delete set null,
  kind          text not null default 'note' check (kind in ('call','email','meeting','visit','event','demo','proposal','letter','note','stage','task')),
  subject       text not null,
  detail        text,
  outcome       text,
  occurred_on   date not null default current_date,
  follow_up_on  date,
  follow_up     text,
  follow_up_done_at timestamptz,
  created_by    text,
  created_at    timestamptz not null default now()
);
create index if not exists crm_activities_account_idx on public.crm_activities (account_id, occurred_on desc);
create index if not exists crm_activities_due_idx on public.crm_activities (follow_up_on) where follow_up_done_at is null;

create table if not exists public.crm_suggestions (
  id            uuid primary key default gen_random_uuid(),
  account_id    text not null references public.crm_accounts(id) on delete cascade,
  contact_id    uuid references public.crm_contacts(id) on delete cascade,
  kind          text not null check (kind in ('new_contact','contact_changed','contact_missing','directory')),
  payload       jsonb not null default '{}'::jsonb,
  source_url    text,
  fingerprint   text not null,                          -- stops a dismissed finding coming back
  status        text not null default 'new' check (status in ('new','accepted','dismissed','applied')),
  decided_by    text,
  decided_at    timestamptz,
  created_at    timestamptz not null default now()
);
create unique index if not exists crm_suggestions_fp_idx on public.crm_suggestions (account_id, fingerprint);
create index if not exists crm_suggestions_status_idx on public.crm_suggestions (status, created_at desc);

create table if not exists public.crm_refresh_runs (
  month            date primary key,
  started_at       timestamptz not null default now(),
  last_tick_at     timestamptz,
  finished_at      timestamptz,
  nations_checked  integer not null default 0,
  directory_changes integer not null default 0,
  suggestions      integer not null default 0,
  errors           integer not null default 0,
  last_error       text
);
-- One statement so overlapping ticks can't lose counts.
create or replace function public.crm_refresh_tick(p_month date, p_checked int, p_changes int, p_suggestions int, p_errors int, p_error text, p_done boolean)
returns void language sql security definer set search_path = public as $$
  insert into public.crm_refresh_runs as r (month, last_tick_at, nations_checked, directory_changes, suggestions, errors, last_error, finished_at)
    values (p_month, now(), p_checked, p_changes, p_suggestions, p_errors, p_error, case when p_done then now() end)
  on conflict (month) do update set
    last_tick_at = now(),
    nations_checked = r.nations_checked + p_checked,
    directory_changes = r.directory_changes + p_changes,
    suggestions = r.suggestions + p_suggestions,
    errors = r.errors + p_errors,
    last_error = coalesce(p_error, r.last_error),
    finished_at = coalesce(r.finished_at, case when p_done then now() end);
$$;
revoke all on function public.crm_refresh_tick(date,int,int,int,int,text,boolean) from public, anon, authenticated;
grant execute on function public.crm_refresh_tick(date,int,int,int,int,text,boolean) to service_role;

-- RLS: super-admins only (same pattern as every control-plane table).
alter table public.crm_accounts     enable row level security;
alter table public.crm_contacts     enable row level security;
alter table public.crm_activities   enable row level security;
alter table public.crm_suggestions  enable row level security;
alter table public.crm_refresh_runs enable row level security;
drop policy if exists crm_accounts_all     on public.crm_accounts;
drop policy if exists crm_contacts_all     on public.crm_contacts;
drop policy if exists crm_activities_all   on public.crm_activities;
drop policy if exists crm_suggestions_all  on public.crm_suggestions;
drop policy if exists crm_refresh_runs_all on public.crm_refresh_runs;
create policy crm_accounts_all     on public.crm_accounts     for all using (public.is_super_admin()) with check (public.is_super_admin());
create policy crm_contacts_all     on public.crm_contacts     for all using (public.is_super_admin()) with check (public.is_super_admin());
create policy crm_activities_all   on public.crm_activities   for all using (public.is_super_admin()) with check (public.is_super_admin());
create policy crm_suggestions_all  on public.crm_suggestions  for all using (public.is_super_admin()) with check (public.is_super_admin());
create policy crm_refresh_runs_all on public.crm_refresh_runs for all using (public.is_super_admin()) with check (public.is_super_admin());
