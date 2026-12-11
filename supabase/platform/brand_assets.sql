-- ============================================================================
-- FN Hub CONTROL PLANE -- Brand assets repository (Business profile).
-- Runs on the "fnhub-platform" project. Super-admins only. Run in the platform
-- SQL Editor. Re-running is idempotent.
--
-- Logos, colour palettes, fonts, brand guidelines and templates for the two
-- brands -- Proctor Solutions (the owner business) and Nation Pathways (the
-- product). Files live in the control-plane 'nation-docs' storage bucket under
-- brand/<brand>/; this table holds the metadata. The browser reads/writes
-- directly as a verified super-admin, so the single `for all` policy also
-- covers inserts.
-- ============================================================================
create table if not exists public.platform_brand_assets (
  id          uuid primary key default gen_random_uuid(),
  brand       text not null default 'proctor',   -- proctor | nation_pathways
  asset_type  text not null default 'other',     -- logo | color | typography | guidelines | templates | imagery | icon | other
  name        text not null,
  path        text not null,                     -- storage path in the nation-docs bucket (brand/...)
  size_bytes  bigint,
  uploaded_by text,
  uploaded_at timestamptz not null default now()
);
create index if not exists platform_brand_assets_idx on public.platform_brand_assets (brand, asset_type, uploaded_at desc);

alter table public.platform_brand_assets enable row level security;
drop policy if exists platform_brand_assets_all on public.platform_brand_assets;
create policy platform_brand_assets_all on public.platform_brand_assets for all
  using (public.is_super_admin()) with check (public.is_super_admin());
