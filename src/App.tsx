import { useEffect, useState } from 'react'
import { backend, count, loadSample, MEASURE_TEXT, money, pct, SCOPE_LONG, totals, type Sample } from './lib/app'
import { buildRequest, type Snapshot } from './lib/request'
import { Contracts, SignIn } from './Account'
import { ReportView } from './Report'
import { RequestView } from './RequestView'
import { TermsTable, type Evidence } from './TermsView'
import { TryFile } from './Try'

type Route =
  | { page: 'sample' } | { page: 'contract' } | { page: 'request' }
  | { page: 'try' } | { page: 'signin' } | { page: 'me'; contract?: string } | { page: 'shared'; token: string }

function readRoute(): Route {
  const [a, b] = location.hash.replace(/^#\/?/, '').split('/')
  if (a === 'contract') return { page: 'contract' }
  if (a === 'request') return { page: 'request' }
  if (a === 'try') return { page: 'try' }
  if (a === 'signin') return { page: 'signin' }
  if (a === 'me') return { page: 'me', contract: b ? decodeURIComponent(b) : undefined }
  if (a === 'r' && b) return { page: 'shared', token: b }
  return { page: 'sample' }
}

export default function App() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const on = () => { setRoute(readRoute()); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const refreshSession = () => backend.auth.getSession().then(({ data }) => setSignedIn(!!data.session))
  useEffect(() => { refreshSession() }, [])
  if (route.page === 'shared') return <SharedRequest token={route.token} />

  const sample = route.page === 'sample' || route.page === 'contract' || route.page === 'request'
  const mine = route.page === 'me' || route.page === 'signin'
  let body
  if (sample) body = <SamplePages page={route.page} />
  else if (route.page === 'try') body = <TryFile />
  else if (route.page === 'signin' || (route.page === 'me' && signedIn === false)) body = <SignIn onSignedIn={() => { refreshSession(); location.hash = '#/me' }} />
  else body = signedIn ? <Contracts contractId={route.contract} /> : <main><p className="muted">Loading…</p></main>
  return (
    <div className="shell">
      <header className="top">
        <a className="brand" href="#/">Applied Terms</a>
        <nav>
          <a href="#/" aria-current={sample}>Sample</a>
          <a href="#/try" aria-current={route.page === 'try'}>Check your own invoice</a>
          <a href="#/me" aria-current={mine}>{signedIn ? 'Your contracts' : 'Sign in'}</a>
          {signedIn && <button type="button" className="link" onClick={() => backend.auth.signOut().then(() => { setSignedIn(false); location.hash = '#/' })}>Sign out</button>}
        </nav>
      </header>
      {body}
    </div>
  )
}

function SamplePages({ page }: { page: 'sample' | 'contract' | 'request' }) {
  const [sample, setSample] = useState<Sample | null>(null)
  const [evidence, setEvidence] = useState<Evidence[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    loadSample().then(setSample).catch((e) => setError(e instanceof Error ? e.message : String(e)))
    fetch('./sample/extraction.json').then((r) => r.json()).then((x) => setEvidence(x.evidence)).catch(() => {})
  }, [])
  if (error) return <main><p className="error">The sample couldn't be checked: {error}</p></main>
  if (!sample) return <main><p className="muted">Checking the sample invoices…</p></main>
  const { terms, invoices } = sample
  const t = totals(invoices)
  const tabs = (
    <nav className="tabs">
      <a href="#/" aria-current={page === 'sample'}>Findings</a>
      <a href="#/contract" aria-current={page === 'contract'}>Order form terms</a>
      <a href="#/request" aria-current={page === 'request'}>Correction request</a>
    </nav>
  )

  if (page === 'contract') return (
    <main>
      <p className="eyebrow">Sample · fictional companies</p>
      <h1>Order form {terms.order_form}</h1>
      {tabs}
      <p className="lede">Read from the <a href="./sample/order-form.pdf" target="_blank" rel="noreferrer">order form PDF</a> by Amazon Nova 2 Lite through Amazon Bedrock. In your own workspace you check and correct these values before saving them.</p>
      <TermsTable terms={terms} evidence={evidence} />
    </main>
  )

  if (page === 'request') {
    const snapshot = buildRequest(terms, invoices, terms.customer) as Snapshot
    return (
      <main>
        <p className="eyebrow">Sample · fictional companies</p>
        <h1>Correction request to {terms.vendor}</h1>
        {tabs}
        <p className="lede">Written from the findings, with every affected line attached. In your workspace, creating a request freezes it and gives you the read-only link for the vendor.</p>
        <RequestView snapshot={snapshot} link={`${location.origin}${location.pathname}#/r/sample`} />
      </main>
    )
  }

  return (
    <main>
      <p className="eyebrow">Sample · fictional companies</p>
      <h1>{terms.vendor} invoices, January to March 2026</h1>
      {tabs}
      <p className="lede">
        Order form {terms.order_form} gives {terms.customer} {pct(terms.discount_pct)} off list prices, with {SCOPE_LONG[terms.tier_scope]}{terms.minimum && <>, and sets a minimum of {money(terms.minimum.monthly, terms.currency)} a month in {MEASURE_TEXT[terms.minimum.basis]}</>}.
        {' '}The invoices list only quantity and amount per line, so Applied Terms re-prices each of the {count(t.lines)} lines under the order form and under other ways of counting and discounting, and finds the rule that reproduces the billed amount to the cent.
      </p>
      <ReportView terms={terms} invoices={invoices} />
      <p className="next">
        <a className="button" href="#/request">Draft the correction request for {money(t.over, terms.currency)}</a>
        {' '}<a href="#/try">Check your own invoice</a>
      </p>
    </main>
  )
}

function SharedRequest({ token }: { token: string }) {
  const [state, setState] = useState<(Snapshot & { created_at: string }) | null | 'missing'>(null)
  useEffect(() => {
    if (token === 'sample') {
      // The sample's vendor view is built in the browser, like the rest of the sample.
      loadSample().then(({ terms, invoices }) => setState({ ...buildRequest(terms, invoices, terms.customer)!, created_at: new Date().toISOString() }))
      return
    }
    backend.rpc('shared_request', { p_token: token }).then(({ data }) => setState(data ? (data as never) : 'missing'))
  }, [token])
  if (state === null) return <div className="shell"><p className="muted">Loading…</p></div>
  if (state === 'missing') return <div className="shell"><p className="error">This request link doesn't exist or was removed.</p></div>
  return (
    <div className="shell">
      <header className="top"><span className="brand">Applied Terms</span><span className="muted">Correction request · {new Date(state.created_at).toLocaleDateString('en-US', { dateStyle: 'medium' })}</span></header>
      <main>
        <h1>{state.contract_name}: {money(state.total_over, state.currency)}</h1>
        <p className="lede">{token === 'sample' ? 'Sample with fictional companies. ' : ''}Sent to {state.vendor.replace(/\.$/, '')}. The lines below were billed under a different rule from the order form.</p>
        <RequestView snapshot={state} />
      </main>
    </div>
  )
}
