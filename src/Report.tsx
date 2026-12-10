import { Fragment, useMemo, useState } from 'react'
import {
  cap, count, describeRule, monthName, money, pct, SCOPE_LONG, SCOPE_TEXT, shortDate, totals,
  type CheckedInvoice, type Finding, type LineResult, type Scope, type Terms,
} from './lib/app'

const RULE_COLORS = ['var(--rule-1)', 'var(--rule-2)', 'var(--rule-3)', 'var(--rule-4)']
const ruleKey = (scope: Scope | null, disc: number | null) => `${scope}|${Number(disc)}`

type Props = { terms: Terms; invoices: CheckedInvoice[] }

/** Everything the check found across a contract's invoices. */
export function ReportView({ terms, invoices }: Props) {
  const contract = { scope: terms.tier_scope, discount: Number(terms.discount_pct) }
  const t = totals(invoices)
  const cur = terms.currency || 'USD'
  // One color per rule found, in the order rules first appear.
  const colors = useMemo(() => {
    const m = new Map<string, string>()
    for (const inv of invoices) for (const f of inv.report.findings) {
      const k = ruleKey(f.scope, f.discount)
      if (!m.has(k)) m.set(k, RULE_COLORS[m.size % RULE_COLORS.length])
    }
    return m
  }, [invoices])

  return (
    <>
      <p className="headline">
        {t.off === 0
          ? `All ${count(t.lines)} lines match the order form.`
          : `${count(t.off)} of ${count(t.lines)} lines were billed under a different rule: ${money(t.over, cur)} above the order form.`}
        {t.unexplained > 0 && ` ${count(t.unexplained)} lines match no rule the app tries; they are listed below.`}
      </p>

      <Strip terms={terms} invoices={invoices} colors={colors} contract={contract} />

      <section className="findings">
        {invoices.map((inv) => (
          <Fragment key={inv.number}>
            <h2>{inv.number}{inv.report.summary.first_date && <span className="muted"> · {monthName(inv.report.summary.first_date)}</span>}</h2>
            {inv.report.findings.length === 0
              ? <p className="ok">All {count(inv.report.summary.lines)} lines match the order form.</p>
              : [...inv.report.findings].sort((a, b) => Number(b.over) - Number(a.over)).map((f) => (
                <FindingView key={`${f.product}${f.scope}${f.discount}`} f={f} contract={contract} cur={cur} unit={unitOf(terms, f.product)} color={colors.get(ruleKey(f.scope, f.discount))!} />
              ))}
          </Fragment>
        ))}
      </section>

      <LineTable invoices={invoices} contract={contract} cur={cur} colors={colors} />
    </>
  )
}

function unitOf(terms: Terms, product: string) {
  return terms.products.find((p) => p.name === product)?.unit ?? 'units'
}

function FindingView({ f, contract, cur, unit, color }: { f: Finding; contract: { scope: Scope; discount: number }; cur: string; unit: string; color: string }) {
  const scopeDiffers = f.scope !== contract.scope
  const discDiffers = Number(f.discount) !== contract.discount
  const p = f.parting_line
  const r = f.rival
  return (
    <article className="finding" style={{ borderColor: color }}>
      <h3>{f.product}, {shortDate(f.first_date)} to {shortDate(f.last_date)}: {describeRule(f, contract)}</h3>
      <p className="figures">
        {count(f.lines)} lines · billed {money(f.billed, cur)} · <strong>{money(f.over, cur)} above the order form</strong>
      </p>
      <p>
        The order form gives {pct(contract.discount)} off list, with {SCOPE_LONG[contract.scope]}.
        {' '}These lines reproduce to the cent only with {[scopeDiffers && SCOPE_LONG[f.scope], discDiffers && `${pct(f.discount)} off list`].filter(Boolean).join(', and ')}.
      </p>
      {p && (
        <p>
          <span className="label">Where it starts:</span> line {p.line}, {shortDate(p.date)}{p.region && `, ${p.region}`}, {count(p.qty)} {unit}, billed {money(p.billed, cur)}.
          {scopeDiffers
            ? <> Counted {SCOPE_TEXT[contract.scope]}, {count(p.contract_before)} {unit} came before it, so the order form price is {money(p.contract_amount, cur)}. Counted {SCOPE_TEXT[f.scope]}, {count(p.rule_before)} came before it, which gives {money(p.rule_amount, cur)}, the billed amount.</>
            : <> At {pct(contract.discount)} off, the order form price is {money(p.contract_amount, cur)}; at {pct(f.discount)} off it is {money(p.rule_amount, cur)}, the billed amount.</>}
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

/** Product × day, colored by the rule each day's lines were billed under. */
function Strip({ terms, invoices, colors, contract }: Props & { colors: Map<string, string>; contract: { scope: Scope; discount: number } }) {
  const { days, cells, products } = useMemo(() => {
    const cells = new Map<string, string>() // product|date -> color
    const dates = new Set<string>()
    for (const inv of invoices) for (const [, date, product, , , , , status, scope, disc] of inv.report.lines) {
      dates.add(date)
      const k = `${product}|${date}`
      if (status === 'unexplained') cells.set(k, 'var(--error)')
      else if (status === 'rule' && cells.get(k) !== 'var(--error)') cells.set(k, colors.get(ruleKey(scope, disc)) ?? 'var(--rule-4)')
      else if (!cells.has(k)) cells.set(k, '')
    }
    const sorted = [...dates].sort()
    const days: string[] = []
    if (sorted.length) {
      for (let d = new Date(sorted[0] + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= sorted[sorted.length - 1]; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10))
    }
    const products = terms.products.map((p) => p.name).filter((n) => [...cells.keys()].some((k) => k.startsWith(n + '|')))
    return { days, cells, products }
  }, [terms, invoices, colors])
  if (days.length === 0 || days.length > 400) return null
  const legend = [...colors.entries()]
  return (
    <figure className="strip" aria-label="Rule applied to each product, day by day">
      <div className="strip-grid" style={{ gridTemplateColumns: `minmax(4.5rem, max-content) repeat(${days.length}, minmax(2px, 1fr))` }}>
        {products.map((p) => (
          <Fragment key={p}>
            <span className="strip-label">{p}</span>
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
        <span><i className="swatch" /> Order form rule ({pct(contract.discount)} off, counted {SCOPE_TEXT[contract.scope]})</span>
        {legend.map(([k, color]) => {
          const [scope, disc] = k.split('|')
          return <span key={k}><i className="swatch" style={{ background: color }} /> {cap(describeRule({ scope: scope as Scope, discount: Number(disc) }, contract))}</span>
        })}
        {[...cells.values()].includes('var(--error)') && <span><i className="swatch" style={{ background: 'var(--error)' }} /> No rule reproduces it</span>}
      </figcaption>
    </figure>
  )
}

const PAGE = 50
type Filter = 'off' | 'unexplained' | 'all'

function LineTable({ invoices, contract, cur, colors }: { invoices: CheckedInvoice[]; contract: { scope: Scope; discount: number }; cur: string; colors: Map<string, string> }) {
  const [invoice, setInvoice] = useState('all')
  const [filter, setFilter] = useState<Filter>('off')
  const [shown, setShown] = useState(PAGE)
  const rows = useMemo(() => {
    const out: (LineResult & { invoice?: string })[] = []
    for (const inv of invoices) {
      if (invoice !== 'all' && inv.number !== invoice) continue
      for (const l of inv.report.lines) {
        const status = l[7]
        if (filter === 'off' && status !== 'rule') continue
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
        <span className="muted">{count(rows.length)} lines</span>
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
              const [line, date, product, region, qty, billed, expected, status, scope, disc] = l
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
                    {status === 'rule' && <><i className="swatch" style={{ background: colors.get(ruleKey(scope, disc)) }} /> {cap(describeRule({ scope: scope!, discount: disc! }, contract))}</>}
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
