'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Check, ExternalLink, FolderPlus, GripVertical, Pencil, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { isLink, searchHost, searchTitle, searchUrl, type QuickSearch } from '@/lib/busquedas'

// Qué búsquedas ya abriste hoy (por navegador): para ir tachando la ronda del día
const OPENED_KEY = 'busquedas-opened'
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })

function loadOpened(): Record<string, string> {
  try { return JSON.parse(window.localStorage.getItem(OPENED_KEY) ?? '{}') } catch { return {} }
}

const money = (n: number | null) => (n ? `$${n.toLocaleString('es-MX')}+` : 'sin mínimo')

type Section = { id: string; name: string }
type Draft = { id?: string; query: string; label: string; groupName: string; minPrice: string }
type Row = { id: string; query: string; label: string | null; groupName: string; minPrice: number | null; position: number }

const toSearch = (r: Row): QuickSearch => ({ id: r.id, query: r.query, label: r.label, groupName: r.groupName, minPrice: r.minPrice, position: r.position })

const iconBtn = 'p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted'

/** Tarjeta en modo Editar: se arrastra desde cualquier parte; lápiz para editar y tache para borrar. */
function SortableCard({ s, onEdit, onRemove }: { s: QuickSearch; onEdit: () => void; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: s.id })
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation() }
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      className={cn(
        'flex items-center gap-2 rounded-md border border-dashed px-2 py-2 bg-background cursor-grab active:cursor-grabbing touch-none select-none',
        isDragging && 'relative z-10 shadow-lg opacity-90',
      )}
    >
      <GripVertical className='h-4 w-4 text-muted-foreground shrink-0' />
      <div className='min-w-0 flex-1'>
        <div className='text-sm font-medium truncate'>{searchTitle(s)}</div>
        <div className='text-xs text-muted-foreground truncate'>{searchHost(s.query) ?? money(s.minPrice)}</div>
      </div>
      <button {...stop} title='Editar' onClick={onEdit} className={iconBtn}><Pencil className='h-3.5 w-3.5' /></button>
      <button {...stop} title='Borrar' onClick={onRemove} className={cn(iconBtn, 'hover:text-red-600')}><X className='h-4 w-4' /></button>
    </div>
  )
}

export default function BusquedasClient({ initialCustom, initialSections }: { initialCustom: QuickSearch[]; initialSections: Section[] }) {
  const [searches, setSearches] = useState(initialCustom)
  const [sections, setSections] = useState(initialSections)
  const [opened, setOpened] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState<string | null>(null) // sección en modo Editar

  useEffect(() => setOpened(loadOpened()), [])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // Orden: el de las secciones; una búsqueda con grupo sin sección también se muestra al final
  const groups = useMemo(() => {
    const names = sections.map((s) => s.name)
    for (const s of searches) if (!names.includes(s.groupName)) names.push(s.groupName)
    return names.map((g) => [g, searches.filter((s) => s.groupName === g).sort((a, b) => a.position - b.position)] as const)
  }, [searches, sections])
  const groupNames = groups.map(([g]) => g)

  const markOpened = (ids: string[]) => {
    const next = { ...opened }
    for (const id of ids) next[id] = today()
    setOpened(next)
    try { window.localStorage.setItem(OPENED_KEY, JSON.stringify(next)) } catch { /* modo privado */ }
  }

  const openAll = (list: QuickSearch[]) => {
    // El navegador puede bloquear las pestañas después de la primera: permite ventanas emergentes para el CRM
    for (const s of list) window.open(searchUrl(s), '_blank', 'noopener')
    markOpened(list.map((s) => s.id))
  }

  const resetDay = () => {
    setOpened({})
    try { window.localStorage.removeItem(OPENED_KEY) } catch { /* modo privado */ }
  }

  // ── Secciones ──────────────────────────────────────────────────────────────
  const addSection = async () => {
    const name = window.prompt('Nombre de la sección nueva')?.trim()
    if (!name) return
    if (groupNames.includes(name)) { toast.error('Ya hay una sección con ese nombre'); return }
    const res = await fetch('/api/busquedas/secciones', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null)
    if (!res?.ok) { toast.error('No se pudo crear'); return }
    const s = (await res.json()) as Section
    setSections((xs) => [...xs, { id: s.id, name: s.name }])
    setDraft(newDraft(s.name))
  }

  const renameSection = async (sec: Section) => {
    const name = window.prompt('Nuevo nombre', sec.name)?.trim()
    if (!name || name === sec.name) return
    if (groupNames.includes(name)) { toast.error('Ya hay una sección con ese nombre'); return }
    const res = await fetch(`/api/busquedas/secciones/${sec.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null)
    if (!res?.ok) { toast.error('No se pudo renombrar'); return }
    setSections((xs) => xs.map((x) => (x.id === sec.id ? { ...x, name } : x)))
    setSearches((xs) => xs.map((x) => (x.groupName === sec.name ? { ...x, groupName: name } : x)))
    if (editing === sec.name) setEditing(name)
  }

  const deleteSection = async (sec: Section, count: number) => {
    if (!window.confirm(count ? `¿Borrar la sección "${sec.name}" y sus ${count} búsquedas?` : `¿Borrar la sección "${sec.name}"?`)) return
    const res = await fetch(`/api/busquedas/secciones/${sec.id}`, { method: 'DELETE' }).catch(() => null)
    if (!res?.ok) { toast.error('No se pudo borrar'); return }
    setSections((xs) => xs.filter((x) => x.id !== sec.id))
    setSearches((xs) => xs.filter((x) => x.groupName !== sec.name))
    setEditing(null)
  }

  // ── Búsquedas ──────────────────────────────────────────────────────────────
  // El mínimo de una búsqueda nueva: el más común de su sección
  const newDraft = (groupName: string): Draft => {
    const mins = searches.filter((s) => s.groupName === groupName && s.minPrice != null).map((s) => s.minPrice!)
    const common = mins.sort((a, b) => mins.filter((x) => x === b).length - mins.filter((x) => x === a).length)[0]
    return { query: '', label: '', groupName, minPrice: common != null ? String(common) : '' }
  }

  const save = async () => {
    if (!draft) return
    const query = draft.query.trim()
    if (!query) { toast.error('Escribe qué buscar'); return }
    const minPrice = draft.minPrice.trim() ? Number(draft.minPrice) : null
    if (minPrice != null && !(minPrice >= 0)) { toast.error('Precio mínimo inválido'); return }
    setSaving(true)
    try {
      const body = JSON.stringify({ query, groupName: draft.groupName, label: draft.label.trim() || null, minPrice: isLink(query) ? null : minPrice })
      const res = await fetch(draft.id ? `/api/busquedas/${draft.id}` : '/api/busquedas', {
        method: draft.id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body,
      })
      if (!res.ok) throw new Error()
      const s = toSearch(await res.json())
      setSearches((xs) => (draft.id ? xs.map((x) => (x.id === s.id ? s : x)) : [...xs, s]))
      toast.success(draft.id ? 'Búsqueda actualizada' : 'Búsqueda agregada')
      setDraft(null)
    } catch {
      toast.error('No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (s: QuickSearch) => {
    setSearches((xs) => xs.filter((x) => x.id !== s.id))
    const res = await fetch(`/api/busquedas/${s.id}`, { method: 'DELETE' }).catch(() => null)
    if (res?.ok) toast.success(`Borrada: ${searchTitle(s)}`)
    else { toast.error('No se pudo borrar'); setSearches((xs) => [...xs, s]) }
  }

  const onDragEnd = async (group: string, list: QuickSearch[], e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = list.findIndex((s) => s.id === active.id)
    const to = list.findIndex((s) => s.id === over.id)
    const ordered = arrayMove(list, from, to).map((s, position) => ({ ...s, position }))
    setSearches((xs) => [...xs.filter((x) => x.groupName !== group), ...ordered])
    const res = await fetch('/api/busquedas/orden', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ordered.map((s) => s.id) }) }).catch(() => null)
    if (!res?.ok) toast.error('No se pudo guardar el orden')
  }

  const doneToday = (id: string) => opened[id] === today()

  const draftForm = (d: Draft) => {
    const link = isLink(d.query)
    return (
      <div className='rounded-lg border p-4 space-y-3'>
        <div className='text-sm font-medium'>{d.id ? 'Editar búsqueda' : 'Nueva búsqueda'}</div>
        <Input
          autoFocus
          placeholder='Qué buscar (ej. iphone 15 pro) o pega un link'
          value={d.query}
          onChange={(e) => setDraft({ ...d, query: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter') save() }}
        />
        <div className='flex flex-wrap gap-2 items-center'>
          <Input placeholder='Nombre (opcional)' value={d.label} onChange={(e) => setDraft({ ...d, label: e.target.value })} className='w-60' />
          <select value={d.groupName} onChange={(e) => setDraft({ ...d, groupName: e.target.value })} className='h-9 rounded-md border bg-transparent px-2 text-sm' title='Sección'>
            {groupNames.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          {!link && (
            <Input type='number' placeholder='Precio mínimo' value={d.minPrice} onChange={(e) => setDraft({ ...d, minPrice: e.target.value })} className='w-40' />
          )}
          <Button size='sm' onClick={save} disabled={saving}><Check className='h-3.5 w-3.5 mr-1.5' />Guardar</Button>
          <Button size='sm' variant='ghost' onClick={() => setDraft(null)}><X className='h-3.5 w-3.5' /></Button>
        </div>
        {d.query.trim() && !link && (
          <div className='text-xs text-muted-foreground break-all'>{searchUrl({ query: d.query, minPrice: d.minPrice ? Number(d.minPrice) : null })}</div>
        )}
      </div>
    )
  }

  return (
    <div className='p-3 sm:p-6 space-y-6'>
      <div className='flex flex-wrap items-start gap-3'>
        <div>
          <h1 className='text-xl font-semibold'>Búsquedas</h1>
          <p className='text-sm text-muted-foreground'>
            Marketplace CDMX, más nuevos primero: ábrelas con la extensión activa y scrollea hasta que ya no salgan nuevos.
            Con “Editar” las reordenas arrastrando y las borras con el tache.
          </p>
        </div>
        <div className='ml-auto flex gap-2'>
          <Button variant='outline' size='sm' onClick={resetDay}>Reiniciar ronda</Button>
          <Button size='sm' onClick={addSection}><FolderPlus className='h-3.5 w-3.5 mr-1.5' />Nueva sección</Button>
        </div>
      </div>

      {groups.map(([group, list]) => {
        const done = list.filter((s) => doneToday(s.id)).length
        const sec = sections.find((s) => s.name === group)
        const isEditing = editing === group
        return (
          <section key={group} className='space-y-2'>
            <div className='flex flex-wrap items-center gap-2'>
              <h2 className='text-base font-semibold'>{group}</h2>
              <span className='text-xs text-muted-foreground'>{done} / {list.length} hoy</span>
              {isEditing && sec && (
                <div className='flex gap-0.5'>
                  <button title='Renombrar sección' onClick={() => renameSection(sec)} className={iconBtn}><Pencil className='h-3.5 w-3.5' /></button>
                  <button title='Borrar sección' onClick={() => deleteSection(sec, list.length)} className={cn(iconBtn, 'hover:text-red-600')}><Trash2 className='h-3.5 w-3.5' /></button>
                </div>
              )}
              <div className='ml-auto flex gap-2'>
                <Button variant='ghost' size='sm' onClick={() => setDraft(newDraft(group))}><Plus className='h-3.5 w-3.5 mr-1' />Búsqueda</Button>
                <Button variant={isEditing ? 'default' : 'ghost'} size='sm' onClick={() => setEditing(isEditing ? null : group)}>
                  {isEditing ? <><Check className='h-3.5 w-3.5 mr-1' />Listo</> : <><Pencil className='h-3.5 w-3.5 mr-1' />Editar</>}
                </Button>
                {!isEditing && (
                  <Button
                    variant='outline'
                    size='sm'
                    title='Abre todas en pestañas nuevas (permite ventanas emergentes para el CRM si solo abre una)'
                    onClick={() => openAll(list.filter((s) => !doneToday(s.id)))}
                    disabled={done === list.length}
                  >
                    Abrir pendientes
                  </Button>
                )}
              </div>
            </div>
            {draft && draft.groupName === group && draftForm(draft)}
            {list.length === 0 ? (
              <div className='rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground'>Sin búsquedas todavía: agrega una.</div>
            ) : isEditing ? (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => onDragEnd(group, list, e)}>
                <SortableContext items={list.map((s) => s.id)} strategy={rectSortingStrategy}>
                  <div className='grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'>
                    {list.map((s) => (
                      <SortableCard
                        key={s.id}
                        s={s}
                        onEdit={() => setDraft({ id: s.id, query: s.query, label: s.label ?? '', groupName: s.groupName, minPrice: s.minPrice != null ? String(s.minPrice) : '' })}
                        onRemove={() => remove(s)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            ) : (
              <div className='grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'>
                {list.map((s) => {
                  const isDone = doneToday(s.id)
                  return (
                    <a
                      key={s.id}
                      href={searchUrl(s)}
                      target='_blank'
                      rel='noopener noreferrer'
                      onClick={() => markOpened([s.id])}
                      className={cn('block min-w-0 rounded-md border px-3 py-2 hover:bg-muted/30', isDone && 'bg-muted/40')}
                    >
                      <div className={cn('flex items-center gap-1.5 text-sm font-medium truncate', isDone && 'text-muted-foreground')}>
                        {isDone && <Check className='h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0' />}
                        <span className='truncate'>{searchTitle(s)}</span>
                        <ExternalLink className='h-3 w-3 text-muted-foreground shrink-0' />
                      </div>
                      <div className='text-xs text-muted-foreground truncate'>{searchHost(s.query) ?? money(s.minPrice)}</div>
                    </a>
                  )
                })}
              </div>
            )}
          </section>
        )
      })}

      <p className='text-xs text-muted-foreground'>
        En las marcas de bolsos el mínimo es ~40% del piso de un bolso auténtico para que también salgan carteras y cinturones;
        lo que quede abajo del piso lo marca el CRM como sospechoso.
      </p>
    </div>
  )
}
