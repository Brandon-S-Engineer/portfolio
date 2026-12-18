// ── Referencia de mercado de un listing (P25 / mediana / P75) ────────────────
//
// Pura (sin prisma): la usan la tabla de Listings en el navegador y el endpoint
// /api/electronicos/listings/mercado que consulta la extensión en el detalle.

import { cleanPrices, isPriceUsable, percentile } from './math'
import { coarseKey, coarseLabel } from './categories'
import type { MarketPrices } from './stats'

export type MarketRef = { p25: number; median: number; sellPrice: number; n: number; basis: string }

type RefListing = { price: number | null; flags: unknown; line: string | null; chip: string | null; configKey: string | null }

/** Quita una vez el precio del propio listing (si cuenta para el mercado): no se compara contra sí mismo. */
function withoutSelf(prices: number[] | undefined, l: RefListing): number[] {
  if (!prices) return []
  if (!isPriceUsable(l)) return prices
  const i = prices.indexOf(l.price!)
  return i < 0 ? prices : [...prices.slice(0, i), ...prices.slice(i + 1)]
}

/** Config exacta si hay muestra suficiente; si no, línea+chip (o modelo). */
export function marketRef(l: RefListing, market: MarketPrices, minSample: number): MarketRef | null {
  let group: number[] = []
  let basis = 'config'
  if (l.configKey && !l.configKey.includes('?')) group = withoutSelf(market.byConfig[l.configKey], l)
  const k = coarseKey(l)
  if (group.length < minSample && k) {
    group = withoutSelf(market.byCoarse[k], l)
    basis = coarseLabel(l.line)
  }
  if (group.length < minSample) return null
  const prices = cleanPrices(group)
  return {
    p25: percentile(prices, 0.25)!,
    median: percentile(prices, 0.5)!,
    sellPrice: percentile(prices, 0.75)!,
    n: prices.length,
    basis,
  }
}
