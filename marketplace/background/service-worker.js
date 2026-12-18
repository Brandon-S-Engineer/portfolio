// ── Service worker ───────────────────────────────────────────────────────────
//
// Coordina alertas, dedupe, badge count, y reloads programados.

import { getAlerts, setAlerts, getGroups, setGroups, getSettings } from '../shared/storage.js'
import { recordAuthorPost, getAuthor, setMarkedAsAgent } from '../shared/authors.js'

const RELOAD_ALARM_PREFIX = 'reload-group-'

// ── Message handling ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'NEW_ALERT') {
    handleNewAlert(msg.alert).then((result) => sendResponse(result))
    return true
  }
  if (msg.type === 'MARK_VIEWED') {
    markViewed(msg.alertIds ?? null).then(() => sendResponse({ ok: true }))
    return true
  }
  if (msg.type === 'UPDATE_ALERT') {
    updateAlert(msg.alertId, msg.patch).then(() => sendResponse({ ok: true }))
    return true
  }
  if (msg.type === 'SEND_TO_CRM') {
    sendToCrm(msg.alertId).then((result) => sendResponse(result))
    return true
  }
  if (msg.type === 'MARK_AGENT') {
    setMarkedAsAgent(msg.authorId, msg.marked, msg.note).then(() => sendResponse({ ok: true }))
    return true
  }
  if (msg.type === 'ELEC_INGEST') {
    postElecListings(msg.payload).then((result) => sendResponse(result))
    return true
  }
  if (msg.type === 'ELEC_MARKET') {
    getElecMarket(msg.externalId).then((result) => sendResponse(result))
    return true
  }
  if (msg.type === 'JOBS_INGEST') {
    postJobs(msg.payload).then((result) => sendResponse(result))
    return true
  }
  if (msg.type === 'JOBS_ACTION') {
    postJobs(msg.payload, '/api/empleos/accion').then((result) => sendResponse(result))
    return true
  }
  if (msg.type === 'SYNC_RELOAD_ALARMS') {
    syncReloadAlarms().then(() => sendResponse({ ok: true }))
    return true
  }
  return false
})

// ── Alert handling ───────────────────────────────────────────────────────────

async function handleNewAlert(alert) {
  const alerts = await getAlerts()
  const existingIdx = alerts.findIndex((a) => a.id === alert.id)

  // Registrar al autor en el store (cross-group + stats)
  if (alert.authorId) {
    await recordAuthorPost(alert.authorId, alert.author, {
      alertId: alert.id,
      groupId: alert.groupId,
      groupName: alert.groupName,
      postedAt: alert.postedAt,
      detectedAt: alert.detectedAt,
      matchedKeywords: alert.matches ?? [],
    }).catch(() => {})
  }

  // Dedup: si ya existe, hacer MERGE en vez de descartar.
  if (existingIdx >= 0) {
    const existing = alerts[existingIdx]
    const merged = {
      ...existing,
      commentsCount: alert.commentsCount ?? existing.commentsCount,
      reactionsCount: alert.reactionsCount ?? existing.reactionsCount,
      matches: alert.matches?.length ? alert.matches : existing.matches,
      text: (alert.text?.length ?? 0) > (existing.text?.length ?? 0)
        ? alert.text
        : existing.text,
      permalink: existing.permalink ?? alert.permalink,
      postedAt: existing.postedAt ?? alert.postedAt,
      // authorId puede haber faltado en la primera detección
      authorId: existing.authorId ?? alert.authorId,
    }
    const updated = [...alerts]
    updated[existingIdx] = merged
    await setAlerts(updated)
    return { ok: true, merged: true }
  }

  // Auto-filtrar futuras alertas de autores marcados como agentes:
  // se guardan con state='dismissed' para no contaminar la vista por defecto.
  let initialState = alert.state ?? 'new'
  if (alert.authorId) {
    const author = await getAuthor(alert.authorId)
    if (author?.markedAsAgent) initialState = 'dismissed'
  }
  const alertToStore = { ...alert, state: initialState }

  // Alerta nueva: prepend + cap a 500
  const updated = [alertToStore, ...alerts].slice(0, 500)
  await setAlerts(updated)

  // Incrementar contador del grupo
  const groups = await getGroups()
  await setGroups(groups.map((g) =>
    g.id === alert.groupId
      ? { ...g, alertCount: (g.alertCount ?? 0) + 1 }
      : g
  ))

  await updateBadge()

  // MacBooks: todo post que matchea en un grupo también va a "Precios
  // Electrónicos" (el servidor extrae precio/specs del texto y descarta ruido).
  forwardGroupPostToElec(alertToStore).catch(() => {})

  return { ok: true, deduped: false, autoDismissed: initialState === 'dismissed' }
}

async function markViewed(alertIds) {
  const alerts = await getAlerts()
  const target = alertIds ? new Set(alertIds) : null
  const updated = alerts.map((a) => {
    if (a.state !== 'new') return a
    if (target && !target.has(a.id)) return a
    return { ...a, state: 'viewed' }
  })
  await setAlerts(updated)
  await updateBadge()
}

async function updateAlert(alertId, patch) {
  const alerts = await getAlerts()
  const updated = alerts.map((a) => a.id === alertId ? { ...a, ...patch } : a)
  await setAlerts(updated)
  await updateBadge()
}

async function updateBadge() {
  const alerts = await getAlerts()
  const unread = alerts.filter((a) => a.state === 'new').length
  await chrome.action.setBadgeText({ text: unread > 0 ? String(unread) : '' })
  await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' })
}

// ── Envío al CRM ─────────────────────────────────────────────────────────────

async function sendToCrm(alertId) {
  const settings = await getSettings()
  if (!settings.crmUrl || !settings.crmApiKey) {
    return { ok: false, error: 'CRM no configurado. Ve a opciones → Conexión al CRM.' }
  }

  const alerts = await getAlerts()
  const alert = alerts.find((a) => a.id === alertId)
  if (!alert) return { ok: false, error: 'Alerta no encontrada' }

  // Si ya fue enviada, no duplicar — devolver la URL existente
  if (alert.crmClienteUrl) {
    return { ok: true, alreadySent: true, url: alert.crmClienteUrl }
  }

  const url = `${settings.crmUrl.replace(/\/$/, '')}/api/clientes/inbox`

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.crmApiKey}`,
      },
      body: JSON.stringify({
        autor: alert.author,
        textoPost: alert.text,
        grupo: alert.groupName,
        urlPost: alert.permalink ?? undefined,
        tipo: alert.type ?? 'POST',
      }),
    })

    if (!res.ok) {
      const errBody = await res.text().catch(() => '')
      if (res.status === 401) return { ok: false, error: 'API key inválida o expirada' }
      return { ok: false, error: `HTTP ${res.status}: ${errBody.slice(0, 100)}` }
    }

    const data = await res.json()
    // Persistir crmClienteId/url y marcar la alerta como saved
    await updateAlert(alertId, {
      state: 'saved',
      crmClienteId: data.id,
      crmClienteUrl: data.url,
    })

    return { ok: true, clienteId: data.id, url: data.url }
  } catch (err) {
    return { ok: false, error: `No se pudo conectar: ${err.message}` }
  }
}

// ── Precios Electrónicos (MacBooks) ──────────────────────────────────────────

async function postElecListings(payload) {
  const settings = await getSettings()
  if (!settings.crmUrl || !settings.crmApiKey) {
    return { ok: false, error: 'CRM no configurado (opciones → Conexión al CRM)' }
  }
  try {
    const res = await fetch(`${settings.crmUrl.replace(/\/$/, '')}/api/electronicos/listings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.crmApiKey}`,
      },
      body: JSON.stringify(payload),
    })
    if (res.status === 401) return { ok: false, error: 'API key inválida' }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
    const data = await res.json()
    await bumpElecStats(payload.listings.length, data)
    return { ok: true, data }
  } catch (err) {
    return { ok: false, error: `No se pudo conectar: ${err.message}` }
  }
}

/** P25 / mediana / P75 del listing (mismo cálculo que la tabla de Listings del CRM). */
async function getElecMarket(externalId) {
  const settings = await getSettings()
  if (!settings.crmUrl || !settings.crmApiKey) return { ok: false, error: 'CRM no configurado' }
  try {
    const res = await fetch(`${settings.crmUrl.replace(/\/$/, '')}/api/electronicos/listings/mercado?externalId=${encodeURIComponent(externalId)}`, {
      headers: { 'Authorization': `Bearer ${settings.crmApiKey}` },
    })
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
    return { ok: true, data: await res.json() }
  } catch (err) {
    return { ok: false, error: `No se pudo conectar: ${err.message}` }
  }
}

// ── Vacantes (Indeed) ────────────────────────────────────────────────────────

async function postJobs(payload, path = '/api/empleos/ofertas') {
  const settings = await getSettings()
  if (!settings.crmUrl || !settings.crmApiKey) {
    return { ok: false, error: 'CRM no configurado (opciones → Conexión al CRM)' }
  }
  try {
    const res = await fetch(`${settings.crmUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.crmApiKey}`,
      },
      body: JSON.stringify(payload),
    })
    if (res.status === 401) return { ok: false, error: 'API key inválida' }
    if (res.status === 404) return { ok: false, error: 'Esa vacante todavía no está en el CRM' }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
    return { ok: true, data: await res.json() }
  } catch (err) {
    return { ok: false, error: `No se pudo conectar: ${err.message}` }
  }
}

async function bumpElecStats(sent, data) {
  const { elecStats = {} } = await chrome.storage.local.get('elecStats')
  const today = new Date().toISOString().slice(0, 10)
  const base = elecStats.day === today ? elecStats : { day: today, sent: 0, created: 0, skipped: 0, alerts: 0 }
  await chrome.storage.local.set({
    elecStats: {
      ...base,
      sent: base.sent + sent,
      created: base.created + (data.created ?? 0),
      skipped: base.skipped + (data.skipped ?? 0),
      alerts: base.alerts + (data.alertIds?.length ?? 0),
      lastSentAt: Date.now(),
    },
  })
}

async function forwardGroupPostToElec(alert) {
  if (alert.state === 'dismissed') return
  const groups = await getGroups()
  const group = groups.find((g) => g.id === alert.groupId)
  const firstLine = (alert.text || '').split('\n').map((l) => l.trim()).find(Boolean) ?? 'Post de grupo'
  await postElecListings({
    source: 'FB_GROUP',
    sourceKey: `fb:${group?.slug ?? alert.groupId}`,
    sourceName: alert.groupName ?? 'Grupo',
    countsAsSession: true,
    listings: [{
      externalId: alert.permalink ?? alert.id,
      url: alert.permalink ?? group?.url ?? 'https://www.facebook.com/groups/',
      title: firstLine.slice(0, 140),
      description: alert.text,
      imageUrl: alert.imageUrl ?? null,
      sellerName: alert.author ?? null,
      sellerId: alert.authorId ?? null,
      postedAt: alert.postedAt ?? null,
    }],
  })
}

// ── Reload alarms (cadencia programada por grupo) ────────────────────────────

async function syncReloadAlarms() {
  // Borrar todas las alarmas existentes
  const all = await chrome.alarms.getAll().catch(() => [])
  for (const a of all) {
    if (a.name.startsWith(RELOAD_ALARM_PREFIX)) {
      await chrome.alarms.clear(a.name).catch(() => {})
    }
  }

  const groups = await getGroups()
  const settings = await getSettings()

  for (const g of groups) {
    if (!g.enabled) continue
    const base = g.intervalMin || settings.reloadIntervalMin
    const jitter = settings.reloadJitterMin
    const minutes = base + (Math.random() * 2 - 1) * jitter
    chrome.alarms.create(`${RELOAD_ALARM_PREFIX}${g.id}`, {
      periodInMinutes: Math.max(2, minutes),
      delayInMinutes: Math.max(2, minutes),
    })
  }
}

chrome.alarms?.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith(RELOAD_ALARM_PREFIX)) return
  const groupId = alarm.name.slice(RELOAD_ALARM_PREFIX.length)
  const groups = await getGroups()
  const group = groups.find((g) => g.id === groupId)
  if (!group || !group.enabled) return

  // Buscar tab abierto en este grupo y recargarlo
  const tabs = await chrome.tabs.query({ url: 'https://*.facebook.com/groups/*' })
  for (const tab of tabs) {
    if (tab.url?.includes(group.slug)) {
      await chrome.tabs.reload(tab.id, { bypassCache: false }).catch(() => {})
      break  // solo un reload por grupo
    }
  }
})

// ── Auto-recarga en desarrollo ───────────────────────────────────────────────
//
// Extensión descomprimida: chrome.runtime.getURL lee los archivos del disco tal
// como están. Cada 30 s se saca un hash de manifest + scripts; si cambió (Claude
// editó algo), la extensión se recarga sola y vuelve a inyectar los content
// scripts en las pestañas abiertas. Así no hay que darle "recargar" a mano.

const DEV_RELOAD_ALARM = 'dev-auto-reload'
const WATCHED_FILES = [
  'manifest.json',
  'background/service-worker.js',
  'shared/storage.js', 'shared/authors.js', 'shared/matcher.js', 'shared/presets.js', 'shared/templates.js',
  ...new Set((chrome.runtime.getManifest().content_scripts ?? []).flatMap((c) => c.js ?? [])),
]

async function filesHash() {
  const parts = await Promise.all(WATCHED_FILES.map((f) =>
    fetch(chrome.runtime.getURL(f), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '')))
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\u0000')))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function checkForChanges() {
  if (chrome.runtime.getManifest().update_url) return // instalada desde la tienda: nada que vigilar
  const hash = await filesHash()
  const { devHash } = await chrome.storage.session.get('devHash')
  if (!devHash) { await chrome.storage.session.set({ devHash: hash }); return }
  if (devHash !== hash) {
    console.log('[Apple Catcher] archivos cambiaron → recargando extensión')
    await chrome.storage.local.set({ devReinject: true })
    chrome.runtime.reload()
  }
}

/** Tras la recarga: Marketplace se reinyecta (sin perder la página); grupos e Indeed se recargan. */
async function reinjectContentScripts() {
  const { devReinject } = await chrome.storage.local.get('devReinject')
  if (!devReinject) return
  await chrome.storage.local.remove('devReinject')
  const mpFiles = ['content/mp-selectors.js', 'content/mp-extract.js', 'content/marketplace.js']
  for (const tab of await chrome.tabs.query({ url: 'https://*.facebook.com/*' })) {
    if (tab.url?.includes('/groups/')) { chrome.tabs.reload(tab.id).catch(() => {}); continue }
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: mpFiles }).catch(() => {})
  }
  for (const tab of await chrome.tabs.query({ url: 'https://*.indeed.com/*' })) chrome.tabs.reload(tab.id).catch(() => {})
}

async function startDevReload() {
  if (chrome.runtime.getManifest().update_url) return
  await chrome.storage.session.set({ devHash: await filesHash() })
  chrome.alarms.create(DEV_RELOAD_ALARM, { periodInMinutes: 0.5 })
}

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === DEV_RELOAD_ALARM) checkForChanges().catch(() => {})
})

// ── Lifecycle ────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  await startDevReload()
  await reinjectContentScripts()
  await updateBadge()
  await syncReloadAlarms()
})

chrome.runtime.onStartup.addListener(async () => {
  await startDevReload()
  await updateBadge()
  await syncReloadAlarms()
})

// Re-sync alarmas si el usuario edita grupos o settings
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes.groups || changes.settings) {
    syncReloadAlarms().catch(() => {})
  }
})
