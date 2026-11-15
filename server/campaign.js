/**
 * Product campaigns: the streamer's saved ad rotations and the relay-owned
 * playback clock that drives them. Pure functions only — the relay holds the
 * state and the timer, so every board and every OBS source sees one truth.
 */

export const MAX_CAMPAIGNS = Number(process.env.MOSAIC_MAX_CAMPAIGNS ?? 20)
export const MAX_PRODUCTS = Number(process.env.MOSAIC_MAX_PRODUCTS ?? 30)
export const MAX_FEATURES = 4
export const DEFAULT_DURATION = 15 // seconds
const MIN_DURATION = 3
const MAX_DURATION = 600

const CURRENCIES = new Set(["INR", "USD", "EUR", "GBP", "JPY", "AUD", "CAD", "AED", "SGD"])

/** Amazon storefronts we know how to read, and the currency each one prices in. */
const STORES = {
  "amazon.in": "INR",
  "amazon.com": "USD",
  "amazon.co.uk": "GBP",
  "amazon.de": "EUR",
  "amazon.ca": "CAD",
  "amazon.com.au": "AUD",
  "amazon.ae": "AED",
  "amazon.sg": "SGD",
}

const str = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max)
const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null)
const id64 = (v) => String(v ?? "").replace(/[^\w-]/g, "").slice(0, 64)

/** An https URL with no credentials, or "" — never javascript:, data: or anything else. */
export function safeHttpsUrl(raw) {
  const s = String(raw ?? "").trim()
  if (!s || s.length > 2000) return ""
  let u
  try { u = new URL(s) } catch { return "" }
  if (u.protocol !== "https:" || u.username || u.password) return ""
  return u.href
}

/** { asin, store, currency, canonicalUrl } for an Amazon product link, or null. */
export function parseAmazonUrl(raw) {
  const href = safeHttpsUrl(raw)
  if (!href) return null
  const u = new URL(href)
  const host = u.hostname.toLowerCase().replace(/^(www|m|smile)\./, "")
  const currency = STORES[host]
  if (!currency) return null
  const m = u.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?=[/?]|$)/i)
  const asin = (m?.[1] ?? u.searchParams.get("pd_rd_i") ?? u.searchParams.get("creativeASIN") ?? "").toUpperCase()
  if (!/^[A-Z0-9]{10}$/.test(asin)) return null
  return { asin, store: `www.${host}`, currency, canonicalUrl: `https://www.${host}/dp/${asin}` }
}

/**
 * Product pictures come from two places only: the room's own uploads, or
 * Amazon's image CDN. Anything else could point every OBS source at a tracker.
 */
export function safeImage(raw) {
  const s = String(raw ?? "").trim()
  if (!s || s.length > 512) return ""
  if (/^\/files\/[^/?#]+\.(png|jpe?g|gif|webp|avif)$/i.test(s)) return s
  if (/^https:\/\/m\.media-amazon\.com\/images\/[A-Za-z0-9/_.,+%-]+\.(jpe?g|png|webp|gif)$/.test(s)) return s
  return ""
}

export function sanitizeProduct(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const id = id64(raw.id)
  if (!id) return null
  const affiliateUrl = safeHttpsUrl(raw.affiliateUrl)
  const ref = parseAmazonUrl(affiliateUrl)
  const price = (v) => { const n = num(v); return n !== null && n >= 0 && n < 1e10 ? Math.round(n * 100) / 100 : null }
  const disc = num(raw.discountPercent)
  const dur = num(raw.duration)
  return {
    id,
    asin: ref?.asin ?? (/^[A-Z0-9]{10}$/.test(String(raw.asin ?? "")) ? String(raw.asin) : ""),
    title: str(raw.title, 140),
    image: safeImage(raw.image),
    originalPrice: price(raw.originalPrice),
    salePrice: price(raw.salePrice),
    currency: CURRENCIES.has(raw.currency) ? raw.currency : "INR",
    discountPercent: disc === null ? null : Math.max(0, Math.min(99, Math.round(disc))),
    features: (Array.isArray(raw.features) ? raw.features : []).map((f) => str(f, 90)).filter(Boolean).slice(0, MAX_FEATURES),
    affiliateUrl,
    canonicalUrl: ref?.canonicalUrl ?? "",
    ribbonText: str(raw.ribbonText, 32),
    badgeText: str(raw.badgeText, 24),
    duration: dur === null ? null : Math.max(MIN_DURATION, Math.min(MAX_DURATION, Math.round(dur))),
    enabled: raw.enabled !== false,
  }
}

export function sanitizeCampaign(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const id = id64(raw.id)
  if (!id) return null
  const seen = new Set()
  const products = []
  for (const p of Array.isArray(raw.products) ? raw.products.slice(0, MAX_PRODUCTS) : []) {
    const clean = sanitizeProduct(p)
    if (clean && !seen.has(clean.id)) { seen.add(clean.id); products.push(clean) }
  }
  const dur = num(raw.defaultDuration)
  return {
    id,
    name: str(raw.name, 60) || "Untitled campaign",
    products,
    defaultDuration: dur === null ? DEFAULT_DURATION : Math.max(MIN_DURATION, Math.min(MAX_DURATION, Math.round(dur))),
    loop: raw.loop !== false,
    endBehavior: raw.endBehavior === "hold" ? "hold" : "stop",
    animate: raw.animate !== false,
    side: raw.side === "left" ? "left" : "right",
    layer: raw.layer === "below" ? "below" : "above",
    brand: str(raw.brand ?? "amazon live", 24),
    updatedAt: Date.now(),
  }
}

// ── Playback ─────────────────────────────────────────────────────────────────

/**
 * The live clock. `slideStartedAt` is only meaningful while the slide is
 * running (playing and visible); otherwise `elapsed` holds the frozen position,
 * so pause and hide both resume exactly where they left off.
 */
export const idle = (seq = 0) => ({
  campaignId: null,
  status: "stopped", // stopped | playing | paused
  productId: null,
  index: 0,
  count: 0,
  visible: true,
  slideStartedAt: 0,
  elapsed: 0,
  duration: 0,
  startedAt: 0,
  seq,
})

export const playable = (c) => (c?.products ?? []).filter((p) => p.enabled)
const running = (pb) => pb.status === "playing" && pb.visible
export const elapsedAt = (pb, now) => (running(pb) ? now - pb.slideStartedAt : pb.elapsed)
export const remainingAt = (pb, now) => Math.max(0, pb.duration - elapsedAt(pb, now))
const durationOf = (c, p) => (p.duration ?? c.defaultDuration) * 1000

/** Put slide `index` on air, fresh clock, new seq so every client transitions. */
function onSlide(pb, c, index, now) {
  const list = playable(c)
  const p = list[index]
  return {
    ...pb,
    index,
    count: list.length,
    productId: p.id,
    duration: durationOf(c, p),
    elapsed: 0,
    slideStartedAt: now,
    seq: pb.seq + 1,
  }
}

/** Re-anchor the running clock after a change to status or visibility. */
function keepPosition(prev, next, now) {
  const elapsed = elapsedAt(prev, now)
  return { ...next, elapsed, slideStartedAt: now - elapsed }
}

/**
 * Apply one control action. Returns { pb } or { error }. `c` is the campaign
 * the action targets (the active one, or the one being started).
 */
export function control(pb, c, msg, now) {
  const action = msg?.action
  if (action === "start") {
    const list = playable(c)
    if (!list.length) return { error: "campaign has no enabled products" }
    const at = Math.max(0, list.findIndex((p) => p.id === msg.productId))
    const next = onSlide({ ...idle(pb.seq), campaignId: c.id, status: "playing", startedAt: now }, c, at, now)
    return { pb: next }
  }
  if (!pb.campaignId || pb.status === "stopped" || !c) return { error: "no campaign on air" }
  // Two mods pressing NEXT on the same slide should move it once, not twice.
  if ((action === "next" || action === "prev") && msg.seq !== undefined && msg.seq !== pb.seq) return { error: "stale" }

  const list = playable(c)
  switch (action) {
    case "stop": return { pb: idle(pb.seq + 1) }
    case "pause": return pb.status === "playing" ? { pb: keepPosition(pb, { ...pb, status: "paused" }, now) } : { error: "not playing" }
    case "resume": return pb.status === "paused" ? { pb: keepPosition(pb, { ...pb, status: "playing" }, now) } : { error: "not paused" }
    case "hide": return { pb: keepPosition(pb, { ...pb, visible: false }, now) }
    case "show": return { pb: keepPosition(pb, { ...pb, visible: true }, now) }
    case "next": return { pb: onSlide(pb, c, (pb.index + 1) % list.length, now) }
    case "prev": return { pb: onSlide(pb, c, (pb.index - 1 + list.length) % list.length, now) }
    case "select": {
      const at = list.findIndex((p) => p.id === msg.productId)
      return at < 0 ? { error: "no such product" } : { pb: onSlide(pb, c, at, now) }
    }
  }
  return { error: "unknown action" }
}

/** The slide ran out: advance, loop, or apply the end-of-campaign rule. */
export function tick(pb, c, now) {
  if (!running(pb) || remainingAt(pb, now) > 0) return pb
  const list = playable(c)
  if (!list.length) return idle(pb.seq + 1)
  if (pb.index + 1 < list.length) return onSlide(pb, c, pb.index + 1, now)
  if (c.loop) return onSlide(pb, c, 0, now)
  if (c.endBehavior === "hold") return { ...pb, status: "paused", elapsed: 0 }
  return idle(pb.seq + 1)
}

/**
 * The streamer edited the campaign that is on air. Keep the product that was
 * showing where possible; if it is gone, show whatever now sits in its slot.
 */
export function reconcile(pb, c, now) {
  if (!pb.campaignId || pb.status === "stopped") return pb
  if (!c) return idle(pb.seq + 1)
  const list = playable(c)
  if (!list.length) return idle(pb.seq + 1)
  const at = list.findIndex((p) => p.id === pb.productId)
  if (at < 0) return onSlide(pb, c, Math.min(pb.index, list.length - 1), now)
  const duration = durationOf(c, list[at])
  return { ...pb, index: at, count: list.length, duration }
}

export function discountOf(p) {
  if (p.discountPercent !== null && p.discountPercent !== undefined) return p.discountPercent
  if (p.originalPrice > 0 && p.salePrice !== null && p.salePrice < p.originalPrice) {
    return Math.round(((p.originalPrice - p.salePrice) / p.originalPrice) * 100)
  }
  return null
}

/**
 * What the OBS overlay is allowed to know: the one slide on air and how to
 * draw it. No affiliate links, no queue, no campaign names, no other products.
 */
export function adView(pb, c) {
  if (!c || !pb.campaignId || pb.status === "stopped") return null
  const list = playable(c)
  const p = list.find((x) => x.id === pb.productId)
  if (!p) return null
  const next = list.length > 1 ? list[(pb.index + 1) % list.length] : null
  return {
    seq: pb.seq,
    visible: pb.visible,
    animate: c.animate,
    side: c.side,
    layer: c.layer,
    brand: c.brand,
    product: {
      id: p.id,
      title: p.title,
      image: p.image,
      originalPrice: p.originalPrice,
      salePrice: p.salePrice,
      currency: p.currency,
      discountPercent: discountOf(p),
      features: p.features,
      ribbonText: p.ribbonText,
      badgeText: p.badgeText,
    },
    nextImage: next?.image || "",
  }
}

// ── Amazon lookup ────────────────────────────────────────────────────────────

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
const decode = (s) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m)
const text = (s) => decode(String(s).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim()
const money = (s) => { const n = Number(String(s ?? "").replace(/[^\d.]/g, "")); return Number.isFinite(n) && n > 0 ? n : null }

/** Cut a listing title down to the product name, without inventing anything. */
export function shortTitle(full) {
  let t = full.split(/ (?:with|\||–|—) /)[0]
  if (t.length <= 60) return t
  let depth = 0
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "(") depth++
    else if (t[i] === ")") depth = Math.max(0, depth - 1)
    else if (t[i] === "," && depth === 0 && i > 15) return t.slice(0, i)
  }
  return t
}

/** A feature bullet's own heading if it has one ("Battery: 10000mAh…" → "Battery"). */
export function shortFeature(full) {
  const t = full.replace(/^\[([^\]]{3,60})\]\s*:?\s*/, "$1: ")
  const m = t.match(/^(.{3,60}?)(?::| - | – )/)
  if (m) return m[1].trim()
  if (t.length <= 70) return t
  return t.slice(0, 70).replace(/\s+\S*$/, "") + "…"
}

/** Read a product page. Returns the fields it found; missing ones stay empty. */
export function parseAmazonHtml(html) {
  const title = text(html.match(/id="productTitle"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "")
  const image = html.match(/"hiRes":"(https:\/\/m\.media-amazon\.com\/images\/[^"]+)"/)?.[1]
    ?? html.match(/data-old-hires="(https:\/\/m\.media-amazon\.com\/images\/[^"]+)"/)?.[1]
    ?? ""
  const at = html.search(/id="corePriceDisplay_desktop_feature_div"|id="corePrice_feature_div"|id="corePrice_desktop"/)
  const block = at >= 0 ? html.slice(at, at + 8000) : ""
  const salePrice = money(block.match(/class="a-price-whole">([^<]*)/)?.[1])
  const originalPrice = money(block.match(/data-a-strike="true"[^>]*>\s*<span class="a-offscreen">([^<]*)/)?.[1])
  const pct = block.match(/savingsPercentage[^>]*>\s*-?(\d{1,2})%/)?.[1]
  const bullets = html.match(/id="feature-bullets"[\s\S]*?<\/ul>/)?.[0] ?? ""
  const features = [...bullets.matchAll(/<span class="a-list-item">([\s\S]*?)<\/span>/g)]
    .map((m) => text(m[1]))
    .filter(Boolean)
    .slice(0, MAX_FEATURES)
    .map(shortFeature)
  return {
    title: title ? shortTitle(title) : "",
    image: safeImage(image.replace(/\._[A-Z0-9_,]+_\./, "._SL1000_.")),
    salePrice,
    originalPrice: originalPrice && salePrice && originalPrice > salePrice ? originalPrice : null,
    discountPercent: pct ? Number(pct) : null,
    features,
  }
}

const MAX_PAGE_BYTES = 6 * 1024 * 1024

/**
 * Best effort and never required: Amazon may refuse, captcha or reshape the
 * page at any time, and the streamer can fill everything in by hand. Only the
 * fixed storefront host is ever fetched, built from a validated ASIN.
 */
export async function lookupAmazon(rawUrl, fetchImpl = fetch) {
  const ref = parseAmazonUrl(rawUrl)
  if (!ref) return { ok: false, error: "not an Amazon product link" }
  try {
    const res = await fetchImpl(`https://${ref.store}/dp/${ref.asin}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
        "Accept": "text/html",
        "Accept-Language": "en-IN,en;q=0.9",
      },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return { ok: false, asin: ref.asin, error: `Amazon answered ${res.status}` }
    if (new URL(res.url || `https://${ref.store}/`).hostname !== ref.store) return { ok: false, asin: ref.asin, error: "redirected off the store" }
    const reader = res.body.getReader()
    const chunks = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_PAGE_BYTES) { reader.cancel().catch(() => {}); break }
      chunks.push(value)
    }
    const found = parseAmazonHtml(Buffer.concat(chunks).toString("utf8"))
    if (!found.title) return { ok: false, asin: ref.asin, error: "Amazon did not return product details (blocked or changed)" }
    return { ok: true, asin: ref.asin, product: { ...found, asin: ref.asin, currency: ref.currency, canonicalUrl: ref.canonicalUrl } }
  } catch (e) {
    return { ok: false, asin: ref.asin, error: e?.name === "TimeoutError" ? "Amazon timed out" : "could not reach Amazon" }
  }
}
