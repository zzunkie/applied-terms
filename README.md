# Applied Terms

Applied Terms checks a usage-based SaaS invoice against the order form, line by line. It
works out which pricing rule reproduces each billed amount to the cent, shows where that rule
departs from the order form, and writes the correction request.

- Live app: https://applied-terms.amplify.app (the sample opens without signing in)
- Category: Workplace efficiency (`#workplace-efficiency`)

## The problem

A company that pays several usage-based vendors (messaging, identity checks, data lookups)
gets an invoice export per vendor each month: thousands of lines, each with a quantity and an
amount. The export does not say which price tier or discount produced the amount. Tier prices
depend on how much was used earlier in the month and on how the vendor counts that usage
(across all regions, per region, per day), so a single line cannot be checked by looking at
it. A finance or FinOps analyst who suspects a billing error has to rebuild the vendor's
rating logic in a spreadsheet with running totals, which is rarely done for a monthly invoice.

## What it does

1. Upload the order form PDF. Amazon Nova 2 Lite, through Amazon Bedrock,
   reads the discount, the tier table, how tier volume is counted, how tier prices apply and
   any monthly minimum. Each value appears next to the sentence it came from, a quote whose
   words or value are not in the PDF's text is marked for checking, and the user reviews the
   table before saving it.
2. Upload the vendor's line-item CSV. Columns are matched by header name, and each match can
   be changed.
3. One SQL function, `check_invoice`, prices every line under the order form and
   under the other rules a billing system might use: tier volume counted across all regions,
   per region or per day; graduated pricing (each unit at its own tier) or volume pricing
   (every unit at the tier the total reaches); and the roundest discount rate that fits. It
   keeps the rule that reproduces the billed amount to the cent. Lines that only another
   rule reproduces are grouped, totaled against the order form, and explained by the first
   line where the two rules give different prices. When a second rule also fits some of
   those lines, the report names the line that rules it out. A minimum commitment shortfall
   line is re-measured the same way: on usage at list prices, usage fees after the discount,
   usage fees as billed, or no usage at all.
4. The findings become a correction request letter with every affected line
   attached, and a read-only link the vendor can open without an account.

## Sample

The app opens on a fictional vendor, Kestrel Relay, and three monthly invoices with 2,161
lines across eight regions. Three billing mistakes are planted:

| Month | What the vendor's system did | Lines | Billed above the order form |
|---|---|---|---|
| January | Measured the $45,000 monthly minimum on usage after the 20% discount; the order form counts usage at list prices, so no shortfall was owed | 1 | $1,024.92 |
| February | Counted Messages tier volume separately in each region instead of across regions | 184 | $6,578.73 |
| March 14 to 31 | Applied 12% off list instead of 20% (the same amounts as a 10% list price increase at 20% off) | 432 | $2,371.17 |

The check finds all three, with no false positives among the other 1,544 lines, and totals
$9,974.82 above the order form. `scripts/make-sample.mjs` rates the invoices with its own
code and writes the rule behind each line to an answer key; `npm run check-sample` compares
the SQL check with it line by line.

The page opens on the reports saved in `public/sample/reports.json` and replaces them when its
own check returns, because the first check after the backend has been idle takes about 9
seconds. A line above the findings says which of the two is on screen. `npm run check-sample`
also fails when the saved reports differ from the SQL check; `npm run check-sample -- --save`
writes them again.

`node scripts/check-cases.mjs --random 1000` goes wider. It draws 1,000 random order forms
(1 to 3 products with 1 to 4 tiers, each way of counting tier volume, graduated or volume
pricing, a round discount, and a monthly minimum in about a third of them) with a month of
usage over 1 to 8 regions. In four months out of five it plants one billing mistake from a
random day: another count, the other tier pricing, another discount, or the minimum measured
another way. The script rates the invoice with its own code and compares every line of the
SQL result with the planted rule:

| Lines | Result |
|---|---|
| 55,239 usage lines billed differently from the order form | 53,534 attributed to the planted rule, 1,705 to another rule that gives the same cents for that line, 0 missed |
| 210,391 usage lines billed as the order form says | 0 flagged |
| 173 minimum shortfall lines | 173 measured as billed |

`node scripts/check-edges.mjs` covers inputs a real export can bring, through the app's own CSV
reader, report text and request builder: repeated line numbers and a file holding two invoices,
blank quantity or amount cells, a charge no rule reproduces, a line with no usage, a contract
amount of exactly half a cent, and a usage overcharge offset by an undercharged minimum
shortfall line, where the request must not ask for a credit. The report, the request and its
downloadable CSV must agree on the total.

The first runs found two faults that the sample did not show, both fixed in the last three
migrations: a line of a few cents that fits both -1% and 0% was left unexplained, and when
several rules reproduced the same lines, one that changed more than the contract needed
could be reported.

## How it is built

```mermaid
flowchart LR
  B[Browser: Vite + React] -->|Data API, publishable key| P[(Amplify Postgres:<br/>tables with row level security,<br/>check_invoice)]
  B -->|POST /api/extract-terms| N[Node.js server on Amplify]
  N -->|Converse API, PDF document + its text + tool schema| BR[Amazon Bedrock:<br/>Nova 2 Lite]
  N -->|logs the call as the user| P
```

- AWS Amplify Gen 3 hosts the site and a small Node.js server for `/api`, packaged by
  `@aws-amplifygen3/adapter-nodejs` (`amplify.jsonc`). Sign-in is Amplify's email and
  password auth.
- Amplify Postgres (`migrations/`) holds contracts, invoices, correction requests and an
  extraction log, each with row level security that limits rows to their owner. The check
  is `check_invoice(terms, lines)`, called through the Data API. The sample and "Check your
  own invoice" call it without signing in. A vendor opens a request through
  `shared_request(token)`, which returns the saved snapshot for that token.
- Amazon Bedrock is connected as an Amplify integration pinned to the Nova 2 Lite global
  inference profile. `server/order-form.mjs` sends the PDF as a document block together with
  its text layer (read with unpdf), and asks for a tool call whose schema asks for the quoted
  sentence before each value. The first try uses Nova 2 extended thinking at low effort, which
  lines prices up with the right column of a wide price table (about 40 seconds for one). If
  it fails quickly, a second try answers directly; both stop at 52 seconds, inside the
  60-second function limit. The platform ends a request that has sent nothing for 25 seconds,
  so the route answers 200 at once and sends a space every 5 seconds until the JSON is ready. Each quote is then looked up in the PDF's
  text, a PDF without text or an answer whose price rows are not in it is refused, and
  `shared/terms.mjs` validates the result. A database trigger caps reads at 10 a day per user.
  The server is bundled with esbuild (`scripts/build-server.mjs`) before the adapter packages
  it.
- The app was built with the AWS Amplify skill from the AWS Agent Toolkit. How the skill
  shaped the code is in [docs/amplify-skill.md](docs/amplify-skill.md).

## Run locally

Requires Node.js 22, Docker, and AWS CLI 2.43 or later (for `aws amplifygen3`).

In one terminal, install and start the local stack; it keeps running:

```sh
npm install
aws amplifygen3 local run          # Postgres, auth, migrations and the Vite dev server
```

In a second terminal, the PDF reading route; it keeps running too:

```sh
npm run api                        # /api on 127.0.0.1:8787, see below
```

In a third, the checks:

```sh
node scripts/make-sample.mjs       # sample files and scripts/answer-key.json
npm run check-sample               # SQL check vs. the answer key
node scripts/check-cases.mjs       # pricing modes, per-product rules and minimums on synthetic invoices
node scripts/check-cases.mjs --random 1000   # random order forms with planted mistakes
node scripts/check-edges.mjs       # repeated line numbers, blank cells, half a cent, offsets
```

`npm run api` reads AWS credentials from the usual SDK chain and needs Bedrock access to
`BEDROCK_MODEL_ID` (for example `global.amazon.nova-2-lite-v1:0`) in `BEDROCK_REGION`, plus
`AMPLIFY_BACKEND_URL=http://localhost:3001` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY=hpk_v1.local`.
Everything except reading a PDF works without it.

## Cost

The app runs on the AWS Amplify Basic plan (the Amplify free tier), which has no charge
within its limits. Reading the sample order form costs about $0.007 to $0.013 in Bedrock
tokens (2,874 input and, in four runs, 2,388 to 4,585 output tokens, most of them thinking)
and takes 19 to 32 seconds. All AWS usage on the account through December 10,
mostly model trials while building, came to $0.15 and was covered by AWS Free Tier credits.

## License

MIT, see [LICENSE](LICENSE).
