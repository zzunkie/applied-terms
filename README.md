# Applied Terms

Checks a usage-based SaaS invoice against the order form, line by line.

An invoice export lists each usage line's quantity and amount, but not which price tier or
discount produced the amount. Tier prices depend on how much was used earlier in the month,
so Applied Terms re-prices every line under the order form and under other ways a billing
system might count, price and discount (volume across all regions, per region, or per day;
each unit at its own tier, or every unit at the tier the total reaches; any round discount),
and keeps the rule that reproduces the billed amount to the cent. Lines
that only another rule reproduces are grouped, totalled against the order form price, and
explained by the first line where the rules part. A correction request letter and a
read-only link for the vendor are built from the same numbers.

## How it is built

- **Amplify Gen 3** app: a Vite + React site and a small Node.js server for `/api`, packaged
  by `@aws-amplifygen3/adapter-nodejs` (`amplify.jsonc`).
- **Postgres backend** (`migrations/`): contracts, invoices, correction requests and an
  extraction log, each with row level security. The check itself is one SQL function,
  `check_invoice(terms, lines)`, called through the Data API; the signed-out sample and
  "check your own invoice" call it without storing anything. Vendors open a request through
  `shared_request(token)`.
- **Amazon Bedrock** (Amazon Nova 2 Lite through its global inference profile, pinned by an
  Amplify integration): `POST
  /api/extract-terms` reads the pricing table from an order form PDF with the Converse API
  and a tool schema. The result is checked in code (`shared/terms.mjs`) and shown with the
  sentence each value came from; the user edits and saves it. Each call is logged as the
  signed-in user first, and a trigger caps it at 10 a day per user.

## Sample data

`scripts/make-sample.mjs` writes a fictional vendor's order form and three monthly invoices
(2,161 lines) to `public/sample/`, with three billing mistakes planted: in January, the
minimum shortfall measured on usage after the discount while the order form counts usage at
list prices; in February, message tiers counted per region; from March 14, 12% off instead
of 20%. It also writes
`scripts/answer-key.json`, and `scripts/check-sample.mjs` compares the SQL check with it.

## Run locally

```sh
npm install
aws amplifygen3 local run          # Postgres, auth and the Vite dev server
npm run api                        # /api on 127.0.0.1:8787 (needs AWS credentials with Bedrock access)
npm run check-sample               # SQL check vs. the planted answer key
node scripts/check-cases.mjs       # volume pricing, per-product rules and minimums on synthetic invoices
```
