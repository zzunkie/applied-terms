import { useCallback, useEffect, useRef, useState } from 'react'
import { backend, checkTerms, EMPTY_TERMS, invoiceSummary, money, type CheckedInvoice, type InvoiceLine, type Report, type Terms } from './lib/app'
import { buildRequest, type Snapshot } from './lib/request'
import { InvoiceImport, type Imported } from './InvoiceImport'
import { ReportView } from './Report'
import { RequestView } from './RequestView'
import { TermsEditor, TermsTable, type Evidence } from './TermsView'

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = mode === 'in'
      ? await backend.auth.signIn.email({ email, password })
      : await backend.auth.signUp.email({ email, password, name: email.split('@')[0] })
    setBusy(false)
    if (error) setError(error.status === 0 ? "Can't reach the server. Try again in a moment." : error.message)
    else onSignedIn()
  }
  return (
    <main className="narrow">
      <h1>{mode === 'in' ? 'Sign in' : 'Create an account'}</h1>
      <p className="lede">Keep your vendor contracts and invoices, read terms from order form PDFs, and send vendors a correction request with a read-only link.</p>
      <form onSubmit={submit} className="form">
        <label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p className="error">{error}</p>}
        <button className="button" disabled={busy}>{mode === 'in' ? 'Sign in' : 'Create account'}</button>
      </form>
      <p className="muted">
        {mode === 'in' ? 'New here? ' : 'Have an account? '}
        <button type="button" className="link" onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>{mode === 'in' ? 'Create an account' : 'Sign in'}</button>
      </p>
    </main>
  )
}

type ContractRow = { id: string; vendor: string; name: string; terms: Terms; source: string; file_name: string | null; created_at: string }
type InvoiceRow = { id: string; invoice_number: string; file_name: string | null; created_at: string; lines?: InvoiceLine[] }
type RequestRow = { id: string; share_token: string; created_at: string; snapshot: Snapshot }

const shareLink = (token: string) => `${location.origin}${location.pathname}#/r/${token}`

export function Contracts({ contractId }: { contractId?: string }) {
  if (contractId === 'new') return <ContractForm />
  if (contractId) return <ContractPage id={contractId} />
  return <ContractList />
}

function ContractList() {
  const [rows, setRows] = useState<(ContractRow & { invoices: { count: number }[] })[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    backend.from('contracts').select('id, vendor, name, terms, source, file_name, created_at, invoices(count)').order('created_at', { ascending: false })
      .then(({ data, error }) => (error ? setError(error.message) : setRows(data as never)))
  }, [])
  return (
    <main>
      <h1>Your contracts</h1>
      <p className="lede">Each contract holds the usage pricing from one order form and the invoices billed under it.</p>
      <p><a className="button" href="#/me/new">Add a contract</a></p>
      {error && <p className="error">{error}</p>}
      {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="muted">No contracts yet.</p> : (
        <table className="grid">
          <thead><tr><th>Vendor</th><th>Order form</th><th className="num">Invoices</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td><a href={`#/me/${c.id}`}>{c.vendor}</a></td>
                <td>{c.name}</td>
                <td className="num">{c.invoices?.[0]?.count ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  )
}

async function readOrderForm(file: File): Promise<{ terms: Terms; problems: string[]; evidence: Evidence[] }> {
  const { data } = await backend.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Sign in again to read an order form.')
  const res = await fetch('./api/extract-terms', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/pdf', 'x-file-name': file.name.replace(/[^\x20-\x7e]/g, '_').slice(0, 200) },
    body: file,
  })
  // Once the model is reading, the server has already answered 200, so a refusal arrives as an
  // error in the body, and a request cut off at the time limit as a body that isn't JSON.
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.terms) throw new Error(body.error ?? "The order form couldn't be read. Enter the terms by hand.")
  return body
}

function ContractForm({ existing, onSaved }: { existing?: ContractRow; onSaved?: () => void }) {
  const [draft, setDraft] = useState<Terms>(existing ? { ...existing.terms, vendor: existing.vendor, name: existing.name } : EMPTY_TERMS)
  const [evidence, setEvidence] = useState<Evidence[]>([])
  const [source, setSource] = useState<{ kind: string; file: string | null }>({ kind: existing?.source ?? 'manual', file: existing?.file_name ?? null })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function extract(file: File | undefined) {
    if (!file) return
    setError(null)
    if (file.size > 3 * 1024 * 1024) { setError('The PDF is larger than 3 MB.'); return }
    setBusy('Reading the order form. This takes up to a minute…')
    try {
      const out = await readOrderForm(file)
      setDraft(out.terms)
      setEvidence(out.evidence ?? [])
      setSource({ kind: 'extracted', file: file.name })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setBusy(null)
  }

  async function save() {
    const { terms, problems } = checkTerms(draft)
    if (problems.length) { setError(problems[0]); return }
    if (!terms.name) { setError('Add the order form number or title.'); return }
    setBusy('Saving…')
    setError(null)
    const row = { vendor: terms.vendor, name: terms.name, terms, source: source.kind, file_name: source.file }
    const { data, error } = existing
      ? await backend.from('contracts').update({ ...row, updated_at: new Date().toISOString() }).eq('id', existing.id).select('id').single()
      : await backend.from('contracts').insert(row).select('id').single()
    setBusy(null)
    if (error) { setError(error.message); return }
    if (onSaved) onSaved()
    else location.hash = `#/me/${(data as { id: string }).id}`
  }

  // Editing happens inside the contract page's own <main>.
  const Wrap = existing ? 'div' : 'main'
  return (
    <Wrap>
      {!existing && <><a className="back" href="#/me">Your contracts</a><h1>Add a contract</h1></>}
      <label className="drop">
        <input type="file" accept="application/pdf,.pdf" disabled={!!busy} onChange={(e) => extract(e.target.files?.[0])} />
        <span className="pick">Choose the order form PDF</span>
        <span className="muted">Order form PDF (up to 3 MB, 10 a day). Amazon Nova 2 Lite on Amazon Bedrock reads the pricing into the table below.</span>
      </label>
      {busy && <p className="muted">{busy}</p>}
      {evidence.length > 0 && (
        <details className="evidence" open>
          <summary>Where each value came from</summary>
          <ul>{evidence.map((e, i) => (
            <li key={i}>
              <span className="label">{e.field}:</span> <q>{e.quote}</q>
              {e.found === false && <span className="error"> Check this value: the PDF doesn't state it in these words.</span>}
            </li>
          ))}</ul>
        </details>
      )}
      <TermsEditor value={draft} onChange={setDraft} />
      {error && <p className="error">{error}</p>}
      <p><button type="button" className="button" disabled={!!busy} onClick={save}>{existing ? 'Save changes' : 'Save the contract'}</button></p>
    </Wrap>
  )
}

function ContractPage({ id }: { id: string }) {
  const [contract, setContract] = useState<ContractRow | null>(null)
  const [invoices, setInvoices] = useState<InvoiceRow[]>([])
  const [checked, setChecked] = useState<CheckedInvoice[] | null>(null)
  const [requests, setRequests] = useState<RequestRow[]>([])
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openRequest, setOpenRequest] = useState<RequestRow | null>(null)
  // True from a change until the contract, its invoices and their reports are read again; a
  // request is built only from reports that match the saved terms and invoices.
  const [loading, setLoading] = useState(true)
  const loads = useRef(0)

  const load = useCallback(async () => {
    const n = ++loads.current
    try {
      const [c, i, r] = await Promise.all([
        backend.from('contracts').select('id, vendor, name, terms, source, file_name, created_at').eq('id', id).maybeSingle(),
        backend.from('invoices').select('id, invoice_number, file_name, created_at').eq('contract_id', id).order('invoice_date', { ascending: true }).order('created_at', { ascending: true }),
        backend.from('requests').select('id, share_token, created_at, snapshot').eq('contract_id', id).order('created_at', { ascending: false }),
      ])
      const err = [c, i, r].find((x) => x.error)?.error
      if (err) throw new Error(err.message)
      const reports = await Promise.all((i.data as InvoiceRow[]).map(async (inv) => {
        const { data, error } = await backend.rpc('invoice_report', { p_invoice: inv.id })
        if (error) throw new Error(error.message)
        return { number: inv.invoice_number, fileName: inv.file_name ?? '', report: data as Report }
      }))
      if (n !== loads.current) return
      setContract(c.data as ContractRow | null)
      setInvoices(i.data as InvoiceRow[])
      setRequests(r.data as RequestRow[])
      setChecked(reports)
    } catch (e) {
      if (n !== loads.current) return
      setChecked(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (n === loads.current) setLoading(false)
    }
  }, [id])
  useEffect(() => { load() }, [load])
  const reload = () => { setLoading(true); load() }

  async function addInvoice(x: Imported) {
    setBusy(true)
    setError(null)
    const dates = x.lines.map((l) => l.date).sort()
    const { error } = await backend.from('invoices').insert({ contract_id: id, invoice_number: x.invoiceNumber, file_name: x.fileName, invoice_date: dates[dates.length - 1], lines: x.lines })
    setBusy(false)
    if (error) { setError(error.code === '23505' ? `Invoice ${x.invoiceNumber} is already saved for this contract.` : error.message); return }
    setAdding(false)
    reload()
  }

  async function removeInvoice(inv: InvoiceRow) {
    if (!confirm(`Remove invoice ${inv.invoice_number}?`)) return
    const { error } = await backend.from('invoices').delete().eq('id', inv.id)
    if (error) setError(error.message)
    else reload()
  }

  async function createRequest() {
    if (!contract || !checked || loading) return
    const snapshot = buildRequest({ ...contract.terms, vendor: contract.vendor, name: contract.name }, checked, null)
    if (!snapshot) return
    const { data, error } = await backend.from('requests').insert({ contract_id: id, snapshot }).select('id, share_token, created_at, snapshot').single()
    if (error) { setError(error.message); return }
    setOpenRequest(data as RequestRow)
    reload()
  }

  async function removeRequest(r: RequestRow) {
    if (!confirm('Remove this request? Its link will stop working.')) return
    const { error } = await backend.from('requests').delete().eq('id', r.id)
    if (error) setError(error.message)
    else { if (openRequest?.id === r.id) setOpenRequest(null); reload() }
  }

  if (error && !contract) return <main><p className="error">{error}</p></main>
  if (!contract) return <main><p className="muted">Loading…</p></main>
  const terms = { ...contract.terms, vendor: contract.vendor, name: contract.name }
  const off = checked?.reduce((s, c) => s + c.report.summary.off_contract, 0) ?? 0

  return (
    <main>
      <a className="back" href="#/me">Your contracts</a>
      <h1>{contract.vendor}</h1>
      <p className="eyebrow">{contract.name}{contract.source === 'extracted' && contract.file_name && <> · read from {contract.file_name}</>}</p>

      <div className="section-head">
        <h2>Terms</h2>
        <button type="button" className="link" onClick={() => setEditing(!editing)}>{editing ? 'Cancel' : 'Edit the terms'}</button>
      </div>
      {editing ? <ContractForm existing={contract} onSaved={() => { setEditing(false); reload() }} /> : <TermsTable terms={terms} />}

      <div className="section-head">
        <h2>Invoices</h2>
        {!adding && <button type="button" className="link" onClick={() => setAdding(true)}>Add an invoice</button>}
      </div>
      {adding && <InvoiceImport terms={terms} action="Save and check the invoice" busy={busy} onReady={addInvoice} />}
      {invoices.length === 0 && !adding && <p className="muted">No invoices yet.</p>}
      {invoices.length > 0 && (
        <ul className="plain">
          {invoices.map((inv) => {
            const r = checked?.find((c) => c.number === inv.invoice_number)?.report
            return (
              <li key={inv.id}>
                <span>{inv.invoice_number}</span>
                {r && <span className="muted"> · {invoiceSummary(r.summary, terms.currency)}</span>}
                {' '}<button type="button" className="link quiet" onClick={() => removeInvoice(inv)}>Remove</button>
              </li>
            )
          })}
        </ul>
      )}
      {error && <p className="error">{error}</p>}

      {checked && checked.length > 0 && (
        <section className="result">
          <ReportView terms={terms} invoices={checked} />
        </section>
      )}

      <div className="section-head">
        <h2>Correction requests</h2>
        {off > 0 && <button type="button" className="link" disabled={loading} onClick={createRequest}>{loading ? 'Checking the invoices…' : 'Create a request from these findings'}</button>}
      </div>
      {requests.length === 0 ? <p className="muted">{off > 0 ? 'None yet. A request freezes the findings above into a letter and a read-only link for the vendor.' : 'Nothing to request.'}</p> : (
        <ul className="plain">
          {requests.map((r) => (
            <li key={r.id}>
              <button type="button" className="link" onClick={() => setOpenRequest(openRequest?.id === r.id ? null : r)}>{new Date(r.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</button>
              <span className="muted"> · {money(r.snapshot.total_over, r.snapshot.currency)} · </span>
              <a href={shareLink(r.share_token)} target="_blank" rel="noreferrer">Vendor link</a>
              {' '}<button type="button" className="link quiet" onClick={() => removeRequest(r)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {openRequest && <section className="result"><RequestView snapshot={openRequest.snapshot} link={shareLink(openRequest.share_token)} /></section>}
    </main>
  )
}
