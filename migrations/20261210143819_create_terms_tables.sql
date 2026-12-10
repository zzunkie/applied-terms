-- create terms tables
-- A signed-in user's vendor contracts (pricing terms as JSON, checked by valid_terms),
-- the invoices they upload against each contract (line items as JSON), the correction
-- requests they send vendors (shared by token), and a log of contract extractions so the
-- /api server can cap Bedrock calls per user.
-- The demo workspace is not stored here: the app reads it from public/sample and calls
-- check_invoice directly, so it works signed out.

-- Pricing terms the app can check an invoice against:
-- {discount_pct, unit_size, tier_scope, products: [{name, tiers: [{from, to|null, list}]}]}
create function public.valid_terms(t jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(t) = 'object'
    and coalesce((t->>'discount_pct')::numeric between -100 and 100, false)
    and coalesce((t->>'unit_size')::numeric > 0, false)
    and coalesce(t->>'tier_scope', 'all_regions') in ('all_regions', 'per_region', 'per_day')
    and jsonb_typeof(t->'products') = 'array'
    and jsonb_array_length(t->'products') between 1 and 50
    and not exists (
      select 1 from jsonb_array_elements(t->'products') p
      where coalesce(p->>'name', '') = ''
         or jsonb_typeof(p->'tiers') <> 'array'
         or jsonb_array_length(p->'tiers') not between 1 and 20
         or exists (
           select 1 from jsonb_array_elements(p->'tiers') with ordinality tr(v, i)
           where (tr.v->>'list') is null or (tr.v->>'list')::numeric < 0
              or (tr.v->>'from') is null or (tr.v->>'from')::numeric < 0
              or ((tr.v->>'to') is not null and (tr.v->>'to')::numeric <= (tr.v->>'from')::numeric)
              -- only the last tier may be open-ended
              or ((tr.v->>'to') is null and tr.i < jsonb_array_length(p->'tiers'))))
$$;

create table public.contracts (
  id          uuid primary key default gen_random_uuid(),
  owner_id    text not null default auth.uid(),
  vendor      text not null check (length(vendor) between 1 and 200),
  name        text not null check (length(name) between 1 and 200), -- order form number or title
  terms       jsonb not null check (public.valid_terms(terms)),
  source      text not null default 'manual' check (source in ('manual', 'extracted')),
  file_name   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index contracts_owner_idx on public.contracts (owner_id);

-- lines: [{line, date, product, region, qty, amount}] as read from the vendor's CSV.
create table public.invoices (
  id             uuid primary key default gen_random_uuid(),
  owner_id       text not null default auth.uid(),
  contract_id    uuid not null references public.contracts (id) on delete cascade,
  invoice_number text not null check (length(invoice_number) between 1 and 200),
  invoice_date   date,
  file_name      text,
  lines          jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 20000),
  created_at     timestamptz not null default now(),
  unique (contract_id, invoice_number)
);
create index invoices_owner_idx on public.invoices (owner_id);
create index invoices_contract_idx on public.invoices (contract_id);

-- A correction request is frozen when created; the vendor reads it through its token.
create table public.requests (
  id          uuid primary key default gen_random_uuid(),
  owner_id    text not null default auth.uid(),
  contract_id uuid not null references public.contracts (id) on delete cascade,
  share_token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  snapshot    jsonb not null,
  created_at  timestamptz not null default now()
);
create index requests_owner_idx on public.requests (owner_id);
create index requests_contract_idx on public.requests (contract_id);

create table public.extractions (
  id         bigint generated always as identity primary key,
  owner_id   text not null default auth.uid(),
  file_name  text,
  created_at timestamptz not null default now()
);
create index extractions_owner_idx on public.extractions (owner_id, created_at);

-- Row level security: every row belongs to the user who created it.
alter table public.contracts   enable row level security;
alter table public.invoices    enable row level security;
alter table public.requests    enable row level security;
alter table public.extractions enable row level security;

create policy "contracts_own" on public.contracts for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "invoices_own" on public.invoices for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.contracts c where c.id = contract_id and c.owner_id = (select auth.uid())));
-- Requests are frozen: read, create and delete, no update.
create policy "requests_read" on public.requests for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "requests_insert" on public.requests for insert to authenticated
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.contracts c where c.id = contract_id and c.owner_id = (select auth.uid())));
create policy "requests_delete" on public.requests for delete to authenticated
  using (owner_id = (select auth.uid()));
-- The extraction log is append-only for its owner.
create policy "extractions_read" on public.extractions for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "extractions_insert" on public.extractions for insert to authenticated
  with check (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.contracts, public.invoices to authenticated;
grant select, insert, delete on public.requests to authenticated;
grant select, insert on public.extractions to authenticated;
