import { useState, useRef, useEffect, useCallback, useMemo } from "react"
import { nanoid } from "nanoid"
import { motion, AnimatePresence } from "motion/react"
import { AdCreative, adPlacement, discountOf, formatPrice } from "./AdPanel"
import { stripToRelayPath, resolvePlaybackUrl } from "../lib/mediaUrl"

/**
 * Product campaigns on the mod board: the streamer builds and saves
 * campaigns here; mods (if allowed) run playback. The relay owns the clock —
 * this file only renders it and sends control intents.
 */

const DEMO_URLS = [
  "https://www.amazon.in/dp/B0D9S87H53/ref=va_live_carousel?pf_rd_r=GWPTB6QHNS708TPT7T1R&pf_rd_m=A21TJRUUN4KGV&pf_rd_t=liveDestination&pf_rd_i=broadcast&linkCode=ilv&tag=onamztoasterr-21&asc_contentid=amzn1.amazonlive.broadcast.50a45419-a5ce-426f-860e-6da837ff3b97&pd_rd_i=B0D9S87H53&th=1&creativeASIN=B0D9S87H53",
  "https://www.amazon.in/dp/B0HJCT2XV6/ref=va_live_carousel?pf_rd_r=GWPTB6QHNS708TPT7T1R&pf_rd_m=A21TJRUUN4KGV&pf_rd_t=liveDestination&pf_rd_i=broadcast&linkCode=ilv&tag=onamztoasterr-21&asc_contentid=amzn1.amazonlive.broadcast.50a45419-a5ce-426f-860e-6da837ff3b97&pd_rd_i=B0HJCT2XV6&th=1&creativeASIN=B0HJCT2XV6",
  "https://www.amazon.in/dp/B0GL867NV5/ref=va_live_carousel?pf_rd_r=GWPTB6QHNS708TPT7T1R&pf_rd_m=A21TJRUUN4KGV&pf_rd_t=liveDestination&linkCode=ilv&tag=onamztoasterr-21&asc_contentid=amzn1.amazonlive.broadcast.50a45419-a5ce-426f-860e-6da837ff3b97&pd_rd_i=B0GL867NV5&th=1&creativeASIN=B0GL867NV5",
]

const asinOf = (url) => {
  try {
    const u = new URL(url)
    return (u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1] ?? u.searchParams.get("pd_rd_i") ?? "").toUpperCase()
  } catch { return "" }
}

const newProduct = (affiliateUrl = "") => ({
  id: nanoid(8), asin: asinOf(affiliateUrl), title: "", image: "", originalPrice: null, salePrice: null,
  currency: "INR", discountPercent: null, features: [], affiliateUrl, ribbonText: "DEAL OF THE DAY",
  badgeText: "", duration: null, enabled: true,
})

const newCampaign = (name = "New campaign") => ({
  id: nanoid(8), name, products: [], defaultDuration: 15, loop: true, endBehavior: "stop",
  animate: true, side: "right", layer: "above", brand: "amazon live",
})

const upsert = (list, x) => {
  const i = list.findIndex((y) => y.id === x.id)
  if (i < 0) return [...list, x]
  const next = [...list]; next[i] = x; return next
}

/** All campaign state the board keeps, fed from the room socket. */
export function useCampaigns() {
  const [campaigns, setCampaigns] = useState([])
  const [playback, setPlayback] = useState(null)
  const [offset, setOffset] = useState(0) // serverNow - local now
  const [isOwner, setIsOwner] = useState(false)
  const [modsControl, setModsControl] = useState(true)
  const [lookups, setLookups] = useState({}) // productId -> "busy" | error text
  const [refusal, setRefusal] = useState(null)
  const lastLocalEdit = useRef(new Map())
  const lookupHandlers = useRef(new Map())

  const onState = useCallback((s) => {
    setCampaigns([])
    setPlayback(s.playback ?? null)
    if (s.serverNow) setOffset(s.serverNow - Date.now())
    setIsOwner(!!s.isOwner)
    setModsControl(s.modsControl !== false)
  }, [])

  const onMessage = useCallback((m) => {
    switch (m.type) {
      case "campaign-put":
        // Our own echo would clobber keystrokes typed while it was in flight.
        if (Date.now() - (lastLocalEdit.current.get(m.campaign.id) ?? 0) < 1500) return
        setCampaigns((p) => upsert(p, m.campaign)); break
      case "campaign-del": setCampaigns((p) => p.filter((c) => c.id !== m.id)); break
      case "campaign-playback": setPlayback(m.playback); setOffset(m.serverNow - Date.now()); break
      case "campaign-perm": setModsControl(m.modsControl); break
      case "campaign-ctl-refused": if (m.reason !== "stale") { setRefusal(m.reason); setTimeout(() => setRefusal(null), 3000) } break
      case "product-lookup": lookupHandlers.current.get(m.reqId)?.(m); lookupHandlers.current.delete(m.reqId); break
      case "error": if (/campaign|streamer/.test(m.message)) { setRefusal(m.message); setTimeout(() => setRefusal(null), 3000) } break
    }
  }, [])

  return {
    campaigns, setCampaigns, playback, offset, isOwner, modsControl, lookups, setLookups, refusal,
    lastLocalEdit, lookupHandlers, onState, onMessage,
  }
}

/** Server-clock elapsed/remaining, re-rendered a few times a second while running. */
function useClock(pb, offset) {
  const [, force] = useState(0)
  const running = pb?.status === "playing" && pb.visible
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => force((n) => n + 1), 200)
    return () => clearInterval(t)
  }, [running, pb?.seq])
  if (!pb || pb.status === "stopped") return { elapsed: 0, remaining: 0 }
  const elapsed = running ? Math.min(pb.duration, Date.now() + offset - pb.slideStartedAt) : pb.elapsed
  return { elapsed, remaining: Math.max(0, pb.duration - elapsed) }
}

const clock = (ms) => {
  const s = Math.ceil(ms / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
}

const statusOf = (pb) => !pb || pb.status === "stopped" ? "STANDBY" : !pb.visible ? "HIDDEN" : pb.status === "paused" ? "PAUSED" : "ON AIR"

// ── Controls ─────────────────────────────────────────────────────────────────

function Transport({ camp, send, compact }) {
  const pb = camp.playback
  const live = pb && pb.status !== "stopped"
  const ctl = (action, extra = {}) => send({ type: "campaign-ctl", action, seq: pb?.seq, ...extra })
  const locked = !camp.isOwner && !camp.modsControl
  const btn = (label, action, opts = {}) => (
    <button
      type="button"
      className={`cd-btn ${opts.tone ?? ""}`}
      disabled={locked || (!live && action !== "start") || opts.disabled}
      onClick={opts.onClick ?? (() => ctl(action))}
      title={opts.title ?? label}
    >{label}</button>
  )
  return (
    <div className={`cd-transport ${compact ? "compact" : ""}`}>
      {btn("◀ Prev", "prev")}
      {pb?.status === "paused"
        ? btn("▶ Resume", "resume", { tone: "go" })
        : btn("❚❚ Pause", "pause")}
      {btn("Next ▶", "next")}
      {pb?.visible === false
        ? btn("Show ad", "show", { tone: "go" })
        : btn("Hide ad", "hide", { title: "Pull the ad off stream; playback position is kept" })}
      {btn("■ Stop", "stop", { tone: "stop" })}
    </div>
  )
}

/** The always-there strip on the board: what is on air and the main buttons. */
export function OnAirStrip({ camp, send, onOpen }) {
  const pb = camp.playback
  const live = pb && pb.status !== "stopped"
  const c = camp.campaigns.find((x) => x.id === pb?.campaignId)
  const p = c?.products.find((x) => x.id === pb?.productId)
  const { elapsed, remaining } = useClock(pb, camp.offset)
  const status = statusOf(pb)
  return (
    <div className="cd-strip">
      <button type="button" className="cd-strip-open" onClick={onOpen} title="Open the product campaign desk">
        <span className={`cd-tally ${status === "ON AIR" ? "on" : status === "STANDBY" ? "" : "warn"}`} />
        Campaigns
      </button>
      {live && (
        <>
          <div className="cd-strip-now">
            {p?.image ? <img src={resolvePlaybackUrl(p.image)} alt="" /> : <span className="cd-thumb-empty" />}
            <div style={{ minWidth: 0 }}>
              <p className="cd-strip-title">{p?.title || "Untitled product"}</p>
              <p className="cd-strip-meta">{status} · {pb.index + 1} / {pb.count} · {clock(remaining)}</p>
            </div>
          </div>
          <div className="cd-strip-bar"><span style={{ width: `${pb.duration ? (elapsed / pb.duration) * 100 : 0}%` }} /></div>
          <Transport camp={camp} send={send} compact />
        </>
      )}
      {camp.refusal && <span className="cd-refusal">{camp.refusal}</span>}
    </div>
  )
}

// ── Desk ─────────────────────────────────────────────────────────────────────

export default function CampaignDesk({ camp, send, upload, onClose }) {
  const { campaigns, isOwner, playback: pb } = camp
  const [activeId, setActiveId] = useState(() => pb?.campaignId ?? campaigns[0]?.id ?? null)
  const [selId, setSelId] = useState(null)
  const [replay, setReplay] = useState(0)
  const [urls, setUrls] = useState("")
  const [dragId, setDragId] = useState(null)
  const timers = useRef(new Map())

  const active = campaigns.find((c) => c.id === activeId) ?? campaigns[0] ?? null
  const sel = active?.products.find((p) => p.id === selId) ?? active?.products[0] ?? null
  const live = pb && pb.status !== "stopped"
  const onAir = live && pb.campaignId === active?.id
  const { elapsed, remaining } = useClock(pb, camp.offset)

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose() }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])

  /** Local first (the preview follows every keystroke), then saved to the relay shortly after. */
  const commit = useCallback((c) => {
    camp.lastLocalEdit.current.set(c.id, Date.now())
    camp.setCampaigns((p) => upsert(p, c))
    clearTimeout(timers.current.get(c.id))
    timers.current.set(c.id, setTimeout(() => send({ type: "campaign-put", campaign: c }), 350))
  }, [camp, send])

  const latest = useRef(campaigns)
  latest.current = campaigns
  const patchProduct = useCallback((cid, pid, fields) => {
    const c = latest.current.find((x) => x.id === cid)
    if (!c) return
    commit({ ...c, products: c.products.map((p) => (p.id === pid ? { ...p, ...fields } : p)) })
  }, [commit])

  const lookup = useCallback((cid, product) => {
    if (!product.affiliateUrl) return
    const reqId = nanoid(8)
    camp.setLookups((l) => ({ ...l, [product.id]: "busy" }))
    camp.lookupHandlers.current.set(reqId, (r) => {
      camp.setLookups((l) => ({ ...l, [product.id]: r.ok ? null : r.error }))
      if (!r.ok) return
      const cur = latest.current.find((x) => x.id === cid)?.products.find((x) => x.id === product.id)
      if (!cur) return
      // Fill only what the streamer has not typed themselves.
      const f = r.product
      patchProduct(cid, product.id, {
        asin: f.asin || cur.asin,
        title: cur.title || f.title,
        image: cur.image || f.image,
        salePrice: cur.salePrice ?? f.salePrice,
        originalPrice: cur.originalPrice ?? f.originalPrice,
        currency: f.currency || cur.currency,
        features: cur.features.length ? cur.features : f.features,
      })
    })
    send({ type: "product-lookup", reqId, url: product.affiliateUrl })
  }, [camp, send, patchProduct])

  const addUrls = (c, text) => {
    const list = text.split(/\s+/).filter((u) => /^https:\/\//.test(u))
    const fresh = (list.length ? list : [""]).map(newProduct)
    commit({ ...c, products: [...c.products, ...fresh].slice(0, 30) })
    setSelId(fresh[0].id)
    setUrls("")
    for (const p of fresh) lookup(c.id, p)
  }

  const createCampaign = (demo) => {
    const c = newCampaign(demo ? "Deal of the Day" : `Campaign ${campaigns.length + 1}`)
    commit(c)
    setActiveId(c.id)
    if (demo) addUrls(c, DEMO_URLS.join("\n"))
  }

  const move = (c, fromId, toId) => {
    if (fromId === toId) return
    const list = [...c.products]
    const from = list.findIndex((p) => p.id === fromId)
    const [item] = list.splice(from, 1)
    list.splice(list.findIndex((p) => p.id === toId) + (from <= list.findIndex((p) => p.id === toId) ? 1 : 0), 0, item)
    commit({ ...c, products: list })
  }

  const previewAd = sel && active && {
    seq: `${sel.id}-${replay}`, visible: true, animate: active.animate, brand: active.brand,
    product: { ...sel, discountPercent: discountOf(sel), originalPrice: sel.originalPrice, features: sel.features.filter(Boolean) },
  }

  return (
    <motion.div
      className="cd-root"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
    >
      {/* ── header ── */}
      <header className="cd-head">
        <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
          <h2 className="cd-h">PRODUCT CAMPAIGNS</h2>
          <span className="cd-role">{isOwner ? "streamer · full edit" : camp.modsControl ? "mod · playback control" : "mod · view only"}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {isOwner && (
            <label className="cd-check" title="Let mods start, skip, pause and hide ads">
              <input type="checkbox" checked={camp.modsControl} onChange={(e) => send({ type: "campaign-perm", modsControl: e.target.checked })} />
              Mods can run playback
            </label>
          )}
          <button type="button" className="cd-btn" onClick={onClose}>Back to board · Esc</button>
        </div>
      </header>

      <div className="cd-grid">
        {/* ── column 1: campaigns + queue ── */}
        <aside className="cd-col">
          <p className="cd-label">Campaigns</p>
          <div className="cd-campaigns">
            {campaigns.map((c) => (
              <button key={c.id} type="button" className={`cd-camp ${c.id === active?.id ? "sel" : ""}`} onClick={() => { setActiveId(c.id); setSelId(null) }}>
                <span className="cd-camp-name">{c.name}</span>
                <span className="cd-camp-meta">
                  {pb?.campaignId === c.id && live ? <b className="cd-onair-tag">{statusOf(pb)}</b> : null}
                  {c.products.length} items
                </span>
              </button>
            ))}
            {isOwner && <button type="button" className="cd-add" onClick={() => createCampaign(false)}>+ New campaign</button>}
          </div>

          {active && (
            <>
              <p className="cd-label" style={{ marginTop: 16 }}>Queue · drag to reorder</p>
              <div className="cd-queue">
                <AnimatePresence initial={false}>
                  {active.products.map((p, i) => {
                    const airing = onAir && pb.productId === p.id
                    return (
                      <motion.div
                        layout
                        key={p.id}
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: p.enabled ? 1 : 0.45, x: 0 }}
                        exit={{ opacity: 0, x: -8 }}
                        className={`cd-item ${sel?.id === p.id ? "sel" : ""} ${airing ? "airing" : ""} ${dragId === p.id ? "drag" : ""}`}
                        draggable={isOwner}
                        onDragStart={() => setDragId(p.id)}
                        onDragEnd={() => setDragId(null)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => { if (dragId) move(active, dragId, p.id); setDragId(null) }}
                        onClick={() => setSelId(p.id)}
                      >
                        <span className="cd-num">{String(i + 1).padStart(2, "0")}</span>
                        {p.image ? <img src={resolvePlaybackUrl(p.image)} alt="" className="cd-thumb" /> : <span className="cd-thumb cd-thumb-empty" />}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <p className="cd-item-title">{p.title || (camp.lookups[p.id] === "busy" ? "Fetching from Amazon…" : "Untitled product")}</p>
                          <p className="cd-item-meta">
                            {formatPrice(p.salePrice, p.currency) || "no price"} · {p.duration ?? active.defaultDuration}s
                            {camp.lookups[p.id] && camp.lookups[p.id] !== "busy" ? <span style={{ color: "#FFB347" }}> · fill in by hand</span> : null}
                          </p>
                        </div>
                        {airing ? <span className="cd-tally on" title="On air" /> : (
                          live && pb.campaignId === active.id && (camp.isOwner || camp.modsControl) && p.enabled
                            ? <button type="button" className="cd-mini" title="Put this product on air now" onClick={(e) => { e.stopPropagation(); send({ type: "campaign-ctl", action: "select", productId: p.id }) }}>Air</button>
                            : null
                        )}
                      </motion.div>
                    )
                  })}
                </AnimatePresence>
                {!active.products.length && (
                  <p className="cd-empty">No products yet. Paste one or more Amazon links below — details are fetched for you, and everything stays editable.</p>
                )}
              </div>
              {isOwner && (
                <div className="cd-adder">
                  <textarea
                    className="cd-input"
                    rows={2}
                    placeholder="Paste Amazon product links (one per line)"
                    value={urls}
                    onChange={(e) => setUrls(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addUrls(active, urls) } }}
                  />
                  <button type="button" className="cd-btn go" onClick={() => addUrls(active, urls)} disabled={active.products.length >= 30}>
                    {urls.trim() ? "Add links" : "+ Blank product"}
                  </button>
                </div>
              )}
            </>
          )}
        </aside>

        {/* ── column 2: editor ── */}
        <section className="cd-col cd-editor">
          {!active ? (
            <div className="cd-hero-empty">
              <p className="cd-h" style={{ fontSize: 34 }}>NO CAMPAIGNS YET</p>
              <p>Line up products before you go live, then rotate them through the OBS overlay as Amazon Live-style ad slides. Your mods can drive playback; only you can edit.</p>
              {isOwner ? (
                <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                  <button type="button" className="cd-btn go big" onClick={() => createCampaign(true)}>Load demo campaign</button>
                  <button type="button" className="cd-btn big" onClick={() => createCampaign(false)}>Start empty</button>
                </div>
              ) : <p style={{ color: "#FFB347" }}>The streamer has not prepared a campaign yet.</p>}
            </div>
          ) : (
            <>
              <CampaignSettings c={active} disabled={!isOwner} onChange={commit} onDelete={() => {
                send({ type: "campaign-del", id: active.id })
                camp.setCampaigns((p) => p.filter((x) => x.id !== active.id))
                setActiveId(null)
              }} />
              {sel ? (
                <ProductEditor
                  key={sel.id}
                  p={sel}
                  c={active}
                  disabled={!isOwner}
                  lookupState={camp.lookups[sel.id]}
                  onPatch={(f) => patchProduct(active.id, sel.id, f)}
                  onLookup={() => lookup(active.id, sel)}
                  onUpload={upload}
                  onDuplicate={() => {
                    const copy = { ...sel, id: nanoid(8) }
                    const at = active.products.findIndex((x) => x.id === sel.id)
                    const list = [...active.products]; list.splice(at + 1, 0, copy)
                    commit({ ...active, products: list.slice(0, 30) }); setSelId(copy.id)
                  }}
                  onRemove={() => { commit({ ...active, products: active.products.filter((x) => x.id !== sel.id) }); setSelId(null) }}
                />
              ) : <p className="cd-empty" style={{ marginTop: 20 }}>Add a product to start editing.</p>}
            </>
          )}
        </section>

        {/* ── column 3: preview + control desk ── */}
        <aside className="cd-col cd-right">
          <div className="cd-monitor-head">
            <p className="cd-label">Preview · 1280 × 720</p>
            {previewAd && <button type="button" className="cd-mini" onClick={() => setReplay((n) => n + 1)}>▶ Play transition</button>}
          </div>
          <Monitor ad={previewAd} side={active?.side} />

          <div className="cd-desk">
            <div className="cd-desk-top">
              <span className={`cd-status ${statusOf(pb).replace(" ", "-").toLowerCase()}`}>{statusOf(pb)}</span>
              <span className="cd-timecode">{live ? clock(remaining) : "--:--"}</span>
            </div>
            {live ? (
              <>
                <p className="cd-desk-line">
                  <b>{campaigns.find((c) => c.id === pb.campaignId)?.name}</b> · product {pb.index + 1} / {pb.count} · {Math.round(pb.duration / 1000)}s slide
                </p>
                <div className="cd-bar"><span style={{ width: `${pb.duration ? (elapsed / pb.duration) * 100 : 0}%` }} /></div>
                <div className="cd-segs">
                  {Array.from({ length: pb.count }, (_, i) => <span key={i} className={i < pb.index ? "done" : i === pb.index ? "now" : ""} />)}
                </div>
              </>
            ) : <p className="cd-desk-line">Nothing on air. The overlay shows your normal scene.</p>}

            <button
              type="button"
              className="cd-btn start"
              disabled={!active || !active.products.some((p) => p.enabled) || (!isOwner && !camp.modsControl)}
              onClick={() => send({ type: "campaign-ctl", action: "start", campaignId: active.id, productId: sel?.enabled ? sel.id : undefined })}
            >
              {onAir ? "Restart campaign" : live ? `Switch to “${active?.name ?? ""}”` : "Start campaign"}
            </button>
            <Transport camp={camp} send={send} />
            {camp.refusal && <p className="cd-refusal">{camp.refusal}</p>}
          </div>
        </aside>
      </div>
    </motion.div>
  )
}

function Monitor({ ad, side }) {
  const ref = useRef(null)
  const [w, setW] = useState(480)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    if (ref.current) ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  const s = w / 1280
  const place = adPlacement(1280, 720, side)
  return (
    <div ref={ref} className="cd-monitor" style={{ height: 720 * s }}>
      <div style={{ width: 1280, height: 720, transform: `scale(${s})`, transformOrigin: "top left", position: "relative" }}>
        <span className="cd-monitor-stream">YOUR STREAM</span>
        {ad ? (
          <div style={{ position: "absolute", left: place.left, top: place.top, transform: `scale(${place.scale})`, transformOrigin: "top left" }}>
            <AdCreative ad={ad} />
          </div>
        ) : null}
      </div>
    </div>
  )
}

function Field({ label, children, hint, wide }) {
  return (
    <label className="cd-field" style={wide ? { gridColumn: "1 / -1" } : undefined}>
      <span className="cd-label">{label}{hint ? <i> · {hint}</i> : null}</span>
      {children}
    </label>
  )
}

const n = (v) => (v === "" ? null : Number(v))

function CampaignSettings({ c, disabled, onChange, onDelete }) {
  const [confirm, setConfirm] = useState(false)
  const set = (f) => onChange({ ...c, ...f })
  return (
    <div className="cd-card">
      <div className="cd-form" style={{ gridTemplateColumns: "2fr 1fr 1fr 1fr" }}>
        <Field label="Campaign name"><input className="cd-input" disabled={disabled} value={c.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Default slide" hint="sec"><input className="cd-input" type="number" min={3} max={600} disabled={disabled} value={c.defaultDuration} onChange={(e) => set({ defaultDuration: n(e.target.value) ?? 15 })} /></Field>
        <Field label="Panel side">
          <select className="cd-input" disabled={disabled} value={c.side} onChange={(e) => set({ side: e.target.value })}>
            <option value="right">Right</option><option value="left">Left</option>
          </select>
        </Field>
        <Field label="Layer">
          <select className="cd-input" disabled={disabled} value={c.layer} onChange={(e) => set({ layer: e.target.value })}>
            <option value="above">Above widgets</option><option value="below">Below widgets</option>
          </select>
        </Field>
      </div>
      <div className="cd-toggles">
        <label className="cd-check"><input type="checkbox" disabled={disabled} checked={c.loop} onChange={(e) => set({ loop: e.target.checked })} />Loop</label>
        {!c.loop && (
          <label className="cd-check">At the end:
            <select className="cd-input slim" disabled={disabled} value={c.endBehavior} onChange={(e) => set({ endBehavior: e.target.value })}>
              <option value="stop">stop and clear</option><option value="hold">hold last product</option>
            </select>
          </label>
        )}
        <label className="cd-check"><input type="checkbox" disabled={disabled} checked={c.animate} onChange={(e) => set({ animate: e.target.checked })} />Animations</label>
        <label className="cd-check">Brand
          <input className="cd-input slim" disabled={disabled} value={c.brand} maxLength={24} onChange={(e) => set({ brand: e.target.value })} style={{ width: 120 }} />
        </label>
        {!disabled && (
          confirm
            ? <span className="cd-check">Delete campaign? <button type="button" className="cd-mini danger" onClick={onDelete}>Delete</button><button type="button" className="cd-mini" onClick={() => setConfirm(false)}>Keep</button></span>
            : <button type="button" className="cd-mini danger" style={{ marginLeft: "auto" }} onClick={() => setConfirm(true)}>Delete campaign</button>
        )}
      </div>
    </div>
  )
}

function ProductEditor({ p, c, disabled, lookupState, onPatch, onLookup, onUpload, onDuplicate, onRemove }) {
  const [uploading, setUploading] = useState(false)
  const [imgUrl, setImgUrl] = useState("")
  const features = useMemo(() => [0, 1, 2, 3].map((i) => p.features[i] ?? ""), [p.features])
  const auto = discountOf({ ...p, discountPercent: null })
  const sale = p.salePrice, was = p.originalPrice
  const priceWarn = sale !== null && was !== null && sale > was

  const pickImage = async (file) => {
    if (!file?.type.startsWith("image/")) return
    setUploading(true)
    try {
      const url = await onUpload(file)
      if (!url.startsWith("blob:")) onPatch({ image: stripToRelayPath(url) })
    } finally { setUploading(false) }
  }

  return (
    <div className="cd-card">
      <div className="cd-editor-head">
        <p className="cd-label">Product {p.asin ? <span className="cd-asin">ASIN {p.asin}</span> : null}</p>
        {!disabled && (
          <div style={{ display: "flex", gap: 6 }}>
            <label className="cd-check"><input type="checkbox" checked={p.enabled} onChange={(e) => onPatch({ enabled: e.target.checked })} />In rotation</label>
            <button type="button" className="cd-mini" onClick={onDuplicate}>Duplicate</button>
            <button type="button" className="cd-mini danger" onClick={onRemove}>Remove</button>
          </div>
        )}
      </div>

      <div className="cd-product">
        <div className="cd-image">
          <div className="cd-image-frame">
            {p.image ? <img src={resolvePlaybackUrl(p.image)} alt="" /> : <span>No image</span>}
          </div>
          {!disabled && (
            <>
              <label className="cd-mini" style={{ textAlign: "center", cursor: "pointer" }}>
                {uploading ? "Uploading…" : p.image ? "Replace image" : "Upload image"}
                <input type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => pickImage(e.target.files?.[0])} />
              </label>
              <input
                className="cd-input slim"
                placeholder="or m.media-amazon.com image URL"
                value={imgUrl}
                onChange={(e) => setImgUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && /^https:\/\/m\.media-amazon\.com\/images\//.test(imgUrl)) { onPatch({ image: imgUrl.trim() }); setImgUrl("") } }}
              />
            </>
          )}
        </div>

        <div className="cd-form" style={{ gridTemplateColumns: "1fr 1fr 1fr", flex: 1 }}>
          <Field label="Amazon / affiliate URL" wide hint="kept exactly, tag included">
            <div style={{ display: "flex", gap: 6 }}>
              <input className="cd-input" disabled={disabled} value={p.affiliateUrl} onChange={(e) => onPatch({ affiliateUrl: e.target.value.trim(), asin: asinOf(e.target.value.trim()) })} placeholder="https://www.amazon.in/dp/…" />
              {!disabled && <button type="button" className="cd-mini" disabled={!p.affiliateUrl || lookupState === "busy"} onClick={onLookup}>{lookupState === "busy" ? "Fetching…" : "Fetch details"}</button>}
            </div>
            {lookupState && lookupState !== "busy" && <span className="cd-warn">{lookupState}. Fill the fields in by hand.</span>}
          </Field>
          <Field label="Product title" wide hint={`${p.title.length}/140`}>
            <input className="cd-input" disabled={disabled} value={p.title} maxLength={140} onChange={(e) => onPatch({ title: e.target.value })} />
          </Field>
          <Field label="Original price (MRP)">
            <input className="cd-input" type="number" min={0} disabled={disabled} value={was ?? ""} onChange={(e) => onPatch({ originalPrice: n(e.target.value) })} />
          </Field>
          <Field label="Selling price">
            <input className="cd-input" type="number" min={0} disabled={disabled} value={sale ?? ""} onChange={(e) => onPatch({ salePrice: n(e.target.value) })} />
          </Field>
          <Field label="Currency">
            <select className="cd-input" disabled={disabled} value={p.currency} onChange={(e) => onPatch({ currency: e.target.value })}>
              {["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD", "CAD", "JPY"].map((x) => <option key={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="Discount %" hint={auto !== null ? `blank = auto ${auto}%` : "blank = from prices"}>
            <input className="cd-input" type="number" min={0} max={99} disabled={disabled} value={p.discountPercent ?? ""} onChange={(e) => onPatch({ discountPercent: n(e.target.value) })} />
          </Field>
          <Field label="Ribbon text">
            <input className="cd-input" disabled={disabled} value={p.ribbonText} maxLength={32} onChange={(e) => onPatch({ ribbonText: e.target.value })} />
          </Field>
          <Field label="Badge" hint="optional">
            <input className="cd-input" disabled={disabled} value={p.badgeText} maxLength={24} placeholder="e.g. LIMITED STOCK" onChange={(e) => onPatch({ badgeText: e.target.value })} />
          </Field>
          <Field label="Slide duration" hint={`blank = ${c.defaultDuration}s`}>
            <input className="cd-input" type="number" min={3} max={600} disabled={disabled} value={p.duration ?? ""} onChange={(e) => onPatch({ duration: n(e.target.value) })} />
          </Field>
          {priceWarn && <span className="cd-warn" style={{ gridColumn: "1 / -1" }}>Selling price is above the original price.</span>}
          <Field label="Feature bullets" wide hint="up to 4, keep them short">
            <div style={{ display: "grid", gap: 6 }}>
              {features.map((f, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="cd-dot" />
                  <input
                    className="cd-input"
                    disabled={disabled}
                    value={f}
                    maxLength={90}
                    placeholder={`Feature ${i + 1}`}
                    onChange={(e) => {
                      const next = [...features]; next[i] = e.target.value
                      onPatch({ features: next.filter((x, j) => x || next.slice(j + 1).some(Boolean)) })
                    }}
                  />
                </div>
              ))}
            </div>
          </Field>
        </div>
      </div>
    </div>
  )
}
