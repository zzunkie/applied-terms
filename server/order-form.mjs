// Reads the pricing terms of an order form PDF with Bedrock, and checks that the sentences the
// model quotes are in the PDF. Used by server/index.mjs; kept apart so the same code can be run
// on test PDFs.

import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import { extractText, getDocumentProxy } from 'unpdf'
import { checkTerms } from '../shared/terms.mjs'

const SCOPE = ['all_regions', 'per_region', 'per_day']
// Plain-language names for the two ways a tier price can apply; the app calls them graduated and volume.
const PRICING = { units_within_each_tier: 'graduated', all_units_at_reached_tier: 'volume' }
const BASIS = { fees_after_discount: 'net', usage_at_list_prices: 'list' }

// Each quote comes before the value read from it, so the model copies the sentence first.
export const TOOL = {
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
          tiers: { type: 'array', description: 'The price tiers in order. Usage the price list includes at no charge (a free usage cap, a free allowance, or units included in the plan) is the first tier, with list price 0.', items: {
            type: 'object', required: ['from', 'list'],
            properties: {
              from: { type: 'number', description: 'Units already used this month where this tier starts (0 for the first tier; 2000000 for "2,000,001 to ...").' },
              to: { type: ['number', 'null'], description: 'Units used this month where the tier ends (10000000 for "... to 10,000,000"). Every tier except the last has one; null only for the last, open-ended tier.' },
              list: { type: 'number', description: 'List price per unit_size units, before the discount. 0 for usage included at no charge.' },
            } } },
          tier_scope: { type: 'string', enum: SCOPE, description: 'Only if the form counts this product differently from the rest.' },
          tier_pricing: { type: 'string', enum: Object.keys(PRICING), description: 'Only if the form prices this product differently from the rest.' },
        } } },
    },
  } },
}

export const PROMPT = `This is a SaaS order form. Read its usage pricing and call record_terms once.
Use list prices (before any discount) for each tier. Use the tier boundaries the form gives, as units already used that month when the tier starts. If the form gives a customer price next to the list price, still use the list price and the discount. Copy quotes exactly from the document.`

/** The PDF's text layer, page after page. Empty for a scan or a blank page. */
export async function pdfText(bytes) {
  const doc = await getDocumentProxy(new Uint8Array(bytes))
  const { text } = await extractText(doc, { mergePages: true })
  return text
}

/**
 * Asks the model for the terms, with the PDF's text layer next to the document so table rows can
 * be read cell by cell. The first try thinks before answering (Nova 2 extended thinking, low
 * effort), which lines prices up with the right column of a wide table; a wide price list takes
 * it about 45 seconds. If that try fails or returns a malformed tool call with `retryMs` still
 * left, a second try answers directly with greedy decoding. Both stop at `budgetMs`, so the
 * request stays inside the 60-second function limit; a first try cut off at the budget gets no second
 * try, because a direct read of a wide table can place prices in the wrong column.
 * @returns {Promise<{input: any, usage: {inputTokens: number, outputTokens: number}, attempts: any[]}>}
 */
export async function askModel(bedrock, modelId, pdf, text, { budgetMs = 52000, retryMs = 20000 } = {}) {
  const end = Date.now() + budgetMs
  const content = [{ document: { format: 'pdf', name: 'order-form', source: { bytes: pdf } } }, { text: PROMPT }]
  if (text.trim()) content.push({ text: `The document's text layer, for reading table rows and copying quotes:\n${text}` })
  const base = { modelId, messages: [{ role: 'user', content }] }
  const tries = [
    { request: { ...base, toolConfig: { tools: [{ toolSpec: TOOL }], toolChoice: { auto: {} } }, inferenceConfig: { maxTokens: 8000 },
      additionalModelRequestFields: { reasoningConfig: { type: 'enabled', maxReasoningEffort: 'low' } } } },
    // Greedy decoding, as Amazon Nova's tool use guidance recommends.
    { request: { ...base, toolConfig: { tools: [{ toolSpec: TOOL }], toolChoice: { tool: { name: TOOL.name } } }, inferenceConfig: { maxTokens: 3000, temperature: 0 },
      additionalModelRequestFields: { inferenceConfig: { topK: 1 } } } },
  ]
  const usage = { inputTokens: 0, outputTokens: 0 }
  const attempts = []
  for (const [i, { request }] of tries.entries()) {
    const left = end - Date.now()
    if (i > 0 && left < retryMs) break
    let out
    try {
      out = await bedrock.send(new ConverseCommand(request), { abortSignal: AbortSignal.timeout(left) })
    } catch (e) {
      if (!['ModelErrorException', 'AbortError', 'TimeoutError'].includes(e.name)) throw e
      attempts.push({ error: e.name })
      continue
    }
    usage.inputTokens += out.usage?.inputTokens ?? 0
    usage.outputTokens += out.usage?.outputTokens ?? 0
    attempts.push({ stop: out.stopReason, usage: out.usage })
    const call = out.output?.message?.content?.find((c) => c.toolUse)?.toolUse
    if (call && out.stopReason !== 'malformed_tool_use') return { input: call.input ?? {}, usage, attempts }
  }
  return { input: null, usage, attempts }
}

/** The model's answer in the app's terms shape, with checkTerms' problems. */
export function toTerms(input) {
  return checkTerms({
    ...input,
    tier_mode: PRICING[input.tier_pricing],
    products: Array.isArray(input.products) ? input.products.map((p) => ({ ...p, tier_mode: PRICING[p?.tier_pricing] })) : input.products,
    minimum: Number(input.minimum_monthly) > 0
      ? { monthly: input.minimum_monthly, line: input.minimum_line ?? '', basis: BASIS[input.minimum_basis] ?? 'net' }
      : null,
  })
}

// Words and numbers, so line breaks, table spacing, "$" and thousands separators don't matter.
const words = (s) => (String(s).normalize('NFKC').toLowerCase().match(/[a-z]+|\d+(?:[.,]\d+)*/g) ?? [])
  .map((w) => (/^\d/.test(w) ? String(Number(w.replace(/,/g, ''))) : w))

/**
 * Whether a quote can be found in the PDF's text: every number in it appears there, and nearly
 * every word. A table row may be quoted with some columns left out, so order isn't required, and
 * a text layer may run neighbouring table cells together ("EssentialsUnlimited"), so a word may
 * also be found inside the letters of the text.
 */
export function inText(quote, index) {
  const q = words(quote)
  const nums = q.filter((w) => /^\d/.test(w))
  const rest = q.filter((w) => !/^\d/.test(w) && w.length > 2)
  if (nums.length + rest.length === 0) return false
  if (!nums.every((n) => index.words.has(n))) return false
  return rest.filter((w) => index.words.has(w) || index.letters.includes(w)).length >= Math.ceil(rest.length * 0.8)
}

/** The PDF text, prepared for inText. */
export const textIndex = (text) => ({ words: new Set(words(text)), letters: String(text).normalize('NFKC').toLowerCase().replace(/[^a-z]/g, '') })

/**
 * The quoted sentences. Each is `found` when it is in the PDF's text and the value read from it
 * is stated: the discount or the minimum in its sentence, and every non-zero price of a product's
 * tiers somewhere in the PDF (a product's rows can sit in two tables, a base price and discounts).
 * `product` marks a product's price rows.
 */
export function evidence(input, text) {
  const index = textIndex(text)
  const item = (field, quote, { inQuote = [], inPdf = [], product = false } = {}) => {
    if (typeof quote !== 'string' || !quote.trim() || quote.trim().toLowerCase() === 'null') return []
    const said = new Set(words(quote))
    const found = inText(quote, index) && inQuote.every((v) => said.has(String(Number(v)))) && inPdf.every((v) => index.words.has(String(Number(v))))
    return [{ field, quote: quote.trim().slice(0, 600), product, found }]
  }
  const prices = (p) => (Array.isArray(p?.tiers) ? p.tiers.map((t) => t?.list).filter((v) => Number(v) > 0) : [])
  return [
    ...item('Discount', input.discount_quote, { inQuote: Number(input.discount_pct) > 0 ? [input.discount_pct] : [] }),
    ...item('Tier volume', input.tier_scope_quote),
    ...item('Tier pricing', input.tier_pricing_quote),
    ...(Number(input.minimum_monthly) > 0 ? item('Minimum', input.minimum_quote, { inQuote: [input.minimum_monthly] }) : []),
    ...(Array.isArray(input.products) ? input.products.slice(0, 50).flatMap((p) => item(String(p?.name ?? '').slice(0, 200), p?.quote, { inPdf: prices(p), product: true })) : []),
  ]
}
