// Edge cases from the audit of 2026-12-13, run through the app's own CSV reader, report text and
// request builder (loaded through Vite) and check_invoice on the local Data API:
// repeated line numbers, blank cells, a charge no rule explains, a line with no usage, a
// contract amount of exactly half a cent, and usage overbilled while the minimum shortfall
// line is underbilled by the same amount. The sample quarter's request must keep its total.
//
// Run with the local stack up: node scripts/check-edges.mjs

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
process.env.AMPLIFY_BACKEND_URL ??= 'http://localhost:3001'
process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ??= 'hpk_v1.local'
const vite = await createServer({ root, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false } })
const app = await vite.ssrLoadModule('/src/lib/app.ts')
const { buildRequest } = await vite.ssrLoadModule('/src/lib/request.ts')
const { ReportView } = await vite.ssrLoadModule('/src/Report.tsx')

let failed = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) { failed++; if (detail !== undefined) console.log('     ', JSON.stringify(detail)) }
}
async function section(name, run) {
  try { await run() } catch (e) { failed++; console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`) }
}
const read = (csv) => { const rows = app.parseCsv(csv); return app.readInvoice(rows, app.guessColumns(rows[0])) }
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ')
const report = (terms, invoices) => text(renderToStaticMarkup(createElement(ReportView, { terms, invoices })))
const statuses = (r) => r.lines.map((l) => l[7])
const round2 = (x) => Math.round(x * 100) / 100

const terms = (products, extra = {}) => ({
  vendor: 'Edge Vendor', name: 'Edge order form', currency: 'USD', term_start: null, term_end: null,
  discount_pct: 20, unit_size: 1000, tier_scope: 'all_regions', tier_mode: 'graduated', products, ...extra,
})
const flat = (list) => terms([{ name: 'Messages', tiers: [{ from: 0, to: null, list }] }])

// Repeated line numbers: two lines, $7.04, must stay two lines and $7.04.
await section('repeated line numbers', async () => {
  const t = flat(4)
  const r = read('Line,Usage Date,Product,Region,Quantity,Amount,Invoice Number\n1,2026-02-01,Messages,us,1000,3.20,INV-7\n1,2026-02-01,Messages,eu,1200,3.84,INV-7\n')
  check('repeated line numbers: numbered in file order', r.renumbered && r.lines.map((l) => l.line).join() === '1,2', r.lines)
  const rep = await app.checkInvoice(t, r.lines)
  check('repeated line numbers: 2 lines and $7.04 checked', rep.summary.lines === 2 && Number(rep.summary.billed) === 7.04 && rep.summary.contract === 2, rep.summary)
  const err = await app.checkInvoice(t, [{ ...r.lines[0], line: 1 }, { ...r.lines[1], line: 1 }]).then(() => null, (e) => e.message)
  check('repeated line numbers: check_invoice refuses them', /appears more than once/.test(err ?? ''), err)
  const mixed = read('Line,Usage Date,Product,Region,Quantity,Amount,Invoice Number\n1,2026-02-01,Messages,us,1000,3.20,INV-7\n2,2026-02-01,Messages,eu,1200,3.84,INV-8\n')
  check('two invoice numbers in one file are reported', mixed.invoiceNumbers.join() === 'INV-7,INV-8', mixed.invoiceNumbers)
  const unique = read('Line,Usage Date,Product,Region,Quantity,Amount\n7,2026-02-01,Messages,us,1000,3.20\n9,2026-02-01,Messages,eu,1200,3.84\n')
  check("the vendor's own line numbers are kept when they are unique", !unique.renumbered && unique.lines.map((l) => l.line).join() === '7,9', unique.lines)
})

// Blank quantity or amount: left out, never read as zero.
await section('blank cells', async () => {
  const r = read('Line,Usage Date,Product,Region,Quantity,Amount\n1,2026-02-01,Messages,us,1000,\n2,2026-02-01,Messages,us,,3.20\n3,2026-02-01,Messages,us,1000,3.20\n4,2026-02-01,Messages,us,0,0\n')
  check('blank amount and blank quantity are left out', r.skipped === 2 && r.lines.map((l) => l.line).join() === '3,4', { skipped: r.skipped, lines: r.lines })
})

// A charge no rule explains and a line with no usage: no "all lines match".
await section('unexplained and no usage', async () => {
  const t = flat(4)
  const rep = await app.checkInvoice(t, [
    { line: 1, date: '2026-02-01', product: 'Messages', region: 'us', qty: 1000, amount: 8 },
    { line: 2, date: '2026-02-01', product: 'Messages', region: 'us', qty: 0, amount: 4 },
    { line: 3, date: '2026-02-01', product: 'Messages', region: 'us', qty: 1000, amount: 3.2 },
  ])
  check('unexplained and no-usage lines are classified', statuses(rep).join() === 'unexplained,not_rated,contract', statuses(rep))
  const inv = [{ number: 'INV-1', fileName: 'x.csv', report: rep }]
  const page = report(t, inv)
  check('report does not say every line matches', !/All \d+ lines match/.test(page), page.slice(0, 300))
  check('report gives the unexplained charge in dollars', page.includes("We couldn't explain one charge. The invoice shows $8.00 and the order form gives $3.20."), page.slice(0, 300))
  check('report names the line with no usage', page.includes('One line bills $4.00 with no usage quantity'), page.slice(0, 300))
  check('invoice list line does not say all match', app.invoiceSummary(rep.summary) === '3 lines, 1 not reproduced, 1 with no usage', app.invoiceSummary(rep.summary))
  const clean = await app.checkInvoice(t, [{ line: 1, date: '2026-02-01', product: 'Messages', region: 'us', qty: 1000, amount: 3.2 }])
  check('a clean invoice still reads as matching', report(t, [{ number: 'INV-2', fileName: 'y.csv', report: clean }]).includes('The one line matches the order form.') && app.invoiceSummary(clean.summary) === '1 line, all match')
})

// Half a cent: $6.25 per 1,000 at 20% off is $0.005 for one unit, $0.01 on the order form.
await section('half a cent', async () => {
  const t = flat(6.25)
  const rep = await app.checkInvoice(t, [
    { line: 1, date: '2026-02-01', product: 'Messages', region: 'us', qty: 1, amount: 0 },
    { line: 2, date: '2026-02-01', product: 'Messages', region: 'us', qty: 1, amount: 0.01 },
    { line: 3, date: '2026-02-01', product: 'Messages', region: 'us', qty: 3, amount: 0.01 },
    { line: 4, date: '2026-02-01', product: 'Messages', region: 'us', qty: 3, amount: 0.02 },
  ])
  check('half a cent: $0.00 against $0.01 is not the contract', rep.lines[0][7] !== 'contract' && Number(rep.lines[0][6]) === 0.01, rep.lines[0])
  check('half a cent: $0.01 against $0.01 is the contract', rep.lines[1][7] === 'contract', rep.lines[1])
  check('one and a half cents: $0.01 against $0.02 is not the contract', rep.lines[2][7] !== 'contract' && Number(rep.lines[2][6]) === 0.02, rep.lines[2])
  check('one and a half cents: $0.02 against $0.02 is the contract', rep.lines[3][7] === 'contract', rep.lines[3])
})

// Usage $4.00 over, minimum shortfall $4.00 under: the request asks for no credit.
const tiered = terms([{ name: 'Messages', tiers: [{ from: 0, to: 1000, list: 10 }, { from: 1000, to: null, list: 5 }] }],
  { minimum: { monthly: 50, line: 'Minimum Commitment True-Up', basis: 'net' } })
const usageLines = [
  { line: 1, date: '2026-02-01', product: 'Messages', region: 'us', qty: 1000, amount: 8 },
  { line: 2, date: '2026-02-01', product: 'Messages', region: 'eu', qty: 1000, amount: 8 },
]
for (const [name, trueUp, total, credit] of [
  ['shortfall taken from usage as billed offsets the overcharge', 34, 0, false],
  ['shortfall as the order form says leaves the overcharge', 38, 4, true],
]) await section(name, async () => {
  const rep = await app.checkInvoice(tiered, [...usageLines, { line: 3, date: '2026-02-28', product: 'Minimum Commitment True-Up', region: '', qty: 1, amount: trueUp }])
  const inv = [{ number: 'INV-9', fileName: 'z.csv', report: rep }]
  const s = buildRequest(tiered, inv, null)
  const csvTotal = round2(s.lines.reduce((a, l) => a + l[6] - l[7], 0))
  check(`${name}: report, request and CSV agree on ${total}`, round2(Number(rep.summary.over)) === total && s.total_over === total && csvTotal === total,
    { report: rep.summary.over, request: s.total_over, csv: csvTotal })
  check(`${name}: ${credit ? 'asks' : 'does not ask'} for a credit`, s.letter.includes('issue a credit') === credit, s.letter)
  if (!credit) check(`${name}: report says there is no net difference`, report(tiered, inv).includes('no net difference from the order form'))
})

// The sample quarter: the request still totals $9,974.82, and so does its CSV.
await section('sample quarter', async () => {
  const t = JSON.parse(readFileSync(join(root, 'public/sample/terms.json'), 'utf8'))
  const st = { ...t, name: t.order_form }
  const invoices = []
  for (const fileName of app.SAMPLE_INVOICES) {
    const r = read(readFileSync(join(root, 'public/sample', fileName), 'utf8'))
    invoices.push({ number: r.invoiceNumber ?? fileName, fileName, report: await app.checkInvoice(st, r.lines) })
  }
  const s = buildRequest(st, invoices, t.customer)
  const csvTotal = round2(s.lines.reduce((a, l) => a + l[6] - l[7], 0))
  check('sample request: $9,974.82 in the request and its CSV, 617 lines', s.total_over === 9974.82 && csvTotal === 9974.82 && s.lines.length === 617,
    { request: s.total_over, csv: csvTotal, lines: s.lines.length })
  check('sample report headline', report(st, invoices).includes('617 of 2,161 lines were billed under a different rule: $9,974.82 above the order form.'))
})

await vite.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
