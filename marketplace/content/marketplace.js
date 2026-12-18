// ── Content script: Facebook Marketplace ─────────────────────────────────────
//
// Captura PASIVA: solo lee lo que tú abres/scrolleas. No hace scroll, no hace
// click, no navega. MutationObserver + debounce, igual que el de grupos.
//
//   - Grid de búsqueda: cada card MacBook/iPhone/iPad/audífonos → lote para el CRM (cuenta como
//     "sesión" de esa búsqueda, para detectar listings que desaparecen)
//   - Item abierto: descripción, condición, coords, vendedor → enriquece
//
// Selectores en mp-selectors.js · extracción en mp-extract.js

;(() => {
  // Al recargarse la extensión, el service worker vuelve a inyectar este script:
  // la instancia vieja queda sin chrome.runtime y se apaga sola (teardown).
  if (window.__mpMacbookCatcherAlive?.()) return
  const alive = () => { try { return !!chrome.runtime?.id } catch { return false } }
  window.__mpMacbookCatcherAlive = alive

  const FLUSH_MS = 3000
  const MAX_BATCH = 40

  let enabled = true
  let negatives = []
  const sentCards = new Map() // externalId → firma (precio|título) ya enviada
  const sentItems = new Map() // externalId → firma del detalle ya enviado
  let queue = [] // { kind: 'cards'|'item', sourceKey, sourceName, listing }
  let lastSearch = null // { key, name } — la búsqueda "de fondo" cuando abres un item en diálogo
  const stats = { seen: 0, sent: 0, created: 0, skipped: 0, lastError: null, lastSentAt: null }

  function log(...args) {
    console.log('%c[Apple Catcher]', 'color:#0ea5e9;font-weight:600', ...args)
  }

  function normalize(s) {
    return (s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  }

  // ── Fuente actual ───────────────────────────────────────────────────────────

  function currentSearch() {
    const u = new URL(location.href)
    if (/\/marketplace\/item\//.test(u.pathname)) return null
    const q = u.searchParams.get('query')
    if (q) return { key: `mp:${normalize(q).trim()}`, name: `Marketplace: "${q}"` }
    const path = u.pathname.replace(/\/+$/, '')
    return { key: `mp:${path}`, name: `Marketplace: ${path.replace('/marketplace', '') || 'inicio'}` }
  }

  function isItemUrl() {
    return /\/marketplace\/item\/\d+/.test(location.pathname)
  }

  // ── Escaneo ─────────────────────────────────────────────────────────────────

  function isRelevant(title) {
    if (!window.MP_CONFIG.titleMustMatch.test(title)) return false
    const t = normalize(title)
    return !negatives.some((n) => n && t.includes(normalize(n)))
  }

  function markCard(el) {
    if (el.dataset.mpCaptured) return
    el.dataset.mpCaptured = '1'
    el.style.outline = '2px solid rgba(14,165,233,0.55)'
    el.style.outlineOffset = '-2px'
    el.style.borderRadius = '8px'
  }

  function onMarketplace() {
    return location.pathname.startsWith('/marketplace')
  }

  function scan() {
    if (statusEl) statusEl.style.display = onMarketplace() ? '' : 'none'
    if (!enabled || !onMarketplace()) return
    const search = currentSearch()
    if (search) lastSearch = search
    const source = search ?? lastSearch

    // Cards del grid (si estamos en un item directo sin búsqueda de fondo, no hay grid útil)
    if (source) {
      for (const { card, el } of window.MPExtract.extractCards(document)) {
        if (!isRelevant(card.title)) continue
        const sig = `${card.price}|${card.title}|${card.originalPrice}`
        markCard(el)
        if (sentCards.get(card.externalId) === sig) continue
        sentCards.set(card.externalId, sig)
        stats.seen++
        const { _parsedFrom, ...listing } = card
        queue.push({ kind: 'cards', sourceKey: source.key, sourceName: source.name, listing })
      }
    }

    // Item abierto
    if (isItemUrl()) {
      const { item, priceEl, error } = window.MPExtract.extractItem(document, location.href)
      if (item && isRelevant(item.title)) {
        showMarket(item.externalId, priceEl)
        // Esperar a que cargue la descripción antes de mandar (FB la pinta después)
        const sig = `${item.price}|${item.description?.length ?? 0}|${item.lat}|${item.soldHint}`
        if (sentItems.get(item.externalId) !== sig) {
          sentItems.set(item.externalId, sig)
          queue.push({ kind: 'item', sourceKey: 'mp:item', sourceName: 'Marketplace: detalle', listing: item })
        }
      } else if (error && error !== 'no-root') {
        log('item no extraído:', error)
      }
    } else {
      document.querySelectorAll(`[${TAG_ATTR}]`).forEach((n) => n.remove())
    }

    if (queue.length >= MAX_BATCH) flush()
    renderStatus()
  }

  // ── Precio de mercado junto al precio del item ─────────────────────────────
  //
  // Bajo / medio / alto = P25 / mediana / P75 de su config en el CRM (lo mismo
  // que la tabla de Listings). Si el item aún no está en el CRM (se acaba de
  // abrir), se reintenta cuando el lote ya se mandó.

  const TAG_ATTR = 'data-apple-market'
  const market = new Map() // externalId → { state: 'loading'|'done'|'retry', data, tries, at }

  function showMarket(externalId, priceEl) {
    document.querySelectorAll(`[${TAG_ATTR}]`).forEach((n) => { if (n.getAttribute(TAG_ATTR) !== externalId) n.remove() })
    if (!priceEl) return
    const m = market.get(externalId)
    if (!m || (m.state === 'retry' && Date.now() >= m.at)) { fetchMarket(externalId); return }
    if (m.state !== 'done') return
    const existing = document.querySelector(`[${TAG_ATTR}="${externalId}"]`)
    if (existing && existing.previousElementSibling === priceEl) return
    existing?.remove()
    const tag = renderMarketTag(m.data)
    if (!tag) return
    tag.setAttribute(TAG_ATTR, externalId)
    priceEl.after(tag)
  }

  async function fetchMarket(externalId) {
    const prev = market.get(externalId)
    const tries = (prev?.tries ?? 0) + 1
    market.set(externalId, { state: 'loading', tries })
    try {
      const res = await chrome.runtime.sendMessage({ type: 'ELEC_MARKET', externalId })
      if (!res?.ok) throw new Error(res?.error ?? 'sin respuesta')
      if (!res.data.found && tries < 4) {
        market.set(externalId, { state: 'retry', tries, at: Date.now() + FLUSH_MS + 2000 })
        setTimeout(scheduleScan, FLUSH_MS + 2100)
        return
      }
      market.set(externalId, { state: 'done', tries, data: res.data })
    } catch (err) {
      log('mercado no disponible:', err.message)
      market.set(externalId, { state: 'done', tries, data: null })
    }
    scheduleScan()
  }

  const fmtMoney = (n) => `$${Math.round(n).toLocaleString('es-MX')}`

  function renderMarketTag(data) {
    const el = document.createElement('div')
    el.style.cssText = `display:block;margin:10px 0 6px;max-width:420px;padding:12px 14px;border-radius:10px;
      background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);
      font:13px/1.4 system-ui,-apple-system,sans-serif;color:#e5e7eb`
    const ref = data?.ref
    if (!data?.found || !ref) {
      el.style.color = '#9ca3af'
      el.textContent = data?.found ? '🍏 Mercado: pocos comparables todavía' : '🍏 Mercado: sin datos'
      return el
    }
    const price = data.price
    let verdict = null
    if (price) {
      if (price <= ref.low) verdict = ['Precio bajo', '#4ade80']
      else if (price <= ref.median) verdict = ['Precio medio-bajo', '#a3e635']
      else if (price <= ref.high) verdict = ['Precio medio-alto', '#fbbf24']
      else verdict = ['Precio alto', '#f87171']
    }
    const gain = price ? ref.high - price : null
    const col = (label, n, color) => `
      <div style="white-space:nowrap">
        <div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#9ca3af">${label}</div>
        <div style="font-size:17px;font-weight:700;color:${color};margin-top:2px">${fmtMoney(n)}</div>
      </div>`
    const line = (left, right) => `
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-top:6px">
        <span>${left}</span><span style="white-space:nowrap">${right}</span>
      </div>`
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px">
        ${col('Bajo', ref.low, '#4ade80')}${col('Medio', ref.median, '#e5e7eb')}${col('Alto', ref.high, '#f87171')}
      </div>
      <div style="height:1px;background:rgba(255,255,255,.1);margin:10px 0 4px"></div>
      ${verdict ? line(`<span style="color:${verdict[1]}">●</span> <b style="color:${verdict[1]}">${verdict[0]}</b>`, price ? `<span style="color:#9ca3af">pide</span> <b>${fmtMoney(price)}</b>` : '') : ''}
      ${gain != null ? line('<span style="color:#d1d5db">Ganancia vendiendo en alto</span>', `<b style="font-size:15px;color:${gain > 0 ? '#4ade80' : '#f87171'}">${gain < 0 ? '-' : ''}${fmtMoney(Math.abs(gain))}</b>`) : ''}
      <div style="margin-top:8px;font-size:12px;color:#6b7280">${ref.n} comparables · ${escapeHtml(data.config ?? ref.basis)}${ref.basis !== 'config' ? ` (por ${escapeHtml(ref.basis)})` : ''}</div>`
    return el
  }

  // ── Envío (vía service worker, que tiene la API key) ────────────────────────

  // Throttle, no debounce: FB muta el DOM sin parar (videos, "hace 5 min",
  // imágenes), así que un debounce se reiniciaba siempre y la cola nunca salía
  // hasta llenar MAX_BATCH. Ahora sale a lo más FLUSH_MS después de encolar.
  let flushTimer = null
  function scheduleFlush() {
    if (flushTimer || !queue.length) return
    flushTimer = setTimeout(() => { flushTimer = null; flush() }, FLUSH_MS)
  }

  let sending = 0
  async function flush() {
    if (!queue.length) return
    const batch = queue
    queue = []
    sending += batch.length
    renderStatus()

    // Agrupar por (kind, sourceKey)
    const groups = new Map()
    for (const q of batch) {
      const k = `${q.kind}::${q.sourceKey}`
      if (!groups.has(k)) groups.set(k, { kind: q.kind, sourceKey: q.sourceKey, sourceName: q.sourceName, listings: [] })
      groups.get(k).listings.push(q.listing)
    }

    for (const g of groups.values()) {
      const payload = {
        source: 'MARKETPLACE',
        sourceKey: g.sourceKey,
        sourceName: g.sourceName,
        countsAsSession: g.kind === 'cards',
        listings: g.listings,
      }
      try {
        const res = await chrome.runtime.sendMessage({ type: 'ELEC_INGEST', payload })
        if (!res?.ok) throw new Error(res?.error ?? 'sin respuesta')
        stats.sent += g.listings.length
        stats.created += res.data?.created ?? 0
        stats.skipped += res.data?.skipped ?? 0
        stats.lastError = null
        stats.lastSentAt = new Date()
        log(`✓ ${g.listings.length} enviados (${g.sourceKey})`, res.data)
      } catch (err) {
        stats.lastError = err.message
        // Permitir reintento en el próximo scan
        for (const l of g.listings) { sentCards.delete(l.externalId); sentItems.delete(l.externalId) }
        log('✗ error enviando:', err.message)
      }
    }
    sending -= batch.length
    renderStatus()
  }

  // ── Indicador ───────────────────────────────────────────────────────────────

  let statusEl = null
  function renderStatus() {
    if (!onMarketplace()) return
    if (!statusEl) {
      statusEl = document.createElement('div')
      statusEl.style.cssText = `position:fixed;bottom:16px;left:16px;z-index:99999;background:rgba(17,24,39,.92);color:#fff;
        font:11px/1.4 system-ui,-apple-system,sans-serif;padding:6px 10px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.25);
        max-width:260px;pointer-events:none`
      document.body.appendChild(statusEl)
    }
    const src = currentSearch() ?? lastSearch
    statusEl.innerHTML = `<strong>🍏 Apple Catcher${enabled ? '' : ' (pausado)'}</strong><br>
      ${src ? `${escapeHtml(src.name)}<br>` : ''}
      Vistos ${stats.seen} · enviados ${stats.sent} · nuevos ${stats.created}<br>
      ${queue.length || sending
        ? `<span style="color:#fcd34d">Enviando ${queue.length + sending}… no cierres la pestaña</span>`
        : stats.sent ? '<span style="color:#86efac">✓ Todo enviado — ya puedes salir</span>' : ''}
      ${stats.lastError ? `<br><span style="color:#fca5a5">⚠ ${escapeHtml(stats.lastError)}</span>` : ''}`
  }

  function escapeHtml(s) {
    const d = document.createElement('div')
    d.textContent = s
    return d.innerHTML
  }

  // ── Observer + mensajes ─────────────────────────────────────────────────────

  let scanTimer = null
  function scheduleScan() {
    clearTimeout(scanTimer)
    scanTimer = setTimeout(() => { scan(); scheduleFlush() }, 400)
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'MP_DUMP_LAYOUT') {
      sendResponse({ ok: true, html: window.MPExtract.dumpLayout(document), url: location.href })
      return false
    }
    if (msg.type === 'MP_STATS') {
      sendResponse({ ok: true, stats: { ...stats, queued: queue.length }, source: currentSearch() ?? lastSearch })
      return false
    }
    return false
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.mpEnabled) { enabled = changes.mpEnabled.newValue !== false; renderStatus() }
    if (changes.keywords) negatives = changes.keywords.newValue?.negative ?? []
  })

  async function init() {
    const data = await chrome.storage.local.get(['mpEnabled', 'keywords'])
    enabled = data.mpEnabled !== false
    negatives = data.keywords?.negative ?? []
    log('activo en', location.href)
    const mo = new MutationObserver(() => { if (alive()) scheduleScan(); else teardown() })
    mo.observe(document.body, { childList: true, subtree: true })
    scheduleScan()
    // FB es SPA: la URL cambia sin recargar (abrir/cerrar item, nueva búsqueda)
    let lastHref = location.href
    const hrefTimer = setInterval(() => {
      if (!alive()) return teardown()
      if (location.href !== lastHref) { lastHref = location.href; scheduleScan() }
    }, 1000)
    function teardown() {
      mo.disconnect()
      clearInterval(hrefTimer)
      clearTimeout(scanTimer)
      statusEl?.remove()
      document.querySelectorAll(`[${TAG_ATTR}]`).forEach((n) => n.remove())
    }
    // Al cambiar de pestaña o salir, mandar lo pendiente de una vez (best-effort)
    document.addEventListener('visibilitychange', () => { if (document.hidden && queue.length) flush() })
    window.addEventListener('pagehide', () => { if (queue.length) flush() })
  }

  init()
})()
