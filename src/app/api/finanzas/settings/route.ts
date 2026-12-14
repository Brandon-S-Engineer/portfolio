import { requireAdmin } from '@/lib/require-admin'
import { prisma } from '@/lib/db'
import { NextResponse } from 'next/server'
import { z } from 'zod'

const patchSchema = z.object({
  monthlyGoal: z.number().positive().max(100_000_000).optional(),
  avgMargin: z.number().positive().max(1_000_000).optional(),
  cycleDays: z.number().min(1).max(90).optional(),
  avgCost: z.number().positive().max(10_000_000).optional(),
})

export async function PATCH(req: Request) {
  const error = await requireAdmin()
  if (error) return error
  let body: unknown
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  const settings = await prisma.financeSettings.upsert({
    where: { id: 'singleton' },
    create: { id: 'singleton', ...parsed.data },
    update: parsed.data,
  })
  return NextResponse.json({ monthlyGoal: settings.monthlyGoal, avgMargin: settings.avgMargin, cycleDays: settings.cycleDays, avgCost: settings.avgCost })
}
