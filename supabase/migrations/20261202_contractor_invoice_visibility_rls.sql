-- ============================================================================
-- Contractor Portal -- enforce invoice visibility in the DATABASE, not just the
-- client. (Audit M-C1.)
--
-- Before: `cs_staff_read` let any linked contractor SELECT *every* one of their
-- `contractor_submissions` rows. A teammate whose owner had REVOKED invoice
-- access (people[].canSeeInvoices=false) was hidden from the invoice box in the
-- portal UI, but could still read invoice amounts + file names via a direct
-- PostgREST call (and the portal only filtered client-side). This closes the
-- READ hole with RLS; the matching WRITE hole (submitting an invoice without
-- access) is closed in the `contractor-upload` Edge Function.
--
-- Access model (mirrors contractor-claim's `canSeeInvoices` exactly):
--   canSee = ownerSet ? (meIsOwner OR me.canSeeInvoices) : true
-- i.e. fail-OPEN until staff designate an account owner, then owner-controlled.
-- Matching to the caller's person uses the phone (last-10) or email JWT claim,
-- the same keys contractor-claim/contractor-upload use.
--
-- Idempotent. Run fleet-wide (every nation's project) via the admin Migrations
-- tab or the SQL Editor. Only new policy/function objects -- no data change.
-- ============================================================================

-- Resolve whether the CURRENT contractor caller may see invoice-kind rows.
-- security definer: reads housing_contractors, which a contractor can't SELECT
-- directly. Returns true for a non-contractor caller too, but the policy's
-- contractor branch is gated on contractor_id = current_contractor_id() first,
-- so staff/anon never reach this via that branch.
create or replace function public.current_contractor_can_see_invoices()
returns boolean
language sql stable security definer set search_path = public as $$
  with ctr as (
    select c.data as data
    from public.housing_contractors c
    where c.id = public.current_contractor_id()
    limit 1
  ),
  ppl as (
    select jsonb_array_elements(
             coalesce((select data from ctr) -> 'people', '[]'::jsonb)
           ) as p
  ),
  k as (
    select
      right(regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g'), 10) as pkey,
      lower(btrim(coalesce(auth.jwt() ->> 'email', '')))                             as ekey
  )
  select
    -- Fail-open until an owner is designated (contractor-claim: ownerSet=false).
    not exists (select 1 from ppl where (p ->> 'isOwner') = 'true')
    -- Otherwise: the caller's own person must be the owner or be granted access.
    or exists (
      select 1 from ppl, k
      where (
              (k.pkey <> '' and right(regexp_replace(coalesce(p ->> 'phone', ''), '\D', '', 'g'), 10) = k.pkey)
              or
              (k.ekey <> '' and lower(btrim(coalesce(p ->> 'email', ''))) = k.ekey)
            )
        and ((p ->> 'isOwner') = 'true' or (p ->> 'canSeeInvoices') = 'true')
    )
$$;

-- Re-create the contractor_submissions SELECT policy with the invoice gate.
-- Staff (active, email-on-staff) keep full read; a contractor reads their own
-- non-invoice rows always, and invoice rows only with invoice access.
drop policy if exists cs_staff_read on public.contractor_submissions;
create policy cs_staff_read on public.contractor_submissions for select using (
  exists (select 1 from public.staff s
          where lower(s.email) = lower(auth.jwt() ->> 'email') and s.is_active)
  or (
    contractor_id = public.current_contractor_id()
    and (kind <> 'invoice' or public.current_contractor_can_see_invoices())
  )
);
