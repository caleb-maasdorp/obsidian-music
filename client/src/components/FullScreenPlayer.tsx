import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ChevronDown,
  CloudDownload,
  Disc3,
  Download,
  Heart,
  Loader2,
  Mic2,
  MonitorPlay,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiJson, getErrorMessage, proxyUrl } from '../api/base';
import { useDownloadTrack, useOfflineCacheTrack, useTrackLyrics } from '../hooks';
import { useStore } from '../store';
import type { LyricsData, Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { setCachedLyrics } from '../utils/idb';
import { lyricsCacheKey, parseLrc } from '../utils/lyrics';
import { Cover, EqBars, IconButton } from './common';
import { LyricsSourceNote, LyricsView } from './LyricsView';

type FsMode = 'visuals' | 'lyrics' | 'video';

interface LrclibRow {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string;
  syncedLyrics: string;
}

function fallbackPalette(seed: string): string[] {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  const base = hash % 360;
  return [
    `hsl(${base} 78% 55%)`,
    `hsl(${(base + 48) % 360} 72% 46%)`,
    `hsl(${(base + 140) % 360} 70% 50%)`,
    `hsl(${(base + 220) % 360} 65% 45%)`,
  ];
}

/** Samples dominant cover colors on a tiny canvas; falls back to a deterministic palette. */
function extractPalette(coverUrl: string | undefined, seed: string): Promise<string[]> {
  const fallback = fallbackPalette(seed);
  if (!coverUrl || typeof window === 'undefined') return Promise.resolve(fallback);
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (palette: string[]) => {
      if (settled) return;
      settled = true;
      resolve(palette);
    };
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext('2d');
        if (!context) {
          finish(fallback);
          return;
        }
        context.drawImage(image, 0, 0, size, size);
        const { data } = context.getImageData(0, 0, size, size);
        const buckets = new Map<string, { r: number; g: number; b: number; count: number; vibrancy: number }>();
        for (let index = 0; index < data.length; index += 4) {
          const r = data[index];
          const g = data[index + 1];
          const b = data[index + 2];
          const alpha = data[index + 3];
          if (alpha < 128) continue;
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const vibrancy = max - min;
          const key = `${Math.round(r / 48)}-${Math.round(g / 48)}-${Math.round(b / 48)}`;
          const current = buckets.get(key);
          if (current) {
            current.r += r;
            current.g += g;
            current.b += b;
            current.count += 1;
            current.vibrancy += vibrancy;
          } else {
            buckets.set(key, { r, g, b, count: 1, vibrancy });
          }
        }
        const sorted = Array.from(buckets.values())
          .map((bucket) => ({
            r: Math.round(bucket.r / bucket.count),
            g: Math.round(bucket.g / bucket.count),
            b: Math.round(bucket.b / bucket.count),
            score: bucket.count * (1 + (bucket.vibrancy / bucket.count / 255) * 2.2),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 4)
          .map((color) => `rgb(${color.r}, ${color.g}, ${color.b})`);
        finish(sorted.length > 0 ? [...sorted, ...fallback].slice(0, 4) : fallback);
      } catch {
        finish(fallback);
      }
    };
    image.onerror = () => finish(fallback);
    try {
      image.src = /^https?:\/\//i.test(coverUrl) ? proxyUrl(coverUrl) : coverUrl;
    } catch {
      finish(fallback);
    }
    window.setTimeout(() => finish(fallback), 4000);
  });
}

function buildLyricsFromRow(row: LrclibRow): LyricsData | null {
  const now = Date.now();
  if (row.syncedLyrics) {
    const lines = parseLrc(row.syncedLyrics);
    if (lines.length > 0) {
      return { type: 'lrc', text: row.syncedLyrics, lines, lastUpdated: now, source: 'manual' };
    }
  }
  if (row.plainLyrics?.trim()) {
    return { type: 'plain', text: row.plainLyrics, lastUpdated: now, source: 'manual' };
  }
  if (row.instrumental) {
    return { type: 'plain', text: 'Instrumental track - no lyrics.', lastUpdated: now, source: 'manual' };
  }
  return null;
}

export function FullScreenPlayer() {
  const open = useStore((state) => state.player.showFullScreen);
  const player = useStore((state) => state.player);
  const likedIds = useStore((state) => state.likedIds);
  const setShowFullScreen = useStore((state) => state.setShowFullScreen);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const togglePlay = useStore((state) => state.togglePlay);
  const setPlaying = useStore((state) => state.setPlaying);
  const next = useStore((state) => state.next);
  const previous = useStore((state) => state.previous);
  const seekTo = useStore((state) => state.seekTo);
  const setVolume = useStore((state) => state.setVolume);
  const toggleMute = useStore((state) => state.toggleMute);
  const toggleShuffle = useStore((state) => state.toggleShuffle);
  const cycleRepeat = useStore((state) => state.cycleRepeat);
  const toggleLike = useStore((state) => state.toggleLike);
  const updateTrack = useStore((state) => state.updateTrack);
  const notify = useStore((state) => state.notify);

  const [mode, setMode] = useState<FsMode>('visuals');
  const [palette, setPalette] = useState<string[]>(() => fallbackPalette('obsidian'));
  const track = player.currentTrack;
  const lyricsEnabled = open && Boolean(track) && mode === 'lyrics';
  const { status, lyrics } = useTrackLyrics(lyricsEnabled ? track : null);
  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  // Lyrics modals
  const [modal, setModal] = useState<'none' | 'search' | 'custom'>('none');
  const [manualTrack, setManualTrack] = useState('');
  const [manualArtist, setManualArtist] = useState('');
  const [manualAlbum, setManualAlbum] = useState('');
  const [manualResults, setManualResults] = useState<LrclibRow[]>([]);
  const [manualLoading, setManualLoading] = useState(false);
  const [manualSearched, setManualSearched] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  // Music video
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  // Reset to Visuals whenever the player opens for a different track.
  useEffect(() => {
    if (open) {
      setMode('visuals');
      setModal('none');
    }
  }, [open, track?.id]);

  // Extract dominant colors from the album art.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const seed = track ? `${track.title} ${track.artist}` : 'obsidian';
    setPalette(fallbackPalette(seed));
    void extractPalette(track?.coverArt, seed).then((colors) => {
      if (!cancelled) setPalette(colors);
    });
    return () => {
      cancelled = true;
    };
  }, [open, track?.coverArt, track?.title, track?.artist]);

  // Escape closes the full-screen player or the active modal.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (modal !== 'none') setModal('none');
      else setShowFullScreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, modal, setShowFullScreen]);

  // Pause audio + resolve the official music video when entering Video mode.
  const videoQuery = track ? `${track.artist} ${track.title} Official Music Video` : '';
  useEffect(() => {
    if (!open || mode !== 'video' || !track) return;
    setPlaying(false);
    let cancelled = false;
    setVideoLoading(true);
    setVideoId(null);
    setVideoError(null);
    const query = `${track.artist} ${track.title} Official Music Video`;
    apiJson<{ tracks?: Array<{ sourceId?: string; id?: string }> }>(
      `/api/youtube/search?q=${encodeURIComponent(query)}&limit=5`,
      { timeoutMs: 25000 },
    )
      .then((data) => {
        if (cancelled) return;
        const first = (data.tracks ?? [])
          .map((item) => (item.sourceId || item.id || '').replace(/^youtube:/, ''))
          .find((id) => Boolean(id));
        if (first) setVideoId(first);
        else setVideoError('No music video found for this track.');
      })
      .catch((error: unknown) => {
        if (!cancelled) setVideoError(getErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setVideoLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, track, setPlaying]);

  const saveLyricsForTrack = useCallback(
    async (target: Track, data: LyricsData, message: string) => {
      try {
        await setCachedLyrics(lyricsCacheKey(target), data);
      } catch {
        // IndexedDB cache is best-effort; the track store still receives the lyrics.
      }
      updateTrack(target.id, { lyrics: data });
      notify(message, 'success');
    },
    [notify, updateTrack],
  );

  const openManualSearch = () => {
    if (!track) return;
    setManualTrack(track.title);
    setManualArtist(track.artist);
    setManualAlbum(track.album && track.album !== 'Unknown Album' ? track.album : '');
    setManualResults([]);
    setManualSearched(false);
    setManualError(null);
    setModal('search');
  };

  const handleManualSearch = async () => {
    if (!manualTrack.trim() && !manualArtist.trim()) {
      setManualError('Enter a track name or artist.');
      return;
    }
    setManualLoading(true);
    setManualError(null);
    setManualSearched(false);
    try {
      const params = new URLSearchParams();
      if (manualTrack.trim()) params.set('track', manualTrack.trim());
      if (manualArtist.trim()) params.set('artist', manualArtist.trim());
      if (manualAlbum.trim()) params.set('album', manualAlbum.trim());
      if (track?.duration && track.duration > 0) params.set('duration', String(Math.round(track.duration)));
      const data = await apiJson<{ results?: LrclibRow[] }>(`/api/lrclib/search?${params.toString()}`, {
        timeoutMs: 20000,
      });
      setManualResults(data.results ?? []);
      setManualSearched(true);
    } catch (error) {
      setManualError(getErrorMessage(error));
    } finally {
      setManualLoading(false);
    }
  };

  const useManualRow = async (row: LrclibRow) => {
    if (!track) return;
    const data = buildLyricsFromRow(row);
    if (!data) {
      setManualError('That result has no lyrics text.');
      return;
    }
    await saveLyricsForTrack(track, data, `Lyrics loaded for "${track.title}".`);
    setModal('none');
  };

  const openCustomLyrics = () => {
    setCustomText(lyrics?.text ?? track?.lyrics?.text ?? '');
    setCustomError(null);
    setModal('custom');
  };

  const handleSaveCustomLyrics = async () => {
    if (!track) return;
    const text = customText.trim();
    if (!text) {
      setCustomError('Paste or write some lyrics first.');
      return;
    }
    const parsed = parseLrc(text);
    const data: LyricsData =
      parsed.length > 0
        ? { type: 'lrc', text, lines: parsed, lastUpdated: Date.now(), source: 'manual' }
        : { type: 'plain', text, lastUpdated: Date.now(), source: 'manual' };
    await saveLyricsForTrack(track, data, `Custom lyrics saved for "${track.title}".`);
    setModal('none');
  };

  const switchMode = (nextMode: FsMode) => {
    if (nextMode === 'video') setPlaying(false);
    setMode(nextMode);
  };

  const colorA = palette[0] ?? 'rgb(16, 185, 129)';
  const colorB = palette[1] ?? 'rgb(59, 130, 246)';
  const colorC = palette[2] ?? 'rgb(168, 85, 247)';
  const colorD = palette[3] ?? 'rgb(244, 63, 94)';

  const orbStyle = useMemo(
    () => ({
      a: { backgroundColor: colorA } as CSSProperties,
      b: { backgroundColor: colorB } as CSSProperties,
      c: { backgroundColor: colorC } as CSSProperties,
      d: { backgroundColor: colorD } as CSSProperties,
    }),
    [colorA, colorB, colorC, colorD],
  );

  if (!open) return null;

  const duration = player.duration > 0 ? player.duration : track?.duration ?? 0;
  const progress = duration > 0 ? Math.min(100, Math.max(0, (player.currentTime / duration) * 100)) : 0;
  const liked = track ? likedIds.includes(track.id) : false;
  const offline = track ? track.source === 'local-device' || Boolean(track.offline) : false;
  const downloading = track ? downloadBusyId === track.id : false;
  const caching = track ? cacheBusyId === track.id : false;
  const volumePct = Math.round((player.muted ? 0 : player.volume) * 100);
  const RepeatIcon = player.repeat === 'one' ? Repeat1 : Repeat;
  const VolumeIcon = player.muted || player.volume === 0 ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;

  return (
    <section className="fullscreen-player" aria-label="Full-screen player" role="dialog" aria-modal="true">
      {/* Adaptive color background derived from the album art */}
      {track ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          {mode === 'visuals' ? (
            <>
              <div
                className="fs-orb fs-orb-a left-[-18%] top-[-16%] h-[62vh] w-[62vh]"
                style={orbStyle.a}
              />
              <div
                className="fs-orb fs-orb-b right-[-20%] top-[2%] h-[56vh] w-[56vh]"
                style={orbStyle.b}
              />
              <div
                className="fs-orb fs-orb-c bottom-[-22%] left-[8%] h-[58vh] w-[58vh]"
                style={orbStyle.c}
              />
              <div
                className="fs-orb fs-orb-c bottom-[-10%] right-[2%] h-[42vh] w-[42vh] [animation-delay:-8s]"
                style={orbStyle.d}
              />
              <div
                className="absolute inset-0"
                style={{
                  WebkitBackdropFilter: 'blur(40px) saturate(140%)',
                  backdropFilter: 'blur(40px) saturate(140%)',
                }}
              />
            </>
          ) : (
            <>
              <img src={track.coverArt} alt="" className="absolute left-1/2 top-[-12%] h-[62%] w-[130%] -translate-x-1/2 scale-110 object-cover opacity-20 blur-3xl saturate-150" />
              <div
                className="absolute -left-24 top-1/4 h-[46vh] w-[46vh] rounded-full opacity-35 blur-[90px]"
                style={{ backgroundColor: colorA }}
              />
              <div
                className="absolute -right-24 bottom-1/4 h-[42vh] w-[42vh] rounded-full opacity-30 blur-[90px]"
                style={{ backgroundColor: colorB }}
              />
            </>
          )}
          <div
            className="absolute inset-0"
            style={{ backgroundImage: 'linear-gradient(to bottom, rgba(5,5,8,0.25) 0%, var(--bg) 86%, var(--bg) 100%)' }}
          />
        </div>
      ) : null}

      {/* Header */}
      <header className="relative z-10 flex flex-shrink-0 items-center gap-2 px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))] sm:px-6">
        <IconButton label="Close full-screen player" onClick={() => setShowFullScreen(false)}>
          <ChevronDown size={24} />
        </IconButton>
        <div className="min-w-0 flex-1 text-center">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
            Now playing
          </p>
          <p className="truncate text-xs font-semibold text-[var(--text-muted)]">
            {track ? track.album || 'Obsidian Music' : 'Obsidian Music'}
          </p>
        </div>
        <IconButton
          label="Equalizer"
          active={player.showEqualizer}
          onClick={() => setShowEqualizer(!player.showEqualizer)}
        >
          <Disc3 size={20} />
        </IconButton>
      </header>

      {!track ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-[var(--surface-2)] text-[var(--text-faint)]">
            <Disc3 size={30} />
          </span>
          <p className="text-lg font-bold">Nothing playing</p>
          <p className="max-w-xs text-sm text-[var(--text-muted)]">
            Close this view and pick a track from your library or a catalog.
          </p>
          <button type="button" className="btn btn-primary mt-2" onClick={() => setShowFullScreen(false)}>
            Back to library
          </button>
        </div>
      ) : (
        <>
          {/* Mode switcher: [ Visuals ] | [ Lyrics ] | [ Music Video ] */}
          <div className="relative z-10 flex flex-shrink-0 justify-center px-4">
            <div className="inline-flex flex-wrap justify-center rounded-2xl border border-white/10 bg-black/35 p-1 backdrop-blur-xl">
              {(
                [
                  ['visuals', 'Visuals', Disc3],
                  ['lyrics', 'Lyrics', Mic2],
                  ['video', 'Music Video', MonitorPlay],
                ] as Array<[FsMode, string, typeof Disc3]>
              ).map(([key, label, Icon], index) => (
                <span key={key} className="inline-flex items-center">
                  {index > 0 ? <span className="px-1 text-[10px] font-bold text-[var(--text-faint)]">|</span> : null}
                  <button
                    type="button"
                    onClick={() => switchMode(key)}
                    aria-pressed={mode === key}
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors sm:px-4',
                      mode === key
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)]',
                    )}
                  >
                    <Icon size={14} /> {label}
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* ===== Mode content ===== */}
          {mode === 'visuals' ? (
            <div className="scroll-area relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-4">
              <div className="my-auto flex w-full max-w-md flex-col items-center">
                <div className="fs-art-float relative">
                  <div
                    className="absolute -inset-5 rounded-[40px] opacity-65 blur-3xl"
                    style={{ background: `linear-gradient(135deg, ${colorA}, ${colorB} 55%, transparent 85%)` }}
                    aria-hidden="true"
                  />
                  <div
                    className={cx(
                      'relative aspect-square w-[min(64vw,276px)] overflow-hidden rounded-[28px] border border-white/15 bg-black/30',
                      player.isPlaying && 'fs-art-playing',
                    )}
                    style={{ boxShadow: `0 30px 80px -18px ${colorA}, 0 0 0 1px rgba(255,255,255,0.06) inset` }}
                  >
                    <Cover
                      src={track.coverArt}
                      alt={track.album || track.title}
                      rounded="rounded-[28px]"
                      className="h-full w-full"
                    />
                  </div>
                </div>

                <div className="mt-6 w-full text-center">
                  <h2 className="break-words text-xl font-extrabold leading-tight tracking-tight sm:text-2xl">
                    {track.title}
                  </h2>
                  <p className="mt-1 truncate text-sm font-medium text-[var(--text-muted)]">
                    {track.artist}
                    {track.album && track.album !== 'Unknown Album' ? ` \u00b7 ${track.album}` : ''}
                  </p>
                </div>

                <div className="mt-3 flex items-center justify-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => toggleLike(track.id)}
                    aria-pressed={liked}
                    className={cx('chip', liked && 'active')}
                    title={liked ? 'Remove from Liked' : 'Add to Liked'}
                  >
                    <Heart size={13} fill={liked ? 'currentColor' : 'none'} />
                    {liked ? 'Liked' : 'Like'}
                  </button>
                  <button
                    type="button"
                    className="chip"
                    disabled={downloading}
                    onClick={() => void download(track)}
                    title="Download tagged audio file"
                  >
                    {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    Download
                  </button>
                  {!offline ? (
                    <button
                      type="button"
                      className="chip"
                      disabled={caching}
                      onClick={() => void cache(track)}
                      title="Save for offline playback"
                    >
                      {caching ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <CloudDownload size={13} />
                      )}
                      Offline
                    </button>
                  ) : (
                    <span className="chip chip-static">
                      <CloudDownload size={13} /> Saved offline
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : mode === 'lyrics' ? (
            <div className="relative z-10 flex min-h-0 flex-1 flex-col px-3 pb-2">
              <div className="flex flex-shrink-0 flex-wrap items-center justify-center gap-2 px-3 pb-2 pt-3">
                <LyricsSourceNote lyrics={status === 'ready' ? lyrics : null} />
                {status === 'loading' ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <Loader2 size={12} className="animate-spin text-[var(--accent)]" /> Searching LRCLIB...
                  </span>
                ) : null}
                <button type="button" className="btn btn-sm" onClick={openManualSearch}>
                  <Search size={13} /> Search Lyrics Manually
                </button>
                <button type="button" className="btn btn-sm" onClick={openCustomLyrics}>
                  <Pencil size={13} /> Add / Paste Custom Lyrics
                </button>
              </div>
              <div className="min-h-0 flex-1">
                {status === 'loading' ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-[var(--text-muted)]">
                    <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
                    <p className="text-sm">Looking up lyrics for {track.title}...</p>
                  </div>
                ) : (
                  <LyricsView
                    lyrics={status === 'ready' ? lyrics : null}
                    currentTime={player.currentTime}
                    onSeek={lyrics?.type === 'lrc' ? seekTo : undefined}
                    size="full"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="scroll-area relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-4 sm:px-6">
              <div className="w-full max-w-3xl">
                <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
                      Official Music Video
                    </p>
                    <p className="truncate text-sm font-semibold">
                      {track.title} <span className="text-[var(--text-muted)]">&middot; {track.artist}</span>
                    </p>
                  </div>
                  <span className="chip chip-static">Audio paused while video plays</span>
                </div>
                <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
                  {videoLoading ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                      <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
                      Finding the official video...
                    </div>
                  ) : videoId ? (
                    <iframe
                      key={videoId}
                      className="h-full w-full"
                      src={`https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
                      title={`${track.artist} - ${track.title} Official Music Video`}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                      allowFullScreen
                      referrerPolicy="strict-origin-when-cross-origin"
                    />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/5 text-[var(--text-muted)]">
                        <MonitorPlay size={24} />
                      </span>
                      <p className="text-sm font-semibold">Music video unavailable</p>
                      <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                        {videoError || 'No video could be resolved for this track.'}
                      </p>
                      <a
                        href={`https://www.youtube.com/results?search_query=${encodeURIComponent(videoQuery)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-sm mt-1"
                      >
                        <MonitorPlay size={14} /> Search on YouTube
                      </a>
                    </div>
                  )}
                </div>
                <p className="mt-2 truncate text-center text-[11px] text-[var(--text-faint)]">
                  Search: &ldquo;{videoQuery}&rdquo;
                </p>
              </div>
            </div>
          )}

          {/* ===== Persistent transport controls ===== */}
          <div className="relative z-10 flex-shrink-0 border-t border-white/10 bg-black/35 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-6">
            <div className="mx-auto w-full max-w-xl">
              <input
                type="range"
                className="range"
                min={0}
                max={Math.max(1, duration)}
                step={0.1}
                value={Math.min(player.currentTime, Math.max(1, duration))}
                disabled={duration <= 0}
                onChange={(event) => seekTo(Number(event.target.value))}
                aria-label="Seek"
                style={{ '--p': `${progress}%` } as CSSProperties}
              />
              <div className="tabular-nums mt-1 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>{formatTime(player.currentTime)}</span>
                <span>{duration > 0 ? formatTime(duration) : '--:--'}</span>
              </div>

              <div className="mt-1 flex items-center justify-center gap-3 sm:gap-5">
                <IconButton
                  label={player.shuffle ? 'Shuffle on' : 'Shuffle off'}
                  active={player.shuffle}
                  onClick={toggleShuffle}
                >
                  <Shuffle size={19} />
                </IconButton>
                <IconButton label="Previous track" onClick={previous}>
                  <SkipBack size={24} fill="currentColor" />
                </IconButton>
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={player.isPlaying ? 'Pause' : 'Play'}
                  className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-2xl transition-transform duration-150 hover:scale-105 active:scale-95 sm:h-16 sm:w-16"
                >
                  {player.isPlaying ? (
                    <Pause size={26} fill="currentColor" />
                  ) : (
                    <Play size={26} fill="currentColor" className="translate-x-[2px]" />
                  )}
                </button>
                <IconButton label="Next track" onClick={() => next(false)}>
                  <SkipForward size={24} fill="currentColor" />
                </IconButton>
                <IconButton
                  label={`Repeat: ${player.repeat}`}
                  active={player.repeat !== 'off'}
                  onClick={cycleRepeat}
                  className="relative"
                >
                  <RepeatIcon size={19} />
                  {player.isPlaying ? (
                    <span className="absolute -right-0.5 -top-0.5">
                      <EqBars />
                    </span>
                  ) : null}
                </IconButton>
              </div>

              <div className="mx-auto mt-2 flex w-full max-w-xs items-center gap-2.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={player.muted ? 'Unmute' : 'Mute'}
                  className="icon-btn icon-btn-sm"
                >
                  <VolumeIcon size={18} />
                </button>
                <input
                  type="range"
                  className="range range-sm"
                  min={0}
                  max={1}
                  step={0.01}
                  value={player.muted ? 0 : player.volume}
                  onChange={(event) => setVolume(Number(event.target.value))}
                  aria-label="Volume"
                  style={{ '--p': `${volumePct}%` } as CSSProperties}
                />
                <span className="tabular-nums w-8 text-right text-[11px] text-[var(--text-muted)]">
                  {volumePct}%
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      {/* ===== Manual LRCLIB search modal ===== */}
      {modal === 'search' ? (
        <div
          className="absolute inset-0 z-40 flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Search lyrics manually"
        >
          <div className="flex max-h-[86vh] w-full max-w-xl flex-col rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold">Search Lyrics Manually</h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Query LRCLIB with custom track details and pick the matching version.
                </p>
              </div>
              <IconButton label="Close manual lyrics search" small onClick={() => setModal('none')}>
                <X size={17} />
              </IconButton>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                className="input text-xs"
                value={manualTrack}
                onChange={(event) => setManualTrack(event.target.value)}
                placeholder="Track name"
                aria-label="Lyrics track name"
              />
              <input
                className="input text-xs"
                value={manualArtist}
                onChange={(event) => setManualArtist(event.target.value)}
                placeholder="Artist"
                aria-label="Lyrics artist"
              />
              <input
                className="input text-xs"
                value={manualAlbum}
                onChange={(event) => setManualAlbum(event.target.value)}
                placeholder="Album (optional)"
                aria-label="Lyrics album"
              />
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={manualLoading}
                onClick={() => void handleManualSearch()}
              >
                {manualLoading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                Search LRCLIB
              </button>
              {manualError ? <span className="text-xs text-red-300">{manualError}</span> : null}
            </div>
            <div className="scroll-area mt-4 min-h-0 flex-1 overflow-y-auto rounded-xl border border-white/10 bg-black/20 p-2">
              {manualLoading ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--text-muted)]">
                  <Loader2 size={15} className="animate-spin text-[var(--accent)]" /> Searching LRCLIB...
                </div>
              ) : manualSearched && manualResults.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                  No lyrics found. Try a simpler title or artist spelling, or use custom lyrics.
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {manualResults.map((row) => (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-center gap-2 rounded-xl px-2.5 py-2 hover:bg-white/5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold">{row.trackName || 'Untitled'}</p>
                        <p className="truncate text-[11px] text-[var(--text-muted)]">
                          {row.artistName || 'Unknown Artist'}
                          {row.albumName ? ` \u00b7 ${row.albumName}` : ''}
                          {row.duration ? ` \u00b7 ${formatTime(row.duration)}` : ''}
                        </p>
                      </div>
                      <span
                        className={cx(
                          'rounded-full px-2 py-0.5 text-[10px] font-bold',
                          row.syncedLyrics
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : row.plainLyrics || row.instrumental
                              ? 'bg-white/10 text-[var(--text-muted)]'
                              : 'bg-black/30 text-[var(--text-faint)]',
                        )}
                      >
                        {row.syncedLyrics ? 'Synced' : row.plainLyrics || row.instrumental ? 'Plain' : 'Empty'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={!row.syncedLyrics && !row.plainLyrics && !row.instrumental}
                        onClick={() => void useManualRow(row)}
                      >
                        Use
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== Add / Paste Custom Lyrics modal ===== */}
      {modal === 'custom' ? (
        <div
          className="absolute inset-0 z-40 flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Add or paste custom lyrics"
        >
          <div className="flex max-h-[86vh] w-full max-w-xl flex-col rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold">Add / Paste Custom Lyrics</h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Paste plain lyrics or LRC timestamps (for example [00:12.34] line). Saved to this device and embedded
                  in MP3 downloads.
                </p>
              </div>
              <IconButton label="Close custom lyrics" small onClick={() => setModal('none')}>
                <X size={17} />
              </IconButton>
            </div>
            <textarea
              className="input min-h-[240px] flex-1 resize-y font-mono text-xs leading-relaxed"
              value={customText}
              onChange={(event) => setCustomText(event.target.value)}
              placeholder={'[00:12.34] First line\n[00:16.80] Second line\n\nOr paste plain lyrics without timestamps.'}
              aria-label="Custom lyrics text"
            />
            {customError ? <p className="mt-2 text-xs text-red-300">{customError}</p> : null}
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className="btn btn-sm" onClick={() => setModal('none')}>
                Cancel
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleSaveCustomLyrics()}>
                Save Lyrics
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
