import { createClient } from '@aws-amplifygen3/backend-client-js'
import type { Basis, Mode, Scope, Terms } from '../../shared/terms.mjs'

export type { Basis, Mode, Scope, Terms }
export { BASES, checkTerms, MODES, SCOPES } from '../../shared/terms.mjs'

/** How a line was priced: tier count, tier mode and discount. */
export type Rule = { scope: Scope; mode?: Mode; discount: number }

export const backend = createClient(import.meta.env.AMPLIFY_BACKEND_URL, import.meta.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY)

// One invoice line as check_invoice reads it.
export type InvoiceLine = { line: number; date: string; product: string; region: string; qty: number; amount: number }

export type Status = 'contract' | 'rule' | 'minimum' | 'unexplained' | 'not_rated'
// [line, date, product, region, qty, billed, contract amount, status, scope, discount, mode]
export type LineResult = [number, string, string, string, number, number, number | null, Status, Scope | null, number | null, Mode | null]

export type PricedLine = { line: number; date: string; region: string; qty: number; billed: number }
export type Finding = {
  product: string
  month: string
  scope: Scope
  mode: Mode
  discount: number
  lines: number
  first_date: string
  last_date: string
  billed: number
  over: number
  consistent_before: number
  parting_line: PricedLine & {
    contract_before: number; contract_total: number; contract_amount: number
    rule_before: number; rule_total: number; rule_amount: number
  } | null
  rival: {
    scope: Scope
    mode: Mode
    discount: number
    lines: number
    ruled_out_by: PricedLine & {
      rule_before: number; rule_total: number; rule_amount: number
      rival_before: number; rival_total: number; rival_amount: number
    } | null
  } | null
}
export type Report = {
  summary: {
    lines: number; contract: number; off_contract: number; unexplained: number; not_rated: number
    billed: number; expected: number; over: number; first_date: string | null; last_date: string | null
  }
  contract_rule: { scope: Scope; mode: Mode; discount: number }
  contract_rules: { product: string; scope: Scope; mode: Mode }[]
  findings: Finding[]
  /** Each minimum shortfall line, priced under the order form, with the usage it was measured against. */
  minimums?: MinimumCheck[]
  lines: LineResult[]
}
/** What a shortfall line was measured against: usage after the discount, at list prices, as billed, or none. */
export type Measure = Basis | 'billed' | 'full'
export type MinimumCheck = {
  line: number; month: string; billed: number; expected: number; monthly: number
  contract_basis: Basis; basis: Measure | null
  net: number | null; list: number | null; billed_usage: number | null
}
export type CheckedInvoice = { number: string; fileName: string; report: Report }

export async function checkInvoice(terms: Terms, lines: InvoiceLine[]): Promise<Report> {
  const { data, error } = await backend.rpc('check_invoice', { p_terms: terms, p_lines: lines })
  if (error) throw new Error(error.message)
  return data as Report
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
export function money(x: number, currency = 'USD') {
  if (currency === 'USD') return usd.format(x)
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(x)
}
export const count = (x: number) => x.toLocaleString('en-US')
const d = (s: string) => new Date(s + 'T00:00:00Z')
export const shortDate = (s: string) => d(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
export const monthName = (s: string) => d(s).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })
export const longDate = (s: string) => d(s).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
/** "$12.00 above the order form", or below when the vendor billed less. */
export function versus(over: number, cur = 'USD') {
  if (Math.abs(over) < 0.005) return 'no net difference from the order form'
  return `${money(Math.abs(over), cur)} ${over < 0 ? 'below' : 'above'} the order form`
}
export const pct = (x: number) => `${Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`

export const SCOPE_TEXT: Record<Scope, string> = {
  all_regions: 'across all regions',
  per_region: 'per region',
  per_day: 'per day',
}
export const SCOPE_LONG: Record<Scope, string> = {
  all_regions: 'tier volume counted across all regions for the month',
  per_region: 'tier volume counted separately in each region',
  per_day: 'tier volume counted from zero every day',
}

export const MODE_TEXT: Record<Mode, string> = {
  graduated: 'each unit at its own tier',
  volume: 'all units at the tier the total reaches',
}
export const MODE_LONG: Record<Mode, string> = {
  graduated: 'each unit priced at the tier it falls in',
  volume: "all units priced at the tier the period's total reaches",
}
/** What a volume-priced line's tier depends on, under each way of counting. */
export const TOTAL_TEXT: Record<Scope, string> = {
  all_regions: "the month's total across all regions",
  per_region: "the month's total in this region",
  per_day: "the day's total",
}

/** The usage a minimum is measured against, as a phrase. */
export const MEASURE_TEXT: Record<Measure, string> = {
  net: 'usage fees after the discount',
  list: 'usage at list prices',
  billed: 'usage fees as billed',
  full: 'no usage at all',
}
/** The same, as a rule label. */
export const MEASURE_LABEL: Record<Measure, string> = {
  net: 'shortfall on usage after the discount',
  list: 'shortfall on usage at list prices',
  billed: 'shortfall on usage as billed',
  full: 'the whole minimum',
}
/** The usage figure a minimum check measured, by basis. */
export const usageOn = (m: MinimumCheck, b: Measure) => Number(b === 'net' ? m.net : b === 'list' ? m.list : b === 'billed' ? m.billed_usage : 0)

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The order form's rule for one product: its own count and mode, or the order form's. */
export function contractRule(terms: Terms, product: string): Required<Rule> {
  const p = terms.products.find((x) => x.name === product)
  return { scope: p?.tier_scope ?? terms.tier_scope, mode: p?.tier_mode ?? terms.tier_mode ?? 'graduated', discount: Number(terms.discount_pct) }
}

/** The rule in plain words, compared with the contract's. */
export function describeRule(f: Rule, contract: Rule) {
  const parts: string[] = []
  if (f.scope !== contract.scope) parts.push(`tiers counted ${SCOPE_TEXT[f.scope]}`)
  if (f.mode && contract.mode && f.mode !== contract.mode) parts.push(MODE_TEXT[f.mode])
  if (Number(f.discount) !== Number(contract.discount)) parts.push(`${pct(f.discount)} off list`)
  return parts.join(', ') || 'the contract rule'
}

/**
 * A discount difference read as a list price change: how far above (or below) the order form's
 * list prices the billed amounts are at the order form's discount. Only round figures, since
 * a price increase is announced as one.
 */
export function asPriceChange(disc: number, contractDisc: number): number | null {
  if (contractDisc >= 100) return null
  const change = ((100 - disc) / (100 - contractDisc) - 1) * 100
  const round = Math.round(change * 10) / 10
  return round !== 0 && Math.abs(change - round) < 1e-9 ? round : null
}

/** "list prices 10% above the order form's with the 20% discount" */
export function priceChangeText(change: number, contractDisc: number) {
  return `list prices ${pct(Math.abs(change))} ${change > 0 ? 'above' : 'below'} the order form's with the ${pct(contractDisc)} discount`
}

export const EMPTY_TERMS: Terms = {
  vendor: '', name: '', currency: 'USD', term_start: null, term_end: null,
  discount_pct: 0, unit_size: 1000, tier_scope: 'all_regions', tier_mode: 'graduated',
  products: [{ name: '', tiers: [{ from: 0, to: null, list: 0 }] }],
}

// ---- CSV -------------------------------------------------------------------------------

// RFC 4180 fields: quotes, doubled quotes, commas and newlines inside quotes.
export function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.some((f) => f !== '')) out.push(row)
      row = []
    } else field += c
  }
  row.push(field)
  if (row.some((f) => f !== '')) out.push(row)
  return out
}

export type Field = 'date' | 'product' | 'region' | 'qty' | 'amount' | 'line' | 'invoice'
export const FIELDS: { field: Field; label: string; required: boolean; names: string[] }[] = [
  { field: 'date', label: 'Usage date', required: true, names: ['usage date', 'usage_date', 'date', 'day', 'usage start', 'period start', 'start date'] },
  { field: 'product', label: 'Product', required: true, names: ['product', 'product name', 'service', 'sku', 'item', 'meter'] },
  { field: 'qty', label: 'Quantity', required: true, names: ['quantity', 'qty', 'usage quantity', 'usage', 'units', 'volume'] },
  { field: 'amount', label: 'Amount', required: true, names: ['amount', 'line amount', 'extended amount', 'cost', 'charge', 'total', 'line total'] },
  { field: 'region', label: 'Region', required: false, names: ['region', 'location', 'zone', 'country'] },
  { field: 'line', label: 'Line number', required: false, names: ['line', 'line number', 'line no', 'line #', '#'] },
  { field: 'invoice', label: 'Invoice number', required: false, names: ['invoice number', 'invoice no', 'invoice', 'invoice id', 'invoice #'] },
]

export function guessColumns(header: string[]): Partial<Record<Field, number>> {
  const norm = header.map((h) => h.trim().toLowerCase())
  const out: Partial<Record<Field, number>> = {}
  for (const f of FIELDS) {
    for (const name of f.names) {
      const i = norm.indexOf(name)
      if (i >= 0 && !Object.values(out).includes(i)) { out[f.field] = i; break }
    }
  }
  return out
}

// A blank cell is no number, not zero.
const number = (s: string) => {
  const t = String(s).replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1')
  return t === '' ? NaN : Number(t)
}
function isoDate(s: string): string | null {
  const t = s.trim()
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
  return null
}

export type ReadInvoice = {
  lines: InvoiceLine[]
  invoiceNumber: string | null
  /** Every invoice number in the file; more than one means the file must be split first. */
  invoiceNumbers: string[]
  skipped: number
  /** The file's line numbers repeat or are missing, so lines are numbered in file order. */
  renumbered: boolean
  products: string[]
}

export function readInvoice(rows: string[][], cols: Partial<Record<Field, number>>): ReadInvoice {
  const lines: InvoiceLine[] = []
  const vendorLines: number[] = []
  const invoiceNumbers = new Set<string>()
  let skipped = 0
  rows.slice(1).forEach((r, i) => {
    const date = isoDate(r[cols.date!] ?? '')
    const qty = number(r[cols.qty!] ?? '')
    const amount = number(r[cols.amount!] ?? '')
    const product = (r[cols.product!] ?? '').trim()
    if (!date || !product || !Number.isFinite(qty) || !Number.isFinite(amount)) { skipped++; return }
    vendorLines.push(cols.line !== undefined ? number(r[cols.line] ?? '') : NaN)
    lines.push({ line: i + 1, date, product, region: cols.region !== undefined ? (r[cols.region] ?? '').trim() : '', qty, amount })
    const inv = cols.invoice !== undefined ? (r[cols.invoice] ?? '').trim() : ''
    if (inv) invoiceNumbers.add(inv)
  })
  // The check needs one number per line: the vendor's when each line has its own, else the file order.
  const usable = vendorLines.every(Number.isInteger) && new Set(vendorLines).size === vendorLines.length
  if (usable) lines.forEach((l, i) => { l.line = vendorLines[i] })
  return {
    lines, invoiceNumber: [...invoiceNumbers][0] ?? null, invoiceNumbers: [...invoiceNumbers], skipped,
    renumbered: cols.line !== undefined && lines.length > 0 && !usable,
    products: [...new Set(lines.map((l) => l.product))],
  }
}

// ---- Sample ----------------------------------------------------------------------------

export const SAMPLE_INVOICES = ['invoice-2026-01.csv', 'invoice-2026-02.csv', 'invoice-2026-03.csv']

export type Sample = { terms: Terms & { customer: string; order_form: string }; invoices: CheckedInvoice[] }

const sampleTerms = () => fetch('./sample/terms.json').then((r) => r.json())

/**
 * The sample with the reports saved by `npm run check-sample -- --save`. A backend nobody has used
 * for a few minutes sleeps, and its first check takes about 9 seconds, so the sample opens on these
 * while loadSample checks the invoices again.
 */
export async function savedSample(): Promise<Sample> {
  const [terms, reports] = await Promise.all([sampleTerms(), fetch('./sample/reports.json').then((r) => r.json())])
  return { terms: { ...terms, name: terms.order_form }, invoices: reports }
}

export async function loadSample(): Promise<Sample> {
  const terms = await sampleTerms()
  const invoices = await Promise.all(SAMPLE_INVOICES.map(async (fileName) => {
    const rows = parseCsv(await fetch(`./sample/${fileName}`).then((r) => r.text()))
    const read = readInvoice(rows, guessColumns(rows[0]))
    const report = await checkInvoice(terms, read.lines)
    return { number: read.invoiceNumber ?? fileName, fileName, report }
  }))
  return { terms: { ...terms, name: terms.order_form }, invoices }
}

export function totals(invoices: CheckedInvoice[]) {
  const t = {
    lines: 0, contract: 0, off: 0, unexplained: 0, notRated: 0, billed: 0, expected: 0, over: 0,
    /** Billed and order form amounts of the lines no rule reproduces; unpriced counts those without an order form amount. */
    unexplainedBilled: 0, unexplainedExpected: 0, unexplainedUnpriced: 0,
    notRatedBilled: 0,
  }
  for (const i of invoices) {
    const s = i.report.summary
    t.lines += s.lines
    t.contract += s.contract
    t.off += s.off_contract
    t.unexplained += s.unexplained
    t.notRated += s.not_rated
    t.billed += Number(s.billed)
    t.expected += Number(s.expected)
    t.over += Number(s.over)
    for (const l of i.report.lines) {
      if (l[7] === 'unexplained') {
        t.unexplainedBilled += Number(l[5])
        if (l[6] === null) t.unexplainedUnpriced++
        else t.unexplainedExpected += Number(l[6])
      } else if (l[7] === 'not_rated') t.notRatedBilled += Number(l[5])
    }
  }
  return t
}

/** True only when every line was billed under the order form. */
export const allMatch = (invoices: CheckedInvoice[]) => invoices.every((i) => i.report.summary.contract === i.report.summary.lines)

/** What the check found, in sentences: lines billed under another rule, lines no rule reproduces, lines with no usage. */
export function summaryText(invoices: CheckedInvoice[], cur = 'USD') {
  const t = totals(invoices)
  const out: string[] = []
  if (allMatch(invoices)) out.push(t.lines === 1 ? 'The one line matches the order form.' : `All ${count(t.lines)} lines match the order form.`)
  else if (t.off > 0) out.push(`${count(t.off)} of ${count(t.lines)} lines ${t.off === 1 ? 'was' : 'were'} billed under a different rule: ${versus(t.over, cur)}.`)
  else out.push(`${count(t.contract)} of ${count(t.lines)} lines match the order form.`)
  if (t.unexplained > 0) {
    const what = t.unexplained === 1 ? 'one charge' : `${count(t.unexplained)} charges`
    out.push(t.unexplainedUnpriced > 0
      ? `We couldn't explain ${what}, billed at ${money(t.unexplainedBilled, cur)}.`
      : `We couldn't explain ${what}. The invoice shows ${money(t.unexplainedBilled, cur)} and the order form gives ${money(t.unexplainedExpected, cur)}.`)
  }
  if (t.notRated > 0) {
    out.push(t.notRated === 1
      ? `One line bills ${money(t.notRatedBilled, cur)} with no usage quantity, so no rule can price it.`
      : `${count(t.notRated)} lines bill ${money(t.notRatedBilled, cur)} with no usage quantity, so no rule can price them.`)
  }
  return out.join(' ')
}

/** One invoice in a list: its line count and what did not match. */
export function invoiceSummary(s: Report['summary'], cur = 'USD') {
  const parts = [
    s.off_contract > 0 && `${count(s.off_contract)} billed under a different rule (${money(Number(s.over), cur)})`,
    s.unexplained > 0 && `${count(s.unexplained)} not reproduced`,
    s.not_rated > 0 && `${count(s.not_rated)} with no usage`,
  ].filter(Boolean)
  return `${count(s.lines)} ${s.lines === 1 ? 'line' : 'lines'}, ${parts.length ? parts.join(', ') : 'all match'}`
}
