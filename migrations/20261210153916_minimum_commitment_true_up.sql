-- minimum commitment true-up
-- An order form may commit the customer to a minimum of usage fees each month, with the
-- shortfall invoiced as its own line. Terms take an optional
--   minimum: { monthly: <amount>, line: <the true-up line's product name on invoices>,
--              basis: 'net' (fees after the discount, the default) | 'list' (at list prices) }
-- check_invoice prices each true-up line under the order form (the minimum less that month's
-- usage on the order form's basis) and finds which usage the billed amount was measured
-- against: usage after the discount, at list prices, as billed, or none (the whole minimum).
-- A true-up line billed another way gets status 'minimum'; 'minimums' explains each one.

create or replace function public.valid_terms(t jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(t) = 'object'
    and coalesce((t->>'discount_pct')::numeric between -100 and 100, false)
    and coalesce((t->>'unit_size')::numeric > 0, false)
    and coalesce(t->>'tier_scope', 'all_regions') in ('all_regions', 'per_region', 'per_day')
    and coalesce(t->>'tier_mode', 'graduated') in ('graduated', 'volume')
    and (jsonb_typeof(t->'minimum') is null or jsonb_typeof(t->'minimum') = 'null' or (
      jsonb_typeof(t->'minimum') = 'object'
      and coalesce((t->'minimum'->>'monthly')::numeric > 0, false)
      and coalesce(t->'minimum'->>'line', '') <> ''
      and coalesce(t->'minimum'->>'basis', 'net') in ('net', 'list')
      and not exists (select 1 from jsonb_array_elements(t->'products') p where p->>'name' = t->'minimum'->>'line')))
    and jsonb_typeof(t->'products') = 'array'
    and jsonb_array_length(t->'products') between 1 and 50
    and not exists (
      select 1 from jsonb_array_elements(t->'products') p
      where coalesce(p->>'name', '') = ''
         or coalesce(p->>'tier_scope', 'all_regions') not in ('all_regions', 'per_region', 'per_day')
         or coalesce(p->>'tier_mode', 'graduated') not in ('graduated', 'volume')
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

create or replace function public.check_invoice(p_terms jsonb, p_lines jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
with
cfg as (
  select (p_terms->>'discount_pct')::numeric as cd,
         (p_terms->>'unit_size')::numeric as unit,
         coalesce(p_terms->>'tier_scope', 'all_regions') as cs,
         coalesce(p_terms->>'tier_mode', 'graduated') as cm
),
mn as (
  select (p_terms->'minimum'->>'monthly')::numeric as monthly,
         p_terms->'minimum'->>'line' as mline,
         coalesce(p_terms->'minimum'->>'basis', 'net') as basis
  where jsonb_typeof(p_terms->'minimum') = 'object'
),
-- Each product's contract rule: its own count and mode, or the order form's.
prod as (
  select p->>'name' as product,
         coalesce(p->>'tier_scope', cfg.cs) as ps,
         coalesce(p->>'tier_mode', cfg.cm) as pm,
         jsonb_array_length(p->'tiers') as n_tiers
  from jsonb_array_elements(p_terms->'products') p cross join cfg
),
tiers as (
  select p->>'name' as product, (tr->>'from')::numeric as t_from,
         (tr->>'to')::numeric as t_to, (tr->>'list')::numeric as list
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
scopes(scope, s_ord) as (values ('all_regions', 1), ('per_region', 2), ('per_day', 3)),
modes(mode, m_ord) as (values ('graduated', 0), ('volume', 1)),
-- Units counted before each line, and the period's total, under each way of counting.
cum as (
  select s.scope, s.s_ord, l.line, l.product, l.qty,
         coalesce(sum(l.qty) over (w order by l.line rows between unbounded preceding and 1 preceding), 0) as before,
         sum(l.qty) over w as total
  from l cross join scopes s
  where l.qty > 0
  window w as (partition by s.scope, l.product, date_trunc('month', l.d),
                 case when s.scope = 'per_region' then l.region end,
                 case when s.scope = 'per_day' then l.d end)
),
-- List amount of each line under each count and mode.
priced as (
  select c.scope, m.mode, c.s_ord * 10 + m.m_ord as ord, c.line, c.before, c.total,
         case m.mode
           when 'graduated' then sum(greatest(0, least(c.before + c.qty, coalesce(t.t_to, c.before + c.qty))
                                                 - greatest(c.before, t.t_from)) * t.list)
           else c.qty * coalesce(max(t.list) filter (where c.total > t.t_from and (t.t_to is null or c.total <= t.t_to)), 0)
         end / max(cfg.unit) as list_amt
  from cum c join tiers t on t.product = c.product cross join modes m cross join cfg
  group by c.scope, c.s_ord, m.mode, m.m_ord, c.line, c.before, c.total, c.qty
),
-- Discounts (in %) that round to the billed cents, and the roundest one in that range;
-- the contract discount first when it is in range.
cand as (
  select p.scope, p.mode, p.ord, p.line,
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
-- Every rule (count, mode, discount) that reproduces a line. A rule never charges above
-- list unless the contract does. A single-price product has the same list amount under
-- every rule, so only its contract rule is kept for it.
pairs as (
  select c.line, c.scope, c.mode, c.ord, c.disc
  from cand c join grp g using (line) join prod pr on pr.product = g.product cross join cfg
  where c.disc between least(0, cfg.cd) and 100
    and (pr.n_tiers > 1 or (c.scope = pr.ps and c.mode = pr.pm))
),
contract_ok as (
  select p.line
  from pairs p join grp g using (line) join prod pr on pr.product = g.product cross join cfg
  where p.scope = pr.ps and p.mode = pr.pm and p.disc = cfg.cd
),
off_pairs as (
  select p.*, g.product, g.month
  from pairs p join grp g using (line)
  where not exists (select 1 from contract_ok k where k.line = p.line)
),
support as (
  select product, month, scope, mode, min(ord) as ord, disc, count(*) as n
  from off_pairs group by product, month, scope, mode, disc
),
chosen as (
  select distinct on (o.line) o.line, o.scope, o.mode, o.disc
  from off_pairs o
  join support s on s.product = o.product and s.month = o.month and s.scope = o.scope
                and s.mode = o.mode and s.disc = o.disc
  cross join cfg
  order by o.line, s.n desc, (o.disc = cfg.cd) desc, o.ord, o.disc
),
expected as (
  select p.line, round(p.list_amt * (1 - cfg.cd / 100), 2) as expected
  from priced p join grp g using (line) join prod pr on pr.product = g.product cross join cfg
  where p.scope = pr.ps and p.mode = pr.pm
),
-- Each month's usage under the order form, after the discount and at list prices, and as billed.
usage_m as (
  select g.month,
         sum(round(p.list_amt * (1 - cfg.cd / 100), 2)) as net,
         round(sum(p.list_amt), 2) as list,
         sum(l.amount) as billed
  from priced p join grp g using (line) join l using (line)
  join prod pr on pr.product = g.product cross join cfg
  where p.scope = pr.ps and p.mode = pr.pm
  group by g.month
),
-- A true-up line belongs to the latest usage month on or before its date (invoices often
-- date it the day after the period). Its billed amount is matched against the minimum less
-- each kind of usage, the order form's basis first.
true_up as (
  select t.*,
    round(greatest(0, t.monthly - coalesce(case t.contract_basis when 'list' then t.list else t.net end, 0)), 2) as expected,
    (select b.basis from (values
        (0, t.contract_basis, case t.contract_basis when 'list' then t.list else t.net end),
        (1, 'net', t.net), (2, 'list', t.list), (3, 'billed', t.billed), (4, 'full', 0::numeric)) b(ord, basis, usage)
     where abs(t.amount - round(greatest(0, t.monthly - coalesce(b.usage, 0)), 2)) < 0.005
     order by b.ord limit 1) as basis
  from (
    select l.line, l.amount, mn.monthly, mn.basis as contract_basis, m.month, u.net, u.list, u.billed
    from l cross join mn
    cross join lateral (select coalesce((select max(month) from usage_m where month <= l.d),
                                        date_trunc('month', l.d)::date) as month) m
    left join usage_m u on u.month = m.month
    where l.product = mn.mline
  ) t
),
result as (
  select l.line, l.d, l.product, l.region, l.qty, l.amount, coalesce(tu.expected, e.expected) as expected,
    case when tu.line is not null then
           case when tu.basis = tu.contract_basis then 'contract' when tu.basis is not null then 'minimum' else 'unexplained' end
         when k.line is not null then 'contract'
         when ch.line is not null then 'rule'
         when l.qty <= 0 then 'not_rated'
         else 'unexplained' end as status,
    case when tu.line is not null then null when k.line is not null then pr.ps else ch.scope end as scope,
    case when tu.line is not null then null when k.line is not null then pr.pm else ch.mode end as mode,
    case when tu.line is not null then null when k.line is not null then cfg.cd else ch.disc end as disc
  from l cross join cfg
  left join true_up tu on tu.line = l.line
  left join prod pr on pr.product = l.product
  left join expected e on e.line = l.line
  left join contract_ok k on k.line = l.line
  left join chosen ch on ch.line = l.line
),
f as (
  select r.product, date_trunc('month', r.d)::date as month, r.scope, r.mode, r.disc,
         count(*) as lines, min(r.d) as first_date, max(r.d) as last_date,
         sum(r.amount - r.expected) as over, sum(r.amount) as billed, min(r.line) as first_line
  from result r where r.status = 'rule'
  group by 1, 2, 3, 4, 5
),
-- The runner-up rule for the same product-month, and the first line it cannot explain.
rival as (
  select distinct on (f.product, f.month, f.scope, f.mode, f.disc)
         f.product, f.month, f.scope, f.mode, f.disc,
         s.scope as r_scope, s.mode as r_mode, s.disc as r_disc, s.n as r_n
  from f join support s on s.product = f.product and s.month = f.month
                       and not (s.scope = f.scope and s.mode = f.mode and s.disc = f.disc)
  order by f.product, f.month, f.scope, f.mode, f.disc, s.n desc, s.ord
),
rival_out as (
  select rv.*, (
    select min(r.line) from result r
    where r.product = rv.product and date_trunc('month', r.d)::date = rv.month
      and r.status = 'rule' and r.scope = rv.scope and r.mode = rv.mode and r.disc = rv.disc
      and not exists (select 1 from pairs p where p.line = r.line and p.scope = rv.r_scope
                        and p.mode = rv.r_mode and p.disc = rv.r_disc)
  ) as out_line
  from rival rv
),
line_detail as (
  -- How one line is priced under a given count and mode.
  select l.line, l.d, l.region, l.qty, l.amount, p.scope, p.mode, p.before, p.total, p.list_amt
  from l join priced p on p.line = l.line
)
select jsonb_build_object(
  'summary', (
    select jsonb_build_object(
      'lines', count(*),
      'contract', count(*) filter (where status = 'contract'),
      'off_contract', count(*) filter (where status in ('rule', 'minimum')),
      'unexplained', count(*) filter (where status = 'unexplained'),
      'not_rated', count(*) filter (where status = 'not_rated'),
      'billed', coalesce(sum(amount), 0),
      'expected', coalesce(sum(expected), 0),
      'over', coalesce(sum(amount - expected) filter (where status in ('rule', 'minimum')), 0),
      'first_date', min(d), 'last_date', max(d))
    from result),
  'contract_rule', (select jsonb_build_object('scope', cs, 'mode', cm, 'discount', cd) from cfg),
  'contract_rules', (select coalesce(jsonb_agg(jsonb_build_object('product', product, 'scope', ps, 'mode', pm)), '[]'::jsonb) from prod),
  'minimums', coalesce((
    select jsonb_agg(jsonb_build_object('line', tu.line, 'month', tu.month, 'billed', tu.amount, 'expected', tu.expected,
      'monthly', tu.monthly, 'contract_basis', tu.contract_basis, 'basis', tu.basis,
      'net', tu.net, 'list', tu.list, 'billed_usage', tu.billed) order by tu.line)
    from true_up tu), '[]'::jsonb),
  'findings', coalesce((
    select jsonb_agg(jsonb_build_object(
      'product', f.product, 'month', f.month, 'scope', f.scope, 'mode', f.mode, 'discount', f.disc,
      'lines', f.lines, 'first_date', f.first_date, 'last_date', f.last_date,
      'billed', f.billed, 'over', f.over,
      -- lines earlier that month that both the contract and this rule reproduce
      'consistent_before', (
        select count(*) from result r
        where r.product = f.product and date_trunc('month', r.d)::date = f.month
          and r.line < f.first_line and r.status = 'contract'
          and exists (select 1 from pairs p where p.line = r.line and p.scope = f.scope
                        and p.mode = f.mode and p.disc = f.disc)),
      'parting_line', (
        select jsonb_build_object('line', a.line, 'date', a.d, 'region', a.region, 'qty', a.qty, 'billed', a.amount,
          'contract_before', a.before, 'contract_total', a.total, 'contract_amount', round(a.list_amt * (1 - cfg.cd / 100), 2),
          'rule_before', b.before, 'rule_total', b.total, 'rule_amount', round(b.list_amt * (1 - f.disc / 100), 2))
        from line_detail a
        join prod pr on pr.product = f.product
        join line_detail b on b.line = a.line and b.scope = f.scope and b.mode = f.mode
        where a.line = f.first_line and a.scope = pr.ps and a.mode = pr.pm),
      'rival', (
        select jsonb_build_object('scope', ro.r_scope, 'mode', ro.r_mode, 'discount', ro.r_disc, 'lines', ro.r_n,
          'ruled_out_by', (
            select jsonb_build_object('line', a.line, 'date', a.d, 'region', a.region, 'qty', a.qty, 'billed', a.amount,
              'rule_before', b.before, 'rule_total', b.total, 'rule_amount', round(b.list_amt * (1 - f.disc / 100), 2),
              'rival_before', a.before, 'rival_total', a.total, 'rival_amount', round(a.list_amt * (1 - ro.r_disc / 100), 2))
            from line_detail a join line_detail b on b.line = a.line and b.scope = f.scope and b.mode = f.mode
            where a.line = ro.out_line and a.scope = ro.r_scope and a.mode = ro.r_mode))
        from rival_out ro
        where ro.product = f.product and ro.month = f.month and ro.scope = f.scope
          and ro.mode = f.mode and ro.disc = f.disc and ro.out_line is not null)
    ) order by f.month, f.product, f.first_line)
    from f cross join cfg), '[]'::jsonb),
  'lines', coalesce((
    select jsonb_agg(jsonb_build_array(line, d, product, region, qty, amount, expected, status, scope, disc, mode) order by line)
    from result), '[]'::jsonb)
)
$$;
