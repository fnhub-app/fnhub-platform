-- ════════════════════════════════════════════════════════════════════════════
-- Table privileges for signed-in users on newer Supabase projects.
--
-- Newer Supabase projects no longer grant the `anon` / `authenticated` roles
-- access to tables created later in the SQL editor ("expose new tables"
-- off). On such a project every table added by a migration after the project
-- was created answers "permission denied" to the app, even with the right RLS
-- policies: e.g. the Help & Support "Send to help desk" button failed with
-- "Could not send your report" because support_tickets had no INSERT grant.
-- Older projects (CLFN) already grant these by default, so this is a no-op
-- there.
--
-- Safe by design: grants go ONLY to `authenticated` (never `anon`) and ONLY on
-- tables that have Row Level Security enabled, so the existing RLS policies
-- still decide every row. A table without RLS is skipped and reported.
-- Re-runnable. Also sets default privileges so tables added later get the
-- same grant.
-- ════════════════════════════════════════════════════════════════════════════

do $$
declare r record;
begin
  for r in
    select c.relname, c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    if r.relrowsecurity then
      execute format('grant select, insert, update, delete on public.%I to authenticated', r.relname);
      execute format('grant all on public.%I to service_role', r.relname);
    else
      raise notice 'Skipped public.% (row level security is OFF)', r.relname;
    end if;
  end loop;
end $$;

grant usage on schema public to authenticated, service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to authenticated, service_role;
