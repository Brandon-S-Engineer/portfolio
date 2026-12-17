// Búsquedas rápidas de Marketplace (CDMX, más nuevos primero). Todas viven en la
// tabla ElecSearch: texto (se arma el link de Marketplace) o un link completo.

export type QuickSearch = { id: string; query: string; label?: string | null; groupName: string; minPrice: number | null; position: number }

export const isLink = (q: string) => /^https?:\/\//i.test(q.trim())

/** Link que abre la búsqueda: el link tal cual, o el de Marketplace armado con el texto. */
export function searchUrl(s: Pick<QuickSearch, 'query' | 'minPrice'>): string {
  return isLink(s.query) ? s.query.trim() : marketplaceUrl(s.query, s.minPrice)
}

/** Nombre a mostrar: el que le pusiste, el texto, o lo que busca el link (q=). */
export function searchTitle(s: Pick<QuickSearch, 'query' | 'label'>): string {
  if (s.label?.trim()) return s.label.trim()
  if (!isLink(s.query)) return s.query
  try {
    const u = new URL(s.query.trim())
    const q = u.searchParams.get('q') ?? u.searchParams.get('query')
    return q ? q.replace(/\s+/g, ' ').slice(0, 80) : `${u.hostname.replace(/^www\./, '')}${u.pathname}`
  } catch { return s.query }
}

/** Debajo del nombre: el precio mínimo (Marketplace) o el sitio (links). */
export function searchHost(q: string): string | null {
  if (!isLink(q)) return null
  try { return new URL(q.trim()).hostname.replace(/^www\./, '') } catch { return null }
}

const BASE = 'https://www.facebook.com/marketplace/mexicocity/search'

export function marketplaceUrl(query: string, minPrice: number | null): string {
  // Mismo formato que el link de Marketplace (espacios como %20, no +)
  const min = minPrice ? `minPrice=${minPrice}&` : ''
  return `${BASE}?${min}sortBy=creation_time_descend&query=${encodeURIComponent(query)}&exact=false`
}
