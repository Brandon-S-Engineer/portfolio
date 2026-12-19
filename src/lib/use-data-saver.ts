'use client'

import { useSyncExternalStore } from 'react'

// ── Ahorro de datos ──────────────────────────────────────────────────────────
//
// Las fotos de Facebook son lo más pesado del dashboard (~50 KB cada una, 25 por
// página de listings). Con el ahorro activo no se bajan hasta que tocas la
// miniatura. Por dispositivo (localStorage): de inicio activo en el celular,
// apagado en la compu. Safari no avisa si estás en datos móviles, por eso es manual.

const KEY = 'ahorro-datos'
const listeners = new Set<() => void>()

function read(): boolean {
  try {
    const v = window.localStorage.getItem(KEY)
    if (v != null) return v === '1'
  } catch { /* modo privado */ }
  return window.matchMedia('(pointer: coarse)').matches
}

export function setDataSaver(on: boolean) {
  try { window.localStorage.setItem(KEY, on ? '1' : '0') } catch { /* modo privado */ }
  listeners.forEach((l) => l())
}

export function useDataSaver(): boolean {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
    read,
    () => false,
  )
}
