export type Scope = 'all_regions' | 'per_region' | 'per_day'
export type Tier = { from: number; to: number | null; list: number }
export type Product = { name: string; unit?: string; tiers: Tier[] }
export type Terms = {
  vendor: string
  name: string
  customer?: string
  order_form?: string
  currency: string
  term_start: string | null
  term_end: string | null
  discount_pct: number
  unit_size: number
  tier_scope: Scope
  products: Product[]
}
export const SCOPES: Scope[]
export function checkTerms(input: unknown): { terms: Terms; problems: string[] }
