/**
 * Obsidian Music audio engine (singleton).
 *
 * Owns the single HTMLAudioElement, the Web Audio 5-band EQ graph, MediaSession
 * integration and store subscriptions. Imported once from main.tsx via `initAudioEngine()`.
 *
 * Signal chain (created lazily the first time the EQ or Studio Polish is switched on):
 *   <audio> -> MediaElementSource -> preamp GainNode -> Studio Polish compressor ->
 *   warm low-shelf -> [60Hz lowshelf, 230Hz peaking, 910Hz peaking, 3.6kHz peaking,
 *   14kHz highshelf] -> destination
 *
 * Studio Polish bypass sets the compressor/filter nodes to transparent values
 * (no graph rebuild), giving an instant hardware-style bypass for iOS background audio.
 *
 * Local and offline-cached tracks play from IndexedDB blobs (object URLs).
 * Remote catalogs play through the same-origin API proxy (Range-aware), which keeps
 * the audio element CORS-clean so Web Audio never gets silenced by tainted media.
 */

import { apiJson, proxyUrl, resolveApiUrl } from '../api/base';
import { useStore, type AppState, type PlayerState } from '../store';
import type { BandSettings, Track } from '../types';
import { getAudioBlob } from '../utils/idb';

const EQ_BANDS: Array<{ key: Exclude<keyof BandSettings, 'preamp'>; freq: number; type: BiquadFilterType }> = [
  { key: 'sixtyHz', freq: 60, type: 'lowshelf' },
  { key: 'twoThirtyHz', freq: 230, type: 'peaking' },
  { key: 'nineTenHz', freq: 910, type: 'peaking' },
  { key: 'threeSixKHz', freq: 3600, type: 'peaking' },
  { key: 'fourteenKHz', freq: 14000, type: 'highshelf' },
];

interface LoadMeta {
  token: number;
  track: Track;
  usedDirect: boolean;
  triedProxyFallback: boolean;
  triedSourceFallback: boolean;
}

let audio: HTMLAudioElement | null = null;
let audioContext: AudioContext | null = null;
let preampNode: GainNode | null = null;
let compressorNode: DynamicsCompressorNode | null = null;
let lowShelfNode: BiquadFilterNode | null = null;
let filterNodes: BiquadFilterNode[] = [];
let pendingSeekTo: number | null = null;
let currentObjectUrl: string | null = null;
let initialized = false;
let loading = false;
let loadToken = 0;
let loadedKey = '';
let lastNotifiedToken = -1;
let lastMeta: LoadMeta | null = null;

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

// ===== Web Audio 5-band EQ + preamp =====

function ensureAudioGraph(): boolean {
  if (audioContext) return true;
  if (!audio) return false;

  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return false;

  try {
    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);
    const preamp = ctx.createGain();
    preamp.gain.value = 1;
    source.connect(preamp);

    // Studio Polish chain: transparent until enabled.
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = 0;
    compressor.knee.value = 0;
    compressor.ratio.value = 1;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.25;
    const lowShelf = ctx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 120;
    lowShelf.Q.value = 0.7;
    lowShelf.gain.value = 0;
    preamp.connect(compressor);
    compressor.connect(lowShelf);

    let previous: AudioNode = lowShelf;
    const filters = EQ_BANDS.map((band) => {
      const filter = ctx.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = band.freq;
      filter.Q.value = 1;
      filter.gain.value = 0;
      previous.connect(filter);
      previous = filter;
      return filter;
    });
    previous.connect(ctx.destination);

    audioContext = ctx;
    preampNode = preamp;
    compressorNode = compressor;
    lowShelfNode = lowShelf;
    filterNodes = filters;
    return true;
  } catch (error) {
    console.warn('[engine] Web Audio graph unavailable, continuing without EQ:', error);
    audioContext = null;
    preampNode = null;
    compressorNode = null;
    lowShelfNode = null;
    filterNodes = [];
    return false;
  }
}

function applyDsp(): void {
  const state = useStore.getState();
  const { eqEnabled, eqBands, studioPolish } = state.player;
  const wantsDsp = eqEnabled || studioPolish;

  if (wantsDsp && !audioContext) {
    if (!ensureAudioGraph()) {
      if (eqEnabled) state.setEQEnabled(false);
      if (studioPolish) state.setStudioPolish(false);
      state.notify('Web Audio enhancers are not supported in this browser.', 'error');
      return;
    }
  }
  if (!audioContext) return;

  if (wantsDsp && audioContext.state === 'suspended') {
    void audioContext.resume().catch(() => undefined);
  }
  if (preampNode) preampNode.gain.value = eqEnabled ? dbToGain(eqBands.preamp) : 1;
  EQ_BANDS.forEach((band, index) => {
    const node = filterNodes[index];
    if (node) node.gain.value = eqEnabled ? eqBands[band.key] : 0;
  });

  // Studio Polish: gentle glue compression + warm low-end shelf.
  if (compressorNode) {
    if (studioPolish) {
      compressorNode.threshold.value = -20;
      compressorNode.knee.value = 18;
      compressorNode.ratio.value = 3.2;
      compressorNode.attack.value = 0.008;
      compressorNode.release.value = 0.24;
    } else {
      // Instant bypass without touching graph routing.
      compressorNode.threshold.value = 0;
      compressorNode.knee.value = 0;
      compressorNode.ratio.value = 1;
      compressorNode.attack.value = 0.003;
      compressorNode.release.value = 0.25;
    }
  }
  if (lowShelfNode) {
    lowShelfNode.frequency.value = studioPolish ? 115 : 120;
    lowShelfNode.Q.value = studioPolish ? 0.8 : 0.7;
    lowShelfNode.gain.value = studioPolish ? 4.5 : 0;
  }
}

// ===== Playback helpers =====

function safePlay(): void {
  if (!audio) return;
  if (audioContext && audioContext.state === 'suspended') {
    void audioContext.resume().catch(() => undefined);
  }
  const promise = audio.play();
  if (promise) {
    promise.catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      const state = useStore.getState();
      state.setPlaying(false);
      if (error instanceof DOMException && error.name === 'NotAllowedError') return;
      if (lastNotifiedToken !== loadToken) {
        lastNotifiedToken = loadToken;
        state.notify('Playback failed. Tap play to try again.', 'error');
      }
    });
  }
}

function applySource(src: string, crossOrigin: boolean, token: number): void {
  if (!audio) return;
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
  if (src.startsWith('blob:')) currentObjectUrl = src;

  loading = true;
  const requestedStart = useStore.getState().player.currentTime;
  pendingSeekTo = requestedStart > 0.05 ? requestedStart : null;
  if (crossOrigin) {
    audio.crossOrigin = 'anonymous';
  } else {
    audio.removeAttribute('crossorigin');
  }
  audio.src = src;
  audio.load();

  const player = useStore.getState().player;
  audio.volume = player.muted ? 0 : Math.min(1, Math.max(0, player.volume));
  audio.playbackRate = player.tempo;
  if (audioContext) applyDsp();

  if (token === loadToken && player.isPlaying) safePlay();
}

/**
 * Asks the API server to find a playable stream for a track that has no
 * stream URL (saved library entries, YouTube results). The server resolves
 * SoundCloud/Audiomack/YouTube audio in priority order by id or artist +
 * title, verifies the stream is live, and serves audio-only YouTube
 * streams via /api/youtube/audio-stream.
 */
async function resolveFallbackStream(track: Track): Promise<string | null> {
  if (track.source === 'local-device') return null;
  const id = track.sourceId || (track.source ? track.id.replace(new RegExp(`^${track.source}:`), '') : '');
  const params = new URLSearchParams();
  if (track.source && track.source !== 'subsonic' && track.source !== 'navidrome') params.set('source', track.source);
  if (id && !id.includes(':')) params.set('id', id);
  if (track.artist) params.set('artist', track.artist);
  if (track.title) params.set('title', track.title);
  if (track.album) params.set('album', track.album);
  if (track.duration > 0) params.set('duration', String(track.duration));
  try {
    const data = await apiJson<{ matched?: boolean; track?: { audioUrl?: string; streamUrl?: string } }>(
      `/api/stream/resolve?${params.toString()}`,
      { timeoutMs: 25000 },
    );
    const url = data.track?.audioUrl || data.track?.streamUrl;
    return data.matched && url ? url : null;
  } catch {
    return null;
  }
}

/**
 * One-time cross-provider retry: asks the resolver for the same song from a
 * different source (e.g. SoundCloud failed → try Audiomack, then YouTube
 * audio) instead of surfacing "the stream may be unavailable".
 */
async function resolveAltSource(track: Track, excludeSource: string): Promise<string | null> {
  if (!track.artist || !track.title) return null;
  const params = new URLSearchParams();
  params.set('artist', track.artist);
  params.set('title', track.title);
  if (track.album) params.set('album', track.album);
  if (track.duration > 0) params.set('duration', String(track.duration));
  if (excludeSource) params.set('excludeSource', excludeSource);
  try {
    const data = await apiJson<{ matched?: boolean; track?: { audioUrl?: string; streamUrl?: string } }>(
      `/api/stream/resolve?${params.toString()}`,
      { timeoutMs: 25000 },
    );
    const url = data.track?.audioUrl || data.track?.streamUrl;
    if (!data.matched || !url) return null;
    if (resolveApiUrl(url) === resolveApiUrl(track.audioUrl ?? '')) return null;
    return url;
  } catch {
    return null;
  }
}

async function loadTrack(track: Track, token: number): Promise<void> {
  try {
    const isLocalOrCached = track.source === 'local-device' || Boolean(track.offline);

    if (isLocalOrCached) {
      const stored = await getAudioBlob(track.id);
      if (token !== loadToken) return;
      if (stored) {
        lastMeta = { token, track, usedDirect: false, triedProxyFallback: false, triedSourceFallback: false };
        applySource(URL.createObjectURL(stored.blob), false, token);
        return;
      }
      if (!track.audioUrl) {
        throw new Error('Audio for this track is not stored on this device.');
      }
    }

    if (!track.audioUrl) {
      // No stream URL (e.g. saved YouTube / library track): resolve a playable
      // stream on the server instead of failing playback.
      const fallbackUrl = await resolveFallbackStream(track);
      if (token !== loadToken) return;
      if (!fallbackUrl) {
        throw new Error('This track has no audio URL.');
      }
      track = { ...track, audioUrl: fallbackUrl };
    }
    if (token !== loadToken) return;

    const activeAudioUrl = track.audioUrl;
    if (!activeAudioUrl) throw new Error('This track has no audio URL.');

    const isSubsonic = track.source === 'subsonic' || track.source === 'navidrome';
    const isSoundCloud = track.source === 'soundcloud';
    const isAudiomack = track.source === 'audiomack';
    lastMeta = { token, track, usedDirect: isSubsonic, triedProxyFallback: false, triedSourceFallback: false };
    if (isSubsonic) {
      applySource(activeAudioUrl, true, token);
    } else if (isSoundCloud || isAudiomack) {
      // Same-origin API stream (progressive MP3/M4A or stitched fMP4) with Range support.
      const resolved = resolveApiUrl(activeAudioUrl);
      const crossOrigin = /^https?:\/\//i.test(resolved) && !resolved.startsWith(window.location.origin);
      applySource(resolved, crossOrigin, token);
    } else if (/^\/api\//.test(activeAudioUrl) || /^https?:\/\/[^/]+\/api\//i.test(activeAudioUrl)) {
      applySource(resolveApiUrl(activeAudioUrl), false, token);
    } else {
      applySource(proxyUrl(activeAudioUrl), false, token);
    }
  } catch (error) {
    if (token !== loadToken) return;
    loading = false;
    const state = useStore.getState();
    state.setPlaying(false);
    state.notify(error instanceof Error ? error.message : 'Could not play this track.', 'error');
  }
}

// ===== MediaSession =====

function updateMediaSession(track: Track | null): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    const session = navigator.mediaSession;
    if (!track) {
      session.metadata = null;
      session.playbackState = 'none';
      return;
    }
    if (typeof MediaMetadata !== 'undefined') {
      const src = track.coverArt;
      // Data URIs declare their MIME type inline; remote URLs are sniffed by the browser.
      const typeMatch = /^data:([^;,]+)/.exec(src);
      const type = typeMatch ? typeMatch[1] : undefined;
      session.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || 'Obsidian Music',
        artwork: [
          { src, sizes: '96x96', type },
          { src, sizes: '128x128', type },
          { src, sizes: '256x256', type },
          { src, sizes: '384x384', type },
          { src, sizes: '512x512', type },
        ],
      });
    }
    session.playbackState = useStore.getState().player.isPlaying ? 'playing' : 'paused';
  } catch (error) {
    console.warn('[engine] MediaSession metadata update failed:', error);
  }
}

function updatePositionState(): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  if (!audio) return;
  const duration = audio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: audio.playbackRate || 1,
      position: Math.min(Math.max(audio.currentTime, 0), duration),
    });
  } catch {
    // Position state is a progressive enhancement.
  }
}

function setupMediaSession(): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  const session = navigator.mediaSession;
  const register = (action: MediaSessionAction, handler: MediaSessionActionHandler) => {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // Unsupported action on this browser.
    }
  };

  register('play', () => useStore.getState().setPlaying(true));
  register('pause', () => useStore.getState().setPlaying(false));
  register('previoustrack', () => useStore.getState().previous());
  register('nexttrack', () => useStore.getState().next());
  register('stop', () => {
    useStore.getState().setPlaying(false);
    useStore.getState().seekTo(0);
  });
  register('seekbackward', (details) => {
    const state = useStore.getState();
    state.seekTo(Math.max(0, state.player.currentTime - (details.seekOffset ?? 10)));
  });
  register('seekforward', (details) => {
    const state = useStore.getState();
    state.seekTo(state.player.currentTime + (details.seekOffset ?? 10));
  });
  register('seekto', (details) => {
    if (typeof details.seekTime === 'number') useStore.getState().seekTo(details.seekTime);
  });
}

// ===== Audio element events =====

function attachAudioEvents(element: HTMLAudioElement): void {
  element.addEventListener('loadedmetadata', () => {
    loading = false;
    if (Number.isFinite(element.duration) && element.duration > 0) {
      useStore.getState().setDuration(element.duration);
    }
    if (pendingSeekTo != null) {
      const target = pendingSeekTo;
      pendingSeekTo = null;
      try {
        const max = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : target;
        element.currentTime = Math.max(0, Math.min(target, max));
        useStore.getState().setCurrentTime(element.currentTime);
        updatePositionState();
      } catch {
        // Metadata may not be seekable yet; the next seek event will apply.
      }
    }
  });

  element.addEventListener('durationchange', () => {
    if (Number.isFinite(element.duration) && element.duration > 0) {
      useStore.getState().setDuration(element.duration);
    }
  });

  element.addEventListener('canplay', () => {
    loading = false;
  });

  element.addEventListener('timeupdate', () => {
    const state = useStore.getState();
    const p = state.player;

    // A-B section loop (enforced in the engine so it keeps working across UI modes).
    if (
      p.abLoopStart != null &&
      p.abLoopEnd != null &&
      p.abLoopEnd > p.abLoopStart + 0.25 &&
      element.currentTime >= p.abLoopEnd - 0.02
    ) {
      try {
        element.currentTime = p.abLoopStart;
      } catch {
        // Ignore seek races while loading.
      }
      state.setCurrentTime(p.abLoopStart);
      updatePositionState();
      return;
    }

    // 15-second Preview Drop: pause automatically at the stop point.
    if (p.previewStopAt != null && element.currentTime >= p.previewStopAt - 0.02) {
      state.setPlaying(false);
      state.setCurrentTime(p.previewStopAt);
      updatePositionState();
      return;
    }

    if (!element.seeking) {
      state.setCurrentTime(element.currentTime);
    }
    updatePositionState();
  });

  element.addEventListener('ended', () => {
    useStore.getState().next(true);
  });

  element.addEventListener('play', () => {
    if (loading) return;
    useStore.getState().setPlaying(true);
  });

  element.addEventListener('pause', () => {
    if (loading) return;
    if (element.ended) return;
    useStore.getState().setPlaying(false);
  });

  element.addEventListener('error', () => {
    const meta = lastMeta;
    if (!meta || meta.token !== loadToken) return;

    // Subsonic servers normally send CORS headers; if not, retry the stream through our proxy.
    if (meta.usedDirect && !meta.triedProxyFallback && meta.track.audioUrl) {
      meta.triedProxyFallback = true;
      loading = true;
      element.src = proxyUrl(meta.track.audioUrl);
      element.load();
      element.volume = useStore.getState().player.muted ? 0 : useStore.getState().player.volume;
      if (useStore.getState().player.isPlaying) safePlay();
      return;
    }

    // One-time cross-provider retry (e.g. a dead SoundCloud / Audiomack /
    // YouTube stream falls through to the next source before giving up).
    const isRemote = meta.track.source !== 'local-device' && !meta.track.offline;
    if (!meta.usedDirect && !meta.triedSourceFallback && isRemote && meta.track.artist && meta.track.title) {
      meta.triedSourceFallback = true;
      loading = true;
      const knownSource = ['soundcloud', 'audiomack', 'youtube'].includes(meta.track.source)
        ? meta.track.source
        : 'soundcloud';
      void (async () => {
        const altUrl = await resolveAltSource(meta.track, knownSource);
        if (altUrl && meta.token === loadToken) {
          meta.track = { ...meta.track, audioUrl: altUrl };
          applySource(resolveApiUrl(altUrl), false, meta.token);
          return;
        }
        if (meta.token !== loadToken) return;
        loading = false;
        const state = useStore.getState();
        state.setPlaying(false);
        if (lastNotifiedToken !== meta.token) {
          lastNotifiedToken = meta.token;
          state.notify(`Could not play "${meta.track.title}". The stream may be unavailable.`, 'error');
        }
      })();
      return;
    }

    loading = false;
    const state = useStore.getState();
    state.setPlaying(false);
    if (lastNotifiedToken !== meta.token) {
      lastNotifiedToken = meta.token;
      state.notify(`Could not play "${meta.track.title}". The stream may be unavailable.`, 'error');
    }
  });
}

// ===== Store subscription =====

function handleStoreChange(state: AppState, prev: AppState): void {
  if (!audio) return;
  const player: PlayerState = state.player;
  const prevPlayer = prev.player;
  const track = player.currentTrack;
  const key = track ? `${track.id}:${player.playNonce}` : '';

  if (key !== loadedKey) {
    loadedKey = key;
    loadToken += 1;
    lastNotifiedToken = -1;
    lastMeta = null;
    updateMediaSession(track);

    if (!track) {
      loading = false;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = null;
      }
    } else {
      void loadTrack(track, loadToken);
    }
  } else if (player.isPlaying !== prevPlayer.isPlaying) {
    if (player.isPlaying) {
      if (audio.getAttribute('src')) {
        if (player.eqEnabled || player.studioPolish) applyDsp();
        safePlay();
      }
    } else {
      audio.pause();
    }
  }

  if (player.volume !== prevPlayer.volume || player.muted !== prevPlayer.muted) {
    audio.volume = player.muted ? 0 : Math.min(1, Math.max(0, player.volume));
  }

  if (player.tempo !== prevPlayer.tempo) {
    audio.playbackRate = Math.min(1.5, Math.max(0.75, player.tempo));
  }

  if (player.seekNonce !== prevPlayer.seekNonce) {
    const target = Math.min(
      player.currentTime,
      Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : player.currentTime,
    );
    pendingSeekTo = target > 0.05 ? Math.max(0, target) : null;
    try {
      audio.currentTime = Math.max(0, target);
      if (audio.readyState >= 1) pendingSeekTo = null;
    } catch {
      // Media not seekable yet; loadedmetadata applies pendingSeekTo.
    }
  }

  if (
    player.eqEnabled !== prevPlayer.eqEnabled ||
    player.eqBands !== prevPlayer.eqBands ||
    player.studioPolish !== prevPlayer.studioPolish
  ) {
    const wantsDsp = player.eqEnabled || player.studioPolish;
    // Build the graph lazily on the first enhancer toggle; transparent values bypass it instantly.
    if (wantsDsp || audioContext) applyDsp();
  }

  if (player.isPlaying !== prevPlayer.isPlaying && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = player.isPlaying ? 'playing' : 'paused';
    } catch {
      // Ignore.
    }
  }
}

// ===== Public entry point =====

/** Initializes the singleton audio engine. Safe to call multiple times. */
export function initAudioEngine(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const element = new Audio();
  element.preload = 'auto';
  (element as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  audio = element;

  const initial = useStore.getState().player;
  element.volume = initial.muted ? 0 : Math.min(1, Math.max(0, initial.volume));
  element.playbackRate = initial.tempo;

  attachAudioEvents(element);
  setupMediaSession();

  useStore.subscribe((state, prev) => handleStoreChange(state, prev));

  // Load a persisted track paused so the player bar shows artwork/duration and play works immediately.
  const snapshot = useStore.getState();
  loadedKey = '';
  handleStoreChange(snapshot, snapshot);
}
