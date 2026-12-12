import { asPriceChange, contractRule, describeRule, MEASURE_TEXT, MODE_LONG, money, monthName, pct, priceChangeText, SCOPE_LONG, shortDate, usageOn, type Basis, type CheckedInvoice, type Measure, type Mode, type Rule, type Scope, type Terms } from './app'

// A correction request: what the user sends the vendor, frozen when it is created.
// [invoice, line, date, product, region, qty, billed, order form amount, scope, discount, mode];
// scope and discount are null on a minimum shortfall line.
export type RequestLine = [string, number, string, string, string, number, number, number, Scope | null, number | null, Mode?]
export type RequestItem = {
  scope: Scope
  mode?: Mode
  discount: number
  /** The order form's rule for these products, when it differs from contract_rule. */
  contract?: Rule
  products: string[]
  invoices: string[]
  first_date: string
  last_date: string
  lines: number
  billed: number
  expected: number
  over: number
}
/** A minimum shortfall line billed against different usage from the order form's. */
export type MinimumItem = {
  invoice: string; line: number; month: string; basis: Measure | null; contract_basis: Basis
  monthly: number; billed: number; expected: number; over: number; usage: number; contract_usage: number
}
export type Snapshot = {
  vendor: string
  customer: string | null
  contract_name: string
  currency: string
  contract_rule: { scope: Scope; mode?: Mode; discount: number }
  items: RequestItem[]
  minimum_line?: string
  minimums?: MinimumItem[]
  total_over: number
  letter: string
  lines: RequestLine[]
}

const priceNote = (disc: number, contractDisc: number) => {
  const change = asPriceChange(disc, contractDisc)
  return change === null ? '' : ` (the same amounts as ${priceChangeText(change, contractDisc)})`
}
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const round2 = (x: number) => Math.round(x * 100) / 100

export function buildRequest(terms: Terms, invoices: CheckedInvoice[], customer: string | null): Snapshot | null {
  const contract = { scope: terms.tier_scope, mode: terms.tier_mode ?? 'graduated', discount: Number(terms.discount_pct) }
  const byRule = new Map<string, RequestItem>()
  const lines: RequestLine[] = []
  const ruleKey = (r: Rule) => `${r.scope}|${r.mode ?? 'graduated'}|${Number(r.discount)}`
  const keyOf = (product: string, scope: Scope, mode: Mode, disc: number) => `${ruleKey(contractRule(terms, product))}>${ruleKey({ scope, mode, discount: disc })}`
  for (const inv of invoices) {
    for (const [line, date, product, region, qty, billed, expected, status, scope, disc, m] of inv.report.lines) {
      if (status !== 'rule' || scope === null || disc === null || expected === null) continue
      const mode = m ?? 'graduated'
      lines.push([inv.number, line, date, product, region, qty, Number(billed), Number(expected), scope, Number(disc), mode])
      const key = keyOf(product, scope, mode, Number(disc))
      const own = contractRule(terms, product)
      const item = byRule.get(key) ?? {
        scope, mode, discount: Number(disc), ...(ruleKey(own) !== ruleKey(contract) ? { contract: own } : {}),
        products: [], invoices: [], first_date: date, last_date: date, lines: 0, billed: 0, expected: 0, over: 0,
      }
      if (!item.products.includes(product)) item.products.push(product)
      if (!item.invoices.includes(inv.number)) item.invoices.push(inv.number)
      if (date < item.first_date) item.first_date = date
      if (date > item.last_date) item.last_date = date
      item.lines++
      item.billed += Number(billed)
      item.expected += Number(expected)
      item.over += Number(billed) - Number(expected)
      byRule.set(key, item)
    }
  }
  // Every rule and shortfall billed differently goes in, below the order form as well as above,
  // so an overcharge on usage offset by a smaller shortfall line nets out as it does on the invoice.
  const items = [...byRule.values()]
    .map((i) => ({ ...i, billed: round2(i.billed), expected: round2(i.expected), over: round2(i.over) }))
    .sort((a, b) => a.first_date.localeCompare(b.first_date))
  const minimums: MinimumItem[] = []
  for (const inv of invoices) for (const m of inv.report.minimums ?? []) {
    const over = round2(Number(m.billed) - Number(m.expected))
    if (m.basis === m.contract_basis || over === 0) continue
    minimums.push({
      invoice: inv.number, line: m.line, month: m.month, basis: m.basis, contract_basis: m.contract_basis, monthly: Number(m.monthly),
      billed: Number(m.billed), expected: Number(m.expected), over, usage: m.basis ? usageOn(m, m.basis) : 0, contract_usage: usageOn(m, m.contract_basis),
    })
    const l = inv.report.lines.find((x) => x[0] === m.line)
    if (l) lines.push([inv.number, l[0], l[1], l[2], l[3], Number(l[4]), Number(l[5]), Number(m.expected), null, null])
  }
  if (lines.length === 0) return null
  lines.sort((a, b) => a[2].localeCompare(b[2]) || a[0].localeCompare(b[0]) || a[1] - b[1])
  // The sum of the listed lines' differences, as the downloaded CSV adds them up.
  const total = round2(lines.reduce((s, l) => s + l[6] - l[7], 0))
  const cur = terms.currency || 'USD'
  const checked = invoices.map((i) => i.number)

  // [date it starts, text], put in date order once the minimum bullets are added.
  const bullets: [string, string][] = items.map((i) => {
    const c = contractRule(terms, i.products[0])
    const what = describeRule(i, c)
    const instead = [
      i.scope !== c.scope ? `tier volume was counted ${i.scope === 'per_region' ? 'separately in each region' : i.scope === 'per_day' ? 'from zero every day' : 'across all regions'}` : null,
      i.mode && i.mode !== c.mode ? (i.mode === 'volume' ? "every unit was priced at the tier the period's total reached" : 'each unit was priced at the tier it fell in') : null,
      Number(i.discount) !== c.discount ? `${pct(i.discount)} off list was applied instead of ${pct(c.discount)}${priceNote(Number(i.discount), c.discount)}` : null,
    ].filter(Boolean).join(', and ')
    return [i.first_date, `- ${list(i.products)}, ${shortDate(i.first_date)} to ${shortDate(i.last_date)} (${list(i.invoices)}, ${i.lines.toLocaleString('en-US')} lines): ${instead || what}. ` +
      `Billed ${money(i.billed, cur)}; under the order form ${money(i.expected, cur)}; difference ${money(i.over, cur)}.`]
  })

  const minimumLine = terms.minimum?.line ?? 'Minimum shortfall'
  for (const m of minimums) {
    const what = m.basis === 'full'
      ? `the whole ${money(m.monthly, cur)} minimum was billed, although ${MEASURE_TEXT[m.contract_basis]} came to ${money(m.contract_usage, cur)}`
      : m.basis
        ? `the shortfall below the ${money(m.monthly, cur)} monthly minimum was measured on ${MEASURE_TEXT[m.basis]} (${money(m.usage, cur)}) instead of ${MEASURE_TEXT[m.contract_basis]} (${money(m.contract_usage, cur)})`
        : `the shortfall below the ${money(m.monthly, cur)} monthly minimum does not match the order form`
    bullets.push([m.month, `- ${minimumLine}, ${monthName(m.month)} (${m.invoice}): ${what}. Billed ${money(m.billed, cur)}; under the order form ${money(m.expected, cur)}; difference ${money(m.over, cur)}.`])
  }
  const minimumTerm = minimums.length && terms.minimum ? `, and a minimum of ${money(terms.minimum.monthly, cur)} a month in ${MEASURE_TEXT[terms.minimum.basis]}` : ''

  const letter = [
    `Subject: Billing correction, ${terms.name}`,
    '',
    `Hello ${terms.vendor} billing team,`,
    '',
    `${terms.name} sets our usage pricing at ${pct(contract.discount)} off list prices, with ${SCOPE_LONG[contract.scope]}${contract.mode === 'volume' || items.some((i) => i.mode && i.mode !== contractRule(terms, i.products[0]).mode) ? ` and ${MODE_LONG[contract.mode]}` : ''}${minimumTerm}. ` +
      `We re-priced every line of ${list(checked)} against these terms, and ${lines.length === 1 ? 'one line was' : `${lines.length.toLocaleString('en-US')} lines were`} billed under a different rule:`,
    '',
    ...bullets.sort((a, b) => a[0].localeCompare(b[0])).map(([, text]) => text),
    '',
    `${total > 0
      ? `The total difference is ${money(total, cur)} above the order form.`
      : total < 0
        ? `Taken together, these lines come to ${money(-total, cur)} below the order form.`
        : 'Taken together, these differences cancel out, so the total billed matches the order form.'} ` +
      'Each affected line, with the amount billed and the amount under the order form, is listed at the link below.',
    '',
    total > 0
      ? `Please confirm, and issue a credit or corrected invoices for ${money(total, cur)}. Please also let us know when future invoices will be rated under the order form.`
      : 'Please confirm how these lines were rated, and let us know when future invoices will be rated under the order form.',
    '',
    customer ? `Thank you,\n${customer}` : 'Thank you,',
  ].join('\n')

  return {
    vendor: terms.vendor, customer, contract_name: terms.name, currency: cur, contract_rule: contract,
    items, ...(minimums.length ? { minimum_line: minimumLine, minimums } : {}), total_over: total, letter, lines,
  }
}

export function downloadCsv(snapshot: Snapshot) {
  const head = ['Invoice', 'Line', 'Usage Date', 'Product', 'Region', 'Quantity', 'Billed', 'Order Form Amount', 'Difference']
  const rows = snapshot.lines.map(([inv, line, date, product, region, qty, billed, expected]) =>
    [inv, line, date, product, region, qty, billed.toFixed(2), expected.toFixed(2), (billed - expected).toFixed(2)])
  const esc = (v: unknown) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
  const blob = new Blob([[head, ...rows].map((r) => r.map(esc).join(',')).join('\n') + '\n'], { type: 'text/csv' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${snapshot.contract_name.replace(/[^\w.-]+/g, '-')}-affected-lines.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}
