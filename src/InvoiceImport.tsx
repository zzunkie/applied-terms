import { useMemo, useState } from 'react'
import { count, FIELDS, guessColumns, parseCsv, readInvoice, type Field, type InvoiceLine, type Terms } from './lib/app'

export type Imported = { fileName: string; invoiceNumber: string; lines: InvoiceLine[]; leftOut: number }

const SKIP = '\u0000skip'

/** Reads a line-item CSV in the browser, matches its columns and product names to the contract. */
export function InvoiceImport({ terms, action, busy, onReady, onPick }: { terms: Terms; action: string; busy?: boolean; onReady: (x: Imported) => void; onPick?: () => void }) {
  const [file, setFile] = useState<{ name: string; rows: string[][] } | null>(null)
  const [cols, setCols] = useState<Partial<Record<Field, number>>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [number, setNumber] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function pick(f: File | undefined) {
    setError(null)
    if (!f) return
    onPick?.()
    if (f.size > 20 * 1024 * 1024) { setError('That file is larger than 20 MB.'); return }
    const rows = parseCsv(await f.text())
    if (rows.length < 2) { setError('That file has no lines.'); return }
    const guessed = guessColumns(rows[0])
    setFile({ name: f.name, rows })
    setCols(guessed)
    setNames({})
    setNumber('')
  }

  const read = useMemo(() => {
    if (!file || FIELDS.some((f) => f.required && cols[f.field] === undefined)) return null
    return readInvoice(file.rows, cols)
  }, [file, cols])
  const known = [...terms.products.map((p) => p.name), ...(terms.minimum?.line ? [terms.minimum.line] : [])]
  const unknown = read ? read.products.filter((p) => !known.includes(p)) : []
  const target = (p: string) => (known.includes(p) ? p : names[p] ?? SKIP)

  const mixed = read && read.invoiceNumbers.length > 1 ? read.invoiceNumbers : null

  function submit() {
    if (!read || !file || mixed) return
    const lines = read.lines.filter((l) => target(l.product) !== SKIP).map((l) => ({ ...l, product: target(l.product) }))
    if (lines.length === 0) { setError('No lines match a product in the contract. Match the product names above.'); return }
    if (lines.length > 20000) { setError('The app checks up to 20,000 lines per invoice.'); return }
    onReady({ fileName: file.name, invoiceNumber: number.trim() || read.invoiceNumber || file.name.replace(/\.csv$/i, ''), lines, leftOut: read.lines.length - lines.length })
  }

  return (
    <div className="import">
      <label className="drop">
        <input type="file" accept=".csv,text/csv" onChange={(e) => pick(e.target.files?.[0])} />
        <span className="pick">{file ? 'Choose another CSV' : 'Choose the invoice CSV'}</span>
        <span className="muted">The invoice's line-item export (CSV): one row per usage line, with date, product, quantity and amount. It is read in your browser.</span>
      </label>
      {file && (
        <>
          <p className="muted">{file.name}: {count(file.rows.length - 1)} rows, {file.rows[0].length} columns.</p>
          <div className="mapping">
            {FIELDS.map((f) => (
              <label key={f.field}>{f.label}{f.required ? '' : ' (optional)'}
                <select value={cols[f.field] ?? ''} onChange={(e) => setCols({ ...cols, [f.field]: e.target.value === '' ? undefined : Number(e.target.value) })}>
                  <option value="">{f.required ? 'Choose a column' : 'None'}</option>
                  {file.rows[0].map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          {read && (
            <>
              {read.skipped > 0 && <p className="muted">{count(read.skipped)} {read.skipped === 1 ? 'row has' : 'rows have'} no date, product, quantity or amount and {read.skipped === 1 ? 'is' : 'are'} left out.</p>}
              {read.renumbered && <p className="muted">Some line numbers in this file repeat or are missing, so lines are numbered in file order, starting at 1 below the header.</p>}
              {mixed && <p className="error">This file holds {count(mixed.length)} invoices ({mixed.slice(0, 3).join(', ')}{mixed.length > 3 ? ', …' : ''}). Export one invoice per file, or choose another invoice number column.</p>}
              {unknown.length > 0 && (
                <div className="names">
                  <p>These product names are not in the contract. Match each one, or leave it out:</p>
                  {unknown.map((p) => (
                    <label key={p}>{p}
                      <select value={names[p] ?? SKIP} onChange={(e) => setNames({ ...names, [p]: e.target.value })}>
                        <option value={SKIP}>Leave out</option>
                        {known.map((k) => <option key={k} value={k}>{k}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              )}
              {cols.invoice === undefined && (
                <label className="inline">Invoice number<input value={number} onChange={(e) => setNumber(e.target.value)} placeholder={file.name.replace(/\.csv$/i, '')} /></label>
              )}
              <p><button type="button" className="button" disabled={busy || !!mixed} onClick={submit}>{action}</button></p>
            </>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
