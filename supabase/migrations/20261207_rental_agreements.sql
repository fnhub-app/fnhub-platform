-- Rental agreements (tenancy records): one row per tenancy term, linking a
-- tenant to a unit with the agreed terms and the generated contract. A unit can
-- hold at most one ACTIVE rental at a time; ending a rental (move-out) keeps it
-- as history, so turnover is "end the old rental, create a new one" and both
-- rows coexist. The active rental is the source of truth for occupancy; the app
-- mirrors it onto housing_units.assigned_to / status / tenants lease dates.

create table if not exists public.housing_rentals (
  id              text primary key,
  unit_id         text not null,
  tenant_id       text,
  tenant_name     text,
  application_id  text,
  doc_key         text default 'residential_lease',
  rent_amount     numeric,
  term_type       text default 'month_to_month',   -- month_to_month | fixed
  start_date      date,
  end_date        date,
  status          text not null default 'active',   -- draft | active | ended
  contract_path   text,
  signatures      jsonb default '{}'::jsonb,
  data            jsonb default '{}'::jsonb,
  created_by      text,
  created_at      timestamptz default now(),
  ended_at        timestamptz,
  ended_by        text,
  end_reason      text
);

create index if not exists housing_rentals_unit_idx on public.housing_rentals(unit_id);
create index if not exists housing_rentals_tenant_idx on public.housing_rentals(tenant_id);
create index if not exists housing_rentals_status_idx on public.housing_rentals(status);

-- At most one ACTIVE rental per unit (turnover history lives in ended rows).
create unique index if not exists housing_rentals_one_active_per_unit
  on public.housing_rentals(unit_id) where status = 'active';

alter table public.housing_rentals enable row level security;

-- Active staff may read + write. No delete policy (lifecycle via status).
drop policy if exists housing_rentals_staff_read on public.housing_rentals;
create policy housing_rentals_staff_read on public.housing_rentals
  for select using (
    exists (select 1 from public.staff s
            where lower(s.email) = lower(auth.jwt() ->> 'email') and s.is_active)
  );

drop policy if exists housing_rentals_staff_insert on public.housing_rentals;
create policy housing_rentals_staff_insert on public.housing_rentals
  for insert with check (
    exists (select 1 from public.staff s
            where lower(s.email) = lower(auth.jwt() ->> 'email') and s.is_active)
  );

drop policy if exists housing_rentals_staff_update on public.housing_rentals;
create policy housing_rentals_staff_update on public.housing_rentals
  for update using (
    exists (select 1 from public.staff s
            where lower(s.email) = lower(auth.jwt() ->> 'email') and s.is_active)
  );
