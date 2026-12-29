# Obsidian Music — PWA Music Player

A sleek, offline-first Progressive Web App music player built with React, TypeScript, Vite,
Tailwind CSS and Zustand. It plays local files plus public, legal catalog streams — no DRM or
paywall bypassing.

- **Frontend (dev):** http://localhost:3000
- **Backend API:** http://localhost:4000 (`/api/health` for status)

---

## Highlights

| Area | What it does |
| --- | --- |
| **Sources** | Local Device (file picker + drag & drop), **SoundCloud** public underground/indie streams (progressive MP3 or stitched HLS), **Audiomack** public signed streams, **YouTube** keyless search and official music video embeds, plus Apple iTunes catalog metadata for artists, albums and artwork. |
| **Zero-config** | Works out of the box with no keys and no `.env` editing. Settings → **Modules & APIs** stores optional per-browser switches (SoundCloud toggle/client ID, optional OpenAI-compatible AI provider) in `localStorage` and sends them as headers. |
| **Search** | Search view with **Tracks**, **Community Playlists**, **Artists** and **Albums** tabs plus source filters for SoundCloud, Audiomack and YouTube. Community playlists can be previewed and imported into your library. |
| **Home** | Taste DNA Sync card (SoundCloud profile URL/username, Spotify Exportify CSV/JSON upload, YouTube Music public playlist URL) powers Recommended Artists & Albums, New Releases from Followed Artists, and Underground & Trending Picks shelves. |
| **Full-screen player** | Mode switcher `[ Visuals ] \| [ Lyrics ] \| [ Music Video ]`. Visuals derives dominant colors from album art and animates GPU-composited blurred orbs behind a floating cover card. Lyrics supports LRCLIB lookup, manual LRCLIB search, and custom plain/LRC lyrics saved to IndexedDB and embedded in downloads. Music Video resolves the official YouTube video in a responsive 16:9 player and pauses audio. |
| **Dual offline** | IndexedDB persistence for library, playlists, likes, settings, lyrics cache and audio blobs; offline caching of catalog tracks. |
| **Tagged downloads** | Server-side `/api/download` fetches audio and cover art and embeds ID3v2.3 tags (title, artist, album, year, track, genre, cover art, USLT + SYLT lyrics) via `node-id3`. Local/offline tracks use `browser-id3-writer`. |
| **Lyrics** | LRCLIB lookup through the API server, LRC parsing, IndexedDB cache, time-synced clickable lines, manual search and custom lyrics editor. |
| **Player & EQ** | HTML5 `<audio>` + `navigator.mediaSession`, shuffle, repeat off/all/one, playback speed 0.75×–1.5×, 5-band Web Audio EQ with preamp and presets. |
| **Spotify recovery** | Upload an Exportify CSV or Spotify JSON export; each entry is matched via iTunes metadata against SoundCloud, Audiomack and YouTube using title/artist/duration matching and becomes a playlist. Unmatched titles are kept for reference. |
| **Streaming accounts** | Connect **Spotify** (OAuth PKCE) or **Last.fm** (API key + shared secret) in Settings → Streaming Accounts. Background sync pulls Liked/Loved, Recently Played, Top Tracks and playlists, matches only new tracks into your library, and keeps a synced playlist plus the taste profile up to date. |
| **UI** | Sidebar and mobile dock with Home, Search, Playlists, Library and Settings; dark glass cards; themes Obsidian Glass, Spotify Emerald and Midnight Vinyl; installable PWA. |

---

## Tech Stack

- **Client:** React 19, TypeScript, Vite 8, Tailwind CSS v3, Zustand 5 with `persist` → IndexedDB
  (`idb`), `lucide-react`, `browser-id3-writer`, `jsmediatags`.
- **Server:** Node.js ESM, Express 5, `helmet`, `cors`, `express-rate-limit`, built-in `fetch`/`crypto`.
  Runs TypeScript directly with Node's native type stripping.
- **Lyrics & metadata:** LRCLIB and Apple iTunes Search API.
- **Audio:** HTML5 `<audio>`, Web Audio API, Media Session API.

---

## Requirements

- **Node.js ≥ 22.18** (Node 24+ recommended).
- npm.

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
npm run dev        # Vite — http://localhost:3000 (proxies /api to :4000)
```

Quick checks:

- Frontend: <http://localhost:3000>
- Backend health: <http://localhost:4000/api/health>
- Sample endpoints:
  - `/api/soundcloud/search?q=Nine+Vicious`
  - `/api/soundcloud/stream?id=<trackId>`
  - `/api/audiomack/search?q=underground+rap`
  - `/api/metadata/enrich?artist=LUCKI&title=New+Drank`
  - `/api/lyrics` via `/api/lrclib/search?track=&artist=`
  - `POST /api/ai/playlist` with `{ "prompt": "underground late night phonk", "count": 12 }`

### 2. Production-style single-origin run

```powershell
cd music-player\client
npm run build      # tsc -b && vite build -> client/dist

cd ..\server
npm start          # serves client/dist AND /api on http://localhost:4000
```

With `client/dist` present, Express serves the built PWA from the same origin as the API.

---

## Environment Configuration

### `server/.env` (see `server/.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | API/server port |
| `HOST` | `0.0.0.0` | Bind address |
| `CORS_ORIGIN` / `CORS_ORIGINS` | — | Extra allowed origins (localhost + private LAN origins always allowed) |
| `SOUNDCLOUD_ENABLED` | `true` | Enable the SoundCloud Underground module |
| `SOUNDCLOUD_CLIENT_ID` | — | Optional manual override for the SoundCloud public web client ID |
| `SOUNDCLOUD_CACHE_MB` | `400` | Size cap (MB) for the stitched HLS `.m4a` cache |
| `LLM_ENDPOINT` | — | Optional OpenAI-compatible chat-completions URL for AI playlists |
| `LLM_API_KEY` | — | Optional API key for the above |
| `LLM_MODEL` | `gpt-4o-mini` | Optional model name sent to the LLM endpoint |
| `PROXY_ALLOW_PRIVATE` | `false` | Allow `/api/proxy` to reach private/loopback hosts |
| `PROXY_ALLOWED_HOSTS` | — | Comma-separated host allow-list for proxying private hosts |

Every variable is optional. Without `LLM_*`, AI playlists use the built-in Smart Keyword & Mood
Expansion Engine (15 curated queries resolved across SoundCloud and Audiomack).

### `client/.env` (see `client/.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | *(empty = same origin)* | Only needed when the API server is on a different origin. In dev, Vite proxies `/api` to `http://localhost:4000`. |

---

## API Reference (server)

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ status, timestamp, version, services, modes }` |
| `GET` | `/api/metadata/enrich?artist=&title=&album=` | Apple iTunes metadata lookup (artwork, album, year, genre) |
| `GET` | `/api/soundcloud/search?q=&page=&limit=` | SoundCloud public search → `{ tracks, total, page, limit }` |
| `GET` | `/api/soundcloud/trending?limit=` | Curated underground/indie SoundCloud picks |
| `GET` | `/api/soundcloud/resolve?id=` | Track metadata and stream mode (`progressive-mp3` or `hls-stitched-fmp4`) |
| `GET/HEAD` | `/api/soundcloud/stream?id=` | Range-aware audio stream (progressive MP3 or stitched fMP4) |
| `GET` | `/api/audiomack/search?q=&page=&limit=` | Audiomack public search |
| `GET` | `/api/audiomack/trending?limit=` | Trending Audiomack tracks |
| `GET` | `/api/audiomack/resolve?id=` | Track metadata and signed stream URL |
| `GET/HEAD` | `/api/audiomack/stream?id=` | Range-aware Audiomack stream |
| `GET` | `/api/youtube/search?q=&limit=` | Keyless YouTube search metadata |
| `GET` | `/api/youtube/playlist?url=\|id=&limit=` | Public YouTube playlist via RSS feed |
| `GET` | `/api/playlists/search?q=&source=&limit=` | Community playlists from SoundCloud and Audiomack |
| `GET` | `/api/playlists/tracks?source=&id=` | Tracks for a community playlist |
| `GET` | `/api/discover/recommendations?seeds=` | Recommended artists and albums from iTunes |
| `GET` | `/api/discover/new-releases?artists=&limit=` | New albums and releases from followed artists |
| `GET` | `/api/discover/artists?q=&limit=` | iTunes artist search |
| `GET` | `/api/discover/albums?q=&limit=` | iTunes album search |
| `GET` | `/api/discover/artist-albums?id=&limit=` | Albums for an artist |
| `GET` | `/api/taste/soundcloud?username=&limit=` | Public SoundCloud profile tracks and seeds for Taste DNA Sync |
| `GET` | `/api/download?source=soundcloud&id=...` or `?source=audiomack&id=...` or `?url=` | Tagged download with ID3v2.3 metadata, cover art and lyrics; returns an attachment |
| `GET` | `/api/spotify/match?title=&artist=&album=` | Match a Spotify entry across SoundCloud, Audiomack and YouTube via iTunes metadata and duration |
| `GET` | `/api/lrclib/search?track=&artist=&album=&duration=` | LRCLIB exact-then-fuzzy lyrics lookup → `{ results }` |
| `GET` | `/api/proxy?url=` | Range-aware fetch proxy with SSRF protection |
| `POST` | `/api/ai/playlist` | Body `{ prompt, count }` → `{ title, reason, queries, tracks, provider, fallback }` |
| `POST` | `/api/ai-playlist` | Legacy library-only matcher: `{ prompt, candidates, count }` → `{ ids, title, reason, fallback }` |

---

## Features in Detail

### Sources
- **Local Device** — import `.mp3`, `.m4a`, `.mp4`, `.aac`, `.flac`, `.wav`, `.ogg`, `.oga`, `.opus`,
  `.webm` via the picker or drag-and-drop anywhere on the Library page. Tags, embedded cover art and
  embedded lyrics come from `jsmediatags`; duration is measured with an audio element.
- **SoundCloud** — public search, trending and playback with no key. The server discovers a public
  web client ID and falls back across progressive MP3 or stitched HLS.
- **Audiomack** — public search and signed stream resolution handled server-side.
- **YouTube** — keyless search results for browsing; the Music Video tab embeds the official video
  in a responsive 16:9 iframe and pauses audio playback while open.
- **Artists & Albums** — Apple iTunes catalog metadata for discovery shelves and search tabs.

### Offline model
- **IndexedDB (`obsidian-music-db`)**:
  - `kv` — Zustand persisted state (library, liked ids, playlists, queue, theme, EQ, API settings).
  - `audio` — `{ blob, mime, fileName }` keyed by track id for local imports and offline-cached tracks.
  - `lyrics` — lyrics cache keyed by track (LRCLIB results and custom lyrics).
- **Tagged downloads** — server-side `GET /api/download` embeds ID3v2.3 metadata, 500px cover art,
  `USLT` + timed `SYLT` lyrics; SoundCloud HLS-only tracks are returned as stitched `.m4a`. Local and
  offline tracks use `browser-id3-writer` in the browser.
- **Playlist export** — Playlist → Export tagged files runs the same pipeline with progress.

### Player & Equalizer
- One HTMLAudioElement owned by a singleton engine (`src/audio/engine.ts`) driven by Zustand.
- EQ graph: `MediaElementSource → preamp GainNode → lowshelf 60 Hz → peaking 230 Hz → peaking 910 Hz
  → peaking 3.6 kHz → highshelf 14 kHz → destination`; bypassed when off.
- Presets: Flat, Bass Boost, Vocal, Rock, Electronic, Acoustic. Speed: 0.75×, 1×, 1.25×, 1.5×.
- Media Session exposes metadata and transport/seek handlers for lock-screen controls.

### Full-screen Player
- **Visuals** — extracts dominant colors from the cover art on a small canvas, renders blurred
  animated orbs using only `transform` and `opacity` (iOS 15.8 friendly) and places a floating,
  glowing album card above them.
- **Lyrics** — automatic LRCLIB lookup, "Search Lyrics Manually" modal (custom title/artist/album
  query), and "Add / Paste Custom Lyrics" (plain or LRC timestamps) saved to IndexedDB and embedded
  in tagged downloads.
- **Music Video** — resolves the official video via keyless YouTube search and embeds it responsively;
  entering this mode pauses `<audio>`.

### Lyrics
- Song title/artist/album/duration are sent to `/api/lrclib/search`.
- Results are scored by title/artist similarity and duration proximity; synced LRC is preferred.
- LRC parser supports multiple timestamps per line, `[mm:ss.xx]` / `[mm:ss:xx]` and strips enhanced
  `<mm:ss.xx>` word tags. Active line is auto-scrolled and clickable to seek.

### AI Playlists
- In **Playlists → AI playlist**, describe a mood, activity, era or genre and pick 8 / 12 / 20 tracks.
- **Built-in Smart Keyword & Mood Expansion Engine (default, no key):** expands the prompt into
  curated queries, searches SoundCloud and Audiomack, dedupes, and returns real playable tracks with
  a title and rationale.
- **Optional LLM:** Groq, OpenRouter or Custom/Ollama configured in Settings → Modules & APIs (or
  `LLM_*` in `server/.env`). Any LLM failure falls back to the built-in engine.

### Spotify Library Recovery
- Export a playlist from [Exportify](https://exportify.net) as CSV or use a Spotify JSON export.
- Up to the first 40 entries are matched through `/api/spotify/match`: iTunes metadata lookup plus
  duration-aware matching across SoundCloud, Audiomack and YouTube. Matched tracks are added to the
  library and form an `imported` playlist; unmatched titles are kept for reference.
- The app never plays Spotify streams; audio always comes from SoundCloud, Audiomack, YouTube or local files.

### Streaming Accounts (Spotify & Last.fm auto-sync)
Settings → **Streaming Accounts** keeps your library updated from your other listening platforms:

- **Spotify** — create a free app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard),
  paste its **Client ID**, and add the exact **Redirect URI** shown in Settings to the app's Redirect URIs.
  Connect with OAuth 2.0 + PKCE (no client secret or password is stored). Sync reads Liked Songs, Recently
  Played, Top Tracks and your playlists.
- **Last.fm** — create an API account at [last.fm/api/account/create](https://www.last.fm/api/account/create),
  paste the **API key** and **shared secret**, then connect with Last.fm's official auth flow. Sync reads
  Recent Tracks, Loved Tracks and Top Tracks.
- **How matching works** — only tracks not already in your library are sent through the existing
  `/api/spotify/match` pipeline (iTunes metadata + duration-aware SoundCloud/Audiomack/YouTube matching),
  batched by the "New tracks to match per sync" limit. Matched tracks are added to the library and kept in a
  `Spotify Sync` / `Last.fm Sync` playlist; the Home/Search taste profile and artist shelves update too.
- **Automatic sync** — on by default (configurable interval and batch size); runs on app launch, when the
  app returns to the foreground, on reconnect, and every few minutes while open. Credentials/tokens stay
  only in this device's `localStorage`; no server route or `.env` key is required.

---

## Windows & iOS 15.8 Setup

### Windows PWA (Chrome / Edge)
1. Build the client and start the server (single origin).
2. Open <http://localhost:4000> in Edge/Chrome and install from the address bar.

### iOS 15.8 (Safari PWA)
1. Serve the built client over HTTPS (or localhost) and open in Safari.
2. **Share → Add to Home Screen**.
3. Library audio is stored in IndexedDB; downloads appear in **Files → Downloads**.

### iPhone 6s iOS 15.8 native `.ipa` via GitHub Actions
1. Push to `main` (or create a `v*` tag) and run the **Build Obsidian Music iOS .ipa** workflow.
2. The workflow builds an unsigned `ObsidianMusic-unsigned.ipa` on a macOS runner and publishes it to the
   `ios-latest` GitHub Release (tag pushes publish a versioned release). Download it from Release assets or
   the workflow Artifacts.
3. The `.ipa` is unsigned, so install it on the iPhone 6s with a sideloading tool such as AltStore or
   Sideloadly using your Apple ID (free provisioning expires after 7 days and requires trusting the developer
   profile in Settings → General → VPN & Device Management). The app itself supports iOS 15.8 because it
   uses the standalone on-device resolvers and the `safari15` web build target.

### iOS 15.8 compatibility choices
- Avoided: `@layer`, `:has()`, subgrid, `dvh`/`svh`/`lvh`, `color-mix()`, CSS nesting.
- Used instead: plain CSS + Tailwind v3, `-webkit-backdrop-filter` with solid fallbacks,
  `--app-height`, `env(safe-area-inset-*)`, classic-script `jsmediatags`, guarded Media Session,
  and animations limited to `transform`/`opacity`.
- Build target: `['es2020', 'safari15']`.

---

## Project Structure

```
music-player/
├─ client/
│  ├─ public/          sw.js, manifest.webmanifest, icons, vendor/jsmediatags.min.js
│  ├─ src/
│  │  ├─ api/          base.ts, soundcloud.adapter.ts, audiomack.adapter.ts, ai.ts
│  │  ├─ audio/        engine.ts
│  │  ├─ components/   App views & UI (Home, Search, Playlists, Library, Settings,
│  │  │                FullScreenPlayer, LyricsView, Sidebar, MobileDock, ...)
│  │  ├─ hooks/, store/, types/, utils/
│  │  └─ App.tsx, main.tsx, index.css
│  ├─ index.html, vite.config.ts, tailwind.config.cjs, postcss.config.cjs
│  └─ .env.example
├─ server/
│  ├─ index.ts         Express API server
│  ├─ lib/             common.ts, soundcloud.ts, audiomack.ts, youtube.ts,
│  │                   itunes.ts, ai.ts, download.ts
│  ├─ tsconfig.json, package.json, .env.example
└─ README.md
```

---

## Notes & Limitations
- **Gapless playback** is not implemented.
- **Playback speed** uses `audio.playbackRate`.
- **SoundCloud** uses public web streams; HLS-only tracks are stitched server-side into cached
  `.m4a` files on first play, which may take a few seconds.
- **YouTube** results provide search metadata only; playback opens the Music Video tab or YouTube.
- **Browser download permissions:** exporting a playlist triggers multiple downloads; allow them.
- The client `package.json` still lists `howler` and `music-metadata-browser` from an earlier
  iteration; the runtime uses `HTMLAudioElement` and `jsmediatags` instead.

## License

MIT — music metadata streams come from SoundCloud, Audiomack, YouTube and Apple iTunes, and lyrics
from LRCLIB under their respective terms; respect each track's rights.
