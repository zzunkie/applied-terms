import { Fragment, useMemo, useState } from 'react'
import {
  allMatch, asPriceChange, cap, contractRule, count, describeRule, MEASURE_LABEL, MEASURE_TEXT, MODE_LONG, usageOn, versus, monthName, money, pct, priceChangeText, SCOPE_LONG, SCOPE_TEXT, shortDate, summaryText, TOTAL_TEXT, totals,
  type CheckedInvoice, type Finding, type LineResult, type MinimumCheck, type Mode, type Rule, type Scope, type Terms,
} from './lib/app'

const RULE_COLORS = ['var(--rule-1)', 'var(--rule-2)', 'var(--rule-3)', 'var(--rule-4)']
const MINIMUM_COLOR = 'var(--rule-4)'
/** Shortfall lines billed differently from the order form. */
const offMinimums = (inv: CheckedInvoice) => (inv.report.minimums ?? []).filter((m) => m.basis !== m.contract_basis)
const ruleKey = (scope: Scope | null, mode: Mode | null | undefined, disc: number | null) => `${scope}|${mode ?? 'graduated'}|${Number(disc)}`
// One color and one label per rule found, in the order rules first appear.
type Legend = Map<string, { color: string; label: string }>

type Props = { terms: Terms; invoices: CheckedInvoice[] }

/** Everything the check found across a contract's invoices. */
export function ReportView({ terms, invoices }: Props) {
  const cur = terms.currency || 'USD'
  const legend = useMemo(() => {
    const m: Legend = new Map()
    for (const inv of invoices) for (const f of inv.report.findings) {
      const k = ruleKey(f.scope, f.mode, f.discount)
      if (!m.has(k)) m.set(k, { color: RULE_COLORS[m.size % RULE_COLORS.length], label: cap(describeRule(f, contractRule(terms, f.product))) })
    }
    return m
  }, [terms, invoices])

  return (
    <>
      <p className="headline">{summaryText(invoices, cur)}</p>

      <Strip terms={terms} invoices={invoices} legend={legend} />

      <section className="findings">
        {invoices.map((inv) => (
          <Fragment key={inv.number}>
            <h2>{inv.number}{inv.report.summary.first_date && <span className="muted"> · {monthName(inv.report.summary.first_date)}</span>}</h2>
            {inv.report.findings.length === 0 && offMinimums(inv).length === 0
              ? <p className={allMatch([inv]) ? 'ok' : undefined}>{matchText(inv)}</p>
              : [...inv.report.findings].sort((a, b) => Math.abs(Number(b.over)) - Math.abs(Number(a.over))).map((f) => (
                <FindingView key={ruleKey(f.scope, f.mode, f.discount) + f.product} f={f} contract={contractRule(terms, f.product)} cur={cur}
                  unit={unitOf(terms, f.product)} color={legend.get(ruleKey(f.scope, f.mode, f.discount))!.color} />
              ))}
            {offMinimums(inv).map((m) => <MinimumView key={m.line} m={m} terms={terms} cur={cur} hasFindings={inv.report.findings.length > 0} />)}
          </Fragment>
        ))}
      </section>

      <LineTable terms={terms} invoices={invoices} cur={cur} legend={legend} />
    </>
  )
}

/** An invoice with nothing billed under another rule: all lines match, or no rule reproduces the rest. */
function matchText({ report: { summary: s } }: CheckedInvoice) {
  if (s.contract === s.lines) return s.lines === 1 ? 'The one line matches the order form.' : `All ${count(s.lines)} lines match the order form.`
  const rest = s.lines - s.contract
  return `${count(s.contract)} of ${count(s.lines)} lines match the order form; no rule reproduces the other ${rest === 1 ? 'one' : count(rest)}.`
}

function minimumOf(invoices: CheckedInvoice[], invoice: string | undefined, line: number) {
  return invoices.find((i) => i.number === invoice)?.report.minimums?.find((m) => m.line === line)
}

function unitOf(terms: Terms, product: string) {
  return terms.products.find((p) => p.name === product)?.unit ?? 'units'
}

/** How one side of a line was priced, in words: what the tier depended on and the result. */
function pricedAs(r: Required<Rule>, before: number, total: number, unit: string) {
  return r.mode === 'volume'
    ? <>with {TOTAL_TEXT[r.scope]} at {count(total)} {unit}, every unit is priced at the tier that total reaches</>
    : <>counted {SCOPE_TEXT[r.scope]}, {count(before)} {unit} came before it</>
}

function FindingView({ f, contract, cur, unit, color }: { f: Finding; contract: Required<Rule>; cur: string; unit: string; color: string }) {
  const rule = { scope: f.scope, mode: f.mode ?? 'graduated', discount: Number(f.discount) }
  const scopeDiffers = rule.scope !== contract.scope
  const modeDiffers = rule.mode !== contract.mode
  const discDiffers = rule.discount !== contract.discount
  const p = f.parting_line
  const r = f.rival
  const change = discDiffers ? asPriceChange(rule.discount, contract.discount) : null
  const how = (x: Required<Rule>, withMode: boolean) => [SCOPE_LONG[x.scope], withMode && MODE_LONG[x.mode]].filter(Boolean).join(' and ')
  return (
    <article className="finding" style={{ borderColor: color }}>
      <h3>{f.product}, {shortDate(f.first_date)} to {shortDate(f.last_date)}: {describeRule(rule, contract)}</h3>
      <p className="figures">
        {count(f.lines)} lines · billed {money(f.billed, cur)} · <strong>{versus(Number(f.over), cur)}</strong>
      </p>
      <p>
        The order form gives {pct(contract.discount)} off list, with {how(contract, modeDiffers || contract.mode === 'volume')}.
        {' '}These lines reproduce to the cent only with {[scopeDiffers && SCOPE_LONG[rule.scope], modeDiffers && MODE_LONG[rule.mode], discDiffers && `${pct(rule.discount)} off list`].filter(Boolean).join(', and ')}.
        {change !== null && <> The same amounts also come from {priceChangeText(change, contract.discount)}, so a list price {change > 0 ? 'increase' : 'cut'} would bill exactly these amounts.</>}
      </p>
      {p && (
        <p>
          <span className="label">Where it starts:</span> line {p.line}, {shortDate(p.date)}{p.region && `, ${p.region}`}, {count(p.qty)} {unit}, billed {money(p.billed, cur)}.
          {scopeDiffers || modeDiffers
            ? <> Under the order form, {pricedAs(contract, p.contract_before, p.contract_total, unit)}, so the price is {money(p.contract_amount, cur)}. Under the billed rule, {pricedAs(rule, p.rule_before, p.rule_total, unit)}, which gives {money(p.rule_amount, cur)}, the billed amount.</>
            : <> At {pct(contract.discount)} off, the order form price is {money(p.contract_amount, cur)}; at {pct(rule.discount)} off it is {money(p.rule_amount, cur)}, the billed amount.</>}
          {f.consistent_before > 0 && <> The {count(f.consistent_before)} {f.product} lines before it that month fit both rules, so the difference shows only from here.</>}
        </p>
      )}
      {r && r.ruled_out_by && (
        <p className="muted">
          <span className="label">Ruled out:</span> {cap(describeRule(r, contract))} also reproduces {count(r.lines)} of these lines.
          {' '}Line {r.ruled_out_by.line} ({shortDate(r.ruled_out_by.date)}{r.ruled_out_by.region && `, ${r.ruled_out_by.region}`}, billed {money(r.ruled_out_by.billed, cur)}) does not fit it: that rule gives {money(r.ruled_out_by.rival_amount, cur)}.
        </p>
      )}
    </article>
  )
}

/** A minimum shortfall line billed against different usage from the order form's. */
function MinimumView({ m, terms, cur, hasFindings }: { m: MinimumCheck; terms: Terms; cur: string; hasFindings: boolean }) {
  const name = terms.minimum?.line ?? 'Minimum shortfall'
  const basis = m.basis
  return (
    <article className="finding" style={{ borderColor: MINIMUM_COLOR }}>
      <h3>{name}, {monthName(m.month)}: {basis ? MEASURE_LABEL[basis] : 'not reproduced'}</h3>
      <p className="figures">1 line · billed {money(Number(m.billed), cur)} · <strong>{versus(Number(m.billed) - Number(m.expected), cur)}</strong></p>
      <p>
        The order form sets a minimum of {money(Number(m.monthly), cur)} a month in {MEASURE_TEXT[m.contract_basis]}.
        {' '}Measured that way, {monthName(m.month)} comes to {money(usageOn(m, m.contract_basis), cur)}, so {Number(m.expected) > 0 ? <>the shortfall is {money(Number(m.expected), cur)}</> : 'there is no shortfall'}.
        {' '}{basis === 'full'
          ? <>The billed {money(Number(m.billed), cur)} is the whole minimum, as if there had been no usage.</>
          : basis
            ? <>The billed {money(Number(m.billed), cur)} is the minimum less {MEASURE_TEXT[basis]}, {money(usageOn(m, basis), cur)}{basis === 'billed' && hasFindings ? ', which include the differences above' : ''}.</>
            : <>The billed {money(Number(m.billed), cur)} matches no way of measuring the shortfall the app tries.</>}
      </p>
    </article>
  )
}

/** Product × day, colored by the rule each day's lines were billed under. */
function Strip({ terms, invoices, legend }: Props & { legend: Legend }) {
  const { days, cells, products, measures } = useMemo(() => {
    const cells = new Map<string, string>() // product|date -> color
    const dates = new Set<string>()
    for (const inv of invoices) for (const [, date, product, , , , , status, scope, disc, mode] of inv.report.lines) {
      dates.add(date)
      const k = `${product}|${date}`
      if (status === 'unexplained') cells.set(k, 'var(--error)')
      else if (status === 'rule' && cells.get(k) !== 'var(--error)') cells.set(k, legend.get(ruleKey(scope, mode, disc))?.color ?? 'var(--rule-4)')
      else if (status === 'minimum') cells.set(k, MINIMUM_COLOR)
      else if (!cells.has(k)) cells.set(k, '')
    }
    const sorted = [...dates].sort()
    const days: string[] = []
    if (sorted.length) {
      for (let d = new Date(sorted[0] + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= sorted[sorted.length - 1]; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10))
    }
    // The minimum shortfall line gets its own row, filled only on the days it was billed.
    const products = [...terms.products.map((p) => p.name), terms.minimum?.line].filter((n): n is string => !!n && [...cells.keys()].some((k) => k.startsWith(n + '|')))
    const measures = [...new Set(invoices.flatMap((inv) => offMinimums(inv).map((m) => m.basis)))]
    return { days, cells, products, measures }
  }, [terms, invoices, legend])
  if (days.length === 0 || days.length > 400) return null
  return (
    <figure className="strip" aria-label="Rule applied to each product, day by day">
      <div className="strip-grid" style={{ gridTemplateColumns: `minmax(4.5rem, max-content) repeat(${days.length}, minmax(2px, 1fr))` }}>
        {products.map((p) => (
          <Fragment key={p}>
            <span className="strip-label">{p === terms.minimum?.line ? 'Minimum' : p}</span>
            {days.map((d) => {
              const c = cells.get(`${p}|${d}`)
              return <span key={d} className={c === undefined ? 'cell none' : 'cell'} style={c ? { background: c } : undefined} title={`${p}, ${shortDate(d)}`} />
            })}
          </Fragment>
        ))}
        <span />
        {days.map((d) => <span key={d} className="tick">{d.endsWith('-01') ? monthName(d).slice(0, 3) : ''}</span>)}
      </div>
      <figcaption className="legend">
        <span><i className="swatch" /> Order form rule ({pct(terms.discount_pct)} off)</span>
        {[...legend.entries()].map(([k, { color, label }]) => <span key={k}><i className="swatch" style={{ background: color }} /> {label}</span>)}
        {measures.map((b) => <span key={b ?? 'none'}><i className="swatch" style={{ background: MINIMUM_COLOR }} /> {b ? cap(MEASURE_LABEL[b]) : 'Minimum shortfall not reproduced'}</span>)}
        {[...cells.values()].includes('var(--error)') && <span><i className="swatch" style={{ background: 'var(--error)' }} /> No rule reproduces it</span>}
      </figcaption>
    </figure>
  )
}

const PAGE = 50
type Filter = 'off' | 'unexplained' | 'all'

function LineTable({ terms, invoices, cur, legend }: Props & { cur: string; legend: Legend }) {
  const [invoice, setInvoice] = useState('all')
  // Open on the lines worth a look: those billed under another rule, else those no rule reproduces.
  const [filter, setFilter] = useState<Filter>(() => {
    const t = totals(invoices)
    return t.off > 0 || t.unexplained + t.notRated === 0 ? 'off' : t.unexplained > 0 ? 'unexplained' : 'all'
  })
  const [shown, setShown] = useState(PAGE)
  const rows = useMemo(() => {
    const out: (LineResult & { invoice?: string })[] = []
    for (const inv of invoices) {
      if (invoice !== 'all' && inv.number !== invoice) continue
      for (const l of inv.report.lines) {
        const status = l[7]
        if (filter === 'off' && status !== 'rule' && status !== 'minimum') continue
        if (filter === 'unexplained' && status !== 'unexplained') continue
        out.push(Object.assign([...l] as LineResult, { invoice: inv.number }))
      }
    }
    return out
  }, [invoices, invoice, filter])
  return (
    <section className="lines">
      <h2>Invoice lines</h2>
      <div className="controls">
        <label>Invoice <select value={invoice} onChange={(e) => { setInvoice(e.target.value); setShown(PAGE) }}>
          <option value="all">All invoices</option>
          {invoices.map((i) => <option key={i.number} value={i.number}>{i.number}</option>)}
        </select></label>
        <label>Show <select value={filter} onChange={(e) => { setFilter(e.target.value as Filter); setShown(PAGE) }}>
          <option value="off">Billed under a different rule</option>
          <option value="unexplained">Not reproduced by any rule</option>
          <option value="all">All lines</option>
        </select></label>
        <span className="muted">{count(rows.length)} {rows.length === 1 ? 'line' : 'lines'}</span>
      </div>
      <div className="scroll">
        <table className="grid">
          <thead><tr>
            {invoices.length > 1 && invoice === 'all' && <th>Invoice</th>}
            <th className="num">Line</th><th>Date</th><th>Product</th><th>Region</th><th className="num">Quantity</th>
            <th className="num">Billed</th><th className="num">Order form</th><th className="num">Difference</th><th>Rule applied</th>
          </tr></thead>
          <tbody>
            {rows.slice(0, shown).map((l) => {
              const [line, date, product, region, qty, billed, expected, status, scope, disc, mode] = l
              const diff = expected === null ? null : Number(billed) - Number(expected)
              return (
                <tr key={`${l.invoice}${line}`}>
                  {invoices.length > 1 && invoice === 'all' && <td className="nowrap">{l.invoice}</td>}
                  <td className="num">{line}</td>
                  <td className="nowrap">{shortDate(date)}</td>
                  <td>{product}</td>
                  <td>{region}</td>
                  <td className="num">{count(qty)}</td>
                  <td className="num">{money(Number(billed), cur)}</td>
                  <td className="num">{expected === null ? '' : money(Number(expected), cur)}</td>
                  <td className={diff && Math.abs(diff) >= 0.005 ? 'num over' : 'num'}>{diff === null ? '' : money(diff, cur)}</td>
                  <td>
                    {status === 'rule' && <><i className="swatch" style={{ background: legend.get(ruleKey(scope, mode, disc))?.color }} /> {cap(describeRule({ scope: scope!, mode: mode ?? 'graduated', discount: disc! }, contractRule(terms, product)))}</>}
                    {status === 'minimum' && <><i className="swatch" style={{ background: MINIMUM_COLOR }} /> {cap(MEASURE_LABEL[minimumOf(invoices, l.invoice, line)?.basis ?? 'full'])}</>}
                    {status === 'contract' && <span className="muted">Order form</span>}
                    {status === 'unexplained' && <span className="error">Not reproduced</span>}
                    {status === 'not_rated' && <span className="muted">No usage</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {rows.length > shown && <button type="button" className="link more" onClick={() => setShown(shown + PAGE * 4)}>Show {count(Math.min(PAGE * 4, rows.length - shown))} more</button>}
    </section>
  )
}
