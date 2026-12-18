// ── Precio de mercado de un listing, para la extensión ───────────────────────
//
// GET ?externalId=mp_<id> → P25 / mediana / P75 de su config (o línea+chip),
// el mismo cálculo de la tabla de Listings. La extensión lo pinta junto al
// precio en el detalle del artículo de Marketplace. Sesión o API key.

import { prisma } from '@/lib/db'
import { NextResponse } from 'next/server'
import { requireSessionOrApiKey, CORS_HEADERS, corsOk } from '@/lib/api-auth'
import { buildMarketPrices, getElecSettings, loadWindowRows } from '@/lib/electronicos/stats'
import { marketRef } from '@/lib/electronicos/market-ref'
import { configShort } from '@/lib/electronicos/categories'
import type { Category } from '@/lib/electronicos/categories'

export function OPTIONS() {
  return corsOk()
}

export async function GET(req: Request) {
  const authError = await requireSessionOrApiKey(req)
  if (authError) {
    authError.headers.set('Access-Control-Allow-Origin', '*')
    return authError
  }
  const externalId = new URL(req.url).searchParams.get('externalId')
  if (!externalId) return NextResponse.json({ error: 'externalId requerido' }, { status: 400, headers: CORS_HEADERS })

  const listing = await prisma.elecListing.findUnique({
    where: { externalId },
    select: { price: true, flags: true, line: true, chip: true, ramGb: true, ssdGb: true, configKey: true, category: true, opportunityScore: true },
  })
  if (!listing) return NextResponse.json({ found: false }, { headers: CORS_HEADERS })

  const settings = await getElecSettings()
  const market = buildMarketPrices(await loadWindowRows(settings, listing.category as Category))
  const ref = marketRef(listing, market, settings.minSample)

  return NextResponse.json({
    found: true,
    config: listing.line ? configShort(listing) : null,
    price: listing.price,
    score: listing.opportunityScore,
    ref: ref && { low: ref.p25, median: ref.median, high: ref.sellPrice, n: ref.n, basis: ref.basis },
  }, { headers: CORS_HEADERS })
}
