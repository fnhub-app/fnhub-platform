-- ============================================================================
-- Portal last-login times for the Contractor card and the Tenant card.
--
-- The time of a person's last sign-in lives in auth.users.last_sign_in_at,
-- which the app cannot read. These two read-only functions return it for
-- portal accounts only (contractor_users / applicant_profiles), and only to an
-- active staff member; anyone else gets no rows. Re-runnable. No table changes.
--
-- Needs 20260727_application_intake.sql and 20261112_contractor_portal_email_signin.sql.
-- ============================================================================

create or replace function public.contractor_portal_logins(p_contractor_id text)
returns table (phone text, email text, is_active boolean, created_at timestamptz, last_sign_in_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select cu.phone, cu.email, cu.is_active, cu.created_at, u.last_sign_in_at
    from public.contractor_users cu
    left join auth.users u on u.id = cu.auth_user_id
   where cu.contractor_id = p_contractor_id
     and exists (select 1 from public.staff s
                 where lower(s.email) = lower(auth.jwt() ->> 'email') and s.is_active)
   order by cu.created_at desc
$$;

-- A member is matched by the email(s) on their file or by a linked application.
create or replace function public.member_portal_logins(p_emails text[], p_app_id text)
returns table (email text, created_at timestamptz, last_sign_in_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select ap.email, ap.created_at, u.last_sign_in_at
    from public.applicant_profiles ap
    left join auth.users u on u.id = ap.uid
   where (lower(ap.email) = any (coalesce(p_emails, '{}'::text[]))
          or (coalesce(p_app_id, '') <> '' and p_app_id = any (ap.linked_app_ids)))
     and exists (select 1 from public.staff s
                 where lower(s.email) = lower(auth.jwt() ->> 'email') and s.is_active)
   order by u.last_sign_in_at desc nulls last
$$;

revoke all on function public.contractor_portal_logins(text) from public, anon;
revoke all on function public.member_portal_logins(text[], text) from public, anon;
grant execute on function public.contractor_portal_logins(text) to authenticated;
grant execute on function public.member_portal_logins(text[], text) to authenticated;

notify pgrst, 'reload schema';
