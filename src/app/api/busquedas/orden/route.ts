import { requireAdmin } from '@/lib/require-admin'
import { prisma } from '@/lib/db'
import { NextResponse } from 'next/server'
import { z } from 'zod'

// Nuevo orden de las búsquedas de una sección: la posición es el índice en `ids`
const orderSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })

export async function PATCH(req: Request) {
  const error = await requireAdmin()
  if (error) return error
  let body: unknown
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const parsed = orderSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  await prisma.$transaction(parsed.data.ids.map((id, position) => prisma.elecSearch.update({ where: { id }, data: { position } })))
  return NextResponse.json({ ok: true })
}
