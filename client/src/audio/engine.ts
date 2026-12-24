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
 * Sing (vocal reducer) mode re-routes the preamp through a frequency-selective
 * karaoke chain: L/R splitter -> L+R center bed -> [250 Hz lowshelf sub-bass
 * & kick bed || -18 dB peaking cut at 1200 Hz (vocal band)] -> stereo merger ->
 * compressor. Bass and drums stay full; center vocals are ducked; mono
 * sources are never muted.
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
import { getCrossfadeSeconds } from '../utils/playback';
import { isStandaloneMode, resolveStandaloneStreamUrl } from '../api/standalone';

const EQ_BANDS: Array<{ key: Exclude<keyof BandSettings, 'preamp'>; freq: number; type: BiquadFilterType }> = [
  { key: 'sixtyHz', freq: 60, type: 'lowshelf' },
  { key: 'twoThirtyHz', freq: 230, type: 'peaking' },
  { key: 'nineTenHz', freq: 910, type: 'peaking' },
  { key: 'threeSixKHz', freq: 3600, type: 'peaking' },
  { key: 'fourteenKHz', freq: 14000, type: 'highshelf' },
];

/**
 * Frequency-selective "Sing" (karaoke) chain.
 *
 * A full-spectrum L-R phase cancel mutes mono tracks (L == R) and kills
 * center-panned sub-bass, so the vocal reducer works on the L+R center bed
 * instead: a 250 Hz lowshelf keeps 808s/kicks at full gain in parallel with
 * a -18 dB peaking cut at 1200 Hz (the center of the 300 Hz - 3.5 kHz vocal
 * band). Mono sources still reduce vocals without muting the track.
 */
interface KaraokeChain {
  splitter: ChannelSplitterNode;
  subBass: BiquadFilterNode;
  tail: BiquadFilterNode;
}

interface LoadMeta {
  token: number;
  track: Track;
  usedDirect: boolean;
  triedProxyFallback: boolean;
  triedSourceFallback: boolean;
}

let audio: HTMLAudioElement | null = null;
let deckB: HTMLAudioElement | null = null;
let deckBObjectUrl: string | null = null;
const elementSources = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();
let audioContext: AudioContext | null = null;
let preampNode: GainNode | null = null;
let compressorNode: DynamicsCompressorNode | null = null;
let lowShelfNode: BiquadFilterNode | null = null;
let filterNodes: BiquadFilterNode[] = [];
let karaokeChain: KaraokeChain | null = null;
let pendingSeekTo: number | null = null;
let currentObjectUrl: string | null = null;
let initialized = false;
let loading = false;
let loadToken = 0;
let loadedKey = '';
let lastNotifiedToken = -1;
let lastMeta: LoadMeta | null = null;

// ===== Dual-deck crossfade state =====

let crossfadeActive = false;
let crossfadeSeq = 0;
let crossfadeTimer: ReturnType<typeof setInterval> | null = null;
let crossfadeNextTrack: Track | null = null;
let crossfadeStartedAt = 0;
let crossfadeDurationMs = 0;
let crossfadeTargetVolume = 1;
let suppressLoadKey = '';
let handoffPausing = false;

// ===== Listening-time clock =====

let statsTrack: Track | null = null;
let statsLastMediaTime = 0;
let statsPendingSeconds = 0;

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

// ===== Web Audio 5-band EQ + preamp =====

function connectElementToGraph(element: HTMLAudioElement): void {
  if (!audioContext || !preampNode) return;
  if (elementSources.has(element)) return;
  const source = audioContext.createMediaElementSource(element);
  source.connect(preampNode);
  elementSources.set(element, source);
}

function ensureAudioGraph(): boolean {
  if (audioContext) return true;
  if (!audio) return false;

  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return false;

  try {
    const ctx = new Ctor();
    const preamp = ctx.createGain();
    preamp.gain.value = 1;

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

    // Frequency-selective Sing / karaoke vocal reducer. Built in its own
    // try/catch: if any Web Audio node throws, the dry stereo bypass path
    // (source -> preamp -> compressor -> EQ -> destination) above stays
    // connected and Sing simply stays in bypass instead of muting the track.
    try {
      const splitter = ctx.createChannelSplitter(2);
      const merger = ctx.createChannelMerger(2);
      const leftGain = ctx.createGain();
      const rightGain = ctx.createGain();
      const centerBed = ctx.createGain();
      leftGain.gain.value = 1;
      rightGain.gain.value = 1;
      // L + R: the center-panned bed (vocals, lead). Mono sources (channel
      // count < 2) still pass through un-muted: the second splitter input is
      // silent, so the bed degrades to the mono signal itself.
      splitter.connect(leftGain, 0);
      splitter.connect(rightGain, 1);
      leftGain.connect(centerBed);
      rightGain.connect(centerBed);
      // Sub-bass & kick bed: full-gain lowpass below 250 Hz so 808s and drum
      // transients stay loud and punchy even while the vocal band is cut.
      const subBass = ctx.createBiquadFilter();
      subBass.type = 'lowshelf';
      subBass.frequency.value = 250;
      subBass.Q.value = 0.7;
      subBass.gain.value = 0; // 0 dB
      // Tail: -18 dB peaking cut at 1200 Hz - the center of the 300 Hz -
      // 3.5 kHz vocal band. Reduces center vocals without removing them.
      const tail = ctx.createBiquadFilter();
      tail.type = 'peaking';
      tail.frequency.value = 1200;
      tail.Q.value = 0.7;
      tail.gain.value = -18;
      centerBed.connect(subBass);
      centerBed.connect(tail);
      subBass.connect(merger, 0, 0);
      tail.connect(merger, 0, 0);
      subBass.connect(merger, 0, 1);
      tail.connect(merger, 0, 1);
      merger.connect(compressor);
      karaokeChain = { splitter, subBass, tail };
    } catch (error) {
      console.warn('[engine] Karaoke vocal chain unavailable; Sing stays in bypass:', error);
      karaokeChain = null;
    }

    // Route every deck through the shared preamp (bypass path by default).
    preamp.disconnect();
    preamp.connect(compressor);
    connectElementToGraph(audio);
    if (deckB) connectElementToGraph(deckB);
    return true;
  } catch (error) {
    console.warn('[engine] Web Audio graph unavailable, continuing without EQ:', error);
    audioContext = null;
    preampNode = null;
    compressorNode = null;
    lowShelfNode = null;
    filterNodes = [];
    karaokeChain = null;
    return false;
  }
}

/** Rewires preamp -> compressor directly (bypass) or through the Sing vocal reducer. */
function routePreamp(vocal: boolean): void {
  if (!preampNode) return;
  try {
    preampNode.disconnect();
  } catch {
    // Already disconnected.
  }
  if (vocal && karaokeChain) {
    preampNode.connect(karaokeChain.splitter);
  } else if (compressorNode) {
    // Bypass safety: whenever the karaoke chain is missing (node build
    // failure or channel layout issues) the normal stereo dry path
    // (source -> preamp -> compressor -> destination) stays connected.
    preampNode.connect(compressorNode);
  }
}

/**
 * Ensures the shared AudioContext exists and is running. Called on Sing-mode
 * toggles: a suspended context after a toggle click would mute the new DSP
 * chain even though the routing is correct.
 */
export async function resumeAudioContext(): Promise<void> {
  try {
    if (!audioContext && audio) ensureAudioGraph();
    if (audioContext && audioContext.state === 'suspended') await audioContext.resume();
  } catch (error) {
    console.warn('[engine] AudioContext resume failed:', error);
  }
}

function applyDsp(): void {
  const state = useStore.getState();
  const { eqEnabled, eqBands, studioPolish, vocalReducer } = state.player;
  const wantsDsp = eqEnabled || studioPolish || vocalReducer;

  if (wantsDsp && !audioContext) {
    if (!ensureAudioGraph()) {
      if (eqEnabled) state.setEQEnabled(false);
      if (studioPolish) state.setStudioPolish(false);
      // Hardware-style bypass when Web Audio nodes can't be created (e.g. CORS-tainted media).
      if (vocalReducer) {
        state.setVocalReducer(false);
        state.notify('Vocal Reducer is unavailable for this stream. Playing the original mix.', 'info');
      } else {
        state.notify('Web Audio enhancers are not supported in this browser.', 'error');
      }
      return;
    }
  }
  if (!audioContext) return;

  // Sing mode was requested but the karaoke node graph is missing (build
  // threw or the context failed): keep the dry path and fall back once.
  if (vocalReducer && !karaokeChain) {
    state.setVocalReducer(false);
    state.notify('Vocal Reducer is unavailable in this browser. Playing the original mix.', 'info');
  }

  if (wantsDsp && audioContext.state === 'suspended') {
    void audioContext.resume().catch(() => undefined);
  }
  routePreamp(vocalReducer);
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
/** Converts a resolver payload into a Track so it can be stream-resolved on-device. */
function payloadToEngineTrack(
  base: Track,
  payload: { source?: string; sourceId?: string; id?: string; audioUrl?: string; streamUrl?: string; shareUrl?: string },
): Track {
  const source = payload.source || base.source;
  const sourceId = payload.sourceId || (payload.id || '').replace(/^[a-z-]+:/, '') || base.sourceId;
  return {
    ...base,
    id: payload.id || `${source}:${sourceId}`,
    source: source as Track['source'],
    sourceId,
    audioUrl: payload.audioUrl || payload.streamUrl || '',
    streamUrl: payload.streamUrl || payload.audioUrl,
    shareUrl: payload.shareUrl || base.shareUrl,
  };
}

/** Resolves any track to a directly playable HTTPS URL entirely on-device. */
async function resolveStandaloneTrackUrl(track: Track): Promise<string | null> {
  if (track.source === 'local-device') return null;
  try {
    const direct = await resolveStandaloneStreamUrl(track);
    if (direct) return direct;
  } catch {
    // Fall through to a metadata-driven search on-device.
  }
  if (!track.artist || !track.title) return null;
  try {
    const params = new URLSearchParams();
    params.set('artist', track.artist);
    params.set('title', track.title);
    if (track.album) params.set('album', track.album);
    if (track.duration > 0) params.set('duration', String(track.duration));
    if (track.source === 'soundcloud' || track.source === 'audiomack' || track.source === 'youtube') {
      params.set('excludeSource', track.source);
    }
    const data = await apiJson<{
      matched?: boolean;
      track?: { source?: string; sourceId?: string; id?: string; audioUrl?: string; streamUrl?: string; shareUrl?: string };
    }>(`/api/stream/resolve?${params.toString()}`, { timeoutMs: 25000 });
    if (!data.matched || !data.track) return null;
    const candidate = payloadToEngineTrack(track, data.track);
    return await resolveStandaloneStreamUrl(candidate);
  } catch {
    return null;
  }
}

async function resolveFallbackStream(track: Track): Promise<string | null> {
  if (track.source === 'local-device') return null;

  if (isStandaloneMode()) return resolveStandaloneTrackUrl(track);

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
    const data = await apiJson<{
      matched?: boolean;
      track?: { source?: string; sourceId?: string; id?: string; audioUrl?: string; streamUrl?: string; shareUrl?: string };
    }>(`/api/stream/resolve?${params.toString()}`, { timeoutMs: 25000 });
    if (!data.matched || !data.track) return null;
    if (isStandaloneMode()) {
      const candidate = payloadToEngineTrack(track, data.track);
      return await resolveStandaloneStreamUrl(candidate);
    }
    const url = data.track.audioUrl || data.track.streamUrl;
    if (!url) return null;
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

    // ---- Standalone on-device resolver path ----
    if (isStandaloneMode()) {
      const direct = await resolveStandaloneTrackUrl(track);
      if (token !== loadToken) return;
      if (!direct) {
        throw new Error(`Could not find a playable stream for "${track.title}".`);
      }
      lastMeta = { token, track, usedDirect: true, triedProxyFallback: true, triedSourceFallback: false };
      // Direct CDN streams (SoundCloud/Audiomack/YouTube) do not send CORS
      // headers, so load them without crossOrigin for reliable native playback.
      applySource(direct, false, token);
      return;
    }

    // ---- Original server‑side path (unchanged) ----
    if (isSubsonic) {
      applySource(activeAudioUrl, true, token);
    } else if (isSoundCloud || isAudiomack) {
      // Same-origin API stream (progressive MP3/M4A or stitched fMP4) with Range support.
      const resolved = resolveApiUrl(activeAudioUrl);
      // CORS-clean load: if the proxy ever redirects to a CDN, the media
      // element keeps its crossorigin attribute and Web Audio stays live.
      applySource(resolved, true, token);
    } else if (/^\/api\//.test(activeAudioUrl) || /^https?:\/\/[^/]+\/api\//i.test(activeAudioUrl)) {
      // Proxied /api/ streams: keep the media element CORS-clean so Web
      // Audio (EQ / Sing) is never silenced by a tainted source.
      applySource(resolveApiUrl(activeAudioUrl), true, token);
    } else {
      applySource(proxyUrl(activeAudioUrl), true, token);
    }
  } catch (error) {
    if (token !== loadToken) return;
    loading = false;
    const state = useStore.getState();
    state.setPlaying(false);
    state.notify(error instanceof Error ? error.message : 'Could not play this track.', 'error');
  }
}

// ===== Listening stats clock =====

function flushListeningStats(): void {
  if (statsTrack && statsPendingSeconds > 0.25) {
    const seconds = Math.round(statsPendingSeconds * 10) / 10;
    statsPendingSeconds = 0;
    useStore.getState().addListeningTime(statsTrack, seconds);
  }
  statsPendingSeconds = 0;
}

// ===== Dual-deck crossfade =====

function targetVolume(): number {
  const player = useStore.getState().player;
  return player.muted ? 0 : Math.min(1, Math.max(0, player.volume));
}

function clearCrossfadeTimer(): void {
  if (crossfadeTimer) {
    clearInterval(crossfadeTimer);
    crossfadeTimer = null;
  }
}

function revokeDeckBUrl(): void {
  if (deckBObjectUrl) {
    URL.revokeObjectURL(deckBObjectUrl);
    deckBObjectUrl = null;
  }
}

function stopDeckB(): void {
  if (!deckB) return;
  try {
    deckB.pause();
  } catch {
    // Ignore pause races.
  }
  try {
    deckB.removeAttribute('src');
    deckB.load();
  } catch {
    // Ignore unload races.
  }
  revokeDeckBUrl();
}

function abortCrossfade(): void {
  crossfadeSeq += 1;
  clearCrossfadeTimer();
  crossfadeActive = false;
  crossfadeNextTrack = null;
  if (deckB) {
    try {
      deckB.pause();
      deckB.volume = targetVolume();
    } catch {
      // Ignore.
    }
  }
  if (audio) audio.volume = targetVolume();
}

function ensureDeckB(): HTMLAudioElement | null {
  if (deckB) return deckB;
  if (typeof window === 'undefined') return null;
  const element = new Audio();
  element.preload = 'auto';
  (element as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  deckB = element;
  attachAudioEvents(element);
  if (audioContext) {
    try {
      connectElementToGraph(element);
    } catch {
      // Deck B stays unprocessed; crossfade still works.
    }
  }
  return element;
}

/** Loads and starts the upcoming deck at volume 0, then ramps both decks. */
function startCrossfade(seconds: number, nextTrack: Track): void {
  if (crossfadeActive || !audio) return;
  const incoming = ensureDeckB();
  if (!incoming) return;
  if (document.hidden) return; // iOS 15.8 background audio: fall back to gapless normal transition.

  crossfadeActive = true;
  const seq = ++crossfadeSeq;
  crossfadeNextTrack = nextTrack;
  const outgoing = audio;
  crossfadeTargetVolume = targetVolume();

  void (async () => {
    const resolved = await resolveCrossfadeSource(nextTrack);
    if (seq !== crossfadeSeq || !crossfadeActive) {
      if (resolved?.src.startsWith('blob:')) URL.revokeObjectURL(resolved.src);
      return;
    }
    if (!resolved || document.hidden) {
      if (resolved?.src.startsWith('blob:')) URL.revokeObjectURL(resolved.src);
      crossfadeActive = false;
      crossfadeNextTrack = null;
      return;
    }

    revokeDeckBUrl();
    if (resolved.src.startsWith('blob:')) deckBObjectUrl = resolved.src;
    if (resolved.crossOrigin) {
      incoming.crossOrigin = 'anonymous';
    } else {
      incoming.removeAttribute('crossorigin');
    }
    incoming.src = resolved.src;
    incoming.volume = 0;
    incoming.playbackRate = outgoing.playbackRate;
    incoming.load();
    try {
      await incoming.play();
    } catch (error) {
      if (seq === crossfadeSeq && crossfadeActive && !(error instanceof DOMException && error.name === 'AbortError')) {
        crossfadeActive = false;
        crossfadeNextTrack = null;
        stopDeckB();
      }
      return;
    }
    if (seq !== crossfadeSeq || !crossfadeActive) return;

    crossfadeStartedAt = performance.now();
    crossfadeDurationMs = Math.max(400, seconds * 1000);
    clearCrossfadeTimer();
    crossfadeTimer = setInterval(() => tickCrossfade(seq), 40);
  })();
}

function tickCrossfade(seq: number): void {
  if (seq !== crossfadeSeq || !crossfadeActive || !audio || !deckB) return;
  const t = Math.min(1, Math.max(0, (performance.now() - crossfadeStartedAt) / crossfadeDurationMs));
  const target = crossfadeTargetVolume;
  audio.volume = Math.max(0, Math.min(1, target * Math.cos((t * Math.PI) / 2)));
  deckB.volume = Math.max(0, Math.min(1, target * Math.sin((t * Math.PI) / 2)));
  if (t >= 1 || audio.ended) completeHandoff();
}

/** Swaps the incoming deck into the primary slot once the fade finishes. */
function completeHandoff(): void {
  if (!crossfadeActive || !audio || !deckB) {
    crossfadeActive = false;
    clearCrossfadeTimer();
    return;
  }
  const nextTrack = crossfadeNextTrack;
  const outgoing = audio;
  const incoming = deckB;
  clearCrossfadeTimer();
  crossfadeSeq += 1;
  crossfadeActive = false;
  crossfadeNextTrack = null;
  if (!nextTrack) return;

  flushListeningStats();
  const target = crossfadeTargetVolume;
  incoming.volume = target;

  // Silence the outgoing deck before swapping so its pause event is ignored.
  handoffPausing = true;
  try {
    outgoing.pause();
  } catch {
    // Ignore.
  }
  handoffPausing = false;
  try {
    outgoing.currentTime = 0;
  } catch {
    // Ignore.
  }
  outgoing.volume = target;

  audio = incoming;
  deckB = outgoing;
  if (deckBObjectUrl) {
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = deckBObjectUrl;
    deckBObjectUrl = null;
  }
  loading = false;
  pendingSeekTo = null;

  const before = useStore.getState();
  const expectedKey = `${nextTrack.id}:${before.player.playNonce + 1}`;
  suppressLoadKey = expectedKey;
  statsTrack = nextTrack;
  statsLastMediaTime = incoming.currentTime;
  statsPendingSeconds = 0;

  // Advance store without reloading: the incoming deck is already playing.
  before.next(true);
  const after = useStore.getState();
  const actualKey = after.player.currentTrack
    ? `${after.player.currentTrack.id}:${after.player.playNonce}`
    : '';
  if (actualKey !== expectedKey) {
    suppressLoadKey = '';
    loadedKey = '';
    handleStoreChange(after, after);
    return;
  }
  lastMeta = {
    token: loadToken,
    track: nextTrack,
    usedDirect: false,
    triedProxyFallback: false,
    triedSourceFallback: false,
  };
  if (after.player.isPlaying && incoming.paused) safePlay();
}

function predictCrossfadeNextTrack(state: AppState): Track | null {
  const { queue, queueIndex, shuffle, repeat, previewStopAt, abLoopStart } = state.player;
  if (!queue.length || previewStopAt != null || abLoopStart != null) return null;
  if (shuffle || repeat === 'one') return null;
  if (queueIndex + 1 < queue.length) return queue[queueIndex + 1] ?? null;
  if (repeat === 'all') return queue[0] ?? null;
  return null;
}

async function resolveCrossfadeSource(
  track: Track,
): Promise<{ src: string; crossOrigin: boolean } | null> {
  try {
    const isLocalOrCached = track.source === 'local-device' || Boolean(track.offline);
    if (isLocalOrCached) {
      const stored = await getAudioBlob(track.id);
      if (stored) return { src: URL.createObjectURL(stored.blob), crossOrigin: false };
      if (!track.audioUrl) return null;
    }
    let audioUrl = track.audioUrl;
    if (!audioUrl) {
      audioUrl = (await resolveFallbackStream(track)) ?? undefined;
      if (!audioUrl) return null;
    }
    const isSubsonic = track.source === 'subsonic' || track.source === 'navidrome';
    if (isSubsonic) return { src: audioUrl, crossOrigin: true };
    if (track.source === 'soundcloud' || track.source === 'audiomack') {
      const resolved = resolveApiUrl(audioUrl);
      const crossOrigin = /^https?:\/\//i.test(resolved) && !resolved.startsWith(window.location.origin);
      return { src: resolved, crossOrigin };
    }
    if (/^\/api\//.test(audioUrl) || /^https?:\/\/[^/]+\/api\//i.test(audioUrl)) {
      return { src: resolveApiUrl(audioUrl), crossOrigin: true };
    }
    return { src: proxyUrl(audioUrl), crossOrigin: true };
  } catch {
    return null;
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
        album: track.album || 'Single',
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
    if (element !== audio) return;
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
    if (element !== audio) return;
    if (Number.isFinite(element.duration) && element.duration > 0) {
      useStore.getState().setDuration(element.duration);
    }
  });

  element.addEventListener('canplay', () => {
    if (element !== audio) return;
    loading = false;
  });

  element.addEventListener('timeupdate', () => {
    if (element !== audio) return;
    const state = useStore.getState();
    const p = state.player;

    // Accumulate real listening time for the Replay stats dashboard.
    if (!element.seeking && p.isPlaying && statsTrack) {
      const delta = element.currentTime - statsLastMediaTime;
      if (delta > 0 && delta < 2.5) {
        statsPendingSeconds += delta;
        if (statsPendingSeconds >= 5) flushListeningStats();
      }
      statsLastMediaTime = element.currentTime;
    } else if (element.seeking) {
      statsLastMediaTime = element.currentTime;
    }

    // Dual-deck crossfade: start blending the predicted next track just before the end.
    const crossfadeSeconds = getCrossfadeSeconds();
    if (
      crossfadeSeconds > 0 &&
      !crossfadeActive &&
      !document.hidden &&
      !element.paused &&
      Number.isFinite(element.duration) &&
      element.duration > 0
    ) {
      const remaining = element.duration - element.currentTime;
      const nextTrack = predictCrossfadeNextTrack(state);
      if (nextTrack && remaining <= crossfadeSeconds && remaining > 0.3) {
        startCrossfade(Math.min(crossfadeSeconds, Math.max(0.4, remaining)), nextTrack);
      }
    }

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
    if (element === audio) {
      if (crossfadeActive) {
        completeHandoff();
        return;
      }
      useStore.getState().next(true);
      return;
    }
    if (crossfadeActive && element === deckB) completeHandoff();
  });

  element.addEventListener('play', () => {
    if (element !== audio) return;
    if (loading) return;
    useStore.getState().setPlaying(true);
  });

  element.addEventListener('pause', () => {
    if (element !== audio) return;
    if (handoffPausing) return;
    if (loading) return;
    if (element.ended) return;
    flushListeningStats();
    useStore.getState().setPlaying(false);
  });

  element.addEventListener('error', () => {
    if (element !== audio) return;
    const meta = lastMeta;
    if (!meta || meta.token !== loadToken) return;

    // Standalone: never touch the server proxy; retry once via another source.
    if (isStandaloneMode()) {
      const isRemote = meta.track.source !== 'local-device' && !meta.track.offline;
      if (!meta.triedSourceFallback && isRemote && meta.track.artist && meta.track.title) {
        meta.triedSourceFallback = true;
        loading = true;
        const knownSource = ['soundcloud', 'audiomack', 'youtube'].includes(meta.track.source)
          ? meta.track.source
          : 'soundcloud';
        void (async () => {
          const altUrl = await resolveAltSource(meta.track, knownSource);
          if (altUrl && meta.token === loadToken) {
            meta.track = { ...meta.track, audioUrl: altUrl };
            applySource(altUrl, false, meta.token);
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
      return;
    }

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
          applySource(resolveApiUrl(altUrl), true, meta.token);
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

    // Crossfade handoff: the incoming deck is already playing the new track,
    // so skip the normal reload path entirely.
    if (suppressLoadKey && key === suppressLoadKey) {
      suppressLoadKey = '';
      statsTrack = track;
      statsLastMediaTime = audio.currentTime;
      statsPendingSeconds = 0;
      updateMediaSession(track);
      if (track && player.isPlaying) useStore.getState().recordPlay(track);
      return;
    }

    if (crossfadeActive) abortCrossfade();
    flushListeningStats();
    statsTrack = track;
    statsLastMediaTime = 0;
    statsPendingSeconds = 0;
    updateMediaSession(track);
    if (track && player.isPlaying) useStore.getState().recordPlay(track);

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
        if (player.eqEnabled || player.studioPolish || player.vocalReducer) applyDsp();
        safePlay();
      }
    } else {
      flushListeningStats();
      if (crossfadeActive) abortCrossfade();
      audio.pause();
    }
  }

  if (player.volume !== prevPlayer.volume || player.muted !== prevPlayer.muted) {
    if (!crossfadeActive) {
      audio.volume = player.muted ? 0 : Math.min(1, Math.max(0, player.volume));
    }
    if (deckB) deckB.playbackRate = audio.playbackRate;
  }

  if (player.tempo !== prevPlayer.tempo) {
    audio.playbackRate = Math.min(1.5, Math.max(0.75, player.tempo));
    if (deckB) deckB.playbackRate = audio.playbackRate;
  }

  if (player.seekNonce !== prevPlayer.seekNonce) {
    if (crossfadeActive) abortCrossfade();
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
    player.studioPolish !== prevPlayer.studioPolish ||
    player.vocalReducer !== prevPlayer.vocalReducer
  ) {
    const wantsDsp = player.eqEnabled || player.studioPolish || player.vocalReducer;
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
  // CORS-clean by default: applySource() still toggles this per source
  // (local/cached blob URLs drop it again), but every proxied /api/ stream
  // loads with crossOrigin='anonymous' so Web Audio is never tainted.
  element.crossOrigin = 'anonymous';
  (element as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  audio = element;

  const initial = useStore.getState().player;
  element.volume = initial.muted ? 0 : Math.min(1, Math.max(0, initial.volume));
  element.playbackRate = initial.tempo;

  attachAudioEvents(element);
  setupMediaSession();

  useStore.subscribe((state, prev) => handleStoreChange(state, prev));

  if (typeof window !== 'undefined') {
    // Pause/stop crossfade work when the tab is backgrounded (iOS keeps native
    // gapless playback on the single primary deck instead of Web Audio ramps).
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && crossfadeActive) abortCrossfade();
      if (document.hidden) {
        statsPendingSeconds = 0;
      }
    });
    window.addEventListener('pagehide', () => {
      flushListeningStats();
    });
  }

  // Load a persisted track paused so the player bar shows artwork/duration and play works immediately.
  const snapshot = useStore.getState();
  loadedKey = '';
  handleStoreChange(snapshot, snapshot);
}
