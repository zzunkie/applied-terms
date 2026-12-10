-- add check functions
-- check_invoice works out, for every invoice line, which pricing rule the vendor's billing
-- system applied, using only the line's quantity and billed amount.
--
-- An invoice line never says which tier or discount was used. But the tier price of a
-- line depends on the running monthly count before it, and how that count is kept is a
-- rule: across all regions (what the contract usually says), per region, or restarted
-- every day. Each rule gives the line one list amount; billed / list is then the discount
-- actually applied. A line "fits" a rule when some round discount reproduces its billed
-- cents under that rule.
--
-- Per line: the contract rule (contract count + contract discount) fits, or the line is
-- off contract and takes the rule that explains the most off-contract lines of its product
-- that month, or nothing reproduces it (unexplained). Findings group off-contract lines by
-- rule, add up what was billed above the contract amount, and name two lines: the first
-- one only this rule explains (where the vendor's rule and the contract part ways) and the
-- first one that rules out the runner-up rule.
--
-- Pure: JSON in, JSON out, so the demo and "try your own file" run it signed out without
-- storing anything. invoice_report runs it on a stored invoice as the caller (RLS).

create function public.check_invoice(p_terms jsonb, p_lines jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
with
cfg as (
  select (p_terms->>'discount_pct')::numeric as cd,
         (p_terms->>'unit_size')::numeric as unit,
         coalesce(p_terms->>'tier_scope', 'all_regions') as cs
),
tiers as (
  select p->>'name' as product, (tr->>'from')::numeric as t_from,
         (tr->>'to')::numeric as t_to, (tr->>'list')::numeric as list,
         jsonb_array_length(p->'tiers') as n_tiers
  from jsonb_array_elements(p_terms->'products') p,
       jsonb_array_elements(p->'tiers') tr
),
l as (
  select (e->>'line')::int as line, (e->>'date')::date as d, e->>'product' as product,
         coalesce(e->>'region', '') as region, (e->>'qty')::numeric as qty,
         (e->>'amount')::numeric as amount
  from jsonb_array_elements(p_lines) e
),
grp as (
  select line, product, date_trunc('month', d)::date as month from l
),
scopes(scope, ord) as (values ('all_regions', 1), ('per_region', 2), ('per_day', 3)),
-- Running count before each line, under each way of keeping it.
cum as (
  select s.scope, s.ord, l.line, l.product, l.qty,
         coalesce(sum(l.qty) over (
           partition by s.scope, l.product, date_trunc('month', l.d),
             case when s.scope = 'per_region' then l.region end,
             case when s.scope = 'per_day' then l.d end
           order by l.line rows between unbounded preceding and 1 preceding), 0) as before
  from l cross join scopes s
  where l.qty > 0
),
-- List amount of each line: its quantity laid on the tier ladder after `before`.
priced as (
  select c.scope, c.ord, c.line, c.before, max(t.n_tiers) as n_tiers,
         sum(greatest(0, least(c.before + c.qty, coalesce(t.t_to, c.before + c.qty))
                         - greatest(c.before, t.t_from)) * t.list) / max(cfg.unit) as list_amt
  from cum c join tiers t on t.product = c.product cross join cfg
  group by c.scope, c.ord, c.line, c.before
),
-- Discounts (in %) that round to the billed cents, and the roundest one in that range;
-- the contract discount first when it is in range.
cand as (
  select p.scope, p.ord, p.line, p.n_tiers,
    case
      when cfg.cd between r.lo - 1e-9 and r.hi + 1e-9 then cfg.cd
      when ceil(r.lo) <= r.hi then ceil(r.lo)
      when ceil(r.lo * 10) / 10 <= r.hi then ceil(r.lo * 10) / 10
      when ceil(r.lo * 100) / 100 <= r.hi then ceil(r.lo * 100) / 100
    end as disc
  from priced p
  join l on l.line = p.line
  cross join cfg
  cross join lateral (select 100 * (1 - (l.amount + 0.005) / p.list_amt) as lo,
                             100 * (1 - (l.amount - 0.005) / p.list_amt) as hi) r
  where p.list_amt > 0
),
-- Every rule (count, discount) that reproduces a line. A single-price product has the
-- same list amount under every count, so only the contract's count is kept for it.
pairs as (
  select c.line, c.scope, c.ord, c.disc
  from cand c cross join cfg
  where c.disc between -100 and 100 and (c.n_tiers > 1 or c.scope = cfg.cs)
),
contract_ok as (
  select p.line from pairs p cross join cfg where p.scope = cfg.cs and p.disc = cfg.cd
),
off_pairs as (
  select p.*, g.product, g.month
  from pairs p join grp g using (line)
  where not exists (select 1 from contract_ok k where k.line = p.line)
),
support as (
  select product, month, scope, min(ord) as ord, disc, count(*) as n
  from off_pairs group by product, month, scope, disc
),
chosen as (
  select distinct on (o.line) o.line, o.scope, o.disc
  from off_pairs o
  join support s on s.product = o.product and s.month = o.month and s.scope = o.scope and s.disc = o.disc
  cross join cfg
  order by o.line, s.n desc, (o.disc = cfg.cd) desc, o.ord, o.disc
),
expected as (
  select p.line, round(p.list_amt * (1 - cfg.cd / 100), 2) as expected
  from priced p cross join cfg where p.scope = cfg.cs
),
result as (
  select l.line, l.d, l.product, l.region, l.qty, l.amount, e.expected,
    case when k.line is not null then 'contract'
         when ch.line is not null then 'rule'
         when l.qty <= 0 then 'not_rated'
         else 'unexplained' end as status,
    case when k.line is not null then cfg.cs else ch.scope end as scope,
    case when k.line is not null then cfg.cd else ch.disc end as disc
  from l cross join cfg
  left join expected e on e.line = l.line
  left join contract_ok k on k.line = l.line
  left join chosen ch on ch.line = l.line
),
f as (
  select r.product, date_trunc('month', r.d)::date as month, r.scope, r.disc,
         count(*) as lines, min(r.d) as first_date, max(r.d) as last_date,
         sum(r.amount - r.expected) as over, sum(r.amount) as billed, min(r.line) as first_line
  from result r where r.status = 'rule'
  group by 1, 2, 3, 4
),
-- The runner-up rule for the same product-month, and the first line it cannot explain.
rival as (
  select distinct on (f.product, f.month, f.scope, f.disc)
         f.product, f.month, f.scope, f.disc, s.scope as r_scope, s.disc as r_disc, s.n as r_n
  from f join support s on s.product = f.product and s.month = f.month
                       and not (s.scope = f.scope and s.disc = f.disc)
  order by f.product, f.month, f.scope, f.disc, s.n desc, s.ord
),
rival_out as (
  select rv.*, (
    select min(r.line) from result r
    where r.product = rv.product and date_trunc('month', r.d)::date = rv.month
      and r.status = 'rule' and r.scope = rv.scope and r.disc = rv.disc
      and not exists (select 1 from pairs p where p.line = r.line and p.scope = rv.r_scope and p.disc = rv.r_disc)
  ) as out_line
  from rival rv
),
line_detail as (
  -- How one line is priced under a given rule.
  select l.line, l.d, l.region, l.qty, l.amount, p.scope, p.before, p.list_amt
  from l join priced p on p.line = l.line
)
select jsonb_build_object(
  'summary', (
    select jsonb_build_object(
      'lines', count(*),
      'contract', count(*) filter (where status = 'contract'),
      'off_contract', count(*) filter (where status = 'rule'),
      'unexplained', count(*) filter (where status = 'unexplained'),
      'not_rated', count(*) filter (where status = 'not_rated'),
      'billed', coalesce(sum(amount), 0),
      'expected', coalesce(sum(expected), 0),
      'over', coalesce(sum(amount - expected) filter (where status = 'rule'), 0),
      'first_date', min(d), 'last_date', max(d))
    from result),
  'contract_rule', (select jsonb_build_object('scope', cs, 'discount', cd) from cfg),
  'findings', coalesce((
    select jsonb_agg(jsonb_build_object(
      'product', f.product, 'month', f.month, 'scope', f.scope, 'discount', f.disc,
      'lines', f.lines, 'first_date', f.first_date, 'last_date', f.last_date,
      'billed', f.billed, 'over', f.over,
      -- lines earlier that month that both the contract and this rule reproduce
      'consistent_before', (
        select count(*) from result r
        where r.product = f.product and date_trunc('month', r.d)::date = f.month
          and r.line < f.first_line and r.status = 'contract'
          and exists (select 1 from pairs p where p.line = r.line and p.scope = f.scope and p.disc = f.disc)),
      'parting_line', (
        select jsonb_build_object('line', a.line, 'date', a.d, 'region', a.region, 'qty', a.qty, 'billed', a.amount,
          'contract_before', a.before, 'contract_amount', round(a.list_amt * (1 - cfg.cd / 100), 2),
          'rule_before', b.before, 'rule_amount', round(b.list_amt * (1 - f.disc / 100), 2))
        from line_detail a join line_detail b on b.line = a.line and b.scope = f.scope
        where a.line = f.first_line and a.scope = cfg.cs),
      'rival', (
        select jsonb_build_object('scope', ro.r_scope, 'discount', ro.r_disc, 'lines', ro.r_n,
          'ruled_out_by', (
            select jsonb_build_object('line', a.line, 'date', a.d, 'region', a.region, 'qty', a.qty, 'billed', a.amount,
              'rule_before', b.before, 'rule_amount', round(b.list_amt * (1 - f.disc / 100), 2),
              'rival_before', a.before, 'rival_amount', round(a.list_amt * (1 - ro.r_disc / 100), 2))
            from line_detail a join line_detail b on b.line = a.line and b.scope = f.scope
            where a.line = ro.out_line and a.scope = ro.r_scope))
        from rival_out ro
        where ro.product = f.product and ro.month = f.month and ro.scope = f.scope and ro.disc = f.disc
          and ro.out_line is not null)
    ) order by f.month, f.product, f.first_line)
    from f cross join cfg), '[]'::jsonb),
  'lines', coalesce((
    select jsonb_agg(jsonb_build_array(line, d, product, region, qty, amount, expected, status, scope, disc) order by line)
    from result), '[]'::jsonb)
)
$$;

-- Runs check_invoice on a stored invoice. Security invoker: RLS decides whether the
-- caller can read the invoice and its contract.
create function public.invoice_report(p_invoice uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select public.check_invoice(c.terms, i.lines)
         || jsonb_build_object('invoice', jsonb_build_object('id', i.id, 'number', i.invoice_number,
              'date', i.invoice_date, 'file_name', i.file_name),
            'contract', jsonb_build_object('id', c.id, 'vendor', c.vendor, 'name', c.name))
  from public.invoices i join public.contracts c on c.id = i.contract_id
  where i.id = p_invoice;
$$;

-- What a vendor sees through a request link: the frozen snapshot only. Definer rights
-- so a signed-out visitor with the 64-character token can read that one row.
create function public.shared_request(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select r.snapshot || jsonb_build_object('created_at', r.created_at)
  from public.requests r
  where r.share_token = p_token and length(p_token) >= 32;
$$;

revoke execute on function public.check_invoice(jsonb, jsonb), public.invoice_report(uuid),
  public.shared_request(text) from public;
grant execute on function public.check_invoice(jsonb, jsonb), public.shared_request(text) to anon, authenticated;
grant execute on function public.invoice_report(uuid) to authenticated;
