// /api server for Applied Terms, packaged by the Amplify Node.js adapter (static dist + /api).
//
// POST /api/extract-terms
//   body: the order form PDF (application/pdf, at most 3 MB)
//   Authorization: Bearer <the signed-in user's session JWT>
// Reads the pricing terms from the PDF with Bedrock (Converse, document input and the PDF's text
// layer, the model the Bedrock integration pins) and returns them as the app's terms JSON plus the
// sentences each value came from, each marked with whether it is in the PDF. A PDF without text,
// or an answer whose price rows are not in the PDF, is refused. The user reviews and edits the
// table before anything is saved.
//
// A wide price list takes the model about 40 seconds, and the platform ends a request with a 504
// when it has sent nothing for 25 seconds. So once the caller is checked, the response starts
// with status 200 and a space every 5 seconds (JSON allows leading whitespace), and a later
// refusal comes as { error } in the body.
//
// Who may call it is decided by the database: the call first logs a row in `extractions`
// as the caller, which fails without a valid session (401) and, by the insert policy, after
// the day's cap (429). Nothing else is stored.

import { createServer } from 'node:http'
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { createClient } from '@aws-amplifygen3/backend-client-js'
import { askModel, evidence, pdfText, toTerms } from './order-form.mjs'

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 8787)
const MAX_BYTES = 3 * 1024 * 1024
const modelId = process.env.BEDROCK_MODEL_ID ?? process.env.AI_MODEL_ID
const bedrock = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION ?? process.env.AWS_REGION })

const HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' }

function send(res, status, body) {
  if (!res.headersSent) res.writeHead(status, HEADERS)
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BYTES) throw Object.assign(new Error('too_large'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function extractTerms(req, res) {
  const jwt = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) return send(res, 401, { error: 'Sign in to read an order form.' })
  const pdf = await readBody(req)
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') return send(res, 400, { error: 'That file is not a PDF.' })
  const fileName = String(req.headers['x-file-name'] ?? 'order-form.pdf').slice(0, 200)

  const db = createClient(process.env.AMPLIFY_BACKEND_URL, process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY, { webTokenProvider: () => jwt })
  const logged = await db.from('extractions').insert({ file_name: fileName })
  if (logged.error) {
    const status = logged.error.code === 'PT429' ? 429 : 401
    return send(res, status, { error: status === 429 ? 'You have read 10 order forms today. Enter the terms by hand, or try again tomorrow.' : 'Sign in again to read an order form.' })
  }

  const text = await pdfText(pdf).catch(() => '')
  if (!/[a-z0-9]/i.test(text)) return send(res, 422, { error: 'This PDF has no text to check the terms against. If it is a scan, enter the terms by hand.' })

  res.writeHead(200, HEADERS)
  res.write(' ')
  const beat = setInterval(() => res.write(' '), 5000)
  try {
    const { input, usage } = await askModel(bedrock, modelId, pdf, text)
    if (!input) return send(res, 502, { error: "The order form couldn't be read. Enter the terms by hand." })
    const quotes = evidence(input, text)
    if (!quotes.some((e) => e.product && e.found)) return send(res, 422, { error: "The prices read from this PDF aren't in its text. Enter the terms by hand." })
    const { terms, problems } = toTerms(input)
    send(res, 200, { terms, problems, evidence: quotes.map(({ product: _p, ...e }) => e), usage })
  } finally {
    clearInterval(beat)
  }
}

createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/api/extract-terms') return await extractTerms(req, res)
    send(res, 404, { error: 'Not found' })
  } catch (e) {
    console.error(e)
    send(res, e.status ?? 500, { error: e.status === 413 ? 'The PDF is larger than 3 MB.' : 'Something went wrong reading the order form.' })
  }
}).listen(port, host)
