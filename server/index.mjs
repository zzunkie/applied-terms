// /api server for Applied Terms, packaged by the Amplify Node.js adapter (static dist + /api).
//
// POST /api/extract-terms
//   body: the order form PDF (application/pdf, at most 3 MB)
//   Authorization: Bearer <the signed-in user's session JWT>
// Reads the pricing terms from the PDF with Bedrock (Converse, document input, the model the
// Bedrock integration pins) and returns them as the app's terms JSON plus the sentences each
// value came from. The user reviews and edits the table before anything is saved.
//
// Who may call it is decided by the database: the call first logs a row in `extractions`
// as the caller, which fails without a valid session (401) and, by the insert policy, after
// the day's cap (429). Nothing else is stored.

import { createServer } from 'node:http'
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import { createClient } from '@aws-amplifygen3/backend-client-js'
import { checkTerms } from '../shared/terms.mjs'

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 8787)
const MAX_BYTES = 3 * 1024 * 1024
const modelId = process.env.BEDROCK_MODEL_ID ?? process.env.AI_MODEL_ID
const bedrock = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION ?? process.env.AWS_REGION })

const SCOPE = ['all_regions', 'per_region', 'per_day']
// Plain-language names for the two ways a tier price can apply; the app calls them graduated and volume.
const PRICING = { units_within_each_tier: 'graduated', all_units_at_reached_tier: 'volume' }
const BASIS = { fees_after_discount: 'net', usage_at_list_prices: 'list' }

// Each quote comes before the value read from it, so the model copies the sentence first.
const TOOL = {
  name: 'record_terms',
  description: 'Record the usage pricing terms found in the order form.',
  inputSchema: { json: {
    type: 'object',
    required: ['vendor', 'name', 'discount_quote', 'discount_pct', 'unit_size', 'tier_scope_quote', 'tier_scope', 'tier_pricing_quote', 'tier_pricing', 'minimum_quote', 'minimum_monthly', 'products'],
    properties: {
      vendor: { type: 'string', description: 'The provider (vendor) company name.' },
      name: { type: 'string', description: 'Order form number, or the document title if it has no number.' },
      currency: { type: 'string' },
      term_start: { type: 'string', description: 'Start of the subscription term, YYYY-MM-DD.' },
      term_end: { type: 'string', description: 'End of the subscription term, YYYY-MM-DD.' },
      discount_quote: { type: 'string', description: 'The sentence that states the discount, copied exactly.' },
      discount_pct: { type: 'number', description: 'Discount off list prices, in percent (20 for 20%). 0 if none.' },
      unit_size: { type: 'number', description: 'How many units each listed price is for (1000 for "per 1,000").' },
      tier_scope_quote: { type: 'string', description: 'The sentence that says how tier volume is counted, copied exactly. Empty if the form does not say.' },
      tier_scope: { type: 'string', enum: SCOPE,
        description: 'How usage is counted to find the tier, as that sentence says: across all regions for the month, separately in each region for the month, or from zero every day.' },
      tier_pricing_quote: { type: 'string', description: 'The sentence that says how tier prices apply, copied exactly: whether each unit is charged the price of the tier it falls in (graduated or incremental pricing), or every unit is charged the one price of the tier the total reaches (volume or all-units pricing). It is often next to the sentence about how tier volume is counted. Empty if the form does not say.' },
      tier_pricing: { type: 'string', enum: Object.keys(PRICING),
        description: 'As that sentence says. units_within_each_tier: a tier price applies only to the units that fall inside that tier, so one month mixes several prices. all_units_at_reached_tier: the tier the total reaches sets a single price for every unit. units_within_each_tier if the form does not say.' },
      minimum_quote: { type: 'string', description: 'The sentence that commits the customer to a minimum amount of usage each month, copied exactly. Empty if the form has none.' },
      minimum_monthly: { type: 'number', description: 'That minimum for one calendar month, in the contract currency. 0 if the form has no monthly minimum.' },
      minimum_basis: { type: 'string', enum: Object.keys(BASIS),
        description: 'As that sentence says: fees_after_discount if usage counts toward the minimum at the discounted prices, usage_at_list_prices if at list prices. fees_after_discount if it does not say.' },
      minimum_line: { type: 'string', description: 'The name the form gives the invoice charge for a shortfall below the minimum (for example "Minimum Commitment True-Up"). Empty if it gives none.' },
      products: { type: 'array', items: {
        type: 'object', required: ['name', 'quote', 'tiers'],
        properties: {
          name: { type: 'string', description: 'Product name as it appears on invoices.' },
          quote: { type: 'string', description: 'The rows of the price table that give this product\'s volume ranges and prices, copied as they appear (for example "Messages 0 to 2,000,000 $4.00 ..."). Not a sentence from the text around the table.' },
          tiers: { type: 'array', items: {
            type: 'object', required: ['from', 'list'],
            properties: {
              from: { type: 'number', description: 'Units already used this month where this tier starts (0 for the first tier; 2000000 for "2,000,001 to ...").' },
              to: { type: ['number', 'null'], description: 'Units used this month where the tier ends (10000000 for "... to 10,000,000"). Every tier except the last has one; null only for the last, open-ended tier.' },
              list: { type: 'number', description: 'List price per unit_size units, before the discount.' },
            } } },
          tier_scope: { type: 'string', enum: SCOPE, description: 'Only if the form counts this product differently from the rest.' },
          tier_pricing: { type: 'string', enum: Object.keys(PRICING), description: 'Only if the form prices this product differently from the rest.' },
        } } },
    },
  } },
}

const PROMPT = `This is a SaaS order form. Read its usage pricing and call record_terms once.
Use list prices (before any discount) for each tier. Use the tier boundaries the form gives, as units already used that month when the tier starts. If the form gives a customer price next to the list price, still use the list price and the discount. Copy quotes exactly from the document.`

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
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

  const request = {
    modelId,
    messages: [{ role: 'user', content: [
      { document: { format: 'pdf', name: 'order-form', source: { bytes: pdf } } },
      { text: PROMPT },
    ] }],
    toolConfig: { tools: [{ toolSpec: TOOL }], toolChoice: { tool: { name: TOOL.name } } },
    // Greedy decoding, as Amazon Nova's tool use guidance recommends.
    inferenceConfig: { maxTokens: 3000, temperature: 0 },
    additionalModelRequestFields: { inferenceConfig: { topK: 1 } },
  }
  let out
  try {
    out = await bedrock.send(new ConverseCommand(request))
  } catch (e) {
    // The model occasionally writes a malformed tool call. Greedy decoding would repeat it,
    // so the second try samples.
    if (e.name !== 'ModelErrorException') throw e
    const { additionalModelRequestFields: _greedy, ...rest } = request
    out = await bedrock.send(new ConverseCommand({ ...rest, inferenceConfig: { maxTokens: 3000, temperature: 0.3 } }))
  }
  const call = out.output?.message?.content?.find((c) => c.toolUse)?.toolUse
  if (!call) return send(res, 502, { error: "The order form couldn't be read. Enter the terms by hand." })
  const input = call.input ?? {}
  const { terms, problems } = checkTerms({
    ...input,
    tier_mode: PRICING[input.tier_pricing],
    products: Array.isArray(input.products) ? input.products.map((p) => ({ ...p, tier_mode: PRICING[p?.tier_pricing] })) : input.products,
    minimum: Number(input.minimum_monthly) > 0
      ? { monthly: input.minimum_monthly, line: input.minimum_line ?? '', basis: BASIS[input.minimum_basis] ?? 'net' }
      : null,
  })
  const quote = (field, q) => (typeof q === 'string' && q.trim() ? [{ field, quote: q.trim().slice(0, 600) }] : [])
  const evidence = [
    ...quote('Discount', input.discount_quote),
    ...quote('Tier volume', input.tier_scope_quote),
    ...quote('Tier pricing', input.tier_pricing_quote),
    ...(Number(input.minimum_monthly) > 0 ? quote('Minimum', input.minimum_quote) : []),
    ...(Array.isArray(input.products) ? input.products.slice(0, 50).flatMap((p) => quote(String(p?.name ?? '').slice(0, 200), p?.quote)) : []),
  ]
  send(res, 200, { terms, problems, evidence, usage: out.usage })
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
