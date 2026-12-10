import { useState } from 'react'
import { cap, count, describeRule, MEASURE_LABEL, money, monthName, shortDate } from './lib/app'
import { downloadCsv, type Snapshot } from './lib/request'

/** The letter and the affected lines, as the vendor sees them through the link. */
export function RequestView({ snapshot, link }: { snapshot: Snapshot; link?: string }) {
  const [copied, setCopied] = useState(false)
  const [shown, setShown] = useState(100)
  const cur = snapshot.currency
  const letter = link ? `${snapshot.letter.replace(/\n\nThank you,/, `\n\n${link}\n\nThank you,`)}` : snapshot.letter
  return (
    <>
      <div className="letter-head">
        <h2>Letter</h2>
        <button type="button" className="link" onClick={() => navigator.clipboard.writeText(letter).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy the letter'}</button>
      </div>
      <pre className="letter">{letter}</pre>

      <h2>Summary</h2>
      <div className="scroll">
        <table className="grid">
          <thead><tr><th>Lines</th><th>Billed under</th><th className="num">Count</th><th className="num">Billed</th><th className="num">Order form</th><th className="num">Difference</th></tr></thead>
          <tbody>
            {snapshot.items.map((i) => (
              <tr key={`${i.products.join()}|${i.scope}|${i.mode}|${i.discount}`}>
                <td>{i.products.join(', ')}, {shortDate(i.first_date)} to {shortDate(i.last_date)}</td>
                <td>{cap(describeRule(i, i.contract ?? snapshot.contract_rule))}</td>
                <td className="num">{count(i.lines)}</td>
                <td className="num">{money(i.billed, cur)}</td>
                <td className="num">{money(i.expected, cur)}</td>
                <td className="num over">{money(i.over, cur)}</td>
              </tr>
            ))}
            {(snapshot.minimums ?? []).map((m) => (
              <tr key={`${m.invoice}|${m.line}`}>
                <td>{snapshot.minimum_line}, {monthName(m.month)}</td>
                <td>{cap(m.basis ? MEASURE_LABEL[m.basis] : 'not reproduced')}</td>
                <td className="num">1</td>
                <td className="num">{money(m.billed, cur)}</td>
                <td className="num">{money(m.expected, cur)}</td>
                <td className="num over">{money(m.over, cur)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={5}>Total</td><td className="num">{money(snapshot.total_over, cur)}</td></tr></tfoot>
        </table>
      </div>

      <div className="letter-head">
        <h2>Affected lines</h2>
        <button type="button" className="link" onClick={() => downloadCsv(snapshot)}>Download as CSV</button>
      </div>
      <div className="scroll">
        <table className="grid">
          <thead><tr><th>Invoice</th><th className="num">Line</th><th>Date</th><th>Product</th><th>Region</th><th className="num">Quantity</th><th className="num">Billed</th><th className="num">Order form</th><th className="num">Difference</th></tr></thead>
          <tbody>
            {snapshot.lines.slice(0, shown).map(([inv, line, date, product, region, qty, billed, expected]) => (
              <tr key={inv + line}>
                <td className="nowrap">{inv}</td><td className="num">{line}</td><td className="nowrap">{shortDate(date)}</td><td>{product}</td><td>{region}</td>
                <td className="num">{count(qty)}</td><td className="num">{money(billed, cur)}</td><td className="num">{money(expected, cur)}</td>
                <td className="num over">{money(billed - expected, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {snapshot.lines.length > shown && <button type="button" className="link more" onClick={() => setShown(shown + 500)}>Show {count(Math.min(500, snapshot.lines.length - shown))} more</button>}
    </>
  )
}
