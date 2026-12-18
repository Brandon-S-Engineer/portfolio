'use client'

import {
  useReactTable, getCoreRowModel, getSortedRowModel,
  flexRender, type ColumnDef, type SortingState,
} from '@tanstack/react-table'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  ExternalLink, RefreshCw, Loader2, ChevronDown, ChevronRight, Bell, Copy, Download, Trash2,
  Pencil, MessageSquare, ShoppingCart, AlertTriangle, X, Eye, Search, ShieldAlert,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useVisiblePolling } from '@/lib/use-visible-polling'
import type { ElecListingDTO } from '@/lib/electronicos/serialize'
import { isIphone16Plus } from '@/lib/electronicos/iphone-catalog'
import type { MarketPrices } from '@/lib/electronicos/stats'
import { cleanPrices, isPriceUsable, marginTarget, percentile } from '@/lib/electronicos/math'
import { coarseKey, coarseLabel, parseConfigKey } from '@/lib/electronicos/categories'
import {
  CATALOG, CATEGORY_META, ScoreBadge, SpecsEditorDialog, ZoneBadge, configShort, daysAgo, matchesSearch,
  downloadFile, formatDays, formatSsd, money, scoreTier, type Category,
} from './shared'

// ── Referencia de mercado (client-side, misma lógica que el score) ────────────

type MarketRef = { p25: number; median: number; sellPrice: number; n: number; basis: string }

/** Quita una vez el precio del propio listing (si cuenta para el mercado): no se compara contra sí mismo. */
function withoutSelf(prices: number[] | undefined, l: ElecListingDTO): number[] {
  if (!prices) return []
  if (!isPriceUsable(l)) return prices
  const i = prices.indexOf(l.price!)
  return i < 0 ? prices : [...prices.slice(0, i), ...prices.slice(i + 1)]
}

function buildMarketRefs(listings: ElecListingDTO[], market: MarketPrices, minSample: number): Map<string, MarketRef> {
  const refs = new Map<string, MarketRef>()
  for (const l of listings) {
    let group: number[] = []
    let basis = 'config'
    if (l.configKey && !l.configKey.includes('?')) group = withoutSelf(market.byConfig[l.configKey], l)
    const k = coarseKey(l)
    if (group.length < minSample && k) {
      group = withoutSelf(market.byCoarse[k], l)
      basis = coarseLabel(l.line)
    }
    if (group.length < minSample) continue
    const prices = cleanPrices(group)
    refs.set(l.id, {
      p25: percentile(prices, 0.25)!,
      median: percentile(prices, 0.5)!,
      sellPrice: percentile(prices, 0.75)!,
      n: prices.length,
      basis,
    })
  }
  return refs
}

/** Los listings nuevos que llegan por polling entran al mercado, como antes. */
function addToMarket(market: MarketPrices, ls: ElecListingDTO[]): MarketPrices {
  const usable = ls.filter((l) => isPriceUsable(l))
  if (!usable.length) return market
  const next: MarketPrices = { byConfig: { ...market.byConfig }, byCoarse: { ...market.byCoarse } }
  for (const l of usable) {
    if (l.configKey && !l.configKey.includes('?')) next.byConfig[l.configKey] = [...(next.byConfig[l.configKey] ?? []), l.price!]
    const k = coarseKey(l)
    if (k) next.byCoarse[k] = [...(next.byCoarse[k] ?? []), l.price!]
  }
  return next
}

/** 2300 → "2.3k", -800 → "-800" */
function kShort(n: number) {
  const sign = n < 0 ? '-' : ''
  const a = Math.abs(n)
  if (a < 1000) return `${sign}${Math.round(a)}`
  return `${sign}${(a / 1000).toFixed(1).replace(/\.0$/, '')}k`
}

/** Oferta que deja el margen meta contra el precio de venta P75 (redondeada a $500; audífonos a $100). */
function suggestOffer(l: ElecListingDTO, ref: MarketRef | undefined) {
  if (!ref || !l.price) return null
  const step = l.category === 'AUDIO' ? 100 : 500
  const target = Math.floor((ref.sellPrice - marginTarget(l.line, ref.sellPrice)) / step) * step
  const offer = Math.min(l.price, target)
  if (offer <= 0) return null
  return { offer, margin: ref.sellPrice - offer }
}

function sellerMessage(l: ElecListingDTO, offer: number | null) {
  const meta = CATEGORY_META[l.category as Category] ?? CATEGORY_META.MACBOOK
  const known = meta.hasChip ? !!(l.line && l.chip) : !!l.line
  const cfg = configShort(l).replace(/ · \?/g, '').replace(/ · /g, ' ')
  // Algunas etiquetas ya traen el nombre ("iPad 9 (A13)") — no repetirlo
  const what = known ? (cfg.startsWith(meta.label) ? cfg : `${meta.label} ${cfg}`) : l.title
  const base = `¡Hola! ¿Sigue disponible tu ${what}?`
  if (!offer || !l.price || offer >= l.price) return `${base} Me interesa, ¿podemos vernos hoy en una plaza? Pago en efectivo.`
  return `${base} Me interesa. ¿Aceptarías ${money(offer)} en efectivo? Puedo verte hoy en una plaza comercial.`
}

// ── Alertas (mismo patrón que Upwork) ────────────────────────────────────────

let audioCtx: AudioContext | null = null
function unlockAlertAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (Ctx) audioCtx = new Ctx()
  }
  audioCtx?.resume().catch(() => {})
}
function playAlertChime(elite: boolean) {
  if (!audioCtx) return
  const now = audioCtx.currentTime
  const notes = elite ? [880, 1174.66, 1567.98] : [880, 1318.51]
  notes.forEach((freq, i) => {
    const osc = audioCtx!.createOscillator()
    const gain = audioCtx!.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    const start = now + i * 0.11
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(0.2, start + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45)
    osc.connect(gain)
    gain.connect(audioCtx!.destination)
    osc.start(start)
    osc.stop(start + 0.45)
  })
}

function notifyListing(l: ElecListingDTO) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return
  const n = new Notification(`💻 Score ${l.opportunityScore}/100 — ${money(l.price)}`, {
    body: `${l.title}\n${l.locationText ?? ''}`,
    tag: l.externalId,
  })
  n.onclick = () => { window.open(l.url, '_blank'); n.close() }
}

function AlertToastCard({ l, onClose }: { l: ElecListingDTO; onClose: () => void }) {
  return (
    <div role='alert' className='relative flex w-full items-start gap-3 rounded-lg border border-l-4 border-l-green-500 bg-background px-4 py-3 pr-7 shadow-xl animate-in fade-in slide-in-from-bottom-4 zoom-in-95 duration-300'>
      <button type='button' onClick={onClose} aria-label='Cerrar' className='absolute right-1.5 top-1.5 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground'>
        <X className='h-3.5 w-3.5' />
      </button>
      <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 animate-pulse items-center justify-center rounded-full', 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400')}>
        <Bell className='h-4 w-4' />
      </span>
      <div className='min-w-0 flex-1'>
        <div className='flex items-center gap-2'>
          <span className='text-[10px] font-bold uppercase tracking-wide text-green-600 dark:text-green-400'>💻 Oportunidad</span>
          <ScoreBadge score={l.opportunityScore} />
        </div>
        <div className='mt-0.5 truncate text-sm font-medium'>{l.title}</div>
        <div className='truncate text-xs text-muted-foreground'>{money(l.price)} · {l.locationText ?? '—'}</div>
      </div>
      <button type='button' onClick={() => window.open(l.url, '_blank')} className='shrink-0 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90'>
        Abrir
      </button>
    </div>
  )
}

// ── Export ───────────────────────────────────────────────────────────────────

// "Score + nuevos": 20 puntos menos por día de publicado (tope 5 días): un 70 de hoy le gana a un 85 de ayer
const freshKey = (l: ElecListingDTO) => l.opportunityScore == null
  ? -Infinity
  : l.opportunityScore - 20 * Math.min(5, daysAgo(l.postedAt ?? l.firstSeenAt) ?? 5)
/** Sospechoso: la bandera del server (>35% bajo P25) o ≥35% abajo de la mediana que se ve como "% vs mercado". */
const isSuspicious = (l: ElecListingDTO, ref?: MarketRef) =>
  l.sospechoso || (!!ref && !!l.price && (l.price - ref.median) / ref.median <= -0.35)

const TOP_SCORE = 80

function exportRow(l: ElecListingDTO, ref?: MarketRef) {
  return {
    titulo: l.title,
    url: l.url,
    fuente: l.sourceName,
    precio: l.price,
    precioAnterior: l.originalPrice,
    config: configShort(l),
    linea: l.line, chip: l.chip, ramGb: l.ramGb, ssdGb: l.ssdGb, anio: l.year,
    bateriaSalud: l.batteryHealth, ciclos: l.batteryCycles,
    condicion: l.condition,
    flags: Object.entries(l.flags).filter(([, v]) => v).map(([k]) => k).join(','),
    ubicacion: l.locationText, zona: l.zoneName ?? l.zoneKind,
    score: l.opportunityScore,
    sospechoso: l.sospechoso,
    razones: l.scoreReasons.map((r) => `${r.pts > 0 ? '+' : ''}${r.pts} ${r.why}`).join(' | '),
    mercadoP25: ref?.p25 ?? null, mercadoMediana: ref?.median ?? null, mercadoVentaP75: ref?.sellPrice ?? null, mercadoN: ref?.n ?? null,
    estado: l.status, diasEnMercado: l.daysOnMarket,
    primeraVez: l.firstSeenAt, ultimaVez: l.lastSeenAt,
    confianzaParser: l.parseConfidence,
    descripcion: l.description,
  }
}

function toCsv(rows: Record<string, unknown>[]) {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  const esc = (v: unknown) => {
    if (v == null) return ''
    const s = String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n')
}

// ── Filtros ──────────────────────────────────────────────────────────────────

type Filters = {
  q: string
  scoreMin: number
  line: string
  chip: string
  ram: string
  ssd: string
  zone: string // COMPRA | VENTA | OTRA
  source: string // MARKETPLACE | FB_GROUP
  priceMin: string
  priceMax: string
  maxAgeDays: string
  status: string // ACTIVO | DESAPARECIDO | COMPRADO | ''
  review: boolean
  configKey: string // viene de la tabla de precios
  vigilando: boolean
  sinVistos: boolean
  sinSospechosos: boolean
  ip16: boolean // solo iPhone 16 en adelante
  gainMin: string // ganancia mínima (P75 − precio publicado)
}

const filtersKey = (c: Category) => (c === 'MACBOOK' ? 'elec-listings-filters' : `elec-listings-filters-${c}`)
const FILTERS_DEFAULT: Filters = {
  q: '', scoreMin: 0, line: '', chip: '', ram: '', ssd: '', zone: '', source: '',
  priceMin: '', priceMax: '', maxAgeDays: '', status: 'ACTIVO', review: false, configKey: '',
  vigilando: false, sinVistos: false, sinSospechosos: true, ip16: false, gainMin: '',
}

function loadStoredFilters(c: Category): Filters {
  if (typeof window === 'undefined') return FILTERS_DEFAULT
  try {
    const raw = window.localStorage.getItem(filtersKey(c))
    if (!raw) return FILTERS_DEFAULT
    const stored = JSON.parse(raw) as Partial<Filters> & { sospV?: number }
    const f = { ...FILTERS_DEFAULT, ...stored }
    // "Sin sospechosos" pasó a estar activo de inicio: los filtros guardados antes lo traían apagado
    if (!stored.sospV) f.sinSospechosos = true
    delete (f as { sospV?: number }).sospV
    // Filtro guardado con la escala vieja (0–10): pásalo a 0–100
    if (f.scoreMin > 0 && f.scoreMin <= 10) f.scoreMin *= 10
    return f
  } catch { return FILTERS_DEFAULT }
}

const sel = 'border rounded-md px-2 py-2 text-sm bg-background h-9'

function FilterRow({ label, wrap, children }: { label: string; wrap?: boolean; children: ReactNode }) {
  return (
    <div className='grid gap-1.5 sm:grid-cols-[4.5rem_1fr] sm:items-center sm:gap-3'>
      <span className='text-xs font-medium uppercase tracking-wide text-muted-foreground'>{label}</span>
      <div className={wrap ? 'flex flex-wrap items-center gap-2' : 'grid grid-cols-2 md:grid-cols-4 gap-2'}>{children}</div>
    </div>
  )
}

// Orden, página y último anuncio abierto se guardan por categoría: al abrir un
// anuncio y regresar (o si el celular recarga la pestaña) todo sigue igual.
type ViewState = {
  sorting: SortingState
  priceSortMode: 'neutro' | 'asc' | 'desc' | 'market'
  scoreSortMode: 'desc' | 'fresh'
  pageIndex: number
  lastOpenedId: string | null
}
const viewKey = (c: Category) => `elec-listings-view-${c}`
const VIEW_DEFAULT: ViewState = { sorting: [{ id: 'opportunityScore', desc: true }], priceSortMode: 'neutro', scoreSortMode: 'desc', pageIndex: 0, lastOpenedId: null }
const PAGE_SIZE = 25

// Listings que ya abriste (por navegador): se ven en gris
const seenKey = (c: Category) => `elec-listings-seen-${c}`
function loadSeen(c: Category): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try { return new Set(JSON.parse(window.localStorage.getItem(seenKey(c)) ?? '[]') as string[]) } catch { return new Set() }
}

function loadView(c: Category): ViewState {
  if (typeof window === 'undefined') return VIEW_DEFAULT
  try {
    const raw = window.localStorage.getItem(viewKey(c))
    if (!raw) return VIEW_DEFAULT
    const v = { ...VIEW_DEFAULT, ...(JSON.parse(raw) as Partial<ViewState>) }
    // 'asc' (peor score) y 'clean' (+ nuevos sin sospechosos) ya no existen
    return (v.scoreSortMode as string) !== 'desc' && v.scoreSortMode !== 'fresh' ? { ...v, scoreSortMode: 'desc', sorting: VIEW_DEFAULT.sorting } : v
  } catch { return VIEW_DEFAULT }
}

// ── Main ─────────────────────────────────────────────────────────────────────

export default function ElecListingsTable({
  category, listings, setListings, capturedCount, market: initialMarket, minScoreAlert, onMinScoreAlertChange, minSample, configFilter, onClearConfigFilter, onRegisterTrade,
}: {
  category: Category
  listings: ElecListingDTO[]
  setListings: (fn: (prev: ElecListingDTO[]) => ElecListingDTO[]) => void
  capturedCount: number
  market: MarketPrices
  minScoreAlert: number
  onMinScoreAlertChange: (v: number) => void
  minSample: number
  configFilter: string | null
  onClearConfigFilter: () => void
  onRegisterTrade: (l: ElecListingDTO) => void
}) {
  const [initialView] = useState(() => loadView(category))
  const [sorting, setSorting] = useState<SortingState>(initialView.sorting)
  // El header de Precio itera 4 estados en vez del asc/desc genérico de la tabla:
  // neutro (vuelve al orden por score) → menor a mayor → mayor a menor → mejor descuento vs mercado primero
  const [priceSortMode, setPriceSortMode] = useState<ViewState['priceSortMode']>(initialView.priceSortMode)
  // El de Score itera mejor → mejor y más nuevo (para contactar primero lo bueno recién publicado)
  const [scoreSortMode, setScoreSortMode] = useState<ViewState['scoreSortMode']>(initialView.scoreSortMode)
  const [pageIndex, setPageIndex] = useState(initialView.pageIndex)
  const [lastOpenedId, setLastOpenedId] = useState<string | null>(initialView.lastOpenedId)
  const [seenIds, setSeenIds] = useState<Set<string>>(() => loadSeen(category))
  // Orden congelado: el polling (cada 20 s) y el re-score al abrir un anuncio no
  // mueven las filas. Lo nuevo espera en "Mostrar N nuevos"; el orden se
  // recalcula solo al cambiar orden/filtros o al pedirlo.
  const [frozenOrder, setFrozenOrder] = useState<string[] | null>(null)
  const [orderVersion, setOrderVersion] = useState(0)
  const meta = CATEGORY_META[category]
  const [filters, setFilters] = useState<Filters>(() => loadStoredFilters(category))
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [recalculating, setRecalculating] = useState(false)
  const [purging, setPurging] = useState(false)
  const [editing, setEditing] = useState<ElecListingDTO | null>(null)

  useEffect(() => {
    try { window.localStorage.setItem(filtersKey(category), JSON.stringify({ ...filters, sospV: 1 })) } catch { /* modo privado */ }
  }, [filters, category])
  useEffect(() => {
    const v: ViewState = { sorting, priceSortMode, scoreSortMode, pageIndex, lastOpenedId }
    try { window.localStorage.setItem(viewKey(category), JSON.stringify(v)) } catch { /* modo privado */ }
  }, [sorting, priceSortMode, scoreSortMode, pageIndex, lastOpenedId, category])
  useEffect(() => {
    if (configFilter) setFilters((f) => ({ ...f, configKey: configFilter, status: '' }))
  }, [configFilter])

  const [market, setMarket] = useState(initialMarket)
  const refs = useMemo(() => buildMarketRefs(listings, market, minSample), [listings, market, minSample])

  // De entrada solo vienen activos, comprados y vigilados; "Desaparecidos" o "Todos" piden el resto una vez
  const [allLoaded, setAllLoaded] = useState(false)
  useEffect(() => {
    if (allLoaded || (filters.status !== 'DESAPARECIDO' && filters.status !== '')) return
    let alive = true
    fetch(`/api/electronicos/listings?category=${category}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { data: ElecListingDTO[] } | null) => {
        if (!alive || !d) return
        setListings((prev) => {
          const byId = new Map(d.data.map((l) => [l.id, l]))
          for (const l of prev) byId.set(l.id, l) // lo que ya está en pantalla es igual o más fresco
          return Array.from(byId.values())
        })
        d.data.forEach((l) => knownIds.current.add(l.id))
        setAllLoaded(true)
        setOrderVersion((v) => v + 1)
      })
      .catch(() => { /* se reintenta al volver a elegir el filtro */ })
    return () => { alive = false }
  }, [filters.status, allLoaded, category, setListings])

  // ── Notificaciones + polling ─────────────────────────────────────────────
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission()
    window.addEventListener('pointerdown', unlockAlertAudio, { once: true })
    window.addEventListener('keydown', unlockAlertAudio, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unlockAlertAudio)
      window.removeEventListener('keydown', unlockAlertAudio)
    }
  }, [])

  const minScoreRef = useRef(minScoreAlert)
  minScoreRef.current = minScoreAlert
  const cursorRef = useRef(new Date().toISOString())
  const knownIds = useRef(new Set(listings.map((l) => l.id)))

  // Cada 30 s con la pestaña visible. Oculta, sigue solo mientras la extensión esté mandando
  // listings (10 min sin nada nuevo → se calla y la base puede dormir); al volver se pone al día.
  useVisiblePolling(async () => {
    try {
      const since = cursorRef.current
      cursorRef.current = new Date().toISOString()
      const res = await fetch(`/api/electronicos/listings?category=${category}&since=${encodeURIComponent(since)}`)
      if (!res.ok) return false
      const { data } = (await res.json()) as { data: ElecListingDTO[] }
      if (!data.length) return false
      setListings((prev) => {
        const byId = new Map(prev.map((l) => [l.id, l]))
        for (const l of data) byId.set(l.id, l)
        return Array.from(byId.values())
      })
      const fresh = data.filter((l) => !knownIds.current.has(l.id))
      fresh.forEach((l) => knownIds.current.add(l.id))
      if (fresh.length) setMarket((m) => addToMarket(m, fresh))
      for (const l of fresh.filter((x) => (x.opportunityScore ?? 0) >= minScoreRef.current).slice(0, 5)) {
        const elite = (l.opportunityScore ?? 0) >= 90
        notifyListing(l)
        playAlertChime(elite)
        toast.custom((t) => <AlertToastCard l={l} onClose={() => toast.dismiss(t)} />, { duration: elite ? Infinity : 10000 })
      }
      return true
    } catch { return false /* reintenta en el próximo tick */ }
  }, 30000, { hiddenWhileActiveMs: 10 * 60_000 })

  const reload = useCallback(async () => {
    const res = await fetch(`/api/electronicos/listings?category=${category}${allLoaded ? '' : '&base=1'}`)
    if (res.ok) {
      const { data } = await res.json()
      setListings(() => data)
      setOrderVersion((v) => v + 1)
    }
  }, [setListings, category, allLoaded])

  const handleRecalcular = async () => {
    setRecalculating(true)
    try {
      const res = await fetch('/api/electronicos/recalcular', { method: 'POST' })
      if (!res.ok) throw new Error()
      const d = await res.json()
      toast.success(`${d.reparsed} re-parseados · ${d.scored} scores · ${d.disappeared} desaparecidos${d.removed ? ` · ${d.removed} descartados` : ''}`)
      await reload()
    } catch {
      toast.error('Error al recalcular')
    } finally {
      setRecalculating(false)
    }
  }

  const handlePurgar = async () => {
    const keep = listings.filter((l) => l.comprado).length
    if (!confirm(`¿Borrar ${capturedCount - keep} listings capturados${keep ? ` (se conservan ${keep} comprados)` : ''}? No se puede deshacer.`)) return
    setPurging(true)
    try {
      const res = await fetch(`/api/electronicos/listings?category=${category}`, { method: 'DELETE' })
      if (!res.ok) throw new Error()
      const d = await res.json()
      toast.success(`${d.deleted} borrados${d.kept ? ` — ${d.kept} conservados` : ''}`)
      await reload()
    } catch {
      toast.error('Error al limpiar')
    } finally {
      setPurging(false)
    }
  }

  const patch = async (l: ElecListingDTO, body: Record<string, unknown>, optimistic: Partial<ElecListingDTO>) => {
    setListings((prev) => prev.map((x) => (x.id === l.id ? { ...x, ...optimistic } : x)))
    try {
      const res = await fetch(`/api/electronicos/listings/${l.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      // 404 = la ingesta ya lo borró (p. ej. la descripción nueva lo descartó): se quita y ya
      if (res.status === 404) { setListings((prev) => prev.filter((x) => x.id !== l.id)); toast('Ese listing ya se había quitado solo'); return }
      if (!res.ok) throw new Error()
      const updated = await res.json()
      setListings((prev) => prev.map((x) => (x.id === l.id ? updated : x)))
    } catch {
      setListings((prev) => prev.map((x) => (x.id === l.id ? l : x)))
      toast.error('No se pudo guardar')
    }
  }

  // Eliminar = ocultar (datos incorrectos): sale de la tabla y de precios, y la extensión no lo revive
  const hide = async (l: ElecListingDTO) => {
    setListings((prev) => prev.filter((x) => x.id !== l.id))
    const res = await fetch(`/api/electronicos/listings/${l.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oculto: true }),
    }).catch(() => null)
    // 404 = la ingesta ya lo borró (descartado por la descripción nueva, p. ej. batería baja): ya está eliminado
    if (res?.status === 404) { toast('Listing eliminado'); return }
    if (!res?.ok) { setListings((prev) => [l, ...prev]); toast.error('No se pudo eliminar'); return }
    toast('Listing eliminado', {
      action: {
        label: 'Deshacer',
        onClick: async () => {
          const r = await fetch(`/api/electronicos/listings/${l.id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oculto: false }),
          }).catch(() => null)
          if (!r?.ok) return
          const restored = (await r.json()) as ElecListingDTO
          setListings((prev) => [restored, ...prev.filter((x) => x.id !== l.id)])
        },
      },
    })
  }

  const copy = async (text: string, msg: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(msg) } catch { toast.error('No se pudo copiar') }
  }

  // ── Filtrado ─────────────────────────────────────────────────────────────
  // Los filtros se aplican al cambiarlos tú. Lo que ya está en la tabla congelada
  // se queda aunque cambie solo (lo marcaste visto, la extensión trajo la
  // descripción y bajó el score…): si no, el listing que abriste desaparece al volver.
  const passes = useCallback((l: ElecListingDTO) => {
    if (filters.q && !matchesSearch(filters.q, l.title, configShort(l))) return false
    if (filters.configKey && l.configKey !== filters.configKey) return false
    if (filters.scoreMin > 0 && (l.opportunityScore ?? -1) < filters.scoreMin) return false
    if (filters.line && l.line !== filters.line) return false
    if (filters.ip16 && category === 'IPHONE' && !isIphone16Plus(l.line)) return false
    if (filters.chip && l.chip !== filters.chip) return false
    if (filters.ram && String(l.ramGb) !== filters.ram) return false
    if (filters.ssd && String(l.ssdGb) !== filters.ssd) return false
    if (filters.zone && l.zoneKind !== filters.zone) return false
    if (filters.source && l.source !== filters.source) return false
    if (filters.priceMin && (l.price ?? 0) < Number(filters.priceMin)) return false
    if (filters.priceMax && (l.price ?? Infinity) > Number(filters.priceMax)) return false
    if (filters.maxAgeDays && (daysAgo(l.postedAt ?? l.firstSeenAt) ?? 0) > Number(filters.maxAgeDays)) return false
    if (filters.status === 'COMPRADO' ? !l.comprado : filters.status && l.status !== filters.status) return false
    if (filters.review && !l.needsReview) return false
    if (filters.vigilando && !l.vigilando) return false
    if (filters.sinVistos && seenIds.has(l.id) && !l.vigilando) return false
    if (filters.sinSospechosos && isSuspicious(l, refs.get(l.id))) return false
    if (filters.gainMin) {
      const ref = refs.get(l.id)
      if (!ref || !l.price || ref.sellPrice - l.price < Number(filters.gainMin)) return false
    }
    return true
  }, [filters, seenIds, refs, category])
  const passesRef = useRef(passes)
  passesRef.current = passes
  const frozenIds = useMemo(() => (frozenOrder ? new Set(frozenOrder) : null), [frozenOrder])
  const filtered = useMemo(() => listings.filter((l) => frozenIds?.has(l.id) || passes(l)), [listings, passes, frozenIds])

  const topListings = useMemo(() => listings
    .filter((l) => l.status === 'ACTIVO' && (l.opportunityScore ?? 0) >= TOP_SCORE)
    .sort((a, b) => freshKey(b) - freshKey(a)), [listings])

  const reviewCount = useMemo(() => listings.filter((l) => l.needsReview && l.status === 'ACTIVO').length, [listings])
  const chips = Array.from(new Set(CATALOG.flatMap((e) => e.chips)))
  const hasFilters = JSON.stringify({ ...filters }) !== JSON.stringify(FILTERS_DEFAULT)

  // ── Columnas ─────────────────────────────────────────────────────────────
  const columns: ColumnDef<ElecListingDTO>[] = [
    {
      id: 'expand',
      header: '',
      cell: ({ row }) => (
        <button onClick={(e) => { e.stopPropagation(); setExpandedId(expandedId === row.original.id ? null : row.original.id) }} className='p-1 text-muted-foreground hover:text-foreground'>
          {expandedId === row.original.id ? <ChevronDown className='h-3.5 w-3.5' /> : <ChevronRight className='h-3.5 w-3.5' />}
        </button>
      ),
    },
    {
      accessorKey: 'opportunityScore',
      header: 'Score',
      sortingFn: (a, b) => {
        if (scoreSortMode === 'fresh') return freshKey(a.original) - freshKey(b.original)
        return (a.original.opportunityScore ?? -1) - (b.original.opportunityScore ?? -1)
      },
      cell: ({ row }) => <ScoreBadge score={row.original.opportunityScore} />,
    },
    {
      id: 'links',
      header: 'Links',
      cell: ({ row }) => {
        const l = row.original
        const btn = 'p-1.5 rounded hover:bg-muted inline-flex items-center text-muted-foreground hover:text-foreground transition-colors'
        return (
          <div className='flex items-center gap-0.5' onClick={(e) => e.stopPropagation()}>
            <button
              type='button'
              className={cn(btn, l.vigilando && 'text-blue-600 dark:text-blue-400 bg-blue-500/10 hover:text-blue-700')}
              title={l.vigilando ? 'Vigilando — clic para dejar de vigilar' : 'Vigilar (lo contactaste o lo quieres seguir)'}
              onClick={() => patch(l, { vigilando: !l.vigilando }, { vigilando: !l.vigilando })}
            ><Eye className='h-3.5 w-3.5' /></button>
            <button type='button' className={cn(btn, 'hover:text-red-600')} title='Eliminar (datos incorrectos): sale de la tabla y de precios' onClick={() => hide(l)}><Trash2 className='h-3.5 w-3.5' /></button>
            <button type='button' className={btn} title='Copiar para Claude' onClick={() => copy(JSON.stringify(exportRow(l, refs.get(l.id)), null, 2), 'Listing copiado')}><Copy className='h-3.5 w-3.5' /></button>
            <a href={l.url} target='_blank' rel='noopener noreferrer' onClick={() => openListing(l.id)} className={btn} title='Abrir publicación'><ExternalLink className='h-3.5 w-3.5' /></a>
          </div>
        )
      },
    },
    {
      accessorKey: 'price',
      header: 'Precio',
      sortingFn: (a, b) => {
        if (priceSortMode === 'market') {
          const delta = (row: typeof a) => {
            const ref = refs.get(row.original.id)
            return ref && row.original.price != null ? (row.original.price - ref.median) / ref.median : Infinity
          }
          return delta(a) - delta(b)
        }
        return (a.original.price ?? 0) - (b.original.price ?? 0)
      },
      cell: ({ row }) => {
        const l = row.original
        const ref = refs.get(l.id)
        const delta = ref && l.price ? (l.price - ref.median) / ref.median : null
        return (
          <div className='whitespace-nowrap'>
            <div className='font-medium'>{money(l.price)}</div>
            <div className='text-xs'>
              {l.originalPrice && <span className='text-muted-foreground line-through mr-1'>{money(l.originalPrice)}</span>}
              {delta != null && (
                <span className={delta <= -0.1 ? 'text-green-600 dark:text-green-400' : delta >= 0.1 ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'} title={`Mediana ${money(ref!.median)} (${ref!.basis}, n=${ref!.n})`}>
                  {delta > 0 ? '+' : ''}{Math.round(delta * 100)}% vs mercado
                </span>
              )}
              {ref && l.price ? (
                <span className={cn('ml-1 font-medium', ref.sellPrice - l.price > 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400')} title={`Ganancia si compras al precio publicado y vendes en P75 ${money(ref.sellPrice)}`}>
                  · {kShort(ref.sellPrice - l.price)}
                </span>
              ) : null}
            </div>
          </div>
        )
      },
    },
    {
      accessorKey: 'title',
      header: 'Listing',
      cell: ({ row }) => {
        const l = row.original
        return (
          <div className='flex items-center gap-3 max-w-[420px]'>
            {l.imageUrl
              ? <img src={l.imageUrl} alt='' referrerPolicy='no-referrer' className='h-10 w-10 rounded object-cover shrink-0 bg-muted' />
              : <div className='h-10 w-10 rounded bg-muted shrink-0' />}
            <div className='min-w-0'>
              <div className='font-medium text-sm truncate'>{l.title}</div>
              <div className='text-xs text-muted-foreground truncate flex items-center gap-1'>
                {isSuspicious(l, refs.get(l.id)) && <span title='Precio ≥35% abajo del mercado: probable anzuelo/estafa'><ShieldAlert className='h-3 w-3 text-red-500 shrink-0' /></span>}
                {l.needsReview && <AlertTriangle className='h-3 w-3 text-amber-500 shrink-0' />}
                {configShort(l)}
                {l.batteryHealth ? ` · 🔋${l.batteryHealth}%` : ''}
              </div>
            </div>
          </div>
        )
      },
    },
    {
      id: 'zone',
      accessorFn: (l) => l.zoneKind,
      header: 'Zona',
      cell: ({ row }) => (
        <div className='space-y-0.5'>
          <ZoneBadge kind={row.original.zoneKind} name={row.original.zoneName} />
          <div className='text-xs text-muted-foreground truncate max-w-[140px]'>{row.original.locationText ?? '—'}</div>
        </div>
      ),
    },
    {
      id: 'age',
      accessorFn: (l) => daysAgo(l.postedAt ?? l.firstSeenAt),
      header: 'Antigüedad',
      cell: ({ row }) => {
        const l = row.original
        return (
          <div className='text-xs text-muted-foreground whitespace-nowrap' title={`Visto por primera vez ${new Date(l.firstSeenAt).toLocaleString('es-MX')}`}>
            {formatDays(daysAgo(l.postedAt ?? l.firstSeenAt))}
            {l.status === 'DESAPARECIDO' && <div className='text-amber-600 dark:text-amber-400'>{l.soldConfirmed ? 'vendido' : 'desapareció'} · {formatDays(l.daysOnMarket)}</div>}
          </div>
        )
      },
    },
    {
      accessorKey: 'comprado',
      header: 'Comprado',
      cell: ({ row }) => (
        <div onClick={(e) => e.stopPropagation()}>
          <Switch checked={row.original.comprado} onChange={(v) => patch(row.original, { comprado: v }, { comprado: v })} />
        </div>
      ),
    },
  ]

  const table = useReactTable({
    data: filtered,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    // La paginación es propia (pageIndex): sin esto la tabla resetea su estado interno en cada
    // render (las columnas se recrean) y entra en un loop que remonta las filas sin parar
    autoResetAll: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  const sortedRows = table.getRowModel().rows
  const sortedRef = useRef(sortedRows)
  sortedRef.current = sortedRows
  const orderKeyRef = useRef<string | null>(null)

  // Re-ordenar (y volver a la página 1) solo cuando el usuario cambia orden o filtros.
  // Al montar se respeta la página guardada; la llave evita resetearla en el doble render de dev.
  useEffect(() => {
    setFrozenOrder(sortedRef.current.filter((r) => passesRef.current(r.original)).map((r) => r.original.id))
    const key = JSON.stringify([sorting, priceSortMode, scoreSortMode, filters, orderVersion])
    if (orderKeyRef.current !== null && orderKeyRef.current !== key) setPageIndex(0)
    orderKeyRef.current = key
  }, [sorting, priceSortMode, scoreSortMode, filters, orderVersion])

  // Antes de congelar (primer render) se usa el orden vivo
  const rowById = new Map(sortedRows.map((r) => [r.original.id, r]))
  const baseRows = frozenOrder ? frozenOrder.flatMap((id) => rowById.get(id) ?? []) : sortedRows
  // Los que estás vigilando (ojito) siempre arriba, en el mismo orden entre ellos
  const orderedRows = [...baseRows.filter((r) => r.original.vigilando), ...baseRows.filter((r) => !r.original.vigilando)]
  const pendingNew = frozenIds ? sortedRows.filter((r) => !frozenIds.has(r.original.id)).length : 0
  const pageCount = Math.max(1, Math.ceil(orderedRows.length / PAGE_SIZE))
  const page = Math.min(pageIndex, pageCount - 1)
  const pageRows = orderedRows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const openListing = (id: string) => {
    setLastOpenedId(id)
    if (seenIds.has(id)) return
    const next = new Set(seenIds).add(id)
    setSeenIds(next)
    try { window.localStorage.setItem(seenKey(category), JSON.stringify([...next].slice(-5000))) } catch { /* modo privado */ }
  }

  const set = (p: Partial<Filters>) => setFilters((f) => ({ ...f, ...p }))

  return (
    <div className='space-y-4'>
      {/* Barra de filtros */}
      <div className='space-y-3'>
        <div className='flex flex-wrap gap-2'>
          <div className='relative flex-1 min-w-[14rem]'>
            <Search className='absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none' />
            <Input placeholder='Buscar en títulos (ej. 15 pro 256)' value={filters.q} onChange={(e) => set({ q: e.target.value })} className='pl-8' />
          </div>
          <div className='flex items-center gap-1.5 px-2.5 h-9 rounded-md border bg-accent/40' title='Se guarda solo'>
            <Bell className='h-3.5 w-3.5 text-muted-foreground' />
            <span className='text-sm text-muted-foreground whitespace-nowrap'>Alertarme si score ≥</span>
            <Input type='number' min={0} max={100} step={5} value={minScoreAlert} onChange={(e) => onMinScoreAlertChange(Number(e.target.value))} className='w-14 h-7 border-0 bg-transparent px-1 text-center' />
          </div>
        </div>

        <div className='rounded-lg border p-3 space-y-2.5'>
          <FilterRow label='Equipo'>
            <select value={filters.line} onChange={(e) => set({ line: e.target.value })} className={cn(sel, 'w-full')}>
              <option value=''>Modelo</option>
              {meta.lines.map((l) => <option key={l} value={l}>{meta.lineLabel[l]}</option>)}
            </select>
            {meta.hasChip && <>
              <select value={filters.chip} onChange={(e) => set({ chip: e.target.value })} className={cn(sel, 'w-full')}>
                <option value=''>Chip</option>
                {chips.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={filters.ram} onChange={(e) => set({ ram: e.target.value })} className={cn(sel, 'w-full')}>
                <option value=''>RAM</option>
                {[8, 16, 18, 24, 32, 36, 48, 64].map((r) => <option key={r} value={r}>{r}GB</option>)}
              </select>
            </>}
            {meta.hasStorage && (
              <select value={filters.ssd} onChange={(e) => set({ ssd: e.target.value })} className={cn(sel, 'w-full')}>
                <option value=''>{meta.storageLabel}</option>
                {meta.storageOptions.map((s) => <option key={s} value={s}>{formatSsd(s)}</option>)}
              </select>
            )}
            {category === 'IPHONE' && (
              <label className='flex items-center gap-2 h-9 px-2.5 rounded-md border text-sm cursor-pointer select-none hover:bg-accent/40' title='Solo iPhone 16, 16e, 17, Air, 18 y más nuevos'>
                <input type='checkbox' checked={filters.ip16} onChange={(e) => set({ ip16: e.target.checked })} className='h-4 w-4 accent-primary' />
                iPhone 16 +
              </label>
            )}
          </FilterRow>
          <FilterRow label='Precio'>
            <Input type='number' placeholder='$ mínimo' value={filters.priceMin} onChange={(e) => set({ priceMin: e.target.value })} />
            <Input type='number' placeholder='$ máximo' value={filters.priceMax} onChange={(e) => set({ priceMax: e.target.value })} />
            <select value={filters.scoreMin} onChange={(e) => set({ scoreMin: Number(e.target.value) })} className={cn(sel, 'w-full')}>
              <option value={0}>Score: todos</option>
              {[40, 50, 60, 70, 80, 90].map((n) => <option key={n} value={n}>Score ≥ {n}</option>)}
            </select>
            <select value={filters.gainMin} onChange={(e) => set({ gainMin: e.target.value })} className={cn(sel, 'w-full')} title='Ganancia si compras al precio publicado y vendes en P75'>
              <option value=''>Ganancia: toda</option>
              {[1000, 1500, 2000, 2500, 3000, 4000, 5000].map((n) => <option key={n} value={n}>Ganancia ≥ {money(n)}</option>)}
            </select>
          </FilterRow>
          <FilterRow label='Origen'>
            <select value={filters.zone} onChange={(e) => set({ zone: e.target.value })} className={cn(sel, 'w-full')}>
              <option value=''>Zona: todas</option>
              <option value='COMPRA'>Mi zona</option>
              <option value='VENTA'>Cercana</option>
              <option value='OTRA'>Otra</option>
            </select>
            <select value={filters.source} onChange={(e) => set({ source: e.target.value })} className={cn(sel, 'w-full')}>
              <option value=''>Fuente: todas</option>
              <option value='MARKETPLACE'>Marketplace</option>
              <option value='FB_GROUP'>Grupos</option>
            </select>
            <select value={filters.maxAgeDays} onChange={(e) => set({ maxAgeDays: e.target.value })} className={cn(sel, 'w-full')}>
              <option value=''>Antigüedad: toda</option>
              {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>≤ {d}d</option>)}
            </select>
            <select value={filters.status} onChange={(e) => set({ status: e.target.value })} className={cn(sel, 'w-full')}>
              <option value=''>Estado: todos</option>
              <option value='ACTIVO'>Activos</option>
              <option value='DESAPARECIDO'>Desaparecidos</option>
              <option value='COMPRADO'>Comprados</option>
            </select>
          </FilterRow>
          <FilterRow label='Mostrar' wrap>
            <Button variant={filters.review ? 'default' : 'outline'} size='sm' onClick={() => set({ review: !filters.review })} title='Listings con specs dudosos — corrígelos desde la fila (Corregir specs) o elimínalos'>
              <AlertTriangle className='h-3.5 w-3.5 mr-1.5' />
              Revisar ({reviewCount})
            </Button>
            <Button variant={filters.vigilando ? 'default' : 'outline'} size='sm' onClick={() => set({ vigilando: !filters.vigilando })} title='Solo los que marcaste con el ojo'>
              <Eye className='h-3.5 w-3.5 mr-1.5' />
              Vigilando ({listings.filter((l) => l.vigilando).length})
            </Button>
            <Button variant={filters.sinVistos ? 'default' : 'outline'} size='sm' onClick={() => set({ sinVistos: !filters.sinVistos })} title='Esconde los que ya abriste (en gris)'>
              Sin vistos
            </Button>
            <Button variant={filters.sinSospechosos ? 'default' : 'outline'} size='sm' onClick={() => set({ sinSospechosos: !filters.sinSospechosos })} title='Esconde los que están 35% o más abajo del mercado (probable anzuelo/estafa)'>
              <ShieldAlert className='h-3.5 w-3.5 mr-1.5' />
              Sin sospechosos
            </Button>
            {hasFilters && (
              <Button variant='ghost' size='sm' className='ml-auto' onClick={() => { setFilters(FILTERS_DEFAULT); onClearConfigFilter() }}>Limpiar filtros</Button>
            )}
          </FilterRow>
        </div>

        <div className='flex items-center justify-between gap-x-4 gap-y-2 flex-wrap'>
          <div className='text-sm text-muted-foreground'>
            {filtered.length} listing{filtered.length !== 1 ? 's' : ''}{filtered.length !== capturedCount && ` de ${capturedCount}`}
            {filters.configKey && (
              <span className='ml-2 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs'>
                {configShort(parseConfigKey(filters.configKey))}
                <button onClick={() => { set({ configKey: '' }); onClearConfigFilter() }} className='hover:text-foreground'>✕</button>
              </span>
            )}
          </div>
          <div className='flex flex-wrap items-center gap-2 justify-end'>
            <Button variant='outline' size='sm' disabled={!topListings.length} title={`Activos con score ${TOP_SCORE}+, ordenados por Score + nuevos`} onClick={() => {
              downloadFile(JSON.stringify({ generado: new Date().toISOString(), orden: 'Score + nuevos', scoreMin: TOP_SCORE, listings: topListings.map((l) => exportRow(l, refs.get(l.id))) }, null, 2), `${category.toLowerCase()}s-top-${new Date().toISOString().slice(0, 10)}.json`, 'application/json')
              toast.success(`${topListings.length} listings descargados — pégaselos a Claude`)
            }}>
              <Download className='h-3.5 w-3.5 mr-1.5' />
              Descargar {topListings.length || ''} con {TOP_SCORE}+ para Claude
            </Button>
            <Button variant='outline' size='sm' disabled={!filtered.length} onClick={() => downloadFile(toCsv(filtered.map((l) => exportRow(l, refs.get(l.id)))), `${category.toLowerCase()}s-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8')}>
              CSV
            </Button>
            <span className='hidden sm:block h-5 w-px bg-border mx-1' />
            <Button variant='outline' size='sm' onClick={handleRecalcular} disabled={recalculating} title='Re-parsea specs, reasigna zonas, detecta desaparecidos y recalcula scores'>
              {recalculating ? <Loader2 className='h-3.5 w-3.5 mr-1.5 animate-spin' /> : <RefreshCw className='h-3.5 w-3.5 mr-1.5' />}
              Recalcular scores
            </Button>
            <Button variant='outline' size='sm' onClick={handlePurgar} disabled={purging} className='text-destructive hover:text-destructive' title='Borra lo capturado (conserva comprados y trades)'>
              {purging ? <Loader2 className='h-3.5 w-3.5 mr-1.5 animate-spin' /> : <Trash2 className='h-3.5 w-3.5 mr-1.5' />}
              Limpiar guardados
            </Button>
          </div>
        </div>
      </div>

      {pendingNew > 0 && (
        <button
          onClick={() => setOrderVersion((v) => v + 1)}
          className='w-full rounded-md border border-blue-500/40 bg-blue-500/5 px-3 py-2 text-sm text-blue-700 dark:text-blue-400 hover:bg-blue-500/10 transition-colors'
        >
          {pendingNew} {pendingNew === 1 ? 'listing nuevo' : 'listings nuevos'} · Mostrar y reordenar
        </button>
      )}

      <div className='rounded-md border overflow-x-auto'>
        <table className='w-full text-sm'>
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className='border-b bg-muted/50'>
                {hg.headers.map((header) => {
                  const isPrice = header.column.id === 'price'
                  const isScore = header.column.id === 'opportunityScore'
                  const onClick = isPrice
                    ? () => {
                      const next = priceSortMode === 'neutro' ? 'asc' : priceSortMode === 'asc' ? 'desc' : priceSortMode === 'desc' ? 'market' : 'neutro'
                      setPriceSortMode(next)
                      setScoreSortMode('desc')
                      if (next === 'neutro') setSorting([{ id: 'opportunityScore', desc: true }])
                      // market: menor a mayor % vs mediana (el descuento más grande primero, no el peor sobreprecio)
                      else setSorting([{ id: 'price', desc: next === 'desc' }])
                    }
                    : isScore
                      ? () => {
                        const sortedByScore = sorting[0]?.id === 'opportunityScore'
                        const next = !sortedByScore ? 'desc' : scoreSortMode === 'desc' ? 'fresh' : 'desc'
                        setScoreSortMode(next)
                        setPriceSortMode('neutro')
                        setSorting([{ id: 'opportunityScore', desc: true }])
                      }
                      : header.column.getToggleSortingHandler()
                  const active = header.column.getIsSorted()
                  return (
                    <th key={header.id} onClick={onClick} className='px-4 py-3 text-left font-medium text-muted-foreground cursor-pointer select-none whitespace-nowrap'>
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      {isPrice && active
                        ? (priceSortMode === 'market' ? ' mejor desc. ↓' : priceSortMode === 'asc' ? ' ↑' : ' ↓')
                        // En dos renglones para que la columna no se ensanche por el título
                        : isScore && active && scoreSortMode === 'fresh' ? <> +<br />nuevos ↓</>
                          : active === 'asc' ? ' ↑' : active === 'desc' ? ' ↓' : ''}
                    </th>
                  )
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className='px-4 py-12 text-center text-muted-foreground'>
                  {listings.length ? 'No hay listings con esos filtros' : `Aún no hay capturas — ${meta.emptyHint}`}
                </td>
              </tr>
            ) : pageRows.map((row) => {
              const l = row.original
              const ref = refs.get(l.id)
              const offer = suggestOffer(l, ref)
              const tier = l.opportunityScore != null ? scoreTier(l.opportunityScore) : 'low'
              return (
                <Fragment key={row.id}>
                  <tr
                    onClick={() => { setExpandedId(expandedId === l.id ? null : l.id); openListing(l.id) }}
                    className={cn('border-b hover:bg-muted/30 transition-colors cursor-pointer', l.status === 'DESAPARECIDO' && 'opacity-60', tier === 'elite' && 'bg-blue-50/40 dark:bg-blue-950/10', seenIds.has(l.id) && lastOpenedId !== l.id && !l.vigilando && 'opacity-50 grayscale', lastOpenedId === l.id && 'bg-amber-50/70 dark:bg-amber-950/20 shadow-[inset_3px_0_0_theme(colors.amber.500)]', l.vigilando && 'shadow-[inset_3px_0_0_theme(colors.blue.500)]')}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className='px-4 py-3'>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                    ))}
                  </tr>
                  {expandedId === l.id && (
                    <tr className='border-b bg-muted/20'>
                      <td colSpan={columns.length} className='px-4 py-3 space-y-3'>
                        <div className='grid gap-3 md:grid-cols-3'>
                          <div className='space-y-1 text-xs'>
                            <div className='font-medium text-muted-foreground'>Mercado ({ref ? `${ref.basis}, n=${ref.n}` : 'poca data'})</div>
                            {ref ? (
                              <div>P25 {money(ref.p25)} · mediana {money(ref.median)} · venta P75 {money(ref.sellPrice)}</div>
                            ) : <div className='text-muted-foreground'>Se necesitan ≥{minSample} listings comparables</div>}
                            {offer && (
                              <div className='text-green-700 dark:text-green-400'>Oferta sugerida {money(offer.offer)} → margen {money(offer.margin)}</div>
                            )}
                          </div>
                          <div className='space-y-1 text-xs'>
                            <div className='font-medium text-muted-foreground'>Specs</div>
                            <div>{configShort(l)}{l.year ? ` · ${l.year}` : ''}{l.color ? ` · ${l.color}` : ''}</div>
                            <div>
                              {l.batteryHealth ? `Batería ${l.batteryHealth}%` : ''}{l.batteryCycles != null ? ` · ${l.batteryCycles} ciclos` : ''}
                              {l.condition ? ` · ${l.condition}` : ''}
                            </div>
                            <div className='flex flex-wrap gap-1'>
                              {Object.entries(l.flags).filter(([, v]) => v).map(([k]) => (
                                <span key={k} className='px-1.5 py-0.5 rounded bg-muted text-muted-foreground'>{k}</span>
                              ))}
                            </div>
                            <div className='text-muted-foreground'>Confianza parser {Math.round(l.parseConfidence * 100)}%{l.specsManual ? ' (manual)' : ''}{l.parseNotes ? ` — ${l.parseNotes}` : ''}</div>
                          </div>
                          <div className='flex flex-wrap gap-2 items-start md:justify-end'>
                            <Button size='sm' variant='outline' onClick={() => copy(sellerMessage(l, offer?.offer ?? null), 'Mensaje copiado — pégalo en Messenger')}>
                              <MessageSquare className='h-3.5 w-3.5 mr-1.5' /> Mensaje al vendedor
                            </Button>
                            <Button size='sm' variant='outline' onClick={() => onRegisterTrade(l)}>
                              <ShoppingCart className='h-3.5 w-3.5 mr-1.5' /> Registrar compra
                            </Button>
                            <Button size='sm' variant='ghost' onClick={() => patch(l, { status: l.status === 'ACTIVO' ? 'DESAPARECIDO' : 'ACTIVO' }, { status: l.status === 'ACTIVO' ? 'DESAPARECIDO' : 'ACTIVO' })}>
                              Marcar {l.status === 'ACTIVO' ? 'desaparecido' : 'activo'}
                            </Button>
                            <Button size='sm' variant='ghost' onClick={() => setEditing(l)}>
                              <Pencil className='h-3.5 w-3.5 mr-1.5' /> Corregir specs
                            </Button>
                          </div>
                        </div>
                        {l.scoreReasons.length > 0 && (
                          <div className='flex flex-wrap gap-1.5'>
                            {l.scoreReasons.map((r, i) => (
                              <span key={i} className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs',
                                r.pts > 0 ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400'
                                  : r.pts < 0 ? 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400'
                                    : 'bg-muted text-muted-foreground')}>
                                {r.pts !== 0 && `${r.pts > 0 ? '+' : ''}${r.pts} `}{r.why}
                              </span>
                            ))}
                          </div>
                        )}
                        {l.description && <p className='text-sm whitespace-pre-line text-muted-foreground max-h-48 overflow-y-auto'>{l.description}</p>}
                        {l.sellerName && <p className='text-xs text-muted-foreground'>Vendedor: {l.sellerName}</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className='flex items-center justify-between'>
        <p className='text-sm text-muted-foreground'>Página {page + 1} de {pageCount}</p>
        <div className='flex gap-2'>
          <Button variant='outline' size='sm' onClick={() => setPageIndex(page - 1)} disabled={page === 0}>Anterior</Button>
          <Button variant='outline' size='sm' onClick={() => setPageIndex(page + 1)} disabled={page >= pageCount - 1}>Siguiente</Button>
        </div>
      </div>

      <SpecsEditorDialog
        listing={editing}
        open={!!editing}
        onOpenChange={(v) => { if (!v) setEditing(null) }}
        onSaved={(u) => setListings((prev) => prev.map((x) => (x.id === u.id ? u : x)))}
      />
    </div>
  )
}
