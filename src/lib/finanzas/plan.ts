// Plan del negocio de compraventa con el préstamo BBVA (CONTEXTO_NEGOCIO.md).
// Cálculos puros: se usan en el cliente de Finanzas.

import type { FinanceEntryDTO, TradeLite } from './shared'

// ── Préstamo ────────────────────────────────────────────────────────────────
export const LOAN = {
  start: '2026-12-14',
  principal: 150_000, // el saldo que genera intereses (el seguro va incluido)
  insurance: 5_392.08,
  available: 144_607.92, // lo que entró para invertir
  payment: 5_681.42,
  termMonths: 48,
  rate: (0.262 * 1.16) / 12, // 2.5327% mensual efectivo (con IVA)
  dueDay: 14,
}

// ── Supuestos (pisos) ─────────────────────────────────────────────────────────
export const PLAN = {
  floorMargin: 2_000,
  realisticMargin: 2_500,
  avgCost: 10_000,
  maxDays: 7,
  rent: 30_000,
  rentUnlock: 120_000, // ganancia del mes ≥ 4× renta
}

export const GOALS = [
  { id: 'meta1', label: 'Meta 1', perMonth: 30, perDay: 1 },
  { id: 'meta2', label: 'Meta 2', perMonth: 60, perDay: 2 },
] as const

// ── Supuestos editables (Finanzas → Ahora mismo) ───────────────────────────────
export type Assumptions = { margin: number; days: number; cost: number }
export const DEFAULT_ASSUMPTIONS: Assumptions = { margin: PLAN.floorMargin, days: PLAN.maxDays, cost: PLAN.avgCost }

/** Vueltas que da cada peso al mes: con 7 días ~4.3, con 10 días 3. */
export const turnsPerMonth = (days: number) => 30 / days

/** Capital que hay que tener rotando para N equipos al mes. */
export const capitalFor = (devices: number, a: Assumptions = DEFAULT_ASSUMPTIONS) => (devices / turnsPerMonth(a.days)) * a.cost

/** Lo que da el capital de hoy: equipos a la vez, equipos al mes y ganancia al mes. */
export function capacity(capital: number, a: Assumptions) {
  const atOnce = Math.max(0, Math.floor(capital / a.cost))
  const perMonth = Math.floor(atOnce * turnsPerMonth(a.days))
  return { atOnce, turns: turnsPerMonth(a.days), perMonth, perDay: perMonth / 30, profit: perMonth * a.margin }
}

// ── Periodos del negocio: del 14 al 13 ────────────────────────────────────────
// La clave "2026-12" es el periodo del 14 dic 2026 al 13 ene 2027 (mes 1).
const pad = (n: number) => String(n).padStart(2, '0')
const ym = (y: number, m: number) => `${y}-${pad(m)}`

export function shiftPeriod(key: string, n: number) {
  const [y, m] = key.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return ym(d.getFullYear(), d.getMonth() + 1)
}

export function periodKey(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return d >= LOAN.dueDay ? ym(y, m) : shiftPeriod(ym(y, m), -1)
}

/** Primer y último día (inclusive) del periodo, en ISO. */
export function periodRange(key: string) {
  const next = shiftPeriod(key, 1)
  return { start: `${key}-${pad(LOAN.dueDay)}`, end: `${next}-${pad(LOAN.dueDay - 1)}` }
}

export function periodDays(key: string) {
  const { start, end } = periodRange(key)
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
}

const short = (iso: string, year = false) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) })

export function periodLabel(key: string) {
  const { start, end } = periodRange(key)
  return `${short(start)} – ${short(end, true)}`
}

export const LOAN_PERIOD = periodKey(LOAN.start)

/** Mes del plan (1 = 14 dic – 13 ene). */
export function planMonth(key: string) {
  const [ys, ms] = LOAN_PERIOD.split('-').map(Number)
  const [y, m] = key.split('-').map(Number)
  return (y - ys) * 12 + (m - ms) + 1
}

// ── Movimientos especiales ───────────────────────────────────────────────────
// Pagos y liquidación de BBVA: no son gasto del mes, se restan de la ganancia acumulada.
export const isLoanPayment = (e: Pick<FinanceEntryDTO, 'kind' | 'category'>) => e.kind === 'EGRESO' && /bbva/i.test(e.category)
// La renta en Polanco es gasto del negocio (sirve para cerrar tratos).
export const isRent = (e: Pick<FinanceEntryDTO, 'kind' | 'category'>) => e.kind === 'EGRESO' && /renta polanco/i.test(e.category)

// ── Deuda real ───────────────────────────────────────────────────────────────
// Cada día 14 desde el 14 ene 2027 se cargan los intereses del mes; los pagos
// se restan en su fecha. Es la fórmula del contexto: saldo × (1 + r) − pago.

function dueDates(untilIso: string) {
  const out: string[] = []
  for (let k = shiftPeriod(LOAN_PERIOD, 1); `${k}-${pad(LOAN.dueDay)}` <= untilIso; k = shiftPeriod(k, 1)) out.push(`${k}-${pad(LOAN.dueDay)}`)
  return out
}

export type LoanState = {
  balance: number // saldo hoy (intereses cargados al último 14)
  payoff: number // aprox. para liquidar hoy (con intereses de los días corridos)
  paid: number
  payments: number
  nextDue: string | null
  nextAmount: number
  behind: number // lo que falta pagar de mensualidades ya vencidas
}

export function loanState(entries: FinanceEntryDTO[], todayIso: string): LoanState {
  const payments = entries.filter(isLoanPayment).filter((e) => e.date >= LOAN.start).sort((a, b) => a.date.localeCompare(b.date))
  const dues = dueDates(todayIso)
  type Ev = { date: string; kind: 0 | 1; amount: number } // 0 = interés (va primero ese día)
  const events: Ev[] = [
    ...dues.map((date) => ({ date, kind: 0 as const, amount: 0 })),
    ...payments.filter((p) => p.date <= todayIso).map((p) => ({ date: p.date, kind: 1 as const, amount: p.amountMxn })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.kind - b.kind)

  let balance = LOAN.principal
  let lastAccrual = LOAN.start
  for (const ev of events) {
    if (balance <= 0.5) { balance = 0; break }
    if (ev.kind === 0) { balance *= 1 + LOAN.rate; lastAccrual = ev.date }
    else balance = Math.max(0, balance - ev.amount)
  }
  if (balance <= 0.5) balance = 0

  const paid = payments.reduce((a, p) => a + p.amountMxn, 0)
  const daysSince = (Date.parse(todayIso) - Date.parse(lastAccrual)) / 86_400_000
  const payoff = balance * (1 + (LOAN.rate * daysSince) / 30)
  const behind = balance > 0 ? Math.max(0, dues.length * LOAN.payment - paid) : 0

  let nextDue: string | null = null
  if (balance > 0) {
    const k = periodKey(todayIso)
    const todayDue = `${k}-${pad(LOAN.dueDay)}`
    const paidToday = payments.some((p) => p.date === todayIso)
    nextDue = todayDue === todayIso && !paidToday && todayIso > LOAN.start ? todayIso : `${shiftPeriod(k, 1)}-${pad(LOAN.dueDay)}`
  }
  const nextAmount = balance > 0 ? Math.min(LOAN.payment, balance * (1 + LOAN.rate)) : 0
  return { balance, payoff, paid, payments: payments.length, nextDue, nextAmount, behind }
}

// ── Proyección de una meta ───────────────────────────────────────────────────
export type ProjRow = {
  month: number
  key: string
  devices: number
  profit: number
  payment: number // mensualidad + liquidación
  liquidation: number
  rent: number
  free: number // ganancia acumulada ya sin pagos ni renta
  debt: number
}

export function projectGoal(perMonth: number, months = 6, margin = PLAN.floorMargin): ProjRow[] {
  const rows: ProjRow[] = []
  let debt = LOAN.principal
  let free = 0
  let rentOn = false
  for (let i = 1; i <= months; i++) {
    const profit = perMonth * margin
    const rent = rentOn ? PLAN.rent : 0
    let payment = 0
    let liquidation = 0
    if (debt > 0) {
      debt *= 1 + LOAN.rate
      payment = Math.min(LOAN.payment, debt)
      debt -= payment
    }
    free += profit - payment - rent
    if (debt > 0 && free >= debt) { liquidation = debt; free -= debt; debt = 0 }
    rows.push({ month: i, key: shiftPeriod(LOAN_PERIOD, i - 1), devices: perMonth, profit, payment: payment + liquidation, liquidation, rent, free, debt })
    // La renta entra el mes siguiente a liquidar o a ganar ≥ 4× la renta
    if (debt === 0 || profit >= PLAN.rentUnlock) rentOn = true
  }
  return rows
}

/** Costo total del crédito si se sigue la proyección (seguro + intereses). */
export function creditCost(rows: ProjRow[]) {
  const paid = rows.reduce((a, r) => a + r.payment, 0)
  return LOAN.insurance + paid - LOAN.principal
}

// ── Números reales del negocio ───────────────────────────────────────────────
const daysBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000))

export type PeriodOps = {
  bought: number
  sold: number
  profit: number // ganancia de los equipos vendidos en el periodo
  avgMargin: number | null
  avgDays: number | null
  overMaxDays: number
}

export function periodOps(key: string, trades: TradeLite[], maxDays: number = PLAN.maxDays): PeriodOps {
  const bought = trades.filter((t) => periodKey(t.buyDate) === key).length
  const sold = trades.filter((t) => t.sellDate && t.profit != null && periodKey(t.sellDate) === key)
  const profit = sold.reduce((a, t) => a + t.profit!, 0)
  const days = sold.map((t) => daysBetween(t.buyDate, t.sellDate!))
  return {
    bought,
    sold: sold.length,
    profit,
    avgMargin: sold.length ? profit / sold.length : null,
    avgDays: days.length ? days.reduce((a, b) => a + b, 0) / days.length : null,
    overMaxDays: days.filter((d) => d > maxDays).length,
  }
}

/** Ganancia del negocio por periodo desde el préstamo: equipos + movimientos de reventa − renta. */
export function businessProfit(key: string, entries: FinanceEntryDTO[], trades: TradeLite[]) {
  const ops = periodOps(key, trades)
  let net = ops.profit
  for (const e of entries) {
    if (periodKey(e.date) !== key || isLoanPayment(e)) continue
    if (e.area !== 'REVENTA' && !isRent(e)) continue
    net += e.kind === 'INGRESO' ? e.amountMxn : -e.amountMxn
  }
  return net
}

export type Cash = { profit: number; loanPaid: number; free: number; inventory: number; cash: number; total: number }

/** Dinero del negocio desde el 14 dic: el préstamo + ganancia − pagos BBVA, repartido entre inventario y efectivo. */
export function businessCash(entries: FinanceEntryDTO[], trades: TradeLite[], todayIso: string, loan: LoanState): Cash {
  let profit = 0
  for (let k = LOAN_PERIOD; k <= periodKey(todayIso); k = shiftPeriod(k, 1)) profit += businessProfit(k, entries, trades)
  // Inventario comprado con el dinero del negocio (desde el préstamo)
  const inventory = trades.filter((t) => t.profit == null && t.buyDate >= LOAN.start).reduce((a, t) => a + t.invested, 0)
  const total = LOAN.available + profit - loan.paid
  return { profit, loanPaid: loan.paid, free: profit - loan.paid, inventory, cash: total - inventory, total }
}
