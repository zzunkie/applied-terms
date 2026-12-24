// Runs check_invoice on the three sample invoices through the local Data API (signed out,
// as the demo does) and compares each line's rule with scripts/answer-key.json, written by
// make-sample.mjs, which rates the invoices with its own code. A minimum true-up line must be
// marked 'minimum' with the measure the vendor used.
//
// The reports must also equal public/sample/reports.json, which the sample page shows until its own
// check returns. After a change to the SQL or the sample, --save writes that file again.
//
// Run with the local stack up: node scripts/check-sample.mjs [--save] [http://localhost:3001]

import { readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@aws-amplifygen3/backend-client-js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const save = process.argv.includes('--save')
const url = process.argv.slice(2).find((a) => !a.startsWith('--'))
const backend = createClient(url ?? 'http://localhost:3001', 'hpk_v1.local')

function parseCsv(text) {
  const rows = []
  let row = [], field = '', quoted = false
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
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows
}

const terms = JSON.parse(readFileSync(join(root, 'public/sample/terms.json'), 'utf8'))
const key = JSON.parse(readFileSync(join(root, 'scripts/answer-key.json'), 'utf8'))
let bad = 0
const reports = []
for (const m of ['01', '02', '03']) {
  const [head, ...rows] = parseCsv(readFileSync(join(root, `public/sample/invoice-2026-${m}.csv`), 'utf8'))
  const col = (n) => head.indexOf(n)
  const lines = rows.map((r) => ({
    line: Number(r[col('Line')]), date: r[col('Usage Date')], product: r[col('Product')],
    region: r[col('Region')], qty: Number(r[col('Quantity')]), amount: Number(r[col('Amount')]),
  }))
  const t0 = Date.now()
  const { data, error } = await backend.rpc('check_invoice', { p_terms: terms, p_lines: lines })
  if (error) { console.error(m, error); process.exit(1) }
  const ms = Date.now() - t0
  const invoice = `KR-INV-2026-${m}-0147`
  reports.push({ number: invoice, fileName: `invoice-2026-${m}.csv`, report: data })
  const want = new Map(key.filter((k) => k.invoice === invoice).map((k) => [k.line, k]))
  let mism = 0, expMism = 0
  for (const [line, , , , , , expected, status, scope, disc] of data.lines) {
    const k = want.get(line)
    if (Math.abs(Number(expected) - k.expected) > 0.001) expMism++
    if (k.minimum) {
      // A minimum true-up line: the vendor's measure must be found and shown as off the order form.
      const m = data.minimums?.find((x) => x.line === line)
      const ok = status === 'minimum' && m?.basis === k.minimum
      if (!ok) { mism++; console.log('  minimum mismatch', { line, status, measure: m?.basis, want: k.minimum }) }
      continue
    }
    const onContract = k.scope === terms.tier_scope && k.discount === terms.discount_pct
    // A line billed by the vendor's rule can also fit the contract (early-month lines in
    // tier 1), so only a line billed differently from the contract must carry that rule.
    const differs = Math.abs(k.amount - k.expected) > 0.001
    const ok = status === 'contract' ? !differs || onContract
      : status === 'rule' ? scope === k.scope && Number(disc) === k.discount
      : false
    if (!ok) { mism++; if (mism <= 5) console.log('  mismatch', { line, status, scope, disc, want: k }) }
  }
  console.log(m, `${ms}ms`, JSON.stringify(data.summary), `rule mismatches ${mism}, expected-amount mismatches ${expMism}`)
  for (const f of data.findings) console.log('  finding', JSON.stringify(f))
  for (const x of data.minimums ?? []) console.log('  minimum', JSON.stringify(x))
  bad += mism + expMism
}
const savedFile = join(root, 'public/sample/reports.json')
if (save && !bad) {
  writeFileSync(savedFile, JSON.stringify(reports) + '\n')
  console.log('saved', savedFile)
} else if (!isDeepStrictEqual(JSON.parse(readFileSync(savedFile, 'utf8')), reports)) {
  console.log('public/sample/reports.json differs from this check: run it again with --save')
  bad++
}
process.exit(bad ? 1 : 0)
