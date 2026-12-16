import { Fragment } from 'react'
import { BASES, cap, checkTerms, count, longDate, MEASURE_TEXT, MODES, money, pct, SCOPES, type Basis, type Mode, type Scope, type Terms } from './lib/app'

/** found: false when the quote isn't in the PDF's text or doesn't state the value read from it. */
export type Evidence = { field: string; quote: string; found?: boolean }

function tierLabel(t: { from: number; to: number | null }, only: boolean) {
  if (only && t.from === 0 && t.to === null) return 'All usage'
  if (t.to === null) return `Over ${count(t.from)}`
  return `${t.from === 0 ? '0' : count(t.from + 1)} to ${count(t.to)}`
}

/** The terms as the app reads them, with the order form sentences they came from. */
export function TermsTable({ terms, evidence }: { terms: Terms; evidence?: Evidence[] }) {
  const quote = (field: string) => evidence?.find((e) => e.field === field)?.quote
  const cur = terms.currency || 'USD'
  return (
    <div className="terms">
      <dl className="facts">
        <dt>Vendor</dt><dd>{terms.vendor}</dd>
        {terms.customer && <><dt>Customer</dt><dd>{terms.customer}</dd></>}
        {terms.term_start && terms.term_end && <><dt>Term</dt><dd>{longDate(terms.term_start)} to {longDate(terms.term_end)}</dd></>}
        <dt>Discount</dt><dd>{pct(terms.discount_pct)} off list{quote('Discount') && <q>{quote('Discount')}</q>}</dd>
        <dt>Tier volume</dt><dd>Counted {SCOPE_OPTIONS[terms.tier_scope].toLowerCase()}{quote('Tier volume') && <q>{quote('Tier volume')}</q>}</dd>
        <dt>Tier pricing</dt><dd>{MODE_OPTIONS[terms.tier_mode ?? 'graduated']}{quote('Tier pricing') && <q>{quote('Tier pricing')}</q>}</dd>
        {terms.minimum && <><dt>Minimum</dt><dd>{money(terms.minimum.monthly, cur)} a month in {MEASURE_TEXT[terms.minimum.basis]}; a shortfall is billed as “{terms.minimum.line}”{quote('Minimum') && <q>{quote('Minimum')}</q>}</dd></>}
      </dl>
      <div className="scroll">
        <table className="grid">
          <thead><tr><th>Product</th><th>Monthly volume</th><th className="num">List per {count(terms.unit_size)}</th><th className="num">After discount</th></tr></thead>
          <tbody>
            {terms.products.map((p) => (
              <Fragment key={p.name}>
                {p.tiers.map((t, i) => (
                  <tr key={i}>
                    <td>{i === 0 ? p.name : i === 1 ? <ProductRule p={p} terms={terms} /> : ''}</td>
                    <td>{tierLabel(t, p.tiers.length === 1)}</td>
                    <td className="num">{money(t.list, cur)}</td>
                    <td className="num">{money(t.list * (1 - terms.discount_pct / 100), cur)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** A product's own count or pricing, where it differs from the rest of the order form. */
function ProductRule({ p, terms }: { p: Terms['products'][number]; terms: Terms }) {
  const notes = [
    p.tier_scope && p.tier_scope !== terms.tier_scope ? `Counted ${SCOPE_OPTIONS[p.tier_scope].toLowerCase()}` : null,
    p.tier_mode && p.tier_mode !== (terms.tier_mode ?? 'graduated') ? MODE_OPTIONS[p.tier_mode] : null,
  ].filter(Boolean)
  return notes.length ? <span className="muted">{notes.join('; ')}</span> : null
}

type Draft = Terms
const SCOPE_OPTIONS: Record<Scope, string> = {
  all_regions: 'Across all regions, per month',
  per_region: 'Separately in each region, per month',
  per_day: 'From zero every day',
}
const MODE_OPTIONS: Record<Mode, string> = {
  graduated: 'Graduated: each unit at the price of the tier it falls in',
  volume: 'Volume: all units at the price of the tier the total reaches',
}

/** Editable terms. Values stay as typed; checkTerms reports problems before saving. */
export function TermsEditor({ value, onChange }: { value: Draft; onChange: (t: Draft) => void }) {
  const set = (patch: Partial<Draft>) => onChange({ ...value, ...patch })
  const setProduct = (i: number, patch: Partial<Draft['products'][number]>) =>
    set({ products: value.products.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  const setTier = (i: number, k: number, patch: Record<string, unknown>) =>
    setProduct(i, { tiers: value.products[i].tiers.map((t, j) => (j === k ? { ...t, ...patch } : t)) })
  const { problems } = checkTerms(value)
  const untouched = !value.vendor && value.products.every((p) => !p.name)
  const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')))
  return (
    <div className="editor">
      <div className="row">
        <label>Vendor<input value={value.vendor} onChange={(e) => set({ vendor: e.target.value })} placeholder="As on the order form" /></label>
        <label>Order form<input value={value.name} onChange={(e) => set({ name: e.target.value })} placeholder="Number or title" /></label>
      </div>
      <div className="row">
        <label className="short">Discount off list (%)<input type="number" step="0.01" value={value.discount_pct} onChange={(e) => set({ discount_pct: Number(e.target.value) })} /></label>
        <label className="short">Prices per<input type="number" min="1" value={value.unit_size} onChange={(e) => set({ unit_size: Number(e.target.value) })} /></label>
      </div>
      <div className="row">
        <label>Tier volume counted<select value={value.tier_scope} onChange={(e) => set({ tier_scope: e.target.value as Scope })}>
          {SCOPES.map((s) => <option key={s} value={s}>{SCOPE_OPTIONS[s]}</option>)}
        </select></label>
        <label>Tier pricing<select value={value.tier_mode ?? 'graduated'} onChange={(e) => set({ tier_mode: e.target.value as Mode })}>
          {MODES.map((m) => <option key={m} value={m}>{MODE_OPTIONS[m]}</option>)}
        </select></label>
      </div>
      <div className="row">
        <label className="short">Monthly minimum<input type="number" min="0" step="0.01" value={value.minimum?.monthly ?? ''} placeholder="None"
          onChange={(e) => set({ minimum: e.target.value === '' ? null : { line: '', basis: 'net', ...value.minimum, monthly: Number(e.target.value) } })} /></label>
        {value.minimum && <>
          <label>Measured on<select value={value.minimum.basis} onChange={(e) => set({ minimum: { ...value.minimum!, basis: e.target.value as Basis } })}>
            {BASES.map((b) => <option key={b} value={b}>{cap(MEASURE_TEXT[b])}</option>)}
          </select></label>
          <label>Shortfall line on invoices<input value={value.minimum.line} placeholder="As named on invoices" onChange={(e) => set({ minimum: { ...value.minimum!, line: e.target.value } })} /></label>
        </>}
      </div>
      {value.products.map((p, i) => (
        <fieldset key={i} className="product">
          <legend>
            <input aria-label="Product name" value={p.name} placeholder="Product name as on invoices" onChange={(e) => setProduct(i, { name: e.target.value })} />
            {value.products.length > 1 && <button type="button" className="link" onClick={() => set({ products: value.products.filter((_, j) => j !== i) })}>Remove product</button>}
          </legend>
          <table className="tiers">
            <thead><tr><th>From (units used this month)</th><th>To</th><th>List price</th><th /></tr></thead>
            <tbody>
              {p.tiers.map((t, k) => (
                <tr key={k}>
                  <td><input type="number" min="0" value={t.from} onChange={(e) => setTier(i, k, { from: Number(e.target.value) })} /></td>
                  <td><input type="number" min="0" value={t.to ?? ''} placeholder="No limit" onChange={(e) => setTier(i, k, { to: numOrNull(e.target.value) })} /></td>
                  <td><input type="number" min="0" step="0.0001" value={t.list} onChange={(e) => setTier(i, k, { list: Number(e.target.value) })} /></td>
                  <td>{p.tiers.length > 1 && <button type="button" className="link" onClick={() => setProduct(i, { tiers: p.tiers.filter((_, j) => j !== k) })}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="link" onClick={() => {
            const last = p.tiers[p.tiers.length - 1]
            const from = last.to ?? (last.from + 1_000_000)
            setProduct(i, { tiers: [...p.tiers.slice(0, -1), { ...last, to: from }, { from, to: null, list: last.list }] })
          }}>Add a tier</button>
          {p.tiers.length > 1 && (
            <div className="row product-rule">
              <label>This product's tier volume<select value={p.tier_scope ?? ''} onChange={(e) => setProduct(i, { tier_scope: (e.target.value || undefined) as Scope | undefined })}>
                <option value="">Same as the order form</option>
                {SCOPES.filter((s) => s !== value.tier_scope).map((s) => <option key={s} value={s}>{SCOPE_OPTIONS[s]}</option>)}
              </select></label>
              <label>This product's tier pricing<select value={p.tier_mode ?? ''} onChange={(e) => setProduct(i, { tier_mode: (e.target.value || undefined) as Mode | undefined })}>
                <option value="">Same as the order form</option>
                {MODES.filter((m) => m !== (value.tier_mode ?? 'graduated')).map((m) => <option key={m} value={m}>{MODE_OPTIONS[m]}</option>)}
              </select></label>
            </div>
          )}
        </fieldset>
      ))}
      <button type="button" className="link" onClick={() => set({ products: [...value.products, { name: '', tiers: [{ from: 0, to: null, list: 0 }] }] })}>Add a product</button>
      {problems.length > 0 && !untouched && <ul className="problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
    </div>
  )
}
