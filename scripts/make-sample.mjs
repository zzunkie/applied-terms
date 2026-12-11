// Builds the demo workspace: a fictional usage-based API vendor (Kestrel Relay), its order
// form with Fernhill Logistics, and three monthly invoices exported as line-item CSVs.
//
// The invoices are rated the way a vendor billing system would rate them: lines in invoice
// order, each line's quantity placed on the tier ladder by a running monthly count, list
// price per tier, a discount, rounded to the cent per line. Three billing mistakes are planted:
//   - January: the monthly minimum shortfall is measured on usage fees after the discount,
//     while the order form counts usage at list prices (so nothing is owed).
//   - February, Messages: the running count is kept per region instead of across regions,
//     so most volume stays in the first (most expensive) tier.
//   - From March 14: every product is discounted 12% instead of the contracted 20%.
// The rule used for each line goes to scripts/answer-key.json (not published), so the app's
// SQL can be checked against what was planted.
//
// Run: node scripts/make-sample.mjs   (then scripts/print-order-form.sh for the PDF)

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public', 'sample')
mkdirSync(out, { recursive: true })

// Deterministic random numbers (mulberry32) so the sample is the same on every run.
let seed = 20260101
function rand() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export const terms = {
  vendor: 'Kestrel Relay, Inc.',
  customer: 'Fernhill Logistics LLC',
  order_form: 'KR-OF-2026-0147',
  term_start: '2026-01-01',
  term_end: '2026-12-31',
  currency: 'USD',
  discount_pct: 20,
  unit_size: 1000,
  tier_scope: 'all_regions', // tiers count aggregate monthly usage across all regions
  tier_mode: 'graduated', // each tier's price applies to the units within that tier
  renewal_cap_pct: 5,
  // Usage counts toward the monthly minimum at list prices; a shortfall is billed on its own line.
  minimum: { monthly: 45000, line: 'Monthly minimum shortfall', basis: 'list' },
  products: [
    { name: 'Messages', unit: 'messages', tiers: [
      { from: 0, to: 2_000_000, list: 4.0 },
      { from: 2_000_000, to: 10_000_000, list: 3.2 },
      { from: 10_000_000, to: null, list: 2.4 },
    ] },
    { name: 'Verify', unit: 'verifications', tiers: [{ from: 0, to: null, list: 30.0 }] },
    { name: 'Lookup', unit: 'lookups', tiers: [{ from: 0, to: null, list: 5.0 }] },
  ],
}

const regions = [
  ['us-east', 0.26], ['us-west', 0.14], ['eu-west', 0.16], ['eu-central', 0.10],
  ['ap-southeast', 0.10], ['ap-northeast', 0.10], ['sa-east', 0.07], ['ca-central', 0.07],
]
// Average daily volume across all regions.
const daily = { Messages: 420_000, Verify: 12_000, Lookup: 24_000 }

// List amount for `qty` units placed after `before` units on a tier ladder.
export function listAmount(tiers, before, qty, unitSize) {
  let total = 0
  for (const t of tiers) {
    const lo = Math.max(before, t.from)
    const hi = Math.min(before + qty, t.to ?? Infinity)
    if (hi > lo) total += ((hi - lo) * t.list) / unitSize
  }
  return total
}

const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100

function days(month) {
  const out = []
  const d = new Date(Date.UTC(2026, month - 1, 1))
  while (d.getUTCMonth() === month - 1) {
    out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

// How the vendor's billing system rated a line (the planted mistakes).
function billingRule(month, date, product) {
  const discount = date >= '2026-03-14' ? 12 : 20
  const scope = month === 2 && product === 'Messages' ? 'per_region' : 'all_regions'
  return { scope, discount }
}

const answer = []
const header = ['Invoice Number', 'Invoice Date', 'Line', 'Usage Date', 'Product', 'Region',
  'Description', 'Quantity', 'Unit', 'Unit Price (per 1,000)', 'Amount', 'Currency']
const csvField = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))

const summary = []
for (const month of [1, 2, 3]) {
  const invoice = `KR-INV-2026-${String(month).padStart(2, '0')}-0147`
  const invoiceDate = new Date(Date.UTC(2026, month, 3)).toISOString().slice(0, 10)
  const counts = new Map() // running count per scope key
  const rows = [header]
  let line = 0
  let billed = 0
  let contract = 0
  let list = 0 // usage at list prices under the order form's tier rule
  for (const date of days(month)) {
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay()
    const dayFactor = weekday === 0 || weekday === 6 ? 0.72 : 1.1
    for (const product of terms.products) {
      for (const [region, share] of regions) {
        line++
        const noise = 0.85 + rand() * 0.3
        const qty = Math.max(1, Math.round(daily[product.name] * share * dayFactor * noise))
        const rule = billingRule(month, date, product.name)
        const key = rule.scope === 'per_region' ? `${product.name}|${region}` : product.name
        const before = counts.get(key) ?? 0
        counts.set(key, before + qty)
        const amount = round2(listAmount(product.tiers, before, qty, terms.unit_size) * (1 - rule.discount / 100))
        // What the contract says this line should cost: running count across regions, 20% off.
        const cKey = `contract|${product.name}`
        const cBefore = counts.get(cKey) ?? 0
        counts.set(cKey, cBefore + qty)
        const cList = listAmount(product.tiers, cBefore, qty, terms.unit_size)
        list += cList
        const expected = round2(cList * (1 - terms.discount_pct / 100))
        billed += amount
        contract += expected
        const unitPrice = ((amount / qty) * terms.unit_size).toFixed(4)
        rows.push([invoice, invoiceDate, line, date, product.name, region,
          `${product.name} usage, ${region}, ${date}`, qty, product.unit, unitPrice, amount.toFixed(2), 'USD'])
        answer.push({ invoice, line, date, product: product.name, region, qty, amount, expected,
          scope: rule.scope, discount: rule.discount })
      }
    }
  }
  // The vendor's minimum true-up: its billing system measures usage on the fees it billed
  // (after the discount); the order form measures it at list prices.
  const { monthly, line: trueUpLine } = terms.minimum
  if (billed < monthly) {
    line++
    const date = days(month).at(-1)
    const amount = round2(monthly - billed)
    const expected = round2(Math.max(0, monthly - round2(list)))
    const monthName = new Date(date + 'T00:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    rows.push([invoice, invoiceDate, line, date, trueUpLine, '', `${trueUpLine}, ${monthName}`, 1, 'month', '', amount.toFixed(2), 'USD'])
    answer.push({ invoice, line, date, product: trueUpLine, region: '', qty: 1, amount, expected, minimum: 'net' })
    billed += amount
    contract += expected
  }
  const file = `invoice-2026-${String(month).padStart(2, '0')}.csv`
  writeFileSync(join(out, file), rows.map((r) => r.map(csvField).join(',')).join('\n') + '\n')
  summary.push({ file, lines: line, billed: round2(billed), contract: round2(contract), over: round2(billed - contract), list: round2(list) })
}

writeFileSync(join(out, 'terms.json'), JSON.stringify(terms, null, 2) + '\n')
writeFileSync(join(root, 'scripts', 'answer-key.json'), JSON.stringify(answer) + '\n')

// Order form, printed to PDF by scripts/print-order-form.sh.
const money = (x) => `$${x.toFixed(2)}`
const tierRows = terms.products.flatMap((p) => p.tiers.map((t, i) => `
      <tr><td>${i === 0 ? p.name : ''}</td><td>${t.to === null && t.from === 0 ? 'All usage' : t.to === null ? `Over ${t.from.toLocaleString('en-US')}` : `${t.from === 0 ? '0' : (t.from + 1).toLocaleString('en-US')} to ${t.to.toLocaleString('en-US')}`}</td><td>${money(t.list)}</td><td>${money(t.list * (1 - terms.discount_pct / 100))}</td></tr>`)).join('')
writeFileSync(join(out, 'order-form.html'), `<!doctype html>
<html><head><meta charset="utf-8"><title>Order Form ${terms.order_form}</title>
<style>
  body { font: 10.5pt/1.4 Helvetica, Arial, sans-serif; color: #111; margin: 0 48px; }
  @page { margin: 12mm 0; }
  h1 { font-size: 18pt; margin: 0 0 4px; } .muted { color: #555; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0 18px; }
  th, td { border: 1px solid #999; padding: 5px 8px; text-align: left; font-size: 10pt; }
  th { background: #eee; } h2 { font-size: 12pt; margin: 14px 0 4px; }
  .sig { display: flex; gap: 48px; margin-top: 16px; } .sig div { flex: 1; border-top: 1px solid #333; padding-top: 6px; font-size: 9.5pt; }
</style></head><body>
<h1>Kestrel Relay Order Form</h1>
<div class="muted">Order Form No. ${terms.order_form} &middot; Governed by the Kestrel Relay Master Subscription Agreement</div>
<h2>1. Parties and Term</h2>
<table><tr><th>Provider</th><td>${terms.vendor}</td></tr>
<tr><th>Customer</th><td>${terms.customer}</td></tr>
<tr><th>Subscription Term</th><td>January 1, 2026 to December 31, 2026</td></tr>
<tr><th>Billing</th><td>Monthly in arrears, based on metered usage. Net 30. Currency: USD.</td></tr></table>
<h2>2. Usage Pricing</h2>
<p>Prices are per 1,000 units. Customer receives a <b>20% discount</b> off the list prices below on all usage during the Subscription Term.</p>
<table><tr><th>Product</th><th>Monthly volume (units)</th><th>List price per 1,000</th><th>Customer price per 1,000</th></tr>${tierRows}
</table>
<p>Message volume tiers are calculated on aggregate monthly usage across all regions and are reset on the first day of each calendar month. Each tier's price applies only to the units within that tier. Verify and Lookup are priced at a single rate.</p>
<h2>3. Minimum Commitment</h2>
<p>Customer commits to usage of at least <b>$45,000 per calendar month</b>. Usage counts toward this minimum at the list prices in Section 2, before the Customer discount. If usage in a month is below the minimum, Provider will invoice the difference on that month's invoice as a "Monthly minimum shortfall" line.</p>
<h2>4. Renewal</h2>
<p>Upon renewal, increases to the customer prices above shall not exceed 5% over the prices in effect during the prior term.</p>
<h2>5. Invoices and Disputes</h2>
<p>Provider will make line-item usage detail available in the billing portal. Customer may dispute charges within 90 days of the invoice date by written notice identifying the affected line items.</p>
<div class="sig"><div>For Kestrel Relay, Inc.<br>Name / Title / Date</div><div>For Fernhill Logistics LLC<br>Name / Title / Date</div></div>
<p class="muted" style="margin-top:8px;font-size:9pt">Sample document for the Applied Terms demo. Kestrel Relay and Fernhill Logistics are fictional.</p>
</body></html>
`)

console.table(summary)
