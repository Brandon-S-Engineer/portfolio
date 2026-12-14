'use client'

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import {
  AREAS, AREA_LABEL, CATEGORY_SUGGESTIONS, GOAL_TABLES, businessMonth, rowFor, summarizeMonth,
  type Area, type FinanceEntryDTO, type Kind, type TradeLite,
} from '@/lib/finanzas/shared'
import {
  GOALS, LOAN, PLAN, businessCash, businessProfit, capacity, capitalFor, creditCost, type Assumptions, isLoanPayment, isRent, loanState, periodDays, periodKey, periodLabel,
  periodOps, periodRange, planMonth, projectGoal, shiftPeriod, type ProjRow,
} from '@/lib/finanzas/plan'

const money = (n: number | null | undefined) => (n == null ? '—' : `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('es-MX')}`)
// Siempre en hora de CDMX: el server corre en UTC y después de las 6pm ya sería "mañana"
const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const FX_KEY = 'finanzas-fx-usd'
const sel = 'w-full border rounded-md px-3 py-2 text-sm bg-background h-9'

type Draft = { id?: string; date: string; kind: Kind; area: Area; category: string; amount: string; currency: 'MXN' | 'USD'; fxRate: string; note: string }

function loadFx() {
  try { return window.localStorage.getItem(FX_KEY) ?? '18' } catch { return '18' }
}

function EntryDialog({ draft, onClose, onSaved }: { draft: Draft | null; onClose: () => void; onSaved: (e: FinanceEntryDTO) => void }) {
  const [f, setF] = useState<Draft | null>(draft)
  const [saving, setSaving] = useState(false)
  useEffect(() => setF(draft), [draft])
  if (!f) return null
  const set = (p: Partial<Draft>) => setF((x) => (x ? { ...x, ...p } : x))
  const amount = Number(f.amount)
  const fx = Number(f.fxRate)
  // Solo "Otro" lleva categoría propia; en Reventa/Software el área ya es la categoría.
  const free = f.area === 'OTRO'
  const category = free ? f.category.trim() : AREA_LABEL[f.area]

  const save = async () => {
    if (!category || !(amount > 0) || (f.currency === 'USD' && !(fx > 0))) { toast.error('Categoría, monto y tipo de cambio son requeridos'); return }
    setSaving(true)
    try {
      if (f.currency === 'USD') { try { window.localStorage.setItem(FX_KEY, f.fxRate) } catch { /* modo privado */ } }
      const res = await fetch(f.id ? `/api/finanzas/entries/${f.id}` : '/api/finanzas/entries', {
        method: f.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: f.date, kind: f.kind, area: f.area, category, amount, currency: f.currency, fxRate: f.currency === 'USD' ? fx : 1, note: f.note || null }),
      })
      if (!res.ok) throw new Error()
      onSaved(await res.json())
      toast.success(f.id ? 'Movimiento actualizado' : 'Movimiento registrado')
      onClose()
    } catch {
      toast.error('No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={!!draft} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader><DialogTitle>{f.id ? 'Editar movimiento' : 'Nuevo movimiento'}</DialogTitle></DialogHeader>
        <div className='inline-flex rounded-md border p-0.5 bg-muted/40 w-full'>
          {(['INGRESO', 'EGRESO'] as Kind[]).map((k) => (
            <button key={k} onClick={() => set({ kind: k, category: '' })} className={cn('flex-1 px-3 py-1.5 text-sm rounded transition-colors', f.kind === k ? cn('bg-background shadow-sm font-medium', k === 'INGRESO' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400') : 'text-muted-foreground')}>
              {k === 'INGRESO' ? 'Ingreso' : 'Egreso'}
            </button>
          ))}
        </div>
        <div className='grid grid-cols-2 gap-3'>
          <div className='space-y-1.5'>
            <Label>Fecha</Label>
            <Input type='date' value={f.date} onChange={(e) => set({ date: e.target.value })} />
          </div>
          <div className='space-y-1.5'>
            <Label>Área</Label>
            <select value={f.area} onChange={(e) => set({ area: e.target.value as Area, category: '' })} className={sel}>
              {AREAS.map((a) => <option key={a} value={a}>{AREA_LABEL[a]}</option>)}
            </select>
          </div>
          <div className='space-y-1.5 col-span-2'>
            <Label>Categoría</Label>
            <Input list='fin-categorias' value={free ? f.category : category} onChange={(e) => set({ category: e.target.value })} disabled={!free} placeholder={free ? 'Escribe o elige (ej. Cuentas)' : ''} />
            {free && <datalist id='fin-categorias'>
              {CATEGORY_SUGGESTIONS.OTRO[f.kind].map((c) => <option key={c} value={c} />)}
            </datalist>}
          </div>
          <div className='space-y-1.5'>
            <Label>Monto</Label>
            <Input type='number' min={0} step='0.01' value={f.amount} onChange={(e) => set({ amount: e.target.value })} />
          </div>
          <div className='space-y-1.5'>
            <Label>Moneda</Label>
            <select value={f.currency} onChange={(e) => set({ currency: e.target.value as 'MXN' | 'USD', fxRate: e.target.value === 'USD' ? loadFx() : '1' })} className={sel}>
              <option value='MXN'>MXN</option>
              <option value='USD'>USD</option>
            </select>
          </div>
          {f.currency === 'USD' && (
            <div className='space-y-1.5 col-span-2'>
              <Label>Tipo de cambio (MXN por USD)</Label>
              <Input type='number' min={0} step='0.01' value={f.fxRate} onChange={(e) => set({ fxRate: e.target.value })} />
              {amount > 0 && fx > 0 && <p className='text-xs text-muted-foreground'>= {money(amount * fx)} MXN</p>}
            </div>
          )}
          <div className='space-y-1.5 col-span-2'>
            <Label>Nota</Label>
            <Textarea value={f.note} onChange={(e) => set({ note: e.target.value })} rows={2} />
          </div>
        </div>
        {f.area === 'REVENTA' && (
          <p className='text-xs text-muted-foreground'>Las compras y ventas registradas en “Mis trades” ya se suman solas; aquí anota lo demás.</p>
        )}
        <Button onClick={save} disabled={saving} className='w-full'>Guardar</Button>
      </DialogContent>
    </Dialog>
  )
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'good' | 'bad' }) {
  return (
    <div className='rounded-lg border p-4 min-w-0'>
      <div className='text-xs text-muted-foreground'>{label}</div>
      <div className={cn('text-xl font-semibold mt-1', tone === 'good' && 'text-green-600 dark:text-green-400', tone === 'bad' && 'text-red-600 dark:text-red-400')}>{value}</div>
      {sub && <div className='text-xs text-muted-foreground mt-0.5'>{sub}</div>}
    </div>
  )
}

function Bar({ pct, mark, done }: { pct: number; mark?: number; done?: boolean }) {
  const clamp = (n: number) => Math.max(0, Math.min(100, n))
  return (
    <div className='relative h-2.5 rounded-full bg-muted overflow-hidden'>
      <div className={cn('h-full rounded-full transition-all', done ? 'bg-green-500' : 'bg-foreground/70')} style={{ width: `${clamp(pct)}%` }} />
      {mark != null && mark > 0 && mark < 100 && <div className='absolute top-0 h-full w-0.5 bg-blue-500' style={{ left: `${clamp(mark)}%` }} title='Donde deberías ir hoy' />}
    </div>
  )
}

function NumField({ label, value, hint, onSave, width = 'w-28', children }: { label: string; value: number; hint?: string; onSave: (v: number) => void; width?: string; children?: React.ReactNode }) {
  const [v, setV] = useState(String(value))
  useEffect(() => setV(String(value)), [value])
  const commit = () => {
    const n = Number(v)
    if (n > 0) onSave(n)
    else setV(String(value))
  }
  return (
    <label className='space-y-1 text-xs text-muted-foreground'>
      <span className='block'>{label}{hint && <span className='ml-1 opacity-70'>({hint})</span>}</span>
      <div className='flex items-center gap-1.5'>
        <Input type='number' min={0} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} className={cn('h-8', width)} />
        {children}
      </div>
    </label>
  )
}

const fullDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })

export default function FinanzasClient({ entries: initial, trades, assumptions }: { entries: FinanceEntryDTO[]; trades: TradeLite[]; assumptions: Assumptions }) {
  const [entries, setEntries] = useState(initial)
  const [a, setA] = useState(assumptions)
  const today = todayIso()
  const currentKey = periodKey(today)
  const [month, setMonth] = useState(currentKey)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [goalTab, setGoalTab] = useState<'meta1' | 'meta2' | 'ahora'>('ahora')

  const summary = useMemo(() => summarizeMonth(month, entries, trades), [month, entries, trades])
  const ops = useMemo(() => periodOps(month, trades, a.days), [month, trades, a.days])
  const monthEntries = useMemo(() => entries.filter((e) => periodKey(e.date) === month), [entries, month])
  const history = useMemo(() => Array.from({ length: 12 }, (_, i) => {
    const key = shiftPeriod(currentKey, -i)
    return { ...summarizeMonth(key, entries, trades), ops: periodOps(key, trades) }
  }), [currentKey, entries, trades])
  const loan = useMemo(() => loanState(entries, today), [entries, today])
  const cash = useMemo(() => businessCash(entries, trades, today, loan), [entries, trades, today, loan])
  const cap = useMemo(() => capacity(cash.total, a), [cash.total, a])
  const projections = useMemo(() => ({
    ...Object.fromEntries(GOALS.map((g) => [g.id, projectGoal(g.perMonth, 6, a.margin)])),
    ahora: projectGoal(cap.perMonth, 6, a.margin),
  }) as Record<string, ProjRow[]>, [a.margin, cap.perMonth])
  const nowProj = useMemo(() => projectGoal(cap.perMonth, 48, a.margin), [cap.perMonth, a.margin])
  const nowLiq = nowProj.find((r) => r.liquidation > 0)
  const inStock = trades.filter((t) => t.profit == null && t.buyDate >= LOAN.start).length
  // Lo real hasta hoy, para comparar contra los supuestos
  const realDays = useMemo(() => {
    const d = trades.filter((t) => t.sellDate && t.profit != null && t.sellDate >= LOAN.start).map((t) => (Date.parse(t.sellDate!) - Date.parse(t.buyDate)) / 86_400_000)
    return d.length ? d.reduce((x, y) => x + y, 0) / d.length : null
  }, [trades])

  const saveAssumption = async (patch: Partial<Assumptions>) => {
    const next = { ...a, ...patch }
    if (next.margin === a.margin && next.days === a.days && next.cost === a.cost) return
    setA(next)
    const body = { avgMargin: next.margin, cycleDays: next.days, avgCost: next.cost }
    const res = await fetch('/api/finanzas/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    if (!res?.ok) toast.error('No se pudo guardar')
  }

  // Mes del negocio para las tablas viejas: desde la primera actividad de reventa
  const startKey = useMemo(() => {
    const keys = [...trades.map((t) => periodKey(t.buyDate)), ...entries.filter((e) => e.area === 'REVENTA').map((e) => periodKey(e.date))].sort()
    return keys[0] ?? null
  }, [trades, entries])
  const bizMonth = businessMonth(startKey, month)
  const nPlan = planMonth(month)

  const isCurrent = month === currentKey
  const days = periodDays(month)
  const elapsed = isCurrent ? Math.max(1, Math.round((Date.parse(today) - Date.parse(periodRange(month).start)) / 86_400_000) + 1) : days
  const projection = isCurrent ? (summary.neto / elapsed) * days : null
  const soldPace = isCurrent ? Math.round((ops.sold / elapsed) * days) : null
  const egresos = AREAS.reduce((a, k) => a + summary.byArea[k].egresos, 0)

  // Margen real (desde el préstamo) para convertir gastos en equipos
  const realMargin = useMemo(() => {
    const sold = trades.filter((t) => t.sellDate && t.profit != null && t.sellDate >= LOAN.start)
    return sold.length ? sold.reduce((a, t) => a + t.profit!, 0) / sold.length : null
  }, [trades])
  const margin = realMargin ?? a.margin

  // Renta en Polanco: el mes pasado ganó ≥ 4× la renta, o BBVA ya está liquidado
  const lastKey = shiftPeriod(currentKey, -1)
  const lastProfit = businessProfit(lastKey, entries, trades)
  const thisProfit = businessProfit(currentKey, entries, trades)
  const rentReady = loan.balance === 0 || (planMonth(lastKey) >= 1 && lastProfit >= PLAN.rentUnlock)
  const rentPaying = entries.some((e) => isRent(e) && periodKey(e.date) === currentKey)
  const canLiquidate = loan.balance > 0 && cash.free >= loan.payoff

  const remove = async (e: FinanceEntryDTO) => {
    if (!confirm(`¿Borrar "${e.category}" por ${money(e.amountMxn)}?`)) return
    setEntries((prev) => prev.filter((x) => x.id !== e.id))
    await fetch(`/api/finanzas/entries/${e.id}`, { method: 'DELETE' }).catch(() => toast.error('No se pudo borrar'))
  }

  const newDraft = (p: Partial<Draft> = {}): Draft => ({
    date: isCurrent ? today : periodRange(month).start, kind: 'INGRESO', area: 'REVENTA', category: '', amount: '', currency: 'MXN', fxRate: '1', note: '', ...p,
  })
  const payDraft = (category: string, amount: number) => newDraft({ date: today, kind: 'EGRESO', area: 'OTRO', category, amount: amount.toFixed(2) })

  const proj = projections[goalTab]
  const goalPerMonth = goalTab === 'ahora' ? cap.perMonth : GOALS.find((g) => g.id === goalTab)!.perMonth

  return (
    <div className='p-3 sm:p-6 space-y-6'>
      <div className='flex flex-wrap items-end justify-between gap-4'>
        <div>
          <h1 className='text-xl font-semibold'>Finanzas</h1>
          <p className='text-sm text-muted-foreground mt-1'>
            {nPlan >= 1 ? `Mes ${nPlan} del plan BBVA` : 'Antes del préstamo'} · los meses van del 14 al 13
          </p>
        </div>
        <div className='flex flex-wrap items-center gap-2'>
          <div className='inline-flex items-center rounded-md border'>
            <button className='p-2 hover:bg-muted rounded-l-md' onClick={() => setMonth((m) => shiftPeriod(m, -1))} title='Mes anterior'><ChevronLeft className='h-4 w-4' /></button>
            <span className='px-3 text-sm font-medium min-w-44 text-center'>{periodLabel(month)}</span>
            <button className='p-2 hover:bg-muted rounded-r-md disabled:opacity-40' onClick={() => setMonth((m) => shiftPeriod(m, 1))} disabled={isCurrent} title='Mes siguiente'><ChevronRight className='h-4 w-4' /></button>
          </div>
          <Button size='sm' onClick={() => setDraft(newDraft())}><Plus className='h-3.5 w-3.5 mr-1.5' /> Movimiento</Button>
        </div>
      </div>

      {/* Ahora mismo */}
      <div className='rounded-lg border p-4 space-y-4'>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <div>
            <div className='font-medium'>Ahora mismo</div>
            <div className='text-xs text-muted-foreground'>Lo que da tu capital de hoy. Cambia los supuestos para ver cómo salen los números.</div>
          </div>
          <div className='flex flex-wrap items-end gap-3'>
            <NumField label='Ganancia por equipo' value={a.margin} hint={realMargin != null ? `real ${money(realMargin)}` : undefined} onSave={(v) => saveAssumption({ margin: v })} />
            <NumField label='Días por compraventa' value={a.days} hint={realDays != null ? `real ${realDays.toFixed(1)}` : undefined} onSave={(v) => saveAssumption({ days: v })} width='w-20'>
              {[7, 10].map((d) => (
                <button key={d} type='button' onClick={(e) => { e.preventDefault(); saveAssumption({ days: d }) }} className={cn('h-8 px-2.5 text-xs rounded-md border whitespace-nowrap', a.days === d ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted')}>{d} días</button>
              ))}
            </NumField>
            <NumField label='Costo por equipo' value={a.cost} onSave={(v) => saveAssumption({ cost: v })} />
          </div>
        </div>

        <div className='grid gap-3 grid-cols-2 lg:grid-cols-4'>
          <Stat label='Capital hoy' value={money(cash.total)} sub={`${money(cash.inventory)} en inventario · ${money(cash.cash)} en efectivo`} />
          <Stat label='Equipos a la vez' value={`${cap.atOnce}`} sub={`${inStock} en inventario · ${Math.max(0, cap.atOnce - inStock)} lugares libres`} />
          <Stat label='Equipos al día' value={`${cap.perDay.toFixed(1)} al día`} sub={`${cap.perMonth} al mes (${cap.atOnce} × ${cap.turns.toFixed(1)} vueltas) · cada uno es 1 compra y 1 venta`} />
          <Stat label='Ganancia al mes' value={money(cap.profit)} sub={`${cap.perMonth} × ${money(a.margin)}`} tone='good' />
        </div>

        <ul className='text-sm space-y-1'>
          {GOALS.map((g) => {
            const need = capitalFor(g.perMonth, a)
            const ok = cash.total >= need
            return (
              <li key={g.id} className={cn(ok && 'text-green-600 dark:text-green-400')}>
                {ok ? '✓' : '○'} <strong>{g.label}</strong> ({g.perMonth} al mes) necesita {money(need)} rotando ({Math.ceil(g.perMonth / cap.turns)} equipos a la vez)
                {!ok && <span className='text-muted-foreground'> · te faltan {money(need - cash.total)}; hoy llegas a {cap.perMonth} ({cap.perDay.toFixed(1)} al día)</span>}
              </li>
            )
          })}
          <li className='text-muted-foreground'>
            A este ritmo {nowLiq ? <>liquidas BBVA en el <strong className='text-foreground'>mes {nowLiq.month}</strong> ({periodLabel(nowLiq.key)})</> : 'no alcanzas a liquidar BBVA en 48 meses'}. La mensualidad equivale a {Math.ceil(LOAN.payment / a.margin)} equipos al mes.
          </li>
        </ul>
      </div>

      {/* Metas de compraventa */}
      <div className='rounded-lg border p-4 space-y-4'>
        <div className='flex flex-wrap items-end justify-between gap-3'>
          <div>
            <div className='text-xs text-muted-foreground'>Equipos vendidos</div>
            <div className='text-3xl font-semibold'>{ops.sold}<span className='text-base font-normal text-muted-foreground'> · {ops.bought} comprados</span></div>
            {soldPace != null && <div className='text-xs text-muted-foreground mt-0.5'>A este ritmo cierras en ~{soldPace} vendidos · día {elapsed} de {days}</div>}
          </div>
          <div className='text-right'>
            <div className='text-xs text-muted-foreground'>Ganancia del mes</div>
            <div className={cn('text-2xl font-semibold', summary.neto >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400')}>{money(summary.neto)}</div>
            {projection != null && <div className='text-xs text-muted-foreground'>A este ritmo ~{money(projection)}</div>}
          </div>
        </div>
        {GOALS.map((g) => {
          const expected = (g.perMonth * elapsed) / days
          const diff = ops.sold - Math.floor(expected)
          return (
            <div key={g.id} className='space-y-1.5'>
              <div className='flex flex-wrap justify-between gap-2 text-sm'>
                <span><strong>{g.label}</strong> · {g.perMonth} al mes ({g.perDay} {g.perDay === 1 ? 'compra y 1 venta' : 'compras y 2 ventas'} al día) · {money(g.perMonth * a.margin)}</span>
                <span className='text-muted-foreground'>
                  {ops.sold}/{g.perMonth}
                  {isCurrent && ops.sold < g.perMonth && <> · {diff >= 0 ? <span className='text-green-600 dark:text-green-400'>vas {diff} adelante</span> : <span className='text-red-600 dark:text-red-400'>vas {-diff} atrás</span>}</>}
                </span>
              </div>
              <Bar pct={(ops.sold / g.perMonth) * 100} mark={isCurrent ? (expected / g.perMonth) * 100 : undefined} done={ops.sold >= g.perMonth} />
            </div>
          )
        })}
        <p className='text-xs text-muted-foreground'>La línea azul es donde deberías ir hoy. Cuentan los equipos de iPhone, iPad, MacBook y demás que marcaste como vendidos en este periodo.</p>
      </div>

      <div className='grid gap-3 grid-cols-2 lg:grid-cols-3'>
        <Stat label='Margen promedio' value={money(ops.avgMargin)} sub={`piso ${money(PLAN.floorMargin)} · realista ${money(PLAN.realisticMargin)}`} tone={ops.avgMargin == null ? undefined : ops.avgMargin >= PLAN.floorMargin ? 'good' : 'bad'} />
        <Stat label='Días para vender' value={ops.avgDays == null ? '—' : `${ops.avgDays.toFixed(1)} días`} sub={`supuesto ${a.days}${ops.overMaxDays ? ` · ${ops.overMaxDays} se pasaron` : ''}`} tone={ops.avgDays == null ? undefined : ops.avgDays <= a.days ? 'good' : 'bad'} />
        <Stat label='Otros' value={money(summary.byArea.SOFTWARE.neto + summary.byArea.OTRO.neto)} sub={`Software ${money(summary.byArea.SOFTWARE.neto)} · egresos ${money(egresos)}`} />
      </div>

      <div className='grid gap-3 lg:grid-cols-2'>
        {/* BBVA */}
        <div className='rounded-lg border p-4 space-y-3 min-w-0'>
          <div className='flex flex-wrap items-start justify-between gap-2'>
            <div>
              <div className='font-medium'>Préstamo BBVA</div>
              <div className='text-xs text-muted-foreground'>Creditón Nómina · {money(LOAN.principal)} a 48 meses · sin penalización por liquidar</div>
            </div>
            {loan.balance > 0 && <Button size='sm' variant='outline' onClick={() => setDraft(payDraft('Pago BBVA', loan.nextAmount))}>Registrar pago</Button>}
          </div>
          {loan.balance === 0 ? (
            <div className='text-green-600 dark:text-green-400 font-medium'>Liquidado. Pagaste {money(loan.paid)} en {loan.payments} pagos.</div>
          ) : (
            <>
              <div className='grid grid-cols-2 gap-3'>
                <div>
                  <div className='text-xs text-muted-foreground'>Saldo hoy</div>
                  <div className='text-xl font-semibold'>{money(loan.balance)}</div>
                  <div className='text-xs text-muted-foreground'>para liquidar hoy ≈ {money(loan.payoff)}</div>
                </div>
                <div>
                  <div className='text-xs text-muted-foreground'>Siguiente pago</div>
                  <div className='text-xl font-semibold'>{money(loan.nextAmount)}</div>
                  <div className='text-xs text-muted-foreground capitalize'>{loan.nextDue ? fullDate(loan.nextDue) : '—'}</div>
                </div>
              </div>
              {loan.behind > 1 && <div className='text-sm text-red-600 dark:text-red-400'>Tienes {money(loan.behind)} de mensualidades vencidas sin registrar.</div>}
              <div className='space-y-1.5'>
                <div className='flex justify-between text-sm'>
                  <span>Ganancia libre contra el saldo</span>
                  <span className='text-muted-foreground'>{money(cash.free)} / {money(loan.payoff)}</span>
                </div>
                <Bar pct={(cash.free / loan.payoff) * 100} done={canLiquidate} />
                <div className='text-xs text-muted-foreground'>
                  Regla: liquidar en cuanto la ganancia acumulada (ya sin pagos) alcance el saldo. La mensualidad equivale a {Math.ceil(LOAN.payment / margin)} equipos al mes.
                </div>
              </div>
              {canLiquidate && (
                <div className='flex flex-wrap items-center justify-between gap-2 rounded-md bg-green-50 dark:bg-green-950/30 px-3 py-2'>
                  <span className='text-sm font-medium text-green-700 dark:text-green-400'>Ya puedes liquidar BBVA.</span>
                  <Button size='sm' onClick={() => setDraft(payDraft('Liquidación BBVA', loan.payoff))}>Registrar liquidación</Button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Renta Polanco */}
        <div className='rounded-lg border p-4 space-y-3 min-w-0'>
          <div>
            <div className='font-medium'>Renta en Polanco</div>
            <div className='text-xs text-muted-foreground'>~{money(PLAN.rent)} al mes, a 5 min de la plaza · para cerrar más tratos, no por comodidad</div>
          </div>
          <div className={cn('text-sm font-medium', rentReady ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground')}>
            {rentPaying ? 'Ya la estás pagando este mes.' : rentReady ? 'Ya conviene rentar.' : 'Todavía no conviene.'}
          </div>
          <ul className='text-sm space-y-1'>
            <li className={cn(loan.balance === 0 && 'text-green-600 dark:text-green-400')}>{loan.balance === 0 ? '✓' : '○'} BBVA liquidado {loan.balance > 0 && <span className='text-muted-foreground'>(faltan {money(Math.max(0, loan.payoff - cash.free))} de ganancia libre)</span>}</li>
            <li className={cn(lastProfit >= PLAN.rentUnlock && 'text-green-600 dark:text-green-400')}>
              {lastProfit >= PLAN.rentUnlock ? '✓' : '○'} Ganar {money(PLAN.rentUnlock)} en un mes (4× la renta, Meta 2) <span className='text-muted-foreground'>· mes pasado {money(lastProfit)} · este {money(thisProfit)}</span>
            </li>
          </ul>
          <div className='text-xs text-muted-foreground'>
            Lo que llegue primero. La renta equivale a {Math.ceil(PLAN.rent / margin)} equipos al mes con tu margen {realMargin == null ? 'piso' : 'real'} de {money(margin)}. Cuando la pagues, regístrala como Otro → “Renta Polanco” para que cuente como gasto del negocio.
          </div>
        </div>
      </div>

      {/* Movimientos */}
      <section className='space-y-2'>
        <h2 className='text-base font-semibold'>Movimientos del {periodLabel(month)}</h2>
        <div className='rounded-md border overflow-x-auto'>
          <table className='w-full text-sm'>
            <thead>
              <tr className='border-b bg-muted/50 text-left'>
                {['Fecha', 'Área', 'Categoría', 'Monto', 'Nota', ''].map((h) => <th key={h} className='px-4 py-3 font-medium text-muted-foreground whitespace-nowrap'>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {monthEntries.length === 0 ? (
                <tr><td colSpan={6} className='px-4 py-10 text-center text-muted-foreground'>Sin movimientos este mes. Anota pagos BBVA, anuncios, transporte, ingresos de Upwork…</td></tr>
              ) : monthEntries.map((e) => (
                <tr key={e.id} className='border-b hover:bg-muted/30'>
                  <td className='px-4 py-3 whitespace-nowrap text-muted-foreground'>{new Date(`${e.date}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}</td>
                  <td className='px-4 py-3'>{AREA_LABEL[e.area]}</td>
                  <td className='px-4 py-3'>{e.category}{isLoanPayment(e) && <span className='ml-1.5 text-xs text-muted-foreground'>(no cuenta como gasto)</span>}</td>
                  <td className='px-4 py-3 whitespace-nowrap'>
                    <span className={cn('font-medium', e.kind === 'INGRESO' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400')}>
                      {e.kind === 'INGRESO' ? '+' : '−'}{money(e.amountMxn)}
                    </span>
                    {e.currency === 'USD' && <div className='text-xs text-muted-foreground'>US${e.amount.toLocaleString('es-MX')} × {e.fxRate}</div>}
                  </td>
                  <td className='px-4 py-3 text-muted-foreground max-w-64 truncate' title={e.note ?? ''}>{e.note ?? ''}</td>
                  <td className='px-4 py-3'>
                    <div className='flex gap-0.5'>
                      <button className='p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground' onClick={() => setDraft({ id: e.id, date: e.date, kind: e.kind, area: e.area, category: e.category, amount: String(e.amount), currency: e.currency, fxRate: String(e.fxRate), note: e.note ?? '' })}><Pencil className='h-3.5 w-3.5' /></button>
                      <button className='p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-destructive' onClick={() => remove(e)}><Trash2 className='h-3.5 w-3.5' /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Proyección */}
      <section className='space-y-3'>
        <div className='flex flex-wrap items-end justify-between gap-3'>
          <div>
            <h2 className='text-base font-semibold'>Proyección con {money(a.margin)} por equipo y {a.days} días por compraventa</h2>
            <p className='text-sm text-muted-foreground'>
              Toda la ganancia se reinvierte; los {money(LOAN.available)} del préstamo siguen en inventario y la deuda se paga solo con ganancia.
              Capital rotando: {money(capitalFor(goalPerMonth, a))} (cada {money(a.cost)} mueve ~{cap.turns.toFixed(1)} equipos al mes).
            </p>
          </div>
          <div className='inline-flex rounded-md border p-0.5 bg-muted/40'>
            {[{ id: 'ahora' as const, label: 'Tu capacidad', perMonth: cap.perMonth }, ...GOALS].map((g) => (
              <button key={g.id} onClick={() => setGoalTab(g.id)} className={cn('px-3 py-1.5 text-sm rounded transition-colors', goalTab === g.id ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground')}>
                {g.label} · {g.perMonth}/mes ({(g.perMonth / 30).toFixed(1)}/día)
              </button>
            ))}
          </div>
        </div>
        <div className='rounded-md border overflow-x-auto'>
          <table className='w-full text-sm'>
            <thead>
              <tr className='border-b bg-muted/50 text-left'>
                {['Mes', 'Equipos', 'Ganancia', 'Pago BBVA', 'Renta', 'Acumulado libre', 'Deuda', 'Real: equipos', 'Real: ganancia'].map((h) => <th key={h} className='px-3 py-2 font-medium text-muted-foreground whitespace-nowrap'>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {proj.map((r) => {
                const reached = r.key <= currentKey
                const real = reached ? periodOps(r.key, trades) : null
                const realProfit = reached ? businessProfit(r.key, entries, trades) : null
                return (
                  <tr key={r.key} className={cn('border-b last:border-0', r.key === currentKey && 'bg-blue-50 dark:bg-blue-950/30')}>
                    <td className='px-3 py-2 whitespace-nowrap'><span className='font-medium'>Mes {r.month}</span> <span className='text-muted-foreground'>· {periodLabel(r.key)}</span></td>
                    <td className='px-3 py-2'>{r.devices}</td>
                    <td className='px-3 py-2 whitespace-nowrap'>{money(r.profit)}</td>
                    <td className='px-3 py-2 whitespace-nowrap'>
                      {r.payment ? money(r.payment - r.liquidation) : '—'}
                      {r.liquidation > 0 && <div className='text-xs font-medium text-green-600 dark:text-green-400'>+ liquidación {money(r.liquidation)}</div>}
                    </td>
                    <td className='px-3 py-2 whitespace-nowrap text-muted-foreground'>{r.rent ? money(r.rent) : '—'}</td>
                    <td className='px-3 py-2 whitespace-nowrap font-medium'>{money(r.free)}</td>
                    <td className='px-3 py-2 whitespace-nowrap'>{r.debt ? money(r.debt) : <span className='text-green-600 dark:text-green-400'>$0</span>}</td>
                    <td className={cn('px-3 py-2', real && (real.sold >= r.devices ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'))}>{real ? real.sold : '—'}</td>
                    <td className={cn('px-3 py-2 whitespace-nowrap', realProfit != null && (realProfit >= r.profit ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'))}>{realProfit != null ? money(realProfit) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className='text-xs text-muted-foreground'>
          {(() => {
            const liq = proj.find((r) => r.liquidation > 0)
            return liq ? <>Liquidado en el <strong>mes {liq.month}</strong>. Costo total del crédito: <strong>{money(creditCost(proj))}</strong> (seguro + intereses). </> : null
          })()}
          La renta en Polanco entra el mes siguiente a liquidar BBVA o a ganar {money(PLAN.rentUnlock)} en un mes. “Real” es la ganancia del negocio (equipos + movimientos de reventa − renta).
        </p>
      </section>

      {/* Siguiente nivel */}
      <section className='rounded-lg border p-4 space-y-2'>
        <div className='font-medium'>Siguiente nivel (después de Meta 2)</div>
        <div className='grid gap-3 sm:grid-cols-3 text-sm'>
          <div><div className='text-xs text-muted-foreground'>Tope operativo</div>70 equipos por semana (10 al día) entre 3: tú, tu mamá y tu hermano (3–4 al día cada uno)</div>
          <div><div className='text-xs text-muted-foreground'>Capital en movimiento</div>{money(capitalFor(300, a))} con {a.days} días por compraventa · hoy tienes {money(cash.total)}</div>
          <div><div className='text-xs text-muted-foreground'>Ganancia</div>{money(70 * a.margin)} por semana · {money(300 * a.margin)} al mes</div>
        </div>
      </section>

      {/* Historial */}
      <section className='space-y-2'>
        <h2 className='text-base font-semibold'>Últimos 12 meses</h2>
        <div className='rounded-md border overflow-x-auto'>
          <table className='w-full text-sm'>
            <thead>
              <tr className='border-b bg-muted/50 text-left'>
                {['Mes', 'Vendidos', 'Reventa', 'Software', 'Otro', 'Total', 'vs Meta 1'].map((h) => <th key={h} className='px-4 py-3 font-medium text-muted-foreground whitespace-nowrap'>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.key} onClick={() => setMonth(h.key)} className={cn('border-b hover:bg-muted/30 cursor-pointer', h.key === month && 'bg-muted/40')}>
                  <td className='px-4 py-2.5 whitespace-nowrap'>{periodLabel(h.key)}</td>
                  <td className='px-4 py-2.5 text-muted-foreground'>{h.ops.sold || '—'}</td>
                  {AREAS.map((a) => <td key={a} className='px-4 py-2.5 whitespace-nowrap text-muted-foreground'>{h.byArea[a].neto ? money(h.byArea[a].neto) : '—'}</td>)}
                  <td className={cn('px-4 py-2.5 whitespace-nowrap font-medium', h.neto < 0 && 'text-red-600 dark:text-red-400')}>{h.neto ? money(h.neto) : '—'}</td>
                  <td className='px-4 py-2.5 w-40'><Bar pct={(h.ops.sold / GOALS[0].perMonth) * 100} done={h.ops.sold >= GOALS[0].perMonth} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Metas viejas, plegadas */}
      <details className='rounded-lg border'>
        <summary className='px-4 py-3 cursor-pointer text-sm font-medium'>Metas de referencia de octubre 2026 (antes del préstamo)</summary>
        <div className='px-4 pb-4 space-y-4'>
          <p className='text-sm text-muted-foreground'>
            Estimaciones viejas, con otro capital ($130k ahorro + BBVA + Nu) y B-Stock. Solo de referencia. Resaltado: el mes {bizMonth} del negocio
            {startKey ? ` (empezó en ${periodLabel(startKey)})` : ''}.
          </p>
          {GOAL_TABLES.map((t) => {
            const row = rowFor(t.rows, bizMonth)
            return (
              <div key={t.id} className='rounded-lg border'>
                <div className='px-4 py-3 border-b'>
                  <div className='font-medium'>{t.title}</div>
                  <div className='text-sm text-muted-foreground'>{t.meta}</div>
                </div>
                <div className='overflow-x-auto'>
                  <table className='w-full text-sm'>
                    <thead>
                      <tr className='border-b bg-muted/50 text-left'>
                        {['Etapa', 'Ventas / mes', t.detalleLabel, 'Capital rotando', 'Neto / mes', 'Qué frena'].map((h) => <th key={h} className='px-3 py-2 font-medium text-muted-foreground whitespace-nowrap'>{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {t.rows.map((r) => (
                        <tr key={r.etapa} className={cn('border-b last:border-0', r === row && 'bg-blue-50 dark:bg-blue-950/30')}>
                          <td className='px-3 py-2 whitespace-nowrap font-medium'>{r.etapa}</td>
                          <td className='px-3 py-2'>{r.volumen}</td>
                          <td className='px-3 py-2 whitespace-nowrap text-muted-foreground'>{r.detalle}</td>
                          <td className='px-3 py-2 whitespace-nowrap text-muted-foreground'>{r.capital}</td>
                          <td className='px-3 py-2 whitespace-nowrap font-medium'>{r.netoMes}</td>
                          <td className='px-3 py-2 text-muted-foreground'>{r.freno}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className='px-4 py-3 border-t text-xs text-muted-foreground'>{t.nota}</div>
              </div>
            )
          })}
        </div>
      </details>

      <EntryDialog draft={draft} onClose={() => setDraft(null)} onSaved={(saved) => setEntries((prev) => {
        const exists = prev.some((x) => x.id === saved.id)
        const next = exists ? prev.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...prev]
        return next.sort((a, b) => b.date.localeCompare(a.date))
      })} />
    </div>
  )
}
