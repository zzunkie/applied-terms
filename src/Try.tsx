import { useState } from 'react'
import { checkInvoice, checkTerms, EMPTY_TERMS, type CheckedInvoice, type Terms } from './lib/app'
import { InvoiceImport, type Imported } from './InvoiceImport'
import { ReportView } from './Report'
import { TermsEditor } from './TermsView'

/** Signed out: type the terms, load one invoice CSV, see the check. Nothing is stored. */
export function TryFile() {
  const [draft, setDraft] = useState<Terms>(EMPTY_TERMS)
  const [checked, setChecked] = useState<{ terms: Terms; invoices: CheckedInvoice[]; leftOut: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { terms, problems } = checkTerms(draft)

  async function useSample() {
    const t = await fetch('./sample/terms.json').then((r) => r.json())
    setDraft({ ...t, name: t.order_form })
  }

  async function run(x: Imported) {
    setBusy(true)
    setError(null)
    try {
      const report = await checkInvoice(terms, x.lines)
      setChecked({ terms, invoices: [{ number: x.invoiceNumber, fileName: x.fileName, report }], leftOut: x.leftOut })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }

  return (
    <main>
      <h1>Check your own invoice</h1>
      <p className="lede">Enter the usage pricing from your order form, then load the invoice's line-item CSV to check it without an account. Sign in to keep contracts, read the terms from the order form PDF, and send the vendor a correction request.</p>

      <h2>Order form terms</h2>
      <p className="muted">Or <button type="button" className="link" onClick={useSample}>fill in the sample order form's terms</button> and try one of the <a href="./sample/invoice-2026-02.csv" download>sample invoices</a>.</p>
      <TermsEditor value={draft} onChange={(t) => { setDraft(t); setChecked(null) }} />

      <h2>Invoice lines</h2>
      {problems.length > 0
        ? <p className="muted">Finish the terms above first.</p>
        : <InvoiceImport terms={terms} action="Check the invoice" busy={busy} onReady={run} onPick={() => setChecked(null)} />}
      {error && <p className="error">{error}</p>}

      {checked && (
        <section className="result">
          {checked.leftOut > 0 && <p className="muted">{checked.leftOut.toLocaleString('en-US')} lines for products outside the contract were left out.</p>}
          <ReportView terms={checked.terms} invoices={checked.invoices} />
        </section>
      )}
    </main>
  )
}
