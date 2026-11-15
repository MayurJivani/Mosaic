import { useEffect } from "react"
import { motion, AnimatePresence } from "motion/react"
import { resolvePlaybackUrl } from "../lib/mediaUrl"

/**
 * The live-shopping slide. Drawn on a fixed 494 × 720 design box (the right
 * 38.6% of a 1280 × 720 frame) and scaled as one piece, so typography, image
 * ratio and margins hold at any canvas size. Used by the OBS overlay and by
 * the board's preview, so what the streamer edits is exactly what airs.
 */
export const AD_W = 494
export const AD_H = 720

const LOCALE = { INR: "en-IN" }

export function formatPrice(value, currency = "INR") {
  if (value === null || value === undefined || value === "") return ""
  const n = Number(value)
  if (!Number.isFinite(n)) return ""
  try {
    return new Intl.NumberFormat(LOCALE[currency] ?? "en-US", {
      style: "currency", currency, maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
    }).format(n)
  } catch {
    return String(n)
  }
}

export function discountOf(p) {
  if (p.discountPercent !== null && p.discountPercent !== undefined && p.discountPercent !== "") return Number(p.discountPercent)
  if (p.originalPrice > 0 && p.salePrice !== null && p.salePrice !== "" && Number(p.salePrice) < p.originalPrice) {
    return Math.round(((p.originalPrice - p.salePrice) / p.originalPrice) * 100)
  }
  return null
}

/**
 * Where the panel sits on a canvas: full height on the chosen edge for wide
 * frames, the full width on tall ones (9:16), never cropped.
 */
export function adPlacement(canvasW, canvasH, side = "right") {
  const maxW = canvasW / canvasH < 1.2 ? canvasW : canvasW * (AD_W / 1280)
  const scale = Math.min(canvasH / AD_H, maxW / AD_W)
  const w = AD_W * scale
  return { scale, left: side === "left" ? 0 : canvasW - w, top: canvasH - AD_H * scale, w, h: AD_H * scale }
}

const ease = [0.22, 1, 0.36, 1]

/** One product slide. `animate=false` makes every change a hard cut. */
function Slide({ product: p, animate }) {
  const t = (d, delay = 0) => (animate ? { duration: d, delay, ease } : { duration: 0 })
  const sale = formatPrice(p.salePrice, p.currency)
  const was = formatPrice(p.originalPrice, p.currency)
  const titleSize = p.title.length > 44 ? 19 : p.title.length > 30 ? 21 : 23

  return (
    <motion.div
      style={{ position: "absolute", inset: 0 }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: t(0.28) }}
      transition={t(0.32)}
    >
      {/* Product frame */}
      <motion.div
        style={{
          position: "absolute", left: 112, top: 116, width: 288, height: 240,
          background: "#fff", border: "3px solid #0b0b52", borderRadius: 2,
          boxShadow: "0 10px 30px rgba(0,0,0,0.55)", overflow: "hidden",
          display: "flex", alignItems: "center", justifyContent: "center",
        }}
        initial={{ scale: 0.94, y: 10 }}
        animate={{ scale: 1, y: 0 }}
        transition={t(0.5)}
      >
        {p.image ? (
          <motion.img
            src={resolvePlaybackUrl(p.image)}
            alt=""
            draggable="false"
            style={{ width: "100%", height: "100%", objectFit: "contain", padding: 10 }}
            initial={{ scale: 1.08, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={t(0.6, 0.08)}
          />
        ) : null}
        {p.badgeText ? (
          <span style={{
            position: "absolute", top: 8, right: 8, background: "#e10600", color: "#fff",
            font: "800 11px/1 Poppins, sans-serif", letterSpacing: "0.06em", padding: "5px 8px",
            borderRadius: 3, textTransform: "uppercase", boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
          }}>{p.badgeText}</span>
        ) : null}
      </motion.div>

      {/* Title */}
      <motion.div
        style={{
          position: "absolute", left: 40, right: 40, top: 370, height: 76,
          display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center",
        }}
        initial={{ y: 12, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={t(0.45, 0.12)}
      >
        <h2 style={{
          font: `600 ${titleSize}px/1.42 Poppins, sans-serif`, color: "#fff", textTransform: "uppercase",
          textShadow: "0 2px 6px rgba(0,0,0,0.6)", margin: 0,
          display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden",
        }}>{p.title}</h2>
      </motion.div>

      {/* Price bar */}
      {(sale || was) && (
        <div style={{
          position: "absolute", left: 66, width: 380, top: 459, height: 52, borderRadius: 13,
          background: "linear-gradient(180deg, #02020f 0%, #050a33 100%)",
          border: "1px solid #16206a", boxShadow: "inset 0 -10px 18px rgba(18,32,140,0.45)",
          display: "flex", alignItems: "center", justifyContent: "space-evenly",
        }}>
          {was && (
            <span style={{ position: "relative", font: "700 25px/1 Poppins, sans-serif", color: "#fff", textShadow: "0 2px 4px rgba(0,0,0,0.5)" }}>
              {was}
              <motion.span
                style={{
                  position: "absolute", left: -4, right: -4, top: "46%", height: 2.5, background: "#ff1f1f",
                  transform: "rotate(-7deg)", transformOrigin: "left center", borderRadius: 2,
                }}
                initial={{ scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={t(0.35, 0.35)}
              />
            </span>
          )}
          {sale && (
            <motion.span
              style={{ font: "700 39px/1 Poppins, sans-serif", color: "#ffc107", textShadow: "0 2px 10px rgba(255,193,7,0.25)" }}
              initial={{ scale: 1.18, opacity: 0 }}
              animate={{ scale: [1.18, 0.96, 1], opacity: 1 }}
              transition={t(0.55, 0.42)}
            >{sale}</motion.span>
          )}
        </div>
      )}

      {/* Features */}
      <div style={{
        position: "absolute", left: 46, right: 18, top: 522, bottom: 14,
        display: "flex", flexDirection: "column", justifyContent: "space-evenly",
      }}>
        {p.features.slice(0, 4).map((f, i) => (
          <motion.div
            key={i}
            style={{ display: "flex", alignItems: "flex-start", gap: 9 }}
            initial={{ x: 14, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={t(0.4, 0.5 + i * 0.07)}
          >
            <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#fff", flexShrink: 0, marginTop: 4 }} />
            <span style={{
              font: "600 15.5px/1.05 Poppins, sans-serif", color: "#fff", textTransform: "uppercase",
              textShadow: "0 1px 3px rgba(0,0,0,0.6)",
              display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden",
            }}>{f}</span>
          </motion.div>
        ))}
      </div>
    </motion.div>
  )
}

/** The DEAL OF THE DAY ribbon with the discount band hanging off it. */
function Ribbon({ text, discount, seq, animate }) {
  const words = (text || "DEAL OF THE DAY").toUpperCase().split(" ")
  const half = words.length > 2 ? 1 : Math.ceil(words.length / 2)
  return (
    <motion.div
      key={seq}
      style={{ position: "absolute", left: 8, top: 8, width: 160, height: 92, transformOrigin: "10% 20%" }}
      initial={animate ? { rotate: -8, scale: 0.85, opacity: 0 } : false}
      animate={{ rotate: 0, scale: 1, opacity: 1 }}
      transition={animate ? { type: "spring", stiffness: 260, damping: 16, delay: 0.1 } : { duration: 0 }}
    >
      {/* fold flap */}
      <div style={{ position: "absolute", left: 0, top: 42, width: 30, height: 20, background: "#8f0000", clipPath: "polygon(0 60%, 100% 0, 100% 100%)" }} />
      <div style={{ position: "absolute", right: 0, top: 22, width: 22, height: 34, background: "#f78a00", clipPath: "polygon(0 0, 100% 10%, 60% 100%, 0 80%)" }} />
      {/* top: yellow-orange card */}
      <div style={{
        position: "absolute", left: 0, top: 0, width: 142, height: 56,
        background: "linear-gradient(110deg, #ff8a00 0%, #ffb000 45%, #ffd400 100%)",
        clipPath: "polygon(0 6%, 96% 0, 100% 100%, 4% 100%)",
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        boxShadow: "0 2px 6px rgba(0,0,0,0.4)",
      }}>
        <span style={{ font: "italic 900 17px/0.95 Poppins, sans-serif", color: "#fff", textShadow: "1px 2px 0 rgba(120,50,0,0.55)", wordSpacing: "0.12em", textAlign: "center" }}>
          {words.slice(0, half).join(" ")}<br />{words.slice(half).join(" ")}
        </span>
      </div>
      {/* bottom: red discount band */}
      <div style={{
        position: "absolute", left: 1, top: 53, width: 151, height: 37,
        background: "linear-gradient(180deg, #ff1a1a, #e00000)",
        clipPath: "polygon(0 0, 97% 0, 100% 100%, 2% 100%)",
        display: "flex", alignItems: "center", justifyContent: "center",
        boxShadow: "0 3px 8px rgba(0,0,0,0.45)",
      }}>
        {discount ? (
          <span style={{ font: "italic 900 21px/1 Poppins, sans-serif", color: "#fff", textShadow: "1px 2px 0 rgba(90,0,0,0.6)" }}>
            {discount}% OFF
          </span>
        ) : null}
      </div>
    </motion.div>
  )
}

/** "amazon live"-style lockup: first word white with the smile, the rest red. */
function Brand({ text }) {
  if (!text) return null
  const [first, ...rest] = text.split(" ")
  return (
    <div style={{ position: "absolute", right: 18, top: 28, display: "flex", alignItems: "baseline", gap: 6 }}>
      <span style={{ position: "relative", font: "600 30px/1 'Poppins', sans-serif", color: "#fff", letterSpacing: "-0.02em" }}>
        {first}
        <svg viewBox="0 0 100 20" style={{ position: "absolute", left: "16%", bottom: -12, width: "64%", height: 12 }}>
          <path d="M4 4 Q50 22 92 6" stroke="#fff" strokeWidth="4" fill="none" strokeLinecap="round" />
          <path d="M84 2 L95 6 L88 14" stroke="#fff" strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      {rest.length ? <span style={{ font: "500 31px/1 'Poppins', sans-serif", color: "#ff2a2a", letterSpacing: "-0.01em" }}>{rest.join(" ")}</span> : null}
    </div>
  )
}

/** Static backdrop: broadcast blue fading through a horizon line into black. */
const backdrop = {
  position: "absolute", inset: 0, overflow: "hidden",
  background: [
    "radial-gradient(60% 40% at 50% 26%, rgba(10,110,255,0.95) 0%, rgba(6,70,200,0.6) 45%, transparent 80%)",
    "linear-gradient(180deg, #050d3a 0%, #0548b8 30%, #0a62d8 36.5%, #0b2a55 37%, #010409 52%, #01040b 100%)",
  ].join(", "),
}

/**
 * The full panel at design size. `ad` is the overlay view the relay sends
 * (or a draft built by the editor); null or hidden renders nothing.
 */
export function AdCreative({ ad }) {
  const p = ad.product
  return (
    <div style={{ position: "relative", width: AD_W, height: AD_H, overflow: "hidden", fontFamily: "Poppins, sans-serif" }}>
      <div style={backdrop}>
        <div style={{ position: "absolute", right: -60, bottom: 80, width: 340, height: 300, background: "radial-gradient(closest-side, rgba(0,90,120,0.35), transparent)" }} />
        <div style={{ position: "absolute", left: 0, right: 0, top: 263, height: 3, background: "linear-gradient(90deg, transparent, rgba(120,180,255,0.35), transparent)" }} />
      </div>
      {/* divider against the stream */}
      <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, background: "linear-gradient(180deg, rgba(120,170,255,0.7), rgba(40,70,140,0.4))" }} />
      <AnimatePresence initial={false}>
        <Slide key={ad.seq} product={p} animate={ad.animate} />
      </AnimatePresence>
      <Ribbon text={p.ribbonText} discount={discountOf(p)} seq={ad.seq} animate={ad.animate} />
      <Brand text={ad.brand} />
    </div>
  )
}

/** The ad as placed on a stream canvas. Fixed layer order: above or below all widgets. */
export default function AdPanel({ ad, canvasW, canvasH }) {
  // Warm the next picture so the transition never shows an empty frame.
  useEffect(() => {
    if (ad?.nextImage) new Image().src = resolvePlaybackUrl(ad.nextImage)
  }, [ad?.nextImage])

  const show = !!ad && ad.visible
  const place = adPlacement(canvasW, canvasH, ad?.side)
  const from = ad?.side === "left" ? -60 : 60
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          key="ad"
          style={{
            position: "absolute", left: place.left, top: place.top, width: AD_W, height: AD_H,
            transformOrigin: "top left", scale: place.scale, zIndex: ad.layer === "below" ? -1000 : 10000,
            pointerEvents: "none",
          }}
          initial={ad.animate ? { opacity: 0, x: from } : false}
          animate={{ opacity: 1, x: 0 }}
          exit={ad.animate ? { opacity: 0, x: from, transition: { duration: 0.35, ease } } : { opacity: 0, transition: { duration: 0 } }}
          transition={{ duration: 0.5, ease }}
        >
          <AdCreative ad={ad} />
        </motion.div>
      )}
    </AnimatePresence>
  )
}
