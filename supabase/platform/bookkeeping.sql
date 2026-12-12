-- ============================================================================
-- FN Hub CONTROL PLANE -- Bookkeeping (Dashboard -> Bookkeeping).
-- Runs on the "fnhub-platform" project. Super-admins only. Run in the platform
-- SQL Editor.
--
-- A simple double-entry bookkeeping ledger for Proctor Solutions (the platform
-- owner's own business): a chart of accounts, journal entries, and the balanced
-- debit/credit lines underneath them. Income earned and expenses incurred
-- through the business are posted here; the admin panel builds Trial Balance,
-- Profit & Loss, and Balance Sheet reports from these rows. The browser
-- reads/writes directly as a verified super-admin (no service-role / Edge
-- Function involved), so the single `for all` policies below also cover inserts.
--
-- Re-running this file is idempotent: tables use `if not exists`, and the
-- seeded chart of accounts uses `on conflict (code) do nothing`, so edits you
-- make to account names in the app are never clobbered by a re-run.
-- ============================================================================

-- ---- Chart of accounts -----------------------------------------------------
create table if not exists public.ps_gl_accounts (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,            -- 1000, 2100, 4000, ...
  name           text not null,                   -- "Bank / Operating"
  type           text not null,                   -- asset | liability | equity | income | expense
  subtype        text,                            -- bank | ar | ap | hst | capital_asset | accum_deprec | share_capital | retained_earnings | ...
  normal_balance text not null default 'debit',   -- debit | credit (which side increases the account)
  is_contra      boolean not null default false,  -- accumulated depreciation, owner draws, ...
  sort           int not null default 0,
  archived       boolean not null default false,  -- hidden from pickers; history preserved
  created_at     timestamptz not null default now()
);
-- drop-then-add so re-running this file is idempotent (ADD CONSTRAINT has no
-- IF NOT EXISTS form; without the drop a re-run errors 42710).
alter table public.ps_gl_accounts drop constraint if exists ps_gl_accounts_type_chk;
alter table public.ps_gl_accounts
  add constraint ps_gl_accounts_type_chk
  check (type in ('asset','liability','equity','income','expense')) not valid;

create index if not exists ps_gl_accounts_sort_idx on public.ps_gl_accounts (type, sort, code);

-- ---- Journal entries (the document: a dated, memo'd transaction) -----------
create table if not exists public.ps_journal_entries (
  id          uuid primary key default gen_random_uuid(),
  entry_date  date not null default (now() at time zone 'utc')::date,
  memo        text,
  source      text not null default 'manual',     -- manual | income | expense | transfer | invoice | scan | bank
  ref         text,                               -- invoice no., cheque no., vendor ref, ...
  void        boolean not null default false,     -- reversed/voided entries are kept, not deleted
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists ps_journal_entries_date_idx on public.ps_journal_entries (entry_date desc, created_at desc);

-- ---- Journal lines (the balanced debit/credit legs) ------------------------
-- account_code is denormalized so reports can aggregate without a join, and so
-- a line keeps a readable account reference even if an account is later renamed.
create table if not exists public.ps_journal_lines (
  id           uuid primary key default gen_random_uuid(),
  entry_id     uuid not null references public.ps_journal_entries(id) on delete cascade,
  account_id   uuid references public.ps_gl_accounts(id),
  account_code text not null,
  debit        numeric(14,2) not null default 0,
  credit       numeric(14,2) not null default 0,
  line_memo    text,
  sort         int not null default 0
);
create index if not exists ps_journal_lines_entry_idx on public.ps_journal_lines (entry_id);
create index if not exists ps_journal_lines_acct_idx  on public.ps_journal_lines (account_code);

-- ---- Row-level security: super-admins only ---------------------------------
alter table public.ps_gl_accounts      enable row level security;
alter table public.ps_journal_entries  enable row level security;
alter table public.ps_journal_lines    enable row level security;

drop policy if exists ps_gl_accounts_all on public.ps_gl_accounts;
create policy ps_gl_accounts_all on public.ps_gl_accounts for all
  using (public.is_super_admin()) with check (public.is_super_admin());

drop policy if exists ps_journal_entries_all on public.ps_journal_entries;
create policy ps_journal_entries_all on public.ps_journal_entries for all
  using (public.is_super_admin()) with check (public.is_super_admin());

drop policy if exists ps_journal_lines_all on public.ps_journal_lines;
create policy ps_journal_lines_all on public.ps_journal_lines for all
  using (public.is_super_admin()) with check (public.is_super_admin());

-- ---- Seed the default chart of accounts (editable in the app) --------------
-- normal_balance: asset/expense increase on the DEBIT side; liability/equity/
-- income increase on the CREDIT side. Contra accounts (accumulated
-- depreciation, shareholder draws) flip their parent type's side.
insert into public.ps_gl_accounts (code, name, type, subtype, normal_balance, is_contra, sort) values
  ('1000', 'Bank / Operating',              'asset',     'bank',             'debit',  false, 10),
  ('1100', 'Accounts Receivable',           'asset',     'ar',               'debit',  false, 20),
  ('1500', 'Equipment',                     'asset',     'capital_asset',    'debit',  false, 30),
  ('1510', 'Computer Equipment',            'asset',     'capital_asset',    'debit',  false, 40),
  ('1590', 'Accumulated Depreciation',      'asset',     'accum_deprec',     'credit', true,  50),
  ('2000', 'Accounts Payable',              'liability', 'ap',               'credit', false, 10),
  ('2100', 'GST/HST Payable',               'liability', 'hst',              'credit', false, 20),
  ('2200', 'Shareholder Loan',              'liability', 'shareholder_loan', 'credit', false, 30),
  ('3000', 'Share Capital',                 'equity',    'share_capital',    'credit', false, 10),
  ('3100', 'Retained Earnings',             'equity',    'retained_earnings','credit', false, 20),
  ('3200', 'Dividends / Shareholder Draws', 'equity',    'draws',            'debit',  true,  30),
  ('4000', 'Subscription Revenue',          'income',    null,               'credit', false, 10),
  ('4010', 'Setup & Onboarding',            'income',    null,               'credit', false, 20),
  ('4020', 'Add-ons (AI / SMS)',            'income',    null,               'credit', false, 30),
  ('4030', 'Consulting',                    'income',    null,               'credit', false, 40),
  ('4090', 'Other Income',                  'income',    null,               'credit', false, 90),
  ('5000', 'Hosting & Infrastructure',      'expense',   null,               'debit',  false, 10),
  ('5010', 'Software & SaaS',               'expense',   null,               'debit',  false, 20),
  ('5020', 'Contractors & Subcontractors',  'expense',   null,               'debit',  false, 30),
  ('5030', 'Travel',                        'expense',   null,               'debit',  false, 40),
  ('5031', 'Vehicle & Mileage',             'expense',   null,               'debit',  false, 42),
  ('5035', 'Meals & Entertainment',         'expense',   'meals_entertainment',  'debit', false, 45),
  ('5036', 'Meals & Entertainment - 50% non-deductible', 'expense', 'meals_nondeductible', 'debit', false, 46),
  ('5040', 'Office & Supplies',             'expense',   null,               'debit',  false, 50),
  ('5050', 'Marketing & Advertising',       'expense',   null,               'debit',  false, 60),
  ('5060', 'Bank & Processing Fees',        'expense',   null,               'debit',  false, 70),
  ('5070', 'Professional Fees',             'expense',   null,               'debit',  false, 80),
  ('5080', 'Depreciation',                  'expense',   null,               'debit',  false, 85),
  ('5090', 'Other Expenses',                'expense',   null,               'debit',  false, 90)
on conflict (code) do nothing;

-- ---- Bank reconciliation (added for the Reconcile tab) ---------------------
-- Re-run this file to add these columns to an existing install. A journal
-- entry is "reconciled" once it has been matched to a line on a bank statement.
alter table public.ps_journal_entries add column if not exists reconciled    boolean not null default false;
alter table public.ps_journal_entries add column if not exists reconciled_on  date;

-- ---- Entry attachments (added for invoice/receipt attach) ------------------
-- The uploaded invoice/receipt file lives in the control-plane storage bucket
-- under bookkeeping/<entry id>/; its path + original name ride the entry.
alter table public.ps_journal_entries add column if not exists attachment_path text;
alter table public.ps_journal_entries add column if not exists attachment_name text;

-- ---- HST treatment (added for the Taxable / Zero-rated / Exempt / Out-of-scope types) ----
-- Records which CRA tax treatment an income/expense entry was recorded under,
-- so the GST/HST return can tell taxable from zero-rated from exempt supplies.
alter table public.ps_journal_entries add column if not exists tax_treatment text;

-- ---- Entry notes (added for the entry Notes section) -----------------------
alter table public.ps_journal_entries add column if not exists notes text;

-- ---- Mileage logbook (Vehicle & mileage tab; personal car used for business) ----
-- A trip log backing the CRA per-km allowance / business-use-% deduction.
create table if not exists public.ps_mileage_log (
  id          uuid primary key default gen_random_uuid(),
  trip_date   date not null default (now() at time zone 'utc')::date,
  purpose     text,
  km          numeric(10,2) not null default 0,
  is_business boolean not null default true,
  vehicle     text,
  created_by  text,
  created_at  timestamptz not null default now()
);
-- Start / end address for a trip (optional; the Vehicle tab can auto-fill km
-- from them via the platform-mileage-distance edge function). Added separately
-- so a re-run on an existing table picks them up.
alter table public.ps_mileage_log add column if not exists start_address text;
alter table public.ps_mileage_log add column if not exists end_address   text;
-- Fuller CRA logbook: client/project, per-trip odometer readings, parking/tolls.
alter table public.ps_mileage_log add column if not exists client     text;
alter table public.ps_mileage_log add column if not exists odo_start  numeric(12,1);
alter table public.ps_mileage_log add column if not exists odo_end    numeric(12,1);
alter table public.ps_mileage_log add column if not exists parking    numeric(12,2) not null default 0;
create index if not exists ps_mileage_log_date_idx on public.ps_mileage_log (trip_date desc);
alter table public.ps_mileage_log enable row level security;
drop policy if exists ps_mileage_log_all on public.ps_mileage_log;
create policy ps_mileage_log_all on public.ps_mileage_log for all
  using (public.is_super_admin()) with check (public.is_super_admin());
