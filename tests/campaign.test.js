import test from "node:test"
import assert from "node:assert/strict"
import {
  parseAmazonUrl, safeImage, sanitizeProduct, sanitizeCampaign, idle, control, tick, reconcile,
  adView, remainingAt, parseAmazonHtml, lookupAmazon, MAX_PRODUCTS,
} from "../server/campaign.js"

const AFF = "https://www.amazon.in/dp/B0D9S87H53/ref=va_live_carousel?pf_rd_r=GWPTB6QHNS708TPT7T1R&linkCode=ilv&tag=onamztoasterr-21&pd_rd_i=B0D9S87H53&th=1&creativeASIN=B0D9S87H53"

const camp = (n = 3, over = {}) => sanitizeCampaign({
  id: "c1", name: "Deal", defaultDuration: 10,
  products: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, title: `P${i}`, salePrice: 100 })),
  ...over,
})

test("an Amazon link yields its ASIN and a clean canonical URL; the affiliate link is kept verbatim", () => {
  assert.deepEqual(parseAmazonUrl(AFF), { asin: "B0D9S87H53", store: "www.amazon.in", currency: "INR", canonicalUrl: "https://www.amazon.in/dp/B0D9S87H53" })
  const p = sanitizeProduct({ id: "a", affiliateUrl: AFF })
  assert.equal(p.affiliateUrl, AFF)
  assert.equal(p.asin, "B0D9S87H53")
  assert.ok(p.affiliateUrl.includes("tag=onamztoasterr-21"))
})

test("hostile URLs and images are dropped, not stored", () => {
  for (const u of ["javascript:alert(1)", "http://www.amazon.in/dp/B0D9S87H53", "https://evil.example/dp/B0D9S87H53", "https://user:pw@www.amazon.in/dp/B0D9S87H53", "data:text/html,<script>"]) {
    assert.equal(parseAmazonUrl(u), null, u)
  }
  assert.equal(sanitizeProduct({ id: "a", affiliateUrl: "javascript:alert(1)" }).affiliateUrl, "")
  for (const img of ["https://evil.example/x.png", "/files/../../etc/passwd", "/files/x.svg", "javascript:1", "https://m.media-amazon.com/images/I/x.jpg\"onerror=1"]) {
    assert.equal(safeImage(img), "", img)
  }
  assert.equal(safeImage("/files/123_ab_shot.png"), "/files/123_ab_shot.png")
  assert.equal(safeImage("https://m.media-amazon.com/images/I/61H84kDDNFL._SL1000_.jpg"), "https://m.media-amazon.com/images/I/61H84kDDNFL._SL1000_.jpg")
})

test("product fields are bounded and typed", () => {
  const p = sanitizeProduct({
    id: "x<script>", title: "<b>".repeat(200), salePrice: "-5", originalPrice: "abc", discountPercent: 250,
    features: ["a", "b", "c", "d", "e", 7], currency: "XXX", duration: 1, ribbonText: "R".repeat(99),
  })
  assert.equal(p.id, "xscript")
  assert.equal(p.title.length, 140)
  assert.equal(p.salePrice, null)
  assert.equal(p.originalPrice, null)
  assert.equal(p.discountPercent, 99)
  assert.equal(p.features.length, 4)
  assert.equal(p.currency, "INR")
  assert.equal(p.duration, 3)
  assert.equal(p.ribbonText.length, 32)
  assert.equal(sanitizeProduct(null), null)
  assert.equal(sanitizeCampaign({ id: "c", products: Array.from({ length: 99 }, (_, i) => ({ id: `p${i}` })) }).products.length, MAX_PRODUCTS)
})

test("start, auto-advance and loop", () => {
  const c = camp(3)
  let pb = control(idle(), c, { action: "start" }, 0).pb
  assert.equal(pb.productId, "p0")
  assert.equal(pb.duration, 10_000)
  assert.equal(tick(pb, c, 9_000), pb, "nothing moves before the slide ends")
  pb = tick(pb, c, 10_000); assert.equal(pb.productId, "p1")
  pb = tick(pb, c, 20_000); assert.equal(pb.productId, "p2")
  pb = tick(pb, c, 30_000); assert.equal(pb.productId, "p0", "loops")
})

test("without loop the campaign stops, or holds the last product", () => {
  let c = camp(2, { loop: false })
  let pb = control(idle(), c, { action: "start", productId: "p1" }, 0).pb
  assert.equal(tick(pb, c, 10_000).status, "stopped")
  c = camp(2, { loop: false, endBehavior: "hold" })
  pb = tick(control(idle(), c, { action: "start", productId: "p1" }, 0).pb, c, 10_000)
  assert.equal(pb.status, "paused")
  assert.equal(pb.productId, "p1")
})

test("pause and hide keep the position; resume and show pick it up", () => {
  const c = camp(2)
  let pb = control(idle(), c, { action: "start" }, 0).pb
  pb = control(pb, c, { action: "pause" }, 4_000).pb
  assert.equal(remainingAt(pb, 60_000), 6_000, "frozen while paused")
  pb = control(pb, c, { action: "resume" }, 60_000).pb
  assert.equal(remainingAt(pb, 61_000), 5_000)
  pb = control(pb, c, { action: "hide" }, 62_000).pb
  assert.equal(pb.visible, false)
  assert.equal(tick(pb, c, 999_000), pb, "hidden ads do not advance")
  pb = control(pb, c, { action: "show" }, 999_000).pb
  assert.equal(remainingAt(pb, 999_000), 4_000)
  assert.equal(pb.productId, "p0")
})

test("manual navigation: next, prev wrap, select, and stale double-presses collapse", () => {
  const c = camp(3)
  let pb = control(idle(), c, { action: "start" }, 0).pb
  pb = control(pb, c, { action: "prev", seq: pb.seq }, 1).pb
  assert.equal(pb.productId, "p2")
  const seq = pb.seq
  pb = control(pb, c, { action: "next", seq }, 2).pb
  assert.equal(pb.productId, "p0")
  assert.equal(control(pb, c, { action: "next", seq }, 3).error, "stale", "second mod's NEXT on the old slide is ignored")
  pb = control(pb, c, { action: "select", productId: "p1" }, 4).pb
  assert.equal(pb.productId, "p1")
  assert.equal(pb.elapsed, 0)
  assert.ok(control(pb, c, { action: "select", productId: "nope" }).error)
  assert.equal(control(pb, c, { action: "stop" }, 5).pb.status, "stopped")
})

test("disabled products are skipped and a campaign with none cannot start", () => {
  const c = sanitizeCampaign({ id: "c", products: [{ id: "a", enabled: false }, { id: "b" }] })
  assert.equal(control(idle(), c, { action: "start" }, 0).pb.productId, "b")
  assert.ok(control(idle(), sanitizeCampaign({ id: "c", products: [{ id: "a", enabled: false }] }), { action: "start" }, 0).error)
})

test("editing the live campaign keeps the product on air, or moves to the next one when it is removed", () => {
  const c = camp(3)
  let pb = control(idle(), c, { action: "start", productId: "p1" }, 0).pb
  const reordered = { ...c, products: [c.products[1], c.products[0], c.products[2]] }
  assert.equal(reconcile(pb, reordered, 5).productId, "p1")
  assert.equal(reconcile(pb, reordered, 5).index, 0)
  const removed = { ...c, products: [c.products[0], c.products[2]] }
  pb = reconcile(pb, removed, 5)
  assert.equal(pb.productId, "p2")
  assert.equal(reconcile(pb, { ...c, products: [] }, 6).status, "stopped")
})

test("the overlay view carries the slide only: no links, queue or campaign name", () => {
  const c = sanitizeCampaign({ id: "c", name: "Secret plan", products: [{ id: "a", affiliateUrl: AFF, originalPrice: 2999, salePrice: 1749 }, { id: "b" }] })
  const pb = control(idle(), c, { action: "start" }, 0).pb
  const v = adView(pb, c)
  const wire = JSON.stringify(v)
  assert.ok(!wire.includes("amazon.in"))
  assert.ok(!wire.includes("Secret plan"))
  assert.ok(!("products" in v))
  assert.equal(v.product.discountPercent, 42)
  assert.equal(adView(idle(), c), null)
})

test("Amazon page parsing reads title, image, prices and bullets", () => {
  const html = `
    <span id="productTitle" class="a"> Ambrane Magsafe Wireless 10000Mah Fast Charging Power Bank, Strong Magnet &amp; More </span>
    "hiRes":"https://m.media-amazon.com/images/I/61H84kDDNFL._SL1500_.jpg"
    <div id="corePriceDisplay_desktop_feature_div"><span class="savingsPercentage">-42%</span>
    <span class="a-price-whole">1,749</span>
    <span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">₹2,999</span></span></div>
    <div id="feature-bullets"><ul><li><span class="a-list-item"> High-Capacity Battery: 10000 mAh lasts all day </span></li>
    <li><span class="a-list-item">[Rapid 90W Charging]: Spend less time plugged in</span></li></ul></div>`
  const f = parseAmazonHtml(html)
  assert.equal(f.title, "Ambrane Magsafe Wireless 10000Mah Fast Charging Power Bank")
  assert.equal(f.image, "https://m.media-amazon.com/images/I/61H84kDDNFL._SL1000_.jpg")
  assert.equal(f.salePrice, 1749)
  assert.equal(f.originalPrice, 2999)
  assert.equal(f.discountPercent, 42)
  assert.deepEqual(f.features, ["High-Capacity Battery", "Rapid 90W Charging"])
})

test("lookup only ever fetches the storefront, and fails soft", async () => {
  const seen = []
  const fake = async (url) => { seen.push(url); return { ok: false, status: 503 } }
  assert.equal((await lookupAmazon("https://evil.example/dp/B0D9S87H53", fake)).ok, false)
  assert.equal(seen.length, 0)
  const r = await lookupAmazon(AFF, fake)
  assert.equal(r.ok, false)
  assert.equal(r.asin, "B0D9S87H53")
  assert.deepEqual(seen, ["https://www.amazon.in/dp/B0D9S87H53"])
})
