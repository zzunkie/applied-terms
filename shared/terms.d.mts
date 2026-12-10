export type Scope = 'all_regions' | 'per_region' | 'per_day'
export type Mode = 'graduated' | 'volume'
export type Tier = { from: number; to: number | null; list: number }
export type Product = { name: string; unit?: string; tier_scope?: Scope; tier_mode?: Mode; tiers: Tier[] }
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
  tier_mode: Mode
  products: Product[]
}
export const SCOPES: Scope[]
export const MODES: Mode[]
export function checkTerms(input: unknown): { terms: Terms; problems: string[] }
