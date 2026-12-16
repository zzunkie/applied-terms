// Checks and tidies pricing terms, whether typed in the app or read from an order form by
// the /api server, into the shape check_invoice and the contracts table expect:
// {vendor, name, currency, term_start, term_end, discount_pct, unit_size, tier_scope, tier_mode,
//  products: [{name, tier_scope?, tier_mode?, tiers: [{from, to, list}]}],
//  minimum?: {monthly, line, basis}}
// tier_scope: how volume is counted to find the tier; tier_mode: graduated (each unit at the
// tier it falls in) or volume (all units at the tier the period's total reaches). A product's
// own tier_scope / tier_mode overrides the order form's. minimum: usage fees committed per
// month, the invoice line that bills a shortfall, and whether usage is measured after the
// discount (net) or at list prices (list).
// The database checks the same rules again (public.valid_terms) before saving.

export const SCOPES = ['all_regions', 'per_region', 'per_day']
export const MODES = ['graduated', 'volume']
export const BASES = ['net', 'list']

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(String(v).replace(/[$,\s]/g, '')))
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** @returns {{terms: any, problems: string[]}} */
export function checkTerms(input) {
  const problems = []
  const src = input && typeof input === 'object' ? input : {}
  const terms = {
    vendor: text(src.vendor),
    name: text(src.name),
    currency: text(src.currency, 3).toUpperCase() || 'USD',
    term_start: /^\d{4}-\d{2}-\d{2}$/.test(src.term_start ?? '') ? src.term_start : null,
    term_end: /^\d{4}-\d{2}-\d{2}$/.test(src.term_end ?? '') ? src.term_end : null,
    discount_pct: num(src.discount_pct ?? 0),
    unit_size: num(src.unit_size ?? 1),
    tier_scope: SCOPES.includes(src.tier_scope) ? src.tier_scope : 'all_regions',
    tier_mode: MODES.includes(src.tier_mode) ? src.tier_mode : 'graduated',
    products: [],
  }
  if (!terms.vendor) problems.push('Add the vendor name.')
  if (!(terms.discount_pct >= -100 && terms.discount_pct <= 100)) problems.push('The discount must be between 0% and 100%.')
  if (!(terms.unit_size > 0)) problems.push('Prices must be per a positive number of units.')
  const products = Array.isArray(src.products) ? src.products.slice(0, 50) : []
  if (products.length === 0) problems.push('Add at least one product with a price.')
  for (const p of products) {
    const name = text(p?.name)
    const tiers = (Array.isArray(p?.tiers) ? p.tiers.slice(0, 20) : [])
      .map((t) => ({ from: num(t?.from ?? 0), to: t?.to === null || t?.to === undefined || t?.to === '' ? null : num(t.to), list: num(t?.list) }))
      .sort((a, b) => a.from - b.from)
    const label = name || 'A product'
    if (!name) problems.push('Every product needs the name used on invoices.')
    if (tiers.length === 0) problems.push(`${label} has no price.`)
    // Tier boundaries as order forms write them: "0 to 2,000,000" then "2,000,001 to
    // 10,000,000" means the second tier starts once 2,000,000 are used. A missing end before
    // another tier is reported, not filled in from the next start: on a public price list whose
    // discounts start after a base-price table, that guess moved a whole tier.
    tiers.forEach((t, i) => {
      if (i === 0) return
      const prev = tiers[i - 1]
      if (prev.to !== null && t.from === prev.to + 1) t.from = prev.to
      else if (t.from > 1 && (t.from - 1) % 100 === 0) t.from -= 1
    })
    tiers.forEach((t, i) => {
      const next = tiers[i + 1]
      if (!(t.list >= 0)) problems.push(`${label}: every tier needs a list price.`)
      if (!(t.from >= 0)) problems.push(`${label}: tier starts can't be negative.`)
      if (t.to !== null && !(t.to > t.from)) problems.push(`${label}: a tier ends before it starts.`)
      if (t.to === null && next) problems.push(`${label}: only the last tier can be open-ended.`)
      if (next && t.to !== null && next.from !== t.to) problems.push(`${label}: tiers leave a gap or overlap at ${t.to.toLocaleString('en-US')}.`)
    })
    if (tiers.length && tiers[0].from !== 0) problems.push(`${label}: the first tier should start at 0.`)
    const product = { name, tiers }
    if (text(p?.unit, 40)) product.unit = text(p.unit, 40)
    // Overrides only matter for a tier ladder, and only when they differ from the order form.
    if (tiers.length > 1 && SCOPES.includes(p?.tier_scope) && p.tier_scope !== terms.tier_scope) product.tier_scope = p.tier_scope
    if (tiers.length > 1 && MODES.includes(p?.tier_mode) && p.tier_mode !== terms.tier_mode) product.tier_mode = p.tier_mode
    terms.products.push(product)
  }
  const m = src.minimum && typeof src.minimum === 'object' ? src.minimum : null
  if (m && !(m.monthly === null || m.monthly === undefined || m.monthly === '')) {
    terms.minimum = { monthly: num(m.monthly), line: text(m.line), basis: BASES.includes(m.basis) ? m.basis : 'net' }
    if (!(terms.minimum.monthly > 0)) problems.push('The monthly minimum must be a positive amount.')
    if (!terms.minimum.line) problems.push('Add the name of the invoice line that bills a minimum shortfall.')
    else if (terms.products.some((p) => p.name === terms.minimum.line)) problems.push('The minimum shortfall line needs a name of its own, not a product name.')
  }
  return { terms, problems: [...new Set(problems)] }
}
