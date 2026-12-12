// Rates synthetic invoices under planted billing rules with its own code, runs check_invoice
// on them through the local Data API, and checks that every line billed differently from the
// contract is attributed to the planted rule and every other line to the contract.
// Covers what make-sample.mjs does not: volume (all-units) tier pricing, per-product counts.
//
// With --random N it instead draws N random order forms, usage and billing mistakes (see the end).
//
// Run with the local stack up: node scripts/check-cases.mjs [--random N] [http://localhost:3001]

import { createClient } from '@aws-amplifygen3/backend-client-js'

const args = process.argv.slice(2)
const backend = createClient(args.find((a) => a.startsWith('http')) ?? 'http://localhost:3001', 'hpk_v1.local')
const randomRuns = args.includes('--random') ? Number(args[args.indexOf('--random') + 1]) : 0

let seed = 7
function rand() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
// Rounds half a cent up the way a decimal billing system does (2117.805 is 2117.8049999… as a float).
const round2 = (x) => Number(Math.round(Number(`${Number(x.toPrecision(12))}e2`)) + 'e-2')

const regions = [['us', 0.4], ['eu', 0.3], ['ap', 0.2], ['sa', 0.1]]
const daily = { Messages: 420_000, Verify: 12_000 }
const baseTerms = {
  vendor: 'Case Vendor', name: 'case', currency: 'USD', discount_pct: 20, unit_size: 1000,
  tier_scope: 'all_regions', tier_mode: 'graduated',
  products: [
    { name: 'Messages', tiers: [{ from: 0, to: 2_000_000, list: 4 }, { from: 2_000_000, to: 10_000_000, list: 3.2 }, { from: 10_000_000, to: null, list: 2.4 }] },
    { name: 'Verify', tiers: [{ from: 0, to: 100_000, list: 30 }, { from: 100_000, to: null, list: 25 }] },
  ],
}

function usage(month) {
  const lines = []
  const d = new Date(Date.UTC(2026, month - 1, 1))
  let line = 0
  while (d.getUTCMonth() === month - 1) {
    const date = d.toISOString().slice(0, 10)
    for (const p of Object.keys(daily)) for (const [region, share] of regions) {
      lines.push({ line: ++line, date, product: p, region, qty: Math.max(1, Math.round(daily[p] * share * (0.8 + rand() * 0.4))) })
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return lines
}

/** The same month as one line per product and region, as many invoices show it. */
function monthly(month) {
  const sums = new Map()
  for (const l of usage(month)) {
    const k = `${l.product}|${l.region}`
    sums.set(k, { ...l, date: `2026-0${month}-01`, qty: (sums.get(k)?.qty ?? 0) + l.qty })
  }
  return [...sums.values()].map((l, i) => ({ ...l, line: i + 1 }))
}

/** One line per product and tier, the way an invoice that itemises tiers lists them. */
function perTier(month, terms) {
  const totals = new Map()
  for (const l of usage(month)) totals.set(l.product, (totals.get(l.product) ?? 0) + l.qty)
  const lines = []
  for (const p of terms.products) {
    let left = totals.get(p.name)
    for (const t of p.tiers) {
      const qty = Math.min(left, (t.to ?? Infinity) - t.from)
      if (qty <= 0) break
      lines.push({ line: lines.length + 1, date: `2026-0${month}-01`, product: p.name, region: '', qty })
      left -= qty
    }
  }
  return lines
}

const key = (scope, l) => `${l.product}|${l.date.slice(0, 7)}|${scope === 'per_region' ? l.region : ''}|${scope === 'per_day' ? l.date : ''}`
function graduated(tiers, before, qty) {
  let total = 0
  for (const t of tiers) {
    const lo = Math.max(before, t.from), hi = Math.min(before + qty, t.to ?? Infinity)
    if (hi > lo) total += (hi - lo) * t.list
  }
  return total
}
const volume = (tiers, total, qty) => qty * tiers.find((t) => total > t.from && (t.to === null || total <= t.to)).list

/** Amount of each line under rule(line) = {scope, mode, discount}, in cents unless raw. */
function rate(terms, lines, rule, raw = false) {
  const totals = new Map()
  for (const l of lines) for (const s of ['all_regions', 'per_region', 'per_day']) totals.set(s + key(s, l), (totals.get(s + key(s, l)) ?? 0) + l.qty)
  const running = new Map()
  return lines.map((l) => {
    const r = rule(l)
    const p = terms.products.find((x) => x.name === l.product)
    const k = r.scope + key(r.scope, l)
    const before = running.get(k) ?? 0
    for (const s of ['all_regions', 'per_region', 'per_day']) running.set(s + key(s, l), (running.get(s + key(s, l)) ?? 0) + l.qty)
    const list = r.mode === 'volume' ? volume(p.tiers, totals.get(k), l.qty) : graduated(p.tiers, before, l.qty)
    const amount = (list / terms.unit_size) * (1 - r.discount / 100)
    return raw ? amount : round2(amount)
  })
}

function contractRule(terms, product) {
  const p = terms.products.find((x) => x.name === product)
  return { scope: p.tier_scope ?? terms.tier_scope, mode: p.tier_mode ?? terms.tier_mode, discount: terms.discount_pct }
}

const cases = [
  {
    name: 'contract says volume, vendor bills graduated',
    terms: { ...baseTerms, tier_mode: 'volume' },
    billed: () => ({ scope: 'all_regions', mode: 'graduated', discount: 20 }),
  },
  {
    name: 'contract graduated, vendor bills volume from the 10th',
    terms: baseTerms,
    billed: (l) => (l.date >= '2026-02-10' && l.product === 'Messages' ? { scope: 'all_regions', mode: 'volume', discount: 20 } : { scope: 'all_regions', mode: 'graduated', discount: 20 }),
  },
  {
    name: 'per-product count: Messages per region in the contract, vendor counts across regions',
    terms: { ...baseTerms, products: [{ ...baseTerms.products[0], tier_scope: 'per_region' }, baseTerms.products[1]] },
    billed: (l) => (l.product === 'Messages' ? { scope: 'all_regions', mode: 'graduated', discount: 20 } : { scope: 'all_regions', mode: 'graduated', discount: 20 }),
  },
  {
    name: 'everything billed under the contract (volume, per region)',
    terms: { ...baseTerms, tier_mode: 'volume', tier_scope: 'per_region' },
    billed: () => ({ scope: 'per_region', mode: 'volume', discount: 20 }),
  },
  {
    name: 'volume pricing and a 15% discount on Verify',
    terms: baseTerms,
    billed: (l) => (l.product === 'Verify' ? { scope: 'all_regions', mode: 'volume', discount: 15 } : { scope: 'all_regions', mode: 'graduated', discount: 20 }),
  },
  {
    name: 'minimum after discount, vendor charges the whole minimum on top of usage',
    terms: { ...baseTerms, minimum: { monthly: 45000, line: 'Minimum Commitment True-Up' } },
    billed: () => ({ scope: 'all_regions', mode: 'graduated', discount: 20 }),
    trueUp: { basis: 'full', amount: (u) => u.monthly },
  },
  {
    name: 'minimum at list prices, vendor measures usage after the discount',
    terms: { ...baseTerms, minimum: { monthly: 50000, line: 'Minimum Commitment True-Up', basis: 'list' } },
    billed: () => ({ scope: 'all_regions', mode: 'graduated', discount: 20 }),
    trueUp: { basis: 'net', amount: (u) => Math.max(0, u.monthly - u.net) },
  },
  {
    name: 'usage counted per region, and the shortfall taken from usage as billed',
    terms: { ...baseTerms, minimum: { monthly: 45000, line: 'Minimum Commitment True-Up' } },
    billed: () => ({ scope: 'per_region', mode: 'graduated', discount: 20 }),
    trueUp: { basis: 'billed', amount: (u) => Math.max(0, u.monthly - u.billed) },
  },
  {
    name: 'minimum billed as the order form says',
    terms: { ...baseTerms, minimum: { monthly: 45000, line: 'Minimum Commitment True-Up' } },
    billed: () => ({ scope: 'all_regions', mode: 'graduated', discount: 20 }),
    trueUp: { basis: 'net', amount: (u) => Math.max(0, u.monthly - u.net) },
  },
  {
    name: 'monthly lines per region: contract across regions, vendor counts per region',
    terms: baseTerms,
    lines: () => monthly(2),
    billed: () => ({ scope: 'per_region', mode: 'graduated', discount: 20 }),
  },
  {
    name: 'one line per tier: contract graduated, vendor bills volume',
    terms: baseTerms,
    lines: () => perTier(2, baseTerms),
    billed: () => ({ scope: 'all_regions', mode: 'volume', discount: 20 }),
  },
]

let failed = 0
for (const c of randomRuns ? [] : cases) {
  const lines = c.lines?.() ?? usage(2)
  const billed = rate(c.terms, lines, c.billed)
  const contract = rate(c.terms, lines, (l) => contractRule(c.terms, l.product))
  let trueUp = null
  if (c.trueUp) {
    const m = c.terms.minimum
    const sum = (xs) => xs.reduce((a, b) => a + b, 0)
    const u = { monthly: m.monthly, net: round2(sum(contract)), billed: round2(sum(billed)),
      list: round2(sum(rate(c.terms, lines, (l) => ({ ...contractRule(c.terms, l.product), discount: 0 }), true))) }
    const expected = round2(Math.max(0, m.monthly - (m.basis === 'list' ? u.list : u.net)))
    trueUp = { line: lines.length + 1, amount: round2(c.trueUp.amount(u)), expected }
  }
  const { data, error } = await backend.rpc('check_invoice', {
    p_terms: c.terms,
    p_lines: [...lines.map((l, i) => ({ ...l, amount: billed[i] })),
      ...(trueUp ? [{ line: trueUp.line, date: '2026-03-01', product: c.terms.minimum.line, region: '', qty: 1, amount: trueUp.amount }] : [])],
  })
  if (error) { console.error(c.name, error); process.exit(1) }
  let bad = 0
  if (trueUp) {
    const t = data.minimums[0]
    const want = c.trueUp.basis === (c.terms.minimum.basis ?? 'net') ? 'contract' : 'minimum'
    const status = data.lines.find((x) => x[0] === trueUp.line)[7]
    const ok = t && t.basis === c.trueUp.basis && Math.abs(Number(t.expected) - trueUp.expected) < 0.001 && status === want
    if (!ok) { bad++; console.log('   true-up mismatch', { got: t, status, want, planted: c.trueUp.basis, trueUp }) }
  }
  data.lines.filter((x) => !trueUp || x[0] !== trueUp.line).forEach(([line, , product, , , , expected, status, scope, disc, mode], i) => {
    const differs = Math.abs(billed[i] - contract[i]) > 0.001
    const planted = c.billed(lines[i])
    const ok = Math.abs(Number(expected) - contract[i]) < 0.001 && (differs
      ? status === 'rule' && scope === planted.scope && mode === planted.mode && Number(disc) === planted.discount
      : status === 'contract')
    if (!ok) { bad++; if (bad <= 3) console.log('   mismatch', { line, product, status, scope, mode, disc, planted, billed: billed[i], contract: contract[i], expected }) }
  })
  const s = data.summary
  const tu = data.minimums?.[0]
  console.log(`${bad ? 'FAIL' : 'ok  '} ${c.name}: ${s.off_contract}/${s.lines} lines off contract, over ${s.over}; findings ${data.findings.map((f) => `${f.product} ${f.scope}/${f.mode}/${f.discount}%`).join(', ') || 'none'}${tu ? `; true-up billed ${tu.billed} on ${tu.basis}, order form ${tu.expected}` : ''}`)
  failed += bad
}
if (randomRuns) await randomCheck(randomRuns)
process.exit(failed ? 1 : 0)

/**
 * Random order forms: 1 to 3 products with 1 to 4 tiers, any tier count, tier pricing, round discount
 * and, in about a third, a monthly minimum; usage over 1 to 8 regions for one month. In about four
 * of five months the vendor bills one product or all of them under another count, tier pricing or
 * discount from a random day, or measures the minimum another way. Every line is then checked:
 * a line billed differently from the order form must come back with the planted rule (or another
 * rule that gives the same cents for it), and every other line as billed under the order form.
 */
async function randomCheck(n) {
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const nice = (x) => { const e = 10 ** Math.floor(Math.log10(x) - 1); return Math.max(1, Math.round(x / e) * e) }
  const SCOPES = ['all_regions', 'per_region', 'per_day'], MODES = ['graduated', 'volume'], DISCOUNTS = [0, 5, 10, 15, 20, 25, 30]
  const REGIONS = ['us-east', 'us-west', 'eu-west', 'eu-central', 'ap-south', 'ap-northeast', 'sa-east', 'ca-central']
  const sum = (xs) => xs.reduce((a, b) => a + b, 0)
  const t = { months: 0, planted: 0, visible: 0, lines: 0, off: 0, exact: 0, alias: 0, missed: 0, clean: 0, falseFlags: 0, minimums: 0, minimumOk: 0, priceDiff: 0, ms: [] }
  for (let run = 1; run <= n; run++) {
    const month = 1 + Math.floor(rand() * 12), days = new Date(Date.UTC(2026, month, 0)).getUTCDate()
    const regs = REGIONS.slice(0, 1 + Math.floor(rand() * 8)).map((r) => [r, 0.3 + rand()])
    const shareSum = sum(regs.map((r) => r[1]))
    const scope = pick(SCOPES), mode = pick(MODES), discount = pick(DISCOUNTS)
    const products = [], perDay = {}
    for (const name of ['Messages', 'Verify', 'Lookup'].slice(0, 1 + Math.floor(rand() * 3))) {
      perDay[name] = Math.round(10 ** (3 + rand() * 3))
      const span = scope === 'per_day' ? perDay[name] : scope === 'per_region' ? perDay[name] * days / regs.length : perDay[name] * days
      const tiers = []; let from = 0, list = Math.round((1 + rand() * 39) * 100) / 100
      const k = Math.floor(rand() * 4)
      for (let i = 0; i < k; i++) {
        const to = nice(from + span * (0.15 + rand() * 0.6) / (k + 1)); if (to <= from) break
        tiers.push({ from, to, list }); from = to; list = Math.max(0.01, Math.round(list * (0.6 + rand() * 0.35) * 100) / 100)
      }
      tiers.push({ from, to: null, list })
      products.push({ name, tiers })
    }
    const terms = { vendor: 'Random Vendor', name: `random ${run}`, currency: 'USD', discount_pct: discount, unit_size: 1000, tier_scope: scope, tier_mode: mode, products }
    const lines = []
    for (let d = 1; d <= days; d++) {
      const date = `2026-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      for (const p of products) for (const [region, share] of regs) lines.push({ line: lines.length + 1, date, product: p.name, region, qty: Math.max(1, Math.round(perDay[p.name] * share / shareSum * (0.6 + rand() * 0.8))) })
    }
    const contractOf = () => ({ scope, mode, discount })
    const contract = rate(terms, lines, contractOf)
    const kinds = ['scope', 'mode', 'discount']
    let plantedRule = null, from = null, only = null, minimumBasis = null
    if (rand() < 0.35) {
      const net = sum(contract)
      terms.minimum = { monthly: nice(net * (0.9 + rand() * 0.3)), line: 'Monthly minimum shortfall', basis: pick(['list', 'net']) }
      kinds.push('minimum')
    }
    if (rand() < 0.8) {
      const kind = pick(kinds); t.planted++
      if (kind === 'minimum') minimumBasis = pick(['list', 'net', 'billed', 'full'].filter((b) => b !== terms.minimum.basis))
      else {
        plantedRule = { scope, mode, discount }
        if (kind === 'scope') plantedRule.scope = pick(SCOPES.filter((x) => x !== scope))
        if (kind === 'mode') plantedRule.mode = pick(MODES.filter((x) => x !== mode))
        if (kind === 'discount') plantedRule.discount = pick(DISCOUNTS.filter((x) => x !== discount))
        from = rand() < 0.5 ? lines[0].date : lines[Math.floor(rand() * lines.length)].date
        only = rand() < 0.5 ? null : pick(products).name
      }
    }
    const billedRule = (l) => (plantedRule && l.date >= from && (!only || l.product === only) ? plantedRule : contractOf())
    const billed = rate(terms, lines, billedRule)
    const p = lines.map((l, i) => ({ ...l, amount: billed[i] }))
    let trueUp = null
    if (terms.minimum) {
      const m = terms.minimum
      const u = { list: round2(sum(rate(terms, lines, () => ({ scope, mode, discount: 0 }), true))), net: round2(sum(contract)), billed: round2(sum(billed)) }
      const by = (b) => round2(b === 'full' ? m.monthly : Math.max(0, m.monthly - u[b]))
      const amount = by(minimumBasis ?? m.basis)
      if (amount > 0) { trueUp = { line: lines.length + 1, amount, expected: by(m.basis), by }; p.push({ line: trueUp.line, date: lines[lines.length - 1].date, product: m.line, region: '', qty: 1, amount }) }
    }
    const t0 = Date.now()
    const { data, error } = await backend.rpc('check_invoice', { p_terms: terms, p_lines: p })
    t.ms.push(Date.now() - t0)
    if (error) { console.error(`run ${run}`, error); process.exit(1) }
    t.months++
    const byRule = new Map()
    const amountUnder = (r) => { const k = `${r.scope}|${r.mode}|${r.discount}`; if (!byRule.has(k)) byRule.set(k, rate(terms, lines, () => r)); return byRule.get(k) }
    let visible = false, bad = 0
    for (const [line, , , , , , expected, status, sc, disc, md] of data.lines) {
      if (trueUp && line === trueUp.line) {
        t.minimums++
        const r = data.minimums?.[0]
        const ok = trueUp.amount === trueUp.expected ? status === 'contract'
          : status === 'minimum' && r && trueUp.by(r.basis) === trueUp.amount && Math.abs(Number(r.expected) - trueUp.expected) < 0.001
        if (ok) t.minimumOk++; else { bad++; console.log(`   run ${run} minimum`, { status, got: r, trueUp: { ...trueUp, by: undefined }, minimum: terms.minimum, planted: minimumBasis }) }
        if (trueUp.amount !== trueUp.expected) visible = true
        continue
      }
      const i = line - 1; t.lines++
      if (Math.abs(Number(expected) - contract[i]) > 0.001) { t.priceDiff++; bad++; if (t.priceDiff <= 3) console.log(`   run ${run} line ${line} order form price`, { sql: expected, here: contract[i], qty: lines[i].qty, terms: JSON.stringify(terms.products.find((x) => x.name === lines[i].product)), scope, mode, discount }) }
      if (Math.abs(billed[i] - contract[i]) > 0.001) {
        visible = true; t.off++
        const r = billedRule(lines[i])
        if (status === 'rule' && sc === r.scope && md === r.mode && Number(disc) === r.discount) t.exact++
        else if (status === 'rule' && Math.abs(amountUnder({ scope: sc, mode: md, discount: Number(disc) })[i] - billed[i]) < 0.001) t.alias++
        else { t.missed++; bad++; if (bad <= 2) console.log(`   run ${run} line ${line}`, { status, sc, md, disc, planted: r, billed: billed[i], contract: contract[i] }) }
      } else {
        t.clean++
        if (status !== 'contract') { t.falseFlags++; bad++; if (bad <= 2) console.log(`   run ${run} line ${line} flagged`, { status, sc, md, disc }) }
      }
    }
    if (visible) t.visible++
    failed += bad
  }
  t.ms.sort((a, b) => a - b)
  console.log(`${t.months} random months, ${t.planted} with a planted mistake (${t.visible} that changed at least one amount)`)
  console.log(`${t.lines} usage lines: ${t.off} billed differently from the order form, ${t.exact} attributed to the planted rule, ${t.alias} to another rule with the same cents, ${t.missed} missed`)
  console.log(`${t.clean} lines billed as the order form says: ${t.falseFlags} flagged; ${t.priceDiff} order form amounts differ from this script's`)
  console.log(`${t.minimums} minimum shortfall lines: ${t.minimumOk} read correctly`)
  console.log(`check_invoice: median ${t.ms[t.ms.length >> 1]} ms, slowest ${t.ms[t.ms.length - 1]} ms`)
}
