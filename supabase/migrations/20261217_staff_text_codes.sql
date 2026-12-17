-- ============================================================================
-- Texted one-time codes for staff: password reset + confirming a mobile number.
--
-- Used only by the staff-text-code Edge Function (service role). The browser
-- has no access to the table or to either function. Codes are stored as a keyed
-- hash, never as the code itself.
--
-- Needs 20261031_sms_notifications.sql (staff.sms_number). Re-runnable.
-- ============================================================================

create table if not exists public.staff_text_codes (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,                      -- staff email, lowercase
  purpose     text not null check (purpose in ('password_reset', 'mobile')),
  phone       text not null,                      -- E.164 number the code went to
  code_hash   text not null,
  attempts    integer not null default 0,
  used_at     timestamptz,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index if not exists staff_text_codes_idx
  on public.staff_text_codes (email, purpose, created_at desc);

alter table public.staff_text_codes enable row level security;
-- No policies: service role only.
revoke all on table public.staff_text_codes from anon, authenticated;
grant all on table public.staff_text_codes to service_role;

-- The number a password reset code may go to, or null when a text must not be
-- used for this person: not active staff, no sign-in account, no mobile, a
-- mobile shared with another active staff member, or a text message is already
-- their second sign-in step (one phone must not unlock both steps).
create or replace function public.staff_reset_mobile(p_email text)
returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_phone text;
  v_uid   uuid;
begin
  select s.sms_number into v_phone from public.staff s
   where lower(s.email) = lower(p_email) and s.is_active limit 1;
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{7,14}$' then return null; end if;

  if (select count(*) from public.staff s
       where s.sms_number = v_phone and s.is_active) > 1 then return null; end if;

  select u.id into v_uid from auth.users u where lower(u.email) = lower(p_email) limit 1;
  if v_uid is null then return null; end if;

  if exists (select 1 from auth.mfa_factors f
              where f.user_id = v_uid and f.status::text = 'verified'
                and f.factor_type::text = 'phone') then return null; end if;

  return v_phone;
end $$;

-- Record a new code. Returns status 'ok' + the number to text, or
-- 'throttled' / 'not_eligible' with no number. Limits per person and purpose:
-- one a minute, 3 an hour, 6 a day.
create or replace function public.staff_text_code_create(
  p_email text, p_purpose text, p_phone text, p_hash text)
returns table (status text, phone text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_email text := lower(trim(p_email));
  v_phone text := p_phone;
begin
  -- One request at a time per person, so parallel calls can't beat the limits.
  perform pg_advisory_xact_lock(hashtext('staff_text_code:' || p_purpose || ':' || v_email));

  if p_purpose = 'password_reset' then
    v_phone := public.staff_reset_mobile(v_email);
  end if;
  if v_phone is null then
    return query select 'not_eligible'::text, null::text; return;
  end if;

  delete from public.staff_text_codes c where c.created_at < now() - interval '30 days';

  if (select count(*) from public.staff_text_codes c where c.email = v_email
        and c.purpose = p_purpose and c.created_at > now() - interval '55 seconds') >= 1
  or (select count(*) from public.staff_text_codes c where c.email = v_email
        and c.purpose = p_purpose and c.created_at > now() - interval '1 hour') >= 3
  or (select count(*) from public.staff_text_codes c where c.email = v_email
        and c.purpose = p_purpose and c.created_at > now() - interval '24 hours') >= 6 then
    return query select 'throttled'::text, null::text; return;
  end if;

  insert into public.staff_text_codes (email, purpose, phone, code_hash, expires_at)
  values (v_email, p_purpose, v_phone, p_hash, now() + interval '10 minutes');
  return query select 'ok'::text, v_phone;
end $$;

-- Check a code. Only the newest code counts, it works once, and it stops after
-- 5 wrong tries. Returns the confirmed number, or null for any failure.
create or replace function public.staff_text_code_use(
  p_email text, p_purpose text, p_hash text)
returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_email text := lower(trim(p_email));
  v_row   public.staff_text_codes%rowtype;
begin
  select * into v_row from public.staff_text_codes c
   where c.email = v_email and c.purpose = p_purpose
   order by c.created_at desc limit 1
   for update;
  if not found or v_row.used_at is not null or v_row.expires_at < now()
     or v_row.attempts >= 5 then return null; end if;

  if v_row.code_hash <> p_hash then
    update public.staff_text_codes c set attempts = c.attempts + 1 where c.id = v_row.id;
    return null;
  end if;

  update public.staff_text_codes c set used_at = now() where c.id = v_row.id;

  -- The number may have changed, or the person been deactivated, since it was sent.
  if p_purpose = 'password_reset'
     and public.staff_reset_mobile(v_email) is distinct from v_row.phone then return null; end if;

  return v_row.phone;
end $$;

revoke all on function public.staff_reset_mobile(text) from public, anon, authenticated;
revoke all on function public.staff_text_code_create(text, text, text, text) from public, anon, authenticated;
revoke all on function public.staff_text_code_use(text, text, text) from public, anon, authenticated;
grant execute on function public.staff_reset_mobile(text) to service_role;
grant execute on function public.staff_text_code_create(text, text, text, text) to service_role;
grant execute on function public.staff_text_code_use(text, text, text) to service_role;

notify pgrst, 'reload schema';
