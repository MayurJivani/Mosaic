<div align="center">

<img src=".github/assets/mosaic-d.webp" alt="The Mosaic mod board: a stream preview with emote and image widgets placed on top, the layer list and inspector beside it" width="100%">

# Mosaic

**A live stream overlay your mods control. You keep both hands on the controller.**

[Open it](https://mosaic.futile.studio) · [Futile Studio](https://futile.studio)

[![live](https://img.shields.io/badge/live-mosaic.futile.studio-0b1210?style=flat-square&labelColor=0b0b0b)](https://mosaic.futile.studio)
![Astro](https://img.shields.io/badge/Astro-7-0b0b0b?style=flat-square&logo=astro)
![React](https://img.shields.io/badge/React-19-0b0b0b?style=flat-square&logo=react)
![WebSockets](https://img.shields.io/badge/WebSockets-ws-0b0b0b?style=flat-square)
[![last commit](https://img.shields.io/github/last-commit/MayurJivani/Mosaic?style=flat-square&labelColor=0b0b0b&color=0b1210)](https://github.com/MayurJivani/Mosaic/commits/main)

</div>

> **Futile Studio · FS-007** · Tools, stream tool · Live, 2026

## Overview

For the streamer with both hands on the controller, and the mod who saw the bit before anyone else and had nowhere to put it.

One page goes in OBS as a browser source. The other is the mod board. Anyone with the mod link can drag emotes, GIFs, clips and sounds on and off the stream live. The overlay only ever draws.

<p align="center"><img src=".github/assets/mosaic-live.webp" width="70%" alt="Animated capture of the OBS overlay as mods drop widgets onto the stream"></p>

## What your mods get

- **Emotes**: Twitch, BTTV, 7TV and FFZ, global or your channel's.
- **GIFs and images**: drag on, drop anywhere.
- **Clips**: muted looping video.
- **Sounds**: a soundboard fired at the stream on cue.
- **Text**: colour, size, bold, for callouts and bits.
- **Transforms**: rotate, flip, fade, blur, re-stack.
- **Layers**: rename, lock, hide, reorder.
- **Library**: everything uploaded, reusable in one click.
- **Mod chat**: coordination that never touches the stream.
- **Product campaigns**: the streamer lines up products (paste an Amazon link, edit the details by hand if the lookup fails) and rotates them through the overlay as Amazon Live style ad slides. Only the streamer can edit campaigns. Mods can run playback unless the streamer locks it. The relay owns the playback clock, so every board and every OBS source shows the same slide.

Scroll to zoom, drag to pan, `Del` to remove, `Esc` to deselect.

## Placing things against the real frame

Pick **Twitch** or **YouTube**, enter the channel, and the player is layered *under* the overlay in the preview. Mods position things against what is actually on screen instead of a black rectangle. Every mod sees the same stream.

Audio starts muted, because browsers refuse to autoplay sound. Hit the speaker to unmute. Volume applies when you let go of the slider. The **overlay** slider fades only the overlay layer, so you can check what's underneath.

> **Twitch will not embed on an IP address.** It needs `parent` to be a real hostname, so use `localhost` or a domain. On a LAN IP the player stays blank. The panel says so when it spots this.

## Two rules this holds to

**The OBS overlay never carries the stream or its audio.** OBS already composites the overlay over your scene. Pulling the broadcast into the overlay would put the stream inside its own stream, with an audio loop to match.

**The overlay is the least trusted peer in the room.** OBS opens it with nothing but a room id, and that URL is effectively public. It receives the widgets it has to draw, never the clip library and never the connected channel, and it can never write anything back.

Hiding a layer with the eye **removes it from the stream**, not just from your board. It's a moderation control, so it has to actually pull things off air. Sounds are the exception: no visual, so hiding one leaves its trigger working.

Room codes are compared in constant time, joins are rate limited per IP, uploads are capped, mod only and sandboxed to one directory, and every widget is re-sanitised on the relay before it reaches anyone. An oversized socket frame closes that one socket instead of taking the server down.

## How it fits together

```
mod board  ──┐
mod board  ──┼──  relay (rooms · widgets · library · uploads · campaigns)  ──►  OBS overlay
mod board  ──┘                                                                  (draw only)
```

Rooms own the state. Mods change it, the overlay renders it. Everything survives a reload on either side. OBS refreshes browser sources constantly, and a mod dropping off wifi rejoins to exactly what they left.

## Stack

Astro, React, Tailwind, Motion on the front. A Node relay on `ws` in `server/`. No database.

## Running it locally

Needs Node 22.12 or newer.

```bash
npm install
npm run build
npm run dev:relay        # http://localhost:4322
```

Hit **Launch overlay board**, then hand out the two links it gives you: the **OBS overlay** URL for your browser source, and the **mod link** for your mods.

| Script | What it does |
| :-- | :-- |
| `dev` | relay + Astro, watch mode |
| `dev:relay` | relay alone, serving `dist/` |
| `build` | production build |
| `test` | full suite: protocol, access rules, rendering, campaigns |
| `loadtest` | `node scripts/loadtest.js [rooms=100] [modsPerRoom=9] [seconds=20]`, a real relay with many rooms of one overlay and a crew of mods |

## Deploy

One container behind Caddy. The relay serves the board, the overlay and the WebSocket together, so there's no second service and no cross-origin cookie problem.

```bash
docker compose up -d --build
```

Point your domain at the host with an `A` record. Caddy fetches the certificate on first request and upgrades the WebSocket on its own.

### Or via Cloudflare Tunnel

No open ports, no certificate to manage. `cloudflared` dials out and Cloudflare terminates TLS at its edge, which makes the Caddy service redundant. Use this file *instead of* the default one.

```bash
echo "CLOUDFLARE_TUNNEL_TOKEN=<your tunnel token>" > .env
docker compose -f docker-compose.tunnel.yml up -d --build
```

In the dashboard, point the tunnel's public hostname at the service URL **`http://mosaic:4322`**.

Two things the tunnel changes, both already set in that compose file:

- **`MOSAIC_TRUST_PROXY=1`.** Every request now arrives from `cloudflared`, so without it the per-IP join limit puts every mod and the overlay in one bucket and throttles them together. It is opt-in because trusting a forwarding header on a directly reachable relay would let anyone claim a fresh IP per request.
- **Uploads cap at 100 MB.** Cloudflare refuses larger request bodies on Free, Pro and Business, and that 413 never reaches the relay, so the ceiling is lowered to match rather than failing confusingly at the edge.

### Onto a box that already has an edge

If the host already runs its own `cloudflared` and reverse proxy for other sites, it needs neither of the services above, only the relay, reachable on loopback for the proxy already there.

```bash
docker compose -f docker-compose.tunnel.yml up -d --build mosaic
sudo deploy/install.sh
```

`deploy/install.sh` swaps a Mosaic block (`deploy/mosaic.caddy`) into the system `Caddyfile` and reloads it. That is only half the route: the tunnel's ingress for the hostname has to point at `http://localhost:80` in the Cloudflare dashboard, which no script on the box can do.

The live site itself runs under Coolify from the GHCR image that `.github/workflows/image.yml` builds on every push to `main` (`deploy/compose.yaml`).

**HTTPS isn't optional.** Twitch refuses to embed into an insecure page, and the mod session cookie is `SameSite=Lax` on a single origin.

Two volumes matter: `mosaic-uploads` holds the clip library, and `caddy-data` holds the certificates. Lose the first and every mod's library is gone. Lose the second and you re-issue certs on every deploy.

## Configuration

| Variable | Default | |
| :-- | :-- | :-- |
| `PORT` (or `MOSAIC_PORT`) | `4322` | Relay port |
| `MOSAIC_MAX_UPLOAD_BYTES` | 2 GB | Per-file ceiling, keep in step with the Caddyfile |
| `MOSAIC_MAX_JOIN_RATE` | 20 | Joins per IP per window. Makes guessing a room code pointless |
| `MOSAIC_JOIN_WINDOW_MS` | 10000 | Length of that window |
| `MOSAIC_MAX_WS_PAYLOAD` | 512 KB | Largest socket frame |
| `MOSAIC_MAX_WIDGETS` | 400 | Per room |
| `MOSAIC_MAX_ASSETS` | 500 | Library entries per room |
| `MOSAIC_MAX_CAMPAIGNS` | 20 | Campaigns per room |
| `MOSAIC_MAX_PRODUCTS` | 30 | Products per campaign |
| `MOSAIC_SESSION_TTL_MS` | 30 days | Mod session lifetime, sliding |
| `MOSAIC_TRUST_PROXY` | off | Trust forwarding headers, only behind a proxy |
| `MOSAIC_UPLOAD_DIR` | `./uploads` | Where files land |

## Licence

No licence file yet, all rights reserved.

---

<p align="center">
  <a href="https://futile.studio"><img src="https://raw.githubusercontent.com/MayurJivani/MayurJivani/main/assets/futile-studio.png" alt="futile.studio" width="180"></a>
  <br>
  <sub>Built by <a href="https://github.com/MayurJivani">Mayur Jivani</a>. Everything is futile. Do it anyway.</sub>
</p>
