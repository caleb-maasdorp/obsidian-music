# Obsidian Music — PWA Music Player

A sleek, offline-first Progressive Web App music player inspired by 8SPINE and Spotify, built with
React, TypeScript, Vite and Tailwind CSS. It plays music from **local files and legal, open catalogs
only** — no ads, no tracking, no DRM or paywall bypassing.

- **Frontend (dev):** http://localhost:3000
- **Backend API + production build:** http://localhost:4000 (`/api/health` for status)

---

## Highlights

| Area | What it does |
| --- | --- |
| **Sources** | Local Device (file picker + drag & drop), **Home** (loads Jamendo trending + SoundCloud Underground picks immediately), Jamendo (Creative Commons), **SoundCloud Underground & Indie** (public streams, no key), Internet Archive, Subsonic / Navidrome (your own server). |
| **Zero-config** | Works immediately with no `.env` editing and no API keys: `server/.env` is auto-created from `.env.example`, Jamendo falls back to a built-in catalog of 251 real CC tracks, SoundCloud uses a public web client, and AI playlists use the built-in Smart Keyword & Mood Engine. Optional keys live in **Settings → Modules & APIs** (saved in `localStorage`, sent via headers on each API call). |
| **Dual offline** | IndexedDB persistence for library, playlists, likes, settings, lyrics cache **and audio blobs**; plus **Download File** exports MP3s with embedded ID3v2.3 tags (title, artist, album, year, track, genre, cover art, USLT/SYLT lyrics) via the server's `/api/download` (`node-id3`) or the client's `browser-id3-writer` for local tracks. |
| **Lyrics** | LRCLIB lookup through the API server (exact → fuzzy), LRC parsing, IndexedDB cache, clickable time-synced lines that seek, embedded file-tag lyrics shown automatically. |
| **Player** | HTML5 `<audio>` + `navigator.mediaSession` (lock-screen controls), shuffle, repeat off/all/one, playback speed 0.75×–1.5×, queue management. |
| **Equalizer** | Web Audio API 5-band EQ (60 Hz, 230 Hz, 910 Hz, 3.6 kHz, 14 kHz) + preamp, six presets, on/off bypass. |
| **AI playlists** | `POST /api/ai/playlist` turns any prompt (e.g. "underground late night phonk", "chill indie focus") into 15 curated search queries and resolves real playable tracks across Jamendo + SoundCloud Underground. Uses the free built-in Smart Keyword & Mood Expansion Engine by default, or an OpenAI-compatible LLM (Groq, OpenRouter, custom/Ollama) configured in Settings — if the LLM fails, the built-in engine takes over. The legacy `/api/ai-playlist` library-only matcher is still supported. |
| **Spotify recovery** | Import an Exportify CSV or a generic Spotify JSON export; entries are matched against the free Jamendo catalog and become a playlist. Unmatched titles are kept as a reference list. |
| **Player UI** | Desktop collapsible sidebar, bottom player bar, slide-over Queue / Lyrics panel, full-screen player (Artwork · Lyrics · Queue). Mobile bottom tab bar with mini-player that expands to the full-screen player. |
| **Themes** | Obsidian Glass (default `#0A0A0C`), Spotify Emerald, Midnight Vinyl. |
| **PWA** | Hand-written service worker (app-shell precache, cache-first hashed assets) + web manifest; installable on desktop Chrome/Edge and iOS 15.8 Safari. |

---

## Tech Stack

- **Client:** React 19, TypeScript, Vite 8, Tailwind CSS v3 (PostCSS, plain CSS — no `@layer`), Zustand 5
  with `persist` → IndexedDB (`idb`), `lucide-react`, `browser-id3-writer`, vendored `jsmediatags`
  (`public/vendor/jsmediatags.min.js`, loaded as a classic script exposing `window.jsmediatags`).
- **Server:** Node.js ESM, Express, `helmet`, `cors`, `express-rate-limit`, built-in `fetch`/`crypto`.
  Runs TypeScript directly with Node's native type stripping (no build step needed in development).
- **Audio:** HTML5 `<audio>`, Web Audio API (`BiquadFilterNode` filters + `GainNode` preamp),
  Media Session API.
- **Lyrics:** LRCLIB (`lrclib.net`) via the server.

---

## Requirements

- **Node.js ≥ 22.18** (Node 24+ recommended; required for running `server/index.ts` directly). Built and
  verified on Node 26.
- npm (ships with Node).

---

## Quick Start

### 1. Install & run (dev)

```powershell
cd music-player\server
npm install
npm run dev        # node --watch index.ts — http://localhost:4000

# in a second terminal
cd music-player\client
npm install
npm run dev        # Vite — http://localhost:3000
```

> **No `.env` or API keys are required.** If `server/.env` is missing it is created automatically from
> `.env.example` (`PORT=4000`). Jamendo, SoundCloud Underground, AI playlists and tagged downloads all
> work out of the box; optional keys/toggles can be set in the app under **Settings → Modules & APIs**.

Quick checks:

- Frontend: <http://localhost:3000> — Home loads Jamendo trending and SoundCloud Underground picks immediately.
- Backend health: <http://localhost:4000/api/health> (also proxied at <http://localhost:3000/api/health>).
- Sample endpoints: `/api/jamendo/trending`, `/api/jamendo/search?q=jazz`, `/api/soundcloud/search?q=underground%20indie`,
  `/api/ai/playlist` (POST `{ "prompt": "underground late night phonk", "count": 12 }`), `/api/download?...`.

### 2. Production-style single-origin run

```powershell
cd music-player\client
npm run build      # tsc -b && vite build -> client/dist

cd ..\server
npm start          # serves client/dist AND /api on http://localhost:4000
```

With `client/dist` present, Express serves the built PWA from the same origin as the API, so the
service worker and microphone/audio permissions work under one origin. For offline testing, open it in
Chrome/Edge, install or simply load once, then go offline and reload.

---

## Environment Configuration

### `server/.env` (see `server/.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | API/server port |
| `HOST` | `0.0.0.0` | Bind address (LAN-accessible by default for iPhone testing) |
| `CORS_ORIGIN` / `CORS_ORIGINS` | — | Extra allowed origins (localhost + private LAN origins are always allowed) |
| `JAMENDO_CLIENT_ID` | — | Optional free client ID from <https://developer.jamendo.com/>. When empty or invalid, the built-in catalog of 251 real Jamendo CC tracks is used automatically (cover art, durations, tags, working streams). `VITE_JAMENDO_CLIENT_ID` is also read as a fallback. Can also be set per-browser in Settings → Modules & APIs. |
| `SOUNDCLOUD_ENABLED` | `true` | Enable the SoundCloud Underground & Indie module (public web client, no key needed) |
| `SOUNDCLOUD_CLIENT_ID` | — | Optional manual override for the SoundCloud public web client ID; rejected IDs trigger automatic refresh |
| `SOUNDCLOUD_CACHE_MB` | `400` | Size cap (MB) for the stitched HLS `.m4a` cache in `server/data/sc-cache` |
| `LLM_ENDPOINT` | — | Optional OpenAI-compatible chat-completions URL for AI playlists |
| `LLM_API_KEY` | — | Optional API key for the above |
| `LLM_MODEL` | `gpt-4o-mini` | Optional model name sent to the LLM endpoint (provider presets default to `llama-3.3-70b-versatile` for Groq and `openrouter/auto` for OpenRouter) |
| `PROXY_ALLOW_PRIVATE` | `false` | Allow `/api/proxy` to reach private/loopback hosts |
| `PROXY_ALLOWED_HOSTS` | — | Comma-separated host allow-list for proxying private hosts (e.g. a LAN Subsonic server) |

Every variable is optional. `server/.env` is auto-created from `.env.example` on first start if missing.
Without `LLM_*`, AI playlists use the built-in Smart Keyword & Mood Expansion Engine (15 curated queries
resolved across Jamendo + SoundCloud). Settings → **Modules & APIs** in the app stores per-browser
Jamendo Client ID, SoundCloud switch/ID and AI provider (Free Built-in Mood Engine, Groq, OpenRouter, or
Custom/Ollama base URL + key + model) in `localStorage` and sends them as `X-*` headers; if a custom LLM
fails, the built-in engine takes over automatically.

### `client/.env` (see `client/.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | *(empty = same origin)* | Only needed when the API server is on a different origin. In dev, Vite proxies `/api` to `http://localhost:4000`. |

---

## API Reference (server)

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ status, timestamp, version, services: { jamendo, jamendoCatalog, soundcloud, soundcloudPublic, ai, aiBuiltin, lrclib }, modes }` |
| `GET` | `/api/jamendo/search?q=&page=&limit=` | Jamendo v3.0 search via `JAMENDO_CLIENT_ID` (env or `X-Jamendo-Client-Id` header), automatic fallback to the built-in real catalog → `{ results, total, page, limit, source, fallback }` |
| `GET` | `/api/jamendo/trending?limit=&page=` | Deterministic daily trending picks from the official API or built-in catalog |
| `GET` | `/api/soundcloud/search?q=&page=&limit=` | SoundCloud Underground & Indie search (public web client, optional `X-Soundcloud-Client-Id`) → `{ tracks, total, page, limit, source, fallback }` |
| `GET` | `/api/soundcloud/trending?limit=` | Curated trending underground/indie SoundCloud picks |
| `GET` | `/api/soundcloud/resolve?id=` | Track metadata + resolved mode (`progressive-mp3` or `hls-stitched-fmp4`), artwork, tags, duration |
| `GET/HEAD` | `/api/soundcloud/stream?id=` | Range-aware audio endpoint: proxies progressive MP3 or serves stitched, seekable fMP4 (`audio/mp4`) built from HLS segments and cached under `server/data/sc-cache` |
| `POST` | `/api/ai/playlist` | Body `{ prompt, count, candidates? }` → `{ title, description, queries, tracks, provider, fallback, stats }` with real playable Jamendo + SoundCloud tracks (built-in Smart Keyword & Mood Engine or configured LLM with automatic fallback) |
| `GET` | `/api/download?...` | Server-side tagged download: fetches the audio + cover art and embeds ID3v2.3 tags with `node-id3` (title, artist, album, genre, year, track, 500px JPEG cover, USLT + SYLT timed lyrics), returns attachment with `Content-Disposition`; SoundCloud HLS-only tracks are returned as stitched `.m4a` |
| `GET` | `/api/lrclib/search?track=&artist=&album=&duration=` | LRCLIB exact-then-fuzzy lookup, normalized results |
| `GET` | `/api/subsonic/ping?url=&username=&password=` | Subsonic token/salt auth test |
| `GET` | `/api/subsonic/search?url=&username=&password=&q=&limit=` | Normalized `Track`-shaped search results |
| `POST` | `/api/ai-playlist` | Legacy library-only matcher. Body `{ prompt, candidates, count }` → `{ ids, title, reason, fallback }` |
| `GET` | `/api/proxy?url=` | Range-aware streaming/fetch proxy with SSRF protection (blocks private/loopback hosts by default) |

Subsonic MD5 token/salt authentication is computed server-side, so the browser never needs an MD5
implementation.

---

## Features in Detail

### 1. Pluggable Sources
- **Local Device** — import `.mp3`, `.m4a`, `.mp4`, `.aac`, `.flac`, `.wav`, `.ogg`, `.oga`, `.opus`,
  `.webm` via the file picker or drag-and-drop anywhere on the Library page. Tags, embedded cover art
  and embedded lyrics are read with `jsmediatags`; duration is measured with a throwaway audio element;
  filename fallbacks (`Artist - Title`) are used when tags are missing.
- **Jamendo** — Creative Commons music. Uses the official Jamendo API when a free `JAMENDO_CLIENT_ID`
  is set (env or Settings → Modules & APIs); otherwise, or when a key is rejected, it automatically
  uses the built-in catalog of 251 real Jamendo tracks (cover art, durations, tags, working streams)
  so search and trending always return music. Streams are proxied by the API server for CORS.
- **SoundCloud Underground & Indie** — public SoundCloud search, trending and playback with no API
  key: the server discovers a public web client ID dynamically and falls back across progressive MP3
  renditions or stitched HLS. Tracks are added to your library/playlists and can be downloaded.
- **Internet Archive** — searches `advancedsearch.php` for audio items and resolves one playable file
  per item via metadata, streamed through the range-aware proxy.
- **Subsonic / Navidrome** — configure URL, username and password in Settings → *Test connection* →
  *Save*. Streams come directly from your server (falls back to the proxy if CORS blocks it).
- **Home** — loads Jamendo trending and SoundCloud Underground picks on startup so the app never opens
  empty. **Settings → Modules & APIs** holds optional keys and switches in `localStorage`.

### 2. Offline Model
- **IndexedDB (`obsidian-music-db`)**:
  - `kv` — Zustand persisted state (library, liked ids, playlists, queue, theme, Subsonic settings, EQ).
  - `audio` — `{ blob, mime, fileName }` keyed by track id: every imported local file and every
    "save offline" catalog track. These play from blob URLs with no network.
  - `lyrics` — LRCLIB results keyed by `artist|title|duration`.
- **Tagged Downloads**: "Download" on a track fetches the audio and embeds ID3v2.3 tags. For catalog
  tracks the server-side `GET /api/download` endpoint downloads the audio, fetches the 500px cover art,
  writes `TIT2`, `TPE1`, `TALB`, `TYER`, `TRCK`, `TCON`, `USLT` + timed `SYLT` lyrics and `APIC` front
  cover with `node-id3`, and responds as an attachment (`.mp3`; SoundCloud HLS-only tracks are
  returned as a stitched `.m4a`). Local/offline tracks use `browser-id3-writer` in the browser. On
  iOS 15.8 Safari the download opens via direct navigation so the file lands in **Files → Downloads**.
  **Playlist → Export tagged files** runs the same pipeline sequentially with progress, so desktop
  browsers may ask to allow multiple downloads.
- On iOS, downloads land in Files (via Safari's download manager); add tracks via *Files → Share* or the
  local file picker.

### 3. Player & Equalizer
- One HTMLAudioElement owned by a singleton engine (`src/audio/engine.ts`) driven by Zustand.
- When the EQ is switched on, audio is routed through
  `MediaElementSource → preamp GainNode → lowshelf 60 Hz → peaking 230 Hz → peaking 910 Hz → peaking
  3.6 kHz → highshelf 14 kHz → destination`. When off, playback is direct with no Web Audio graph.
- Presets: Flat, Bass Boost, Vocal, Rock, Electronic, Acoustic. Speed: 0.75×, 1×, 1.25×, 1.5×.
- Every track plays through a same-origin URL (proxy or blob) or CORS-enabled Subsonic stream, so the
  Web Audio graph is never tainted/silenced.
- Media Session exposes metadata and `play`, `pause`, `previoustrack`, `nexttrack`, `stop`,
  `seekbackward`, `seekforward`, `seekto` handlers plus position state for lock-screen controls.

### 4. Lyrics
- Song title/artist/duration (and album when known) are sent to `/api/lrclib/search`.
- Results are scored by title/artist similarity and duration proximity; synced LRC is preferred.
- LRC parser supports multiple timestamps per line, `[mm:ss.xx]` / `[mm:ss:xx]` and strips enhanced
  `<mm:ss.xx>` word tags. Active line is found by binary search, auto-scrolled and centered, and is
  clickable to seek. Plain lyrics are shown when no timestamps exist.

### 5. AI Playlists
- In **Playlists → AI playlist**, describe a mood, activity, era or genre (for example
  "underground late night phonk" or "chill indie focus") and pick 8 / 12 / 20 tracks. The app posts the
  prompt to `POST /api/ai/playlist`.
- **Built-in Smart Keyword & Mood Expansion Engine (default, no key):** expands the prompt into 15
  curated search queries (genre, mood, scene and production keywords), fans out across Jamendo
  Creative Commons + SoundCloud Underground, dedupes, round-robins sources and returns real playable
  tracks with a generated title and rationale.
- **Optional LLM:** choose Groq, OpenRouter or Custom/Ollama in Settings → Modules & APIs (or set
  `LLM_ENDPOINT`/`LLM_API_KEY`/`LLM_MODEL` in `server/.env`). The LLM proposes the title, description
  and 15 queries; track resolution is still done against real catalogs. Any LLM failure silently falls
  back to the built-in engine (`fallback: true`, `stats.llmError`).
- Generated tracks are added to your library before the "AI Mix" playlist is created (with the
  rationale as its description), so it plays and exports immediately. The legacy `POST /api/ai-playlist`
  library-only matcher remains available.

### 6. Spotify Library Recovery
- Export your own playlist from [Exportify](https://exportify.net) as CSV, or use a generic Spotify JSON
  export (array, `{ tracks | items | songs | entries }`, or `{ playlist: { tracks } }`).
- A small RFC 4180 CSV parser handles quoted fields, escaped quotes, BOM and CRLF.
- Up to the first 40 entries are matched sequentially against Jamendo (`title artist` search, scored by
  normalized title + artist similarity). Matched tracks are added to your library and form a new
  playlist with source `imported`; matched/unmatched state is stored per entry alongside the original
  titles for reference.
- The app never contacts Spotify or touches Spotify streams — it only converts a file you provide.

---

## Windows & iOS 15.8 Setup

### Windows PWA (Chrome / Edge)
1. Build the client and start the server (single origin, see step 4 above).
2. Open <http://localhost:4000> or your HTTPS URL in Edge/Chrome.
3. Click the **Install app** icon in the address bar (or Edge → *Apps → Install this site as an app*).
4. The app opens in its own window with Start-menu/taskbar entry; offline shell loads from the service
   worker cache.

### iOS 15.8 (Safari)
1. PWA installation and service workers require **HTTPS** (or `localhost`). Serve the built client over
   HTTPS — easiest options:
   - `npx serve` / `vite preview --host` behind a local TLS terminator such as [Caddy](https://caddyserver.com/)
     or a reverse proxy with a trusted certificate, or
   - tunnel it with Tailscale/Cloudflare Tunnel (HTTPS), or
   - use [mkcert](https://github.com/FiloSottile/mkcert) and trust the local CA on the iPhone (Settings →
     General → About → Certificate Trust Settings).
2. In Safari open the HTTPS URL → **Share → Add to Home Screen**.
3. Launch from the Home Screen icon. Library audio is stored in IndexedDB; downloads appear in
   **Files → Downloads**. Background/lock-screen controls come from `navigator.mediaSession` and the
   `<audio playsinline>` element.
4. For LAN testing without HTTPS, open `http://<PC-IP>:4000` — playback works in the browser tab, but
   installing as a Home Screen web app with the service worker requires HTTPS.

### iOS 15.8 compatibility choices
- **Avoided:** `@layer`, `:has()`, subgrid, `dvh`/`svh`/`lvh`, `color-mix()`, CSS nesting.
- **Used instead:** plain CSS + Tailwind v3 (no cascade layers), `-webkit-backdrop-filter` with
  `@supports not` solid fallbacks, `--app-height` set from `window.innerHeight` / `visualViewport`,
  `env(safe-area-inset-*)` padding, classic-script `jsmediatags` global, `navigator.mediaSession`
  feature guards, animations limited to `transform`/`opacity` (with `prefers-reduced-motion` support).
- Build target is `['es2020', 'safari15']`.

---

## Project Structure

```
music-player/
├─ client/
│  ├─ public/
│  │  ├─ sw.js, manifest.webmanifest, favicon.svg, icons/*
│  │  └─ vendor/jsmediatags.min.js
│  ├─ src/
│  │  ├─ api/          base.ts, jamendo.adapter.ts, soundcloud.adapter.ts,
│  │  │                internet-archive.adapter.ts, subsonic.adapter.ts, ai.ts
│  │  ├─ audio/        engine.ts (HTMLAudioElement + Web Audio EQ + MediaSession)
│  │  ├─ components/   Sidebar, TopBar, PlayerBar, RightPanel, MobileDock,
│  │  │                FullScreenPlayer, Equalizer, Toast, TrackRow, LyricsView,
│  │  │                RemoteSearchView, HomeView, SoundCloudView, LibraryView,
│  │  │                JamendoView, InternetArchiveView, SubsonicView,
│  │  │                PlaylistsView, SettingsView, ApiSettingsCard, common.tsx
│  │  ├─ hooks/        useLyrics.ts, useTrackActions.ts, index.ts
│  │  ├─ store/        index.ts (Zustand + persist → IndexedDB; persisted apiSettings)
│  │  ├─ types/        index.ts
│  │  ├─ utils/        apiSettings.ts, idb.ts, downloads.ts, tags.ts, import.ts,
│  │  │                lyrics.ts, spotify.ts, format.ts, placeholder.ts
│  │  ├─ App.tsx, main.tsx, index.css
│  ├─ index.html, vite.config.ts, tailwind.config.cjs, postcss.config.cjs
│  └─ .env.example
├─ server/
│  ├─ index.ts         Express API: Jamendo, SoundCloud, AI playlists, downloads, proxy, static
│  ├─ lib/             common.ts, jamendo.ts, soundcloud.ts, ai.ts, download.ts
│  ├─ data/            jamendo-fallback.json (251 real tracks), jamendo-durations.json,
│  │                   sc-cache/ (stitched SoundCloud fMP4 cache, git-ignored)
│  ├─ tsconfig.json, package.json, .env.example
└─ README.md
```

### Adding a source adapter
1. Add the id to `SourceAdapterType` in `client/src/types/index.ts`.
2. Implement a search/stream mapping that returns `Track` objects (see `api/jamendo.adapter.ts`).
3. Add an icon/label in `utils/format.ts` (`sourceLabel`) and a view if it is a search catalog.
4. Route remote audio through `/api/proxy` unless the origin is CORS-enabled and trusted.

### Rebuilding icons
Icons in `client/public/icons/` are PNGs generated from the same waveform/disc motif as
`favicon.svg`. Replace them with your own 192×192, 512×512 and 180×180 (apple-touch) images, keeping
the filenames.

---

## Notes & Limitations

- **Gapless playback** is not implemented; the browser's native `<audio>` element handles track
  transitions. Queue switching is near-instant for local/cached tracks.
- **Playback speed** uses `audio.playbackRate`; some Safari versions reset non-1× rates.
- **Jamendo** works with no key via the built-in 251-track real CC catalog; add a free client ID in
  Settings → Modules & APIs for the full official API. **SoundCloud Underground** uses SoundCloud's
  public web catalog (no API key, no DRM/paywall bypassing); HLS-only tracks are stitched server-side
  into cached `.m4a` files on first play, which may take a few seconds. **Subsonic** requires your own
  server.
- **Browser download permissions**: exporting a playlist triggers multiple downloads; allow them when
  prompted. SoundCloud HLS-only tracks are downloaded as `.m4a` without ID3 tags (raw fMP4); Jamendo
  and progressive SoundCloud MP3s receive full ID3v2.3 tags.
- The client `package.json` still lists `howler` and `music-metadata-browser` from an earlier
  iteration; the runtime uses `HTMLAudioElement` and `window.jsmediatags` instead. Removing them is
  safe.

## License

MIT — use, modify and share freely. Music metadata/lyrics come from Jamendo, Internet Archive, LRCLIB
and your own servers under their respective terms; respect each track's license.
