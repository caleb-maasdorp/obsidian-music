import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type TouchEvent } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  CloudDownload,
  Copy,
  Disc3,
  Download,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  Mic2,
  MonitorPlay,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Quote,
  Repeat,
  Repeat2,
  Save,
  Search,
  Share2,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume1,
  Volume2,
  VolumeX,
  Waves,
  X,
  Dna,
} from 'lucide-react';
import { apiJson, getErrorMessage, proxyUrl } from '../api/base';
import { resumeAudioContext } from '../audio/engine';
import { useDownloadTrack, useOfflineCacheTrack, useTrackLyrics } from '../hooks';
import { useStore } from '../store';
import type { EnrichedMetadata, LyricsData, Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { setCachedLyrics } from '../utils/idb';
import { findActiveLyricIndex, lyricsCacheKey, parseLrc } from '../utils/lyrics';
import { renderLyricQuote, type LyricQuoteBackground, type LyricQuoteRatio } from '../utils/lyricQuote';
import { isJunkAlbum, sanitizeTrack } from '../utils/metadata';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { renderStoryCard } from '../utils/storyCard';
import { Cover, IconButton } from './common';
import { LyricsSourceNote, LyricsView } from './LyricsView';

type FsMode = 'lyrics' | 'video';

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

/** Applies an alpha channel to palette colors (rgb/rgba/hsl/hsla strings). */
function withAlpha(color: string, alpha: number): string {
  const numbers = color.match(/[\d.]+/g);
  if (!numbers || numbers.length < 3) return color;
  if (color.startsWith('hsl')) return `hsla(${numbers[0]}, ${numbers[1]}%, ${numbers[2]}%, ${alpha})`;
  return `rgba(${numbers[0]}, ${numbers[1]}, ${numbers[2]}, ${alpha})`;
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

/** Tracks the Tailwind `md` breakpoint so the mobile canvas player and desktop split only mount one at a time. */
function useIsMobilePlayer(): boolean {
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(max-width: 767px)').matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(max-width: 767px)');
    const handleChange = () => setIsMobile(query.matches);
    handleChange();
    query.addEventListener('change', handleChange);
    return () => query.removeEventListener('change', handleChange);
  }, []);
  return isMobile;
}

export function FullScreenPlayer() {
  const open = useStore((state) => state.player.showFullScreen);
  const player = useStore((state) => state.player);
  const likedIds = useStore((state) => state.likedIds);
  const library = useStore((state) => state.library);
  const playlists = useStore((state) => state.playlists);
  const jumpToQueueIndex = useStore((state) => state.jumpToQueueIndex);
  const isMobilePlayer = useIsMobilePlayer();
  const setShowFullScreen = useStore((state) => state.setShowFullScreen);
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
  const setStudioPolish = useStore((state) => state.setStudioPolish);
  const setVocalReducer = useStore((state) => state.setVocalReducer);
  const setABLoop = useStore((state) => state.setABLoop);
  const notify = useStore((state) => state.notify);

  const toggleVocalReducer = () => {
    const nextState = !useStore.getState().player.vocalReducer;
    setVocalReducer(nextState);
    // A suspended AudioContext would mute the freshly routed DSP chain, so
    // always resume it on the toggle click (the user gesture that allows it).
    void resumeAudioContext();
    notify(
      nextState
        ? 'Sing mode on — center-channel vocals reduced for karaoke.'
        : 'Sing mode off — original mix restored.',
      'info',
    );
  };

  const [mode, setMode] = useState<FsMode>('lyrics');
  const [vinyl, setVinyl] = useState(false);
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const [enrichment, setEnrichment] = useState<EnrichedMetadata | null>(null);
  const [palette, setPalette] = useState<string[]>(() => fallbackPalette('obsidian'));
  const [manualSource, setManualSource] = useState<'lrclib' | 'genius'>('lrclib');
  const track = player.currentTrack;
  // Official studio metadata resolved from iTunes overrides dirty upload metadata
  // for every visible surface (title/artist/album/cover, share cards, video search).
  const effectiveTrack = useMemo<Track | null>(() => {
    if (!track) return null;
    const cleaned = sanitizeTrack(track);
    if (!enrichment?.enriched) return cleaned;
    const officialAlbum = enrichment.officialAlbum?.trim();
    const fallbackYear = enrichment.releaseDate ? Number(enrichment.releaseDate.slice(0, 4)) || undefined : undefined;
    const year = enrichment.year ?? fallbackYear;
    return {
      ...cleaned,
      title: enrichment.officialTitle?.trim() || cleaned.title,
      artist: enrichment.officialArtist?.trim() || cleaned.artist,
      album: officialAlbum && !isJunkAlbum(officialAlbum) ? officialAlbum : cleaned.album,
      year: year ?? cleaned.year,
      coverArt: enrichment.artworkFull || cleaned.coverArt,
    };
  }, [track, enrichment]);
  const displayTitle = effectiveTrack?.title ?? track?.title ?? '';
  const displayArtist = effectiveTrack?.artist ?? track?.artist ?? '';
  const displayAlbum = effectiveTrack?.album ?? track?.album ?? '';
  const displayCoverArt = effectiveTrack?.coverArt ?? track?.coverArt;

  // Centered mobile header context: Liked Songs, the active playlist, or the current album.
  const contextTitle = useMemo(() => {
    if (!track) return 'Now Playing';
    const queue = player.queue;
    if (queue.length > 0) {
      const queueKey = queue.map((item) => item.id).join('|');
      const byId = new Map<string, Track>();
      for (const item of queue) byId.set(item.id, item);
      for (const item of library) if (!byId.has(item.id)) byId.set(item.id, item);
      for (const playlist of playlists) {
        const resolved = playlist.trackIds
          .map((id) => (byId.has(id) ? id : null))
          .filter((id): id is string => id !== null);
        if (resolved.length > 0 && resolved.join('|') === queueKey) return playlist.title;
      }
    }
    const albumNames = Array.from(
      new Set(
        queue
          .map((item) => sanitizeTrack(item).album)
          .filter(
            (album): album is string =>
              Boolean(album) && album !== 'Single' && album !== 'Unknown Album' && !isJunkAlbum(album),
          ),
      ),
    );
    if (queue.length > 0 && albumNames.length === 1) return albumNames[0];
    if (queue.length > 0 && queue.every((item) => likedIds.includes(item.id))) return 'Liked Songs';
    const containing = playlists.find((playlist) => playlist.trackIds.includes(track.id));
    if (containing) return containing.title;
    const trackAlbum = sanitizeTrack(track).album;
    if (trackAlbum && trackAlbum !== 'Single' && trackAlbum !== 'Unknown Album' && !isJunkAlbum(trackAlbum)) {
      return trackAlbum;
    }
    if (likedIds.includes(track.id)) return 'Liked Songs';
    return 'Now Playing';
  }, [track, player.queue, playlists, library, likedIds]);

  const lyricsEnabled = open && Boolean(track);
  const { status, lyrics } = useTrackLyrics(lyricsEnabled ? track : null);
  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  // Lines available for the 1–3 line lyric quote share (synced lines, or plain text lines).
  const quoteSource = useMemo(() => {
    const lrc = lyrics?.type === 'lrc' ? lyrics.lines ?? [] : [];
    if (lrc.length > 0) return lrc.map((line) => line.text);
    const raw = lyrics?.text ?? track?.lyrics?.text ?? '';
    return raw
      .split(/\r?\n/)
      .map((line) => line.replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '').trim())
      .filter(Boolean);
  }, [lyrics, track?.lyrics?.text]);

  // Lyrics + share modals
  const [modal, setModal] = useState<'none' | 'search' | 'custom' | 'share' | 'lyric-share'>('none');
  const [manualTrack, setManualTrack] = useState('');
  const [manualArtist, setManualArtist] = useState('');
  const [manualAlbum, setManualAlbum] = useState('');
  const [manualResults, setManualResults] = useState<LrclibRow[]>([]);
  const [manualLoading, setManualLoading] = useState(false);
  const [manualSearched, setManualSearched] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const [shareReady, setShareReady] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const shareCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // ••• glass popovers (left-column "More actions" + right-column "Lyrics options")
  const [moreOpen, setMoreOpen] = useState(false);
  const [lyricsMenuOpen, setLyricsMenuOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const lyricsMenuRef = useRef<HTMLDivElement | null>(null);

  // Karaoke (full-screen lyrics) + 1–3 line lyric quote sharing
  const [karaoke, setKaraoke] = useState(false);
  const [quoteSel, setQuoteSel] = useState<{ start: number; count: number } | null>(null);
  const [quoteBg, setQuoteBg] = useState<LyricQuoteBackground>('gradient');
  const [quoteRatio, setQuoteRatio] = useState<LyricQuoteRatio>('9:16');
  const [quoteReady, setQuoteReady] = useState(false);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const quoteCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Mobile Spotify-canvas sheets + peek/expanded lyrics card.
  const [mobileSheet, setMobileSheet] = useState(false);
  const [mobileLyricsOpen, setMobileLyricsOpen] = useState(false);
  const [queueSheetOpen, setQueueSheetOpen] = useState(false);
  const peekTouchStartY = useRef<number | null>(null);
  const lyricsSheetDragStartY = useRef<number | null>(null);

  // Swipe-down-to-close gesture (mobile) + video resume state.
  const dragStartY = useRef<number | null>(null);
  const dragYRef = useRef(0);
  const [dragY, setDragY] = useState(0);
  const videoResumeRef = useRef(false);

  const updateDragY = (value: number) => {
    dragYRef.current = value;
    setDragY(value);
  };

  // Music video
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoStreamUrl, setVideoStreamUrl] = useState<string | null>(null);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoTime, setVideoTime] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Keep the overlay mounted briefly while the closing scale/fade animates out.
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [open, mounted]);

  // Reset to Lyrics whenever the player opens for a different track.
  useEffect(() => {
    if (open) {
      setMode('lyrics');
      setModal('none');
      setVinyl(false);
      setShareReady(false);
      setShareError(null);
      setMoreOpen(false);
      setLyricsMenuOpen(false);
      setKaraoke(false);
      setMobileSheet(false);
      setMobileLyricsOpen(false);
      setQueueSheetOpen(false);
      setQuoteSel(null);
      setQuoteReady(false);
      setQuoteError(null);
      setVideoStreamUrl(null);
      setVideoPlaying(false);
      setVideoTime(0);
      videoResumeRef.current = false;
      dragYRef.current = 0;
      setDragY(0);
      dragStartY.current = null;
    }
  }, [open, track?.id]);

  // iTunes / Apple Music official metadata for the metadata pill.
  useEffect(() => {
    if (!open || !track) {
      setEnrichment(null);
      return;
    }
    const artist = (track.artist || '').trim();
    const title = (track.title || '').trim();
    if (!artist || !title || artist === 'Unknown Artist') {
      setEnrichment(null);
      return;
    }
    let cancelled = false;
    setEnrichment(null);
    const params = new URLSearchParams({ artist, title });
    const album = (track.album || '').trim();
    if (album && !isJunkAlbum(album) && album !== 'Unknown Album') {
      params.set('album', album);
    }
    apiJson<EnrichedMetadata>(`/api/metadata/enrich?${params.toString()}`, { timeoutMs: 22000 })
      .then((data) => {
        if (!cancelled) setEnrichment(data);
      })
      .catch(() => {
        if (!cancelled) setEnrichment(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, track?.id, track?.artist, track?.title, track?.album]);

  // Render the 9:16 story Share Card when its modal opens.
  useEffect(() => {
    if (modal !== 'share' || !track) return;
    const canvas = shareCanvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    setShareReady(false);
    setShareError(null);
    setShareBusy(true);
    const year =
      effectiveTrack?.year ??
      enrichment?.year ??
      (enrichment?.releaseDate ? Number(enrichment.releaseDate.slice(0, 4)) || undefined : undefined);
    const album = effectiveTrack?.album;
    void renderStoryCard(
      canvas,
      {
        title: effectiveTrack?.title ?? track.title,
        artist: effectiveTrack?.artist ?? track.artist,
        album: album && !isJunkAlbum(album) && album !== 'Unknown Album' ? album : undefined,
        year: Number.isFinite(year) ? year : undefined,
        coverArt: effectiveTrack?.coverArt || track.coverArt || enrichment?.artworkFull,
      },
      palette,
    )
      .then(() => {
        if (!cancelled) setShareReady(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) setShareError(getErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setShareBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modal, track, palette, effectiveTrack, enrichment?.year, enrichment?.releaseDate, enrichment?.artworkFull]);

  // Extract dominant colors from the album art.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const seed = displayTitle ? `${displayTitle} ${displayArtist}` : 'obsidian';
    setPalette(fallbackPalette(seed));
    void extractPalette(displayCoverArt, seed).then((colors) => {
      if (!cancelled) setPalette(colors);
    });
    return () => {
      cancelled = true;
    };
  }, [open, displayCoverArt, displayTitle, displayArtist]);

  // Render the 1–3 line lyric quote card whenever the selection or style changes.
  useEffect(() => {
    if (modal !== 'lyric-share' || !track) return;
    const canvas = quoteCanvasRef.current;
    if (!canvas) return;
    const lines = quoteSel ? quoteSource.slice(quoteSel.start, quoteSel.start + quoteSel.count) : [];
    if (lines.length === 0) {
      setQuoteReady(false);
      return;
    }
    let cancelled = false;
    setQuoteBusy(true);
    setQuoteError(null);
    void renderLyricQuote(
      canvas,
      {
        lines,
        title: effectiveTrack?.title ?? track.title,
        artist: effectiveTrack?.artist ?? track.artist,
        coverArt: effectiveTrack?.coverArt || track.coverArt || enrichment?.artworkFull,
      },
      palette,
      { background: quoteBg, ratio: quoteRatio },
    )
      .then(() => {
        if (!cancelled) setQuoteReady(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) setQuoteError(getErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setQuoteBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    modal,
    track,
    palette,
    quoteBg,
    quoteRatio,
    quoteSel,
    quoteSource,
    effectiveTrack,
    enrichment?.artworkFull,
  ]);

  // Escape closes the full-screen player, an open ••• menu, or the active modal.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (modal !== 'none') {
        setModal('none');
        return;
      }
      if (karaoke) {
        setKaraoke(false);
        return;
      }
      if (mobileLyricsOpen) {
        setMobileLyricsOpen(false);
        return;
      }
      if (mobileSheet) {
        setMobileSheet(false);
        return;
      }
      if (queueSheetOpen) {
        setQueueSheetOpen(false);
        return;
      }
      if (moreOpen || lyricsMenuOpen) {
        setMoreOpen(false);
        setLyricsMenuOpen(false);
        return;
      }
      setShowFullScreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, modal, karaoke, mobileLyricsOpen, mobileSheet, queueSheetOpen, moreOpen, lyricsMenuOpen, setShowFullScreen]);

  // Clicks outside either ••• popover close it.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (moreRef.current && !moreRef.current.contains(target)) setMoreOpen(false);
      if (lyricsMenuRef.current && !lyricsMenuRef.current.contains(target)) setLyricsMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Pause audio + resolve the official music video when entering Video mode.
  const videoQuery = track ? `${displayArtist} ${displayTitle} Official Music Video` : '';
  useEffect(() => {
    if (!open || mode !== 'video' || !track) return;
    setPlaying(false);
    let cancelled = false;
    setVideoLoading(true);
    setVideoId(null);
    setVideoError(null);
    setVideoStreamUrl(null);
    setVideoPlaying(false);
    setVideoTime(0);
    const params = new URLSearchParams({ artist: displayArtist, title: displayTitle });
    apiJson<{ videoId?: string; title?: string; streamUrl?: string }>(
      `/api/youtube/video?${params.toString()}`,
      { timeoutMs: 25000 },
    )
      .then((data) => {
        if (cancelled) return;
        if (data.videoId) {
          setVideoId(data.videoId);
          setVideoStreamUrl(data.streamUrl ?? null);
        } else setVideoError('No music video found for this track.');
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
  }, [open, mode, track, displayArtist, displayTitle, setPlaying]);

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
    setManualTrack(displayTitle);
    setManualArtist(displayArtist);
    setManualAlbum(displayAlbum && !isJunkAlbum(displayAlbum) && displayAlbum !== 'Unknown Album' ? displayAlbum : '');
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
    setManualResults([]);
    try {
      const params = new URLSearchParams();
      if (manualTrack.trim()) params.set('track', manualTrack.trim());
      if (manualArtist.trim()) params.set('artist', manualArtist.trim());
      if (manualAlbum.trim()) params.set('album', manualAlbum.trim());
      if (track?.duration && track.duration > 0) params.set('duration', String(Math.round(track.duration)));
      let data: { results?: any } | undefined;
      if (manualSource === 'genius') {
        data = await apiJson<{ results: any }>(`/api/genius/search?${params.toString()}`, {
          timeoutMs: 20000,
        });
      } else {
        data = await apiJson<{ results?: LrclibRow[] }>(`/api/lrclib/search?${params.toString()}`, {
          timeoutMs: 20000,
        });
      }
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
    await saveLyricsForTrack(track, data, `Lyrics loaded for "${displayTitle}".`);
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
    await saveLyricsForTrack(track, data, `Custom lyrics saved for "${displayTitle}".`);
    setModal('none');
  };

  const switchMode = (nextMode: FsMode) => {
    if (nextMode === mode) return;
    if (nextMode === 'video') {
      videoResumeRef.current = player.isPlaying;
      setPlaying(false);
    } else if (mode === 'video') {
      if (videoResumeRef.current) setPlaying(true);
      videoResumeRef.current = false;
    }
    setMode(nextMode);
  };

  // ===== Native video controls (glass overlay + main transport button) =====
  const videoActive = mode === 'video' && videoStreamUrl != null;

  const toggleVideoPlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  };

  const enterVideoFullscreen = () => {
    const video = videoRef.current;
    if (!video) return;
    if (typeof video.requestFullscreen === 'function') {
      video.requestFullscreen().catch(() => undefined);
      return;
    }
    // iOS Safari: <video> plays inline and expands via webkitEnterFullscreen.
    (video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
  };

  const handleVideoEnded = () => {
    setVideoPlaying(false);
    if (videoResumeRef.current) {
      // Returning to Lyrics resumes the track where the audio was paused.
      switchMode('lyrics');
    }
  };

  // ===== A-B section loop =====
  const abStart = player.abLoopStart;
  const abEnd = player.abLoopEnd;
  const abActive = abStart != null && abEnd != null;
  const cycleABLoop = () => {
    if (!track) return;
    const now = Number(player.currentTime.toFixed(2));
    if (abStart == null) {
      setABLoop(now, null);
      notify(`A-B loop: A set at ${formatTime(now)}. Tap again to set B.`, 'info');
    } else if (abEnd == null) {
      if (now <= abStart + 0.5) {
        notify('Play a little further past A before setting B.', 'info');
        return;
      }
      setABLoop(abStart, now);
      notify(`A-B loop active: ${formatTime(abStart)} - ${formatTime(now)}.`, 'success');
    } else {
      setABLoop(null, null);
      notify('A-B loop cleared.', 'info');
    }
  };
  const abLabel =
    abStart == null ? 'A-B Loop' : abEnd == null ? 'Set B' : `${formatTime(abStart)}-${formatTime(abEnd)}`;

  // ===== Share Card save =====
  const saveShareCard = () => {
    const canvas = shareCanvasRef.current;
    if (!canvas || !track || !shareReady) return;
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      const safeName = `${displayArtist} - ${displayTitle} - Story Card`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
      link.href = dataUrl;
      link.download = `${safeName || 'story-card'}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      notify('Share card saved as PNG.', 'success');
    } catch (error) {
      notify(getErrorMessage(error), 'error');
    }
  };

  // ===== 1–3 line lyric quote share =====
  const selectQuoteLine = (index: number) => {
    setQuoteSel((prev) => {
      if (!prev) return { start: index, count: 1 };
      const end = prev.start + prev.count - 1;
      if (index >= prev.start && index <= end) return { start: index, count: 1 };
      if (index === end + 1 && prev.count < 3) return { start: prev.start, count: prev.count + 1 };
      if (index === prev.start - 1 && prev.count < 3) return { start: index, count: prev.count + 1 };
      return { start: index, count: 1 };
    });
  };

  const openLyricShare = () => {
    const lrc = lyrics?.type === 'lrc' ? lyrics.lines ?? [] : [];
    const active = lrc.length > 0 ? findActiveLyricIndex(lrc, player.currentTime) : -1;
    const start = quoteSource.length > 0 ? Math.max(0, Math.min(active, quoteSource.length - 1)) : 0;
    setQuoteSel(quoteSource.length > 0 ? { start, count: 1 } : null);
    setQuoteBg('gradient');
    setQuoteRatio('9:16');
    setQuoteReady(false);
    setQuoteError(null);
    setLyricsMenuOpen(false);
    setModal('lyric-share');
  };

  const saveQuoteCard = () => {
    const canvas = quoteCanvasRef.current;
    if (!canvas || !track || !quoteReady) return;
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      const safeName = `${displayArtist} - ${displayTitle} - Lyric Quote`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
      link.href = dataUrl;
      link.download = `${safeName || 'lyric-quote'}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      notify('Lyric quote saved as PNG.', 'success');
    } catch (error) {
      notify(getErrorMessage(error), 'error');
    }
  };

  const copyQuoteCard = () => {
    const canvas = quoteCanvasRef.current;
    if (!canvas || !quoteReady) return;
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      notify('Copying images is not supported in this browser.', 'error');
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        notify('Could not prepare the lyric quote image.', 'error');
        return;
      }
      navigator.clipboard
        .write([new ClipboardItem({ 'image/png': blob })])
        .then(() => notify('Lyric quote copied to clipboard.', 'success'))
        .catch((error: unknown) => notify(getErrorMessage(error), 'error'));
    }, 'image/png');
  };

  // ===== Swipe down to close (touch) =====
  const handleTouchStart = (event: TouchEvent<HTMLElement>) => {
    if (modal !== 'none' || event.touches.length !== 1) return;
    const target = event.target as HTMLElement | null;
    if (target && target.closest('input, textarea, select, [data-no-swipe]')) return;
    dragStartY.current = event.touches[0].clientY;
  };
  const handleTouchMove = (event: TouchEvent<HTMLElement>) => {
    if (dragStartY.current == null || event.touches.length !== 1) return;
    const delta = event.touches[0].clientY - dragStartY.current;
    if (delta <= 0) {
      if (dragYRef.current !== 0) updateDragY(0);
      return;
    }
    const target = event.target as HTMLElement | null;
    const scroller = target?.closest('.scroll-area') as HTMLElement | null;
    if (scroller && scroller.scrollTop > 0) {
      if (dragYRef.current !== 0) updateDragY(0);
      return;
    }
    updateDragY(Math.min(delta * 0.85, 340));
  };
  const handleTouchEnd = () => {
    if (dragStartY.current == null) return;
    dragStartY.current = null;
    if (dragYRef.current > 110) {
      updateDragY(0);
      setShowFullScreen(false);
    } else if (dragYRef.current !== 0) {
      updateDragY(0);
    }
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

  const ringText = track
    ? `${displayTitle} \u00b7 ${displayArtist} \u00b7 `.toUpperCase().slice(0, 64)
    : '';

  if (!mounted) return null;

  const duration = player.duration > 0 ? player.duration : track?.duration ?? 0;
  const progress = duration > 0 ? Math.min(100, Math.max(0, (player.currentTime / duration) * 100)) : 0;
  // While the native music video plays, the scrubber follows the video element.
  const scrubTime = videoActive ? videoTime : player.currentTime;
  const effectiveProgress = videoActive
    ? duration > 0
      ? Math.min(100, Math.max(0, (videoTime / duration) * 100))
      : 0
    : progress;
  const liked = track ? likedIds.includes(track.id) : false;
  const offline = track ? track.source === 'local-device' || Boolean(track.offline) : false;
  const downloading = track ? downloadBusyId === track.id : false;
  const caching = track ? cacheBusyId === track.id : false;
  const volumePct = Math.round((player.muted ? 0 : player.volume) * 100);
  const VolumeIcon = player.muted || player.volume === 0 ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;

  // Karaoke lines (current + neighbours) for the expanded lyrics view.
  const karaokeLyrics = lyrics?.type === 'lrc' ? lyrics.lines ?? [] : [];
  const karaokeIndex = karaokeLyrics.length > 0 ? findActiveLyricIndex(karaokeLyrics, player.currentTime) : -1;
  const karaokeActive = karaokeIndex >= 0 ? karaokeLyrics[karaokeIndex]?.text ?? '' : '';
  const karaokePrev = karaokeIndex > 0 ? karaokeLyrics[karaokeIndex - 1]?.text ?? '' : '';
  const karaokeNext =
    karaokeIndex >= 0 && karaokeIndex < karaokeLyrics.length - 1 ? karaokeLyrics[karaokeIndex + 1]?.text ?? '' : '';
  const quoteLines = quoteSel ? quoteSource.slice(quoteSel.start, quoteSel.start + quoteSel.count) : [];
  const menuItemClass =
    'flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-semibold text-[var(--text)] transition-colors hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed';
  const mobileSheetItemClass =
    'flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-[13px] font-semibold text-white/90 transition-colors hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed';
  const mobileSheetIconClass =
    'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white/10 text-white/85';

  return (
    <section
      className={cx(
        'fullscreen-player fixed inset-0 flex h-[var(--app-height,100vh)] max-h-screen flex-col justify-between overflow-hidden pt-[max(env(safe-area-inset-top),12px)] pb-0 md:pb-[max(env(safe-area-inset-bottom),12px)]',
        closing && 'fs-closing',
      )}
      aria-label="Full-screen player"
      role="dialog"
      aria-modal="true"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      style={{
        transform: dragY > 0 ? `translate3d(0, ${dragY}px, 0)` : undefined,
        transition: dragY > 0 ? 'none' : 'transform 0.3s cubic-bezier(0.32, 0.72, 0, 1)',
      }}
    >
      {/* Desktop adaptive color background derived from the album art */}
      {track && !isMobilePlayer ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="absolute inset-0 opacity-70">
            <div className="fs-orb fs-orb-a left-[-18%] top-[-16%] h-[62vh] w-[62vh]" style={orbStyle.a} />
            <div className="fs-orb fs-orb-b right-[-20%] top-[2%] h-[56vh] w-[56vh]" style={orbStyle.b} />
            <div className="fs-orb fs-orb-c bottom-[-22%] left-[8%] h-[58vh] w-[58vh]" style={orbStyle.c} />
            <div
              className="fs-orb fs-orb-c bottom-[-10%] right-[2%] h-[42vh] w-[42vh] [animation-delay:-8s]"
              style={orbStyle.d}
            />
          </div>
          <div
            className="absolute inset-0 bg-black/45 backdrop-blur-3xl"
            style={{ WebkitBackdropFilter: 'blur(45px)', backdropFilter: 'blur(45px)' }}
          />
          <div
            className="absolute inset-0"
            style={{
              backgroundImage:
                'linear-gradient(to bottom, rgba(5,5,8,0.2) 0%, rgba(9,9,11,0.62) 52%, var(--bg) 100%)',
            }}
          />
        </div>
      ) : null}

      {/* Mobile Spotify Canvas: full-bleed album artwork (or looping music video) + dark scrim */}
      {track && isMobilePlayer ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden bg-black" aria-hidden="true">
          {videoActive && videoStreamUrl ? (
            <video
              key={`mobile-video-${videoId ?? 'mv'}`}
              ref={videoRef}
              className="h-full w-full object-cover"
              src={videoStreamUrl}
              autoPlay
              loop
              playsInline
              aria-label={`${displayArtist} - ${displayTitle} Official Music Video`}
              onPlay={() => setVideoPlaying(true)}
              onPause={() => setVideoPlaying(false)}
              onTimeUpdate={() => setVideoTime(videoRef.current?.currentTime ?? 0)}
              onEnded={handleVideoEnded}
              onError={() => setVideoStreamUrl(null)}
            />
          ) : (
            <img
              key={displayCoverArt || 'cover'}
              src={displayCoverArt || PLACEHOLDER_COVER}
              alt=""
              draggable={false}
              className="canvas-cover h-full w-full object-cover"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/20 to-black/95" />
        </div>
      ) : null}

      {/* Swipe-down grab handle (desktop) */}
      {!isMobilePlayer ? (
        <div
          className="pointer-events-none absolute left-1/2 top-[max(6px,env(safe-area-inset-top))] z-20 h-1 w-10 -translate-x-1/2 rounded-full bg-white/25"
          aria-hidden="true"
        />
      ) : null}

      {/* Desktop Header */}
      {!isMobilePlayer ? (
        <header className="relative z-10 flex flex-shrink-0 items-center gap-2 px-4 pb-2 sm:px-6">
          <IconButton label="Close full-screen player" onClick={() => setShowFullScreen(false)}>
            <ChevronDown size={24} />
          </IconButton>
          <div className="min-w-0 flex-1 text-center">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
              Now playing
            </p>
            <p className="truncate text-xs font-semibold text-[var(--text-muted)]">
              {track && displayAlbum && !isJunkAlbum(displayAlbum) && displayAlbum !== 'Unknown Album'
                ? displayAlbum
                : 'Now Playing'}
            </p>
          </div>
          <IconButton
            label="8SPINE Vinyl"
            active={vinyl}
            onClick={() => setVinyl((current) => !current)}
          >
            <Disc3 size={18} />
          </IconButton>
        </header>
      ) : null}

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
      ) : isMobilePlayer ? (
        /* ===== Mobile immersive Spotify Canvas player (< md) ===== */
        <div className="relative z-10 flex min-h-0 flex-1 flex-col">
          {/* Top Bar: Chevron down | centered context title | ••• actions */}
          <header className="flex flex-shrink-0 items-center justify-between gap-2 px-4 pb-1 pt-1">
            <button
              type="button"
              onClick={() => setShowFullScreen(false)}
              aria-label="Minimize player"
              className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/25 text-white backdrop-blur-2xl transition-transform duration-150 hover:bg-white/[0.06]"
            >
              <ChevronDown size={24} />
            </button>
            <p className="min-w-0 flex-1 truncate text-center text-[11px] font-bold uppercase tracking-[0.2em] text-white/80">
              {contextTitle}
            </p>
            <button
              type="button"
              onClick={() => setMobileSheet(true)}
              aria-label="More options"
              aria-haspopup="dialog"
              aria-expanded={mobileSheet}
              className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/25 text-white backdrop-blur-2xl transition-transform duration-150 hover:bg-white/[0.06]"
            >
              <MoreHorizontal size={22} />
            </button>
          </header>

          {/* Full-bleed artwork canvas breathing space (+ optional vinyl + video status) */}
          <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
            {vinyl && mode !== 'video' ? (
              <div className="vinyl-shell fs-art-scale relative h-48 w-48 shrink-0 rounded-full shadow-[0_25px_60px_rgba(0,0,0,0.7)]">
                <div className={cx('absolute inset-0', player.isPlaying && 'vinyl-spin')}>
                  <div className="vinyl-grooves" />
                  <div className="absolute inset-[29%] overflow-hidden rounded-full border border-white/20 shadow-2xl">
                    <Cover
                      src={displayCoverArt}
                      alt={displayAlbum || displayTitle}
                      rounded="rounded-full"
                      className="h-full w-full"
                    />
                  </div>
                </div>
              </div>
            ) : null}
            {mode === 'video' && videoLoading ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/35 px-3.5 py-2 text-xs font-semibold text-white/85 backdrop-blur-2xl">
                <Loader2 size={14} className="animate-spin text-[var(--accent)]" /> Finding official video…
              </span>
            ) : null}
            {mode === 'video' && !videoLoading && !videoStreamUrl ? (
              <span className="inline-flex max-w-xs items-center gap-2 rounded-full border border-white/10 bg-black/45 px-3.5 py-2 text-xs font-semibold text-white/80 backdrop-blur-2xl">
                <MonitorPlay size={14} /> {videoError || 'Music video unavailable'}
              </span>
            ) : null}
          </div>

          {/* Bottom track + scrubber + transport + utilities */}
          <div className="flex flex-shrink-0 flex-col gap-3 px-5 pb-3">
            {/* Compact track row */}
            <div className="flex items-center gap-3">
              <div className="h-12 w-12 flex-shrink-0 overflow-hidden rounded-lg border border-white/15 shadow-xl">
                <Cover
                  src={displayCoverArt}
                  alt={displayAlbum || displayTitle}
                  rounded="rounded-lg"
                  className="h-12 w-12"
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-bold leading-tight text-white">{displayTitle}</p>
                <p className="mt-0.5 truncate text-xs font-medium text-white/65">{displayArtist}</p>
              </div>
              <button
                type="button"
                onClick={() => toggleLike(track.id)}
                aria-label={liked ? 'Remove from Liked' : 'Add to Liked'}
                aria-pressed={liked}
                className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-emerald-500 text-black shadow-lg transition-transform duration-150 hover:bg-white/[0.06]"
              >
                {liked ? <Check size={18} strokeWidth={3} /> : <Heart size={17} fill="currentColor" />}
              </button>
            </div>

            {/* Full-width scrubber */}
            <div>
              <input
                type="range"
                className="range canvas-range"
                min={0}
                max={Math.max(1, duration)}
                step={0.1}
                value={Math.min(scrubTime, Math.max(1, duration))}
                disabled={duration <= 0}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (videoActive && videoRef.current) {
                    videoRef.current.currentTime = value;
                  } else {
                    seekTo(value);
                  }
                }}
                aria-label="Seek"
                style={{ '--p': `${effectiveProgress}%` } as CSSProperties}
              />
              <div className="tabular-nums mt-1 flex items-center justify-between text-[11px] font-semibold text-white/70">
                <span>{formatTime(scrubTime)}</span>
                <span>
                  {duration > 0 ? `-${formatTime(Math.max(0, duration - scrubTime))}` : '--:--'}
                </span>
              </div>
            </div>

            {/* Spotify transport row */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={toggleShuffle}
                aria-label={player.shuffle ? 'Shuffle on' : 'Shuffle off'}
                aria-pressed={player.shuffle}
                className={cx(
                  'flex h-10 w-10 items-center justify-center rounded-full transition-transform duration-150 hover:bg-white/[0.06]',
                  player.shuffle ? 'text-emerald-400' : 'text-white/70',
                )}
              >
                <Shuffle size={19} />
              </button>
              <button
                type="button"
                onClick={previous}
                aria-label="Previous track"
                className="flex h-11 w-11 items-center justify-center rounded-full text-white transition-transform duration-150 hover:bg-white/[0.06]"
              >
                <SkipBack size={27} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (videoActive) toggleVideoPlay();
                  else togglePlay();
                }}
                aria-label={
                  videoActive ? (videoPlaying ? 'Pause video' : 'Play video') : player.isPlaying ? 'Pause' : 'Play'
                }
                className="flex h-16 w-16 flex-shrink-0 items-center justify-center rounded-full bg-white text-black shadow-[0_14px_38px_rgba(0,0,0,0.55)] transition-transform duration-150 hover:bg-white/[0.06]"
              >
                {videoActive ? (
                  videoPlaying ? (
                    <Pause size={28} fill="currentColor" />
                  ) : (
                    <Play size={28} fill="currentColor" className="translate-x-[2px]" />
                  )
                ) : player.isPlaying ? (
                  <Pause size={28} fill="currentColor" />
                ) : (
                  <Play size={28} fill="currentColor" className="translate-x-[2px]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => next(false)}
                aria-label="Next track"
                className="flex h-11 w-11 items-center justify-center rounded-full text-white transition-transform duration-150 hover:bg-white/[0.06]"
              >
                <SkipForward size={27} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={cycleRepeat}
                title={`Repeat: ${player.repeat}`}
                aria-label={`Repeat: ${player.repeat}`}
                aria-pressed={player.repeat !== 'off'}
                className={cx(
                  'relative flex h-10 w-10 items-center justify-center rounded-full transition-transform duration-150 hover:bg-white/[0.06]',
                  player.repeat !== 'off' ? 'text-emerald-400' : 'text-white/70',
                )}
              >
                <Repeat size={19} />
                {player.repeat === 'one' ? (
                  <span className="pointer-events-none absolute right-0.5 top-0.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[9px] font-extrabold leading-none text-black">
                    1
                  </span>
                ) : null}
              </button>
            </div>

            {/* Bottom utility row: video/canvas toggle left, share + queue right */}
            <div className="flex items-center justify-between px-0.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => switchMode(mode === 'video' ? 'lyrics' : 'video')}
                  aria-label={mode === 'video' ? 'Switch to Canvas' : 'Switch to Music Video'}
                  aria-pressed={mode === 'video'}
                  className={cx(
                    'flex h-9 w-9 items-center justify-center rounded-full border',
                    mode === 'video'
                      ? 'border-emerald-300/40 bg-emerald-500 text-black'
                      : 'border-white/10 bg-black/25 text-white/80 backdrop-blur-2xl',
                  )}
                >
                  {mode === 'video' ? <Disc3 size={17} /> : <MonitorPlay size={17} />}
                </button>
                <button
                  type="button"
                  onClick={toggleVocalReducer}
                  aria-label="Sing — toggle vocal reducer"
                  aria-pressed={player.vocalReducer}
                  title="Sing / Vocal Reducer"
                  className={cx(
                    'flex h-9 items-center gap-1.5 rounded-full border px-3 text-[11px] font-bold backdrop-blur-2xl transition-colors',
                    player.vocalReducer
                      ? 'border-emerald-300/50 bg-emerald-500/20 text-emerald-300'
                      : 'border-white/10 bg-black/25 text-white/75 hover:text-white',
                  )}
                >
                  <Mic2 size={15} /> Sing
                </button>
              </div>
              <div className="flex items-center gap-1.5 text-white/80">
                <button
                  type="button"
                  onClick={() => {
                    setShareError(null);
                    setModal('share');
                  }}
                  aria-label="Share story card"
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-black/25 backdrop-blur-2xl transition-transform duration-150 hover:bg-white/[0.06]"
                >
                  <Share2 size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => setQueueSheetOpen(true)}
                  aria-label="Open queue"
                  aria-haspopup="dialog"
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-black/25 backdrop-blur-2xl transition-transform duration-150 hover:bg-white/[0.06]"
                >
                  <ListMusic size={17} />
                </button>
              </div>
            </div>
          </div>

          {/* Peek-up Lyrics Card: tap or swipe up to expand */}
          <div
            role="button"
            tabIndex={0}
            aria-label="Open lyrics card"
            data-no-swipe
            onClick={() => setMobileLyricsOpen(true)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                setMobileLyricsOpen(true);
              }
            }}
            onTouchStart={(event) => {
              peekTouchStartY.current = event.touches[0]?.clientY ?? null;
            }}
            onTouchEnd={(event) => {
              const start = peekTouchStartY.current;
              peekTouchStartY.current = null;
              if (start == null) return;
              const end = event.changedTouches[0]?.clientY ?? start;
              if (start - end > 18) setMobileLyricsOpen(true);
            }}
            className="peek-lyrics-card flex flex-shrink-0 cursor-pointer items-center justify-between rounded-t-2xl bg-zinc-800/90 px-4 py-3 backdrop-blur-xl"
          >
            <span className="flex items-center gap-2 text-sm font-bold text-white">
              <Mic2 size={15} className="text-white/60" /> Lyrics
            </span>
            <span className="flex items-center gap-0.5 text-white/75">
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  openLyricShare();
                }}
                disabled={quoteSource.length === 0}
                aria-label="Share lyrics"
                className="flex h-8 w-8 items-center justify-center rounded-full transition-transform duration-150 hover:bg-white/[0.06] disabled:opacity-35"
              >
                <Share2 size={16} />
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setMobileLyricsOpen(true);
                }}
                aria-label="Expand lyrics"
                className="flex h-8 w-8 items-center justify-center rounded-full transition-transform duration-150 hover:bg-white/[0.06]"
              >
                <Maximize2 size={16} />
              </button>
            </span>
          </div>
        </div>
      ) : (
        <div className="scroll-area relative z-10 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3 md:mx-auto md:grid md:max-w-6xl md:grid-cols-2 md:items-center md:gap-12 md:px-8 md:py-6">
          {/* ===== Left: artwork, title, secondary actions, transport ===== */}
          <div className="mx-auto flex w-full max-w-[420px] flex-col items-center gap-2.5 md:mx-0 md:max-w-none">
            <div className="fs-art-float relative">
              <div
                className="absolute -inset-5 rounded-[40px] blur-3xl transition-opacity duration-700"
                style={{
                  background: `linear-gradient(135deg, ${colorA}, ${colorB} 55%, transparent 85%)`,
                  opacity: player.isPlaying ? 0.85 : 0.42,
                }}
                aria-hidden="true"
              />
              {vinyl ? (
                <div
                  className={cx(
                    'vinyl-shell fs-art-scale relative mx-auto h-[250px] w-[250px] shrink-0 aspect-square rounded-full shadow-[0_25px_60px_rgba(0,0,0,0.7)] lg:h-[290px] lg:w-[290px]',
                    player.isPlaying && 'fs-art-playing',
                  )}
                  style={{ boxShadow: '0 25px 60px rgba(0,0,0,0.7)' }}
                >
                  <div className={cx('absolute inset-0', player.isPlaying && 'vinyl-spin')}>
                    <div className="vinyl-grooves" />
                    <svg viewBox="0 0 200 200" className="absolute inset-0 h-full w-full" aria-hidden="true">
                      <defs>
                        <path
                          id="eight-spine-vinyl-ring"
                          d="M 100,100 m -82,0 a 82,82 0 1,1 164,0 a 82,82 0 1,1 -164,0"
                        />
                      </defs>
                      <text fill="rgba(255,255,255,0.34)" fontSize="6.4" fontWeight="700" letterSpacing="2.2">
                        <textPath href="#eight-spine-vinyl-ring">{ringText}</textPath>
                      </text>
                    </svg>
                    <div className="absolute inset-[29%] overflow-hidden rounded-full border border-white/20 shadow-2xl">
                      <Cover
                        src={displayCoverArt}
                        alt={displayAlbum || displayTitle}
                        rounded="rounded-full"
                        className="h-full w-full"
                      />
                    </div>
                    <div className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25 bg-[var(--bg)]" />
                  </div>
                </div>
              ) : (
                <div
                  className={cx(
                    'fs-art-scale relative mx-auto h-[250px] w-[250px] shrink-0 aspect-square overflow-hidden rounded-2xl border border-white/15 bg-black/30 object-cover shadow-[0_25px_60px_rgba(0,0,0,0.7)] lg:h-[290px] lg:w-[290px]',
                    player.isPlaying && 'fs-art-playing',
                  )}
                >
                  <Cover
                    src={displayCoverArt}
                    alt={displayAlbum || displayTitle}
                    rounded="rounded-2xl"
                    className="h-full w-full object-cover"
                  />
                </div>
              )}
            </div>

            {/* ===== Title row: song + artist/album left, three clean actions right ===== */}
            <div className="w-full">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1 text-left">
                  <h2 className="truncate text-xl font-extrabold tracking-tight sm:text-2xl">{displayTitle}</h2>
                  <p className="mt-0.5 truncate text-sm font-medium text-[var(--text-muted)]">
                    {displayArtist}
                    {displayAlbum && !isJunkAlbum(displayAlbum) && displayAlbum !== 'Unknown Album'
                      ? ` \u00b7 ${displayAlbum}`
                      : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton
                    label={liked ? 'Remove from Liked' : 'Add to Liked'}
                    active={liked}
                    onClick={() => toggleLike(track.id)}
                  >
                    <Heart size={19} fill={liked ? 'currentColor' : 'none'} />
                  </IconButton>
                  <IconButton
                    label="Studio Polish: gentle glue compression and warm low-end shelf"
                    active={player.studioPolish}
                    onClick={() => setStudioPolish(!player.studioPolish)}
                  >
                    <Waves size={18} />
                  </IconButton>
                  <div className="relative" ref={moreRef}>
                    <IconButton label="More actions" active={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
                      <MoreHorizontal size={19} />
                    </IconButton>
                    {moreOpen ? (
                      <div className="popover-surface absolute right-0 top-full z-30 mt-1.5 w-[248px] rounded-2xl border border-white/10 bg-black/55 p-1.5 shadow-2xl backdrop-blur-2xl">
                        {!offline ? (
                          <button
                            type="button"
                            className={menuItemClass}
                            disabled={caching}
                            onClick={() => void cache(track)}
                          >
                            {caching ? (
                              <Loader2 size={15} className="animate-spin text-[var(--accent)]" />
                            ) : (
                              <CloudDownload size={15} />
                            )}
                            {caching ? 'Saving for offline…' : 'Save Offline'}
                          </button>
                        ) : (
                          <span className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-semibold text-[var(--text-muted)]">
                            <CloudDownload size={15} /> Saved Offline
                          </span>
                        )}
                        <div className="mx-1 my-1 h-px bg-white/10" aria-hidden="true" />
                        <button
                          type="button"
                          className={menuItemClass}
                          disabled={downloading}
                          onClick={() => void download(track)}
                        >
                          {downloading ? (
                            <Loader2 size={15} className="animate-spin text-[var(--accent)]" />
                          ) : (
                            <Download size={15} />
                          )}
                          {downloading ? 'Downloading tagged MP3…' : 'Download Tagged MP3'}
                        </button>
                        <button
                          type="button"
                          className={cx(menuItemClass, abActive && 'text-[var(--accent)]')}
                          aria-pressed={abActive}
                          title={abActive ? 'Tap to clear the A-B loop' : 'Loop a section: tap to set A, tap again to set B'}
                          onClick={cycleABLoop}
                        >
                          <Repeat2 size={15} />
                          {abLabel}
                        </button>
                        <div className="mx-1 my-1 h-px bg-white/10" aria-hidden="true" />
                        <button
                          type="button"
                          className={menuItemClass}
                          title="Create a 9:16 story Share Card"
                          onClick={() => {
                            setMoreOpen(false);
                            setShareError(null);
                            setModal('share');
                          }}
                        >
                          <Camera size={15} /> Share Story Card
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            {/* Scrubber */}
            <div className="w-full">
              <input
                type="range"
                className="range"
                min={0}
                max={Math.max(1, duration)}
                step={0.1}
                value={Math.min(scrubTime, Math.max(1, duration))}
                disabled={duration <= 0}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (videoActive && videoRef.current) {
                    videoRef.current.currentTime = value;
                  } else {
                    seekTo(value);
                  }
                }}
                aria-label="Seek"
                style={{ '--p': `${effectiveProgress}%` } as CSSProperties}
              />
              <div className="tabular-nums mt-1 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>{formatTime(scrubTime)}</span>
                <span>{duration > 0 ? formatTime(duration) : '--:--'}</span>
              </div>
            </div>

            {/* Transport */}
            <div className="flex items-center justify-center gap-3 sm:gap-4">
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
                onClick={() => {
                  if (videoActive) toggleVideoPlay();
                  else togglePlay();
                }}
                aria-label={
                  videoActive ? (videoPlaying ? 'Pause video' : 'Play video') : player.isPlaying ? 'Pause' : 'Play'
                }
                className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-2xl transition-transform duration-150 hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {videoActive ? (
                  videoPlaying ? (
                    <Pause size={26} fill="currentColor" />
                  ) : (
                    <Play size={26} fill="currentColor" className="translate-x-[2px]" />
                  )
                ) : player.isPlaying ? (
                  <Pause size={26} fill="currentColor" />
                ) : (
                  <Play size={26} fill="currentColor" className="translate-x-[2px]" />
                )}
              </button>
              <IconButton label="Next track" onClick={() => next(false)}>
                <SkipForward size={24} fill="currentColor" />
              </IconButton>
              <button
                type="button"
                onClick={cycleRepeat}
                title={`Repeat: ${player.repeat}`}
                aria-label={`Repeat: ${player.repeat}`}
                aria-pressed={player.repeat !== 'off'}
                className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
              >
                <Repeat className={cx('h-5 w-5', player.repeat !== 'off' && 'text-emerald-400')} />
                {player.repeat === 'one' ? (
                  <span className="pointer-events-none absolute top-0.5 right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-emerald-500 text-[9px] font-extrabold text-black flex items-center justify-center leading-none">
                    1
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={toggleVocalReducer}
                aria-label="Sing — toggle vocal reducer"
                aria-pressed={player.vocalReducer}
                title="Sing / Vocal Reducer"
                className={cx(
                  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 text-[11px] font-bold transition-colors',
                  player.vocalReducer
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]',
                )}
              >
                <Mic2 size={16} /> Sing
              </button>
            </div>

            {/* Volume */}
            <div className="mx-auto hidden w-full max-w-xs items-center gap-2.5 sm:flex">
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

          {/* ===== Right: Spotify-style lyrics card / music video ===== */}
          <div className="mx-auto flex w-full max-w-xl flex-col gap-3 md:mx-0 md:h-[76vh] md:min-h-0 md:max-w-none md:overflow-hidden md:px-1">
            {/* Compact header row: mode pill + subtle ••• / Edit Lyrics (status noise only on hover) */}
            <div className="group/fs flex flex-shrink-0 items-center justify-between gap-2">
              <div className="inline-flex items-center rounded-2xl border border-white/10 bg-black/35 p-1 backdrop-blur-xl">
                <button
                  type="button"
                  onClick={() => switchMode('lyrics')}
                  aria-pressed={mode === 'lyrics'}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors sm:px-4',
                    mode === 'lyrics'
                      ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]',
                  )}
                >
                  <Mic2 size={14} /> Lyrics
                </button>
                <span className="px-1 text-[10px] font-bold text-[var(--text-faint)]">|</span>
                <button
                  type="button"
                  onClick={() => switchMode('video')}
                  aria-pressed={mode === 'video'}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors sm:px-4',
                    mode === 'video'
                      ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]',
                  )}
                >
                  <MonitorPlay size={14} /> Music Video
                </button>
              </div>
              <div className="flex items-center gap-0.5">
                <span className="mr-1 hidden items-center gap-1.5 opacity-0 transition-opacity duration-200 group-hover/fs:opacity-100 md:inline-flex">
                  {status === 'ready' ? <LyricsSourceNote lyrics={lyrics} /> : null}
                </span>
                <div className="relative" ref={lyricsMenuRef}>
                  <IconButton small label="Lyrics options" active={lyricsMenuOpen} onClick={() => setLyricsMenuOpen((v) => !v)}>
                    <MoreHorizontal size={15} />
                  </IconButton>
                  {lyricsMenuOpen ? (
                    <div className="popover-surface absolute right-0 top-full z-30 mt-1.5 w-44 rounded-2xl border border-white/10 bg-black/55 p-1.5 shadow-2xl backdrop-blur-2xl">
                      <button
                        type="button"
                        className={menuItemClass}
                        onClick={() => {
                          setLyricsMenuOpen(false);
                          openManualSearch();
                        }}
                      >
                        <Search size={14} /> Search Lyrics
                      </button>
                      <button
                        type="button"
                        className={menuItemClass}
                        onClick={() => {
                          setLyricsMenuOpen(false);
                          openCustomLyrics();
                        }}
                      >
                        <Pencil size={14} /> Custom Lyrics
                      </button>
                    </div>
                  ) : null}
                </div>
                <IconButton small label="Edit lyrics" onClick={openCustomLyrics}>
                  <Pencil size={15} />
                </IconButton>
              </div>
            </div>

            {mode === 'lyrics' ? (
              <div
                className="relative flex min-h-0 flex-col overflow-hidden rounded-3xl border border-white/10 shadow-[0_24px_70px_rgba(0,0,0,0.45)] backdrop-blur-xl md:flex-1"
                style={{
                  backgroundImage: `linear-gradient(155deg, ${withAlpha(colorA, 0.52)} 0%, ${withAlpha(colorB, 0.24)} 46%, rgba(8, 8, 10, 0.72) 100%)`,
                }}
              >
                <div
                  className="pointer-events-none absolute inset-0"
                  style={{
                    backgroundImage: `radial-gradient(95% 65% at 15% 0%, ${withAlpha(colorA, 0.34)} 0%, transparent 62%), radial-gradient(80% 60% at 100% 100%, ${withAlpha(colorB, 0.2)} 0%, transparent 65%)`,
                  }}
                  aria-hidden="true"
                />
                {/* Card top bar: Expand / Karaoke + Share Lyrics */}
                <div className="relative z-10 flex flex-shrink-0 items-center justify-between gap-2 px-3 pt-2.5 sm:px-4">
                  <p className="min-w-0 truncate text-[10px] font-bold uppercase tracking-[0.22em] text-white/40">
                    Lyrics
                  </p>
                  <div className="flex items-center gap-0.5">
                    <IconButton small label="Expand lyrics — karaoke mode" onClick={() => setKaraoke(true)}>
                      <Maximize2 size={15} />
                    </IconButton>
                    <IconButton
                      small
                      label="Share lyrics"
                      disabled={quoteSource.length === 0}
                      onClick={openLyricShare}
                    >
                      <Share2 size={15} />
                    </IconButton>
                  </div>
                </div>
                <div
                  className="relative z-10 h-[52vh] min-h-[280px] md:h-auto md:min-h-0 md:flex-1 md:overflow-hidden"
                  style={
                    status === 'ready' && lyrics?.type === 'lrc'
                      ? {
                          WebkitMaskImage:
                            'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
                          maskImage: 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
                        }
                      : undefined
                  }
                >
                  {status === 'loading' ? (
                    <div className="flex min-h-[180px] flex-col items-center justify-center gap-3 text-[var(--text-muted)]">
                      <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
                      <p className="text-sm">Looking up lyrics for {displayTitle}...</p>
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
              <div className="flex w-full flex-col items-center gap-2 md:flex-1 md:justify-center">
                <span className="chip chip-static">Audio paused while video plays</span>
                <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
                  {videoLoading ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                      <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
                      Finding the official video...
                    </div>
                  ) : videoId ? (
                    videoStreamUrl ? (
                      <div className="relative h-full w-full">
                        <video
                          key={videoId}
                          ref={videoRef}
                          className="h-full w-full bg-black object-contain"
                          src={videoStreamUrl}
                          aria-label={`${displayArtist} - ${displayTitle} Official Music Video`}
                          autoPlay
                          playsInline
                          onPlay={() => setVideoPlaying(true)}
                          onPause={() => setVideoPlaying(false)}
                          onTimeUpdate={() => setVideoTime(videoRef.current?.currentTime ?? 0)}
                          onEnded={handleVideoEnded}
                          onError={() => setVideoStreamUrl(null)}
                        />
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/75 to-transparent p-3 sm:p-4">
                          <button
                            type="button"
                            onClick={toggleVideoPlay}
                            aria-label={videoPlaying ? 'Pause video' : 'Play video'}
                            className="icon-btn icon-btn-sm pointer-events-auto bg-white/10"
                          >
                            {videoPlaying ? (
                              <Pause size={15} fill="currentColor" />
                            ) : (
                              <Play size={15} fill="currentColor" className="translate-x-[1px]" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={enterVideoFullscreen}
                            aria-label="Expand video"
                            className="icon-btn icon-btn-sm pointer-events-auto bg-white/10"
                          >
                            <MonitorPlay size={15} />
                          </button>
                        </div>
                      </div>
                    ) : (
                    <iframe
                      key={videoId}
                      className="h-full w-full"
                      src={`https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
                      title={`${displayArtist} - ${displayTitle} Official Music Video`}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                      allowFullScreen
                      referrerPolicy="strict-origin-when-cross-origin"
                    />
                    )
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
                <p className="w-full truncate text-center text-[11px] text-[var(--text-faint)]">
                  Search: &ldquo;{videoQuery}&rdquo;
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== Manual LRCLIB search modal ===== */}
      {modal === 'search' ? (
        <div
          className="animate-overlay-in absolute inset-0 z-40 flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Search lyrics manually"
        >
          <div className="animate-fade-slide-up flex max-h-[86vh] w-full max-w-xl flex-col rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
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
                className={`
                  btn btn-outline btn-xs
                  ${manualSource === 'lrclib' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : ''}
                  ${manualSource === 'genius' ? 'bg-[var(--surface-3)] text-[var(--text)]' : ''}
                `}
                onClick={handleManualSearch}
                disabled={manualLoading}
              >
                <Search size={12} /> LRCLIB
              </button>
              <button
                type="button"
                className={`
                  btn btn-outline btn-xs
                  ${manualSource === 'genius' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : ''}
                  ${manualSource === 'lrclib' ? 'bg-[var(--surface-3)] text-[var(--text)]' : ''}
                `}
                onClick={() => setManualSource('genius')}
                disabled={manualLoading}
              >
                <Dna size={12} /> Genius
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

      {/* ===== Clean (unbranded) Share Story Card modal ===== */}
      {modal === 'share' ? (
        <div
          className="animate-overlay-in absolute inset-0 z-40 flex items-end justify-center overflow-y-auto bg-black/75 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Share card"
        >
          <div className="animate-fade-slide-up scroll-area flex max-h-[92vh] w-full max-w-md flex-col items-center overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[#0d0d10] p-5 shadow-2xl">
            <div className="mb-3 flex w-full items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold">
                  <Sparkles size={16} className="text-[var(--accent)]" /> Share Story Card
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  A clean 9:16 story card: album art, color gradient, title, artist and subtle waveform — no branding.
                </p>
              </div>
              <IconButton label="Close share card" small onClick={() => setModal('none')}>
                <X size={17} />
              </IconButton>
            </div>
            <div className="relative flex w-full justify-center">
              <canvas ref={shareCanvasRef} className="story-canvas" aria-label="Share card preview" />
              {shareBusy ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-[22px] bg-black/45 text-xs text-white/80">
                  <Loader2 size={22} className="animate-spin" />
                  Rendering artwork...
                </div>
              ) : null}
            </div>
            {shareError ? <p className="mt-2 text-center text-xs text-red-300">{shareError}</p> : null}
            <div className="mt-4 flex w-full flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="btn btn-primary"
                disabled={shareBusy || !shareReady}
                onClick={saveShareCard}
              >
                {shareBusy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save Image
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setModal('none')}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== Lyric quote share modal: 1–3 consecutive lines, style + ratio, no branding ===== */}
      {modal === 'lyric-share' ? (
        <div
          className="animate-overlay-in absolute inset-0 z-40 flex items-end justify-center overflow-y-auto bg-black/75 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Share lyric quote"
        >
          <div className="animate-fade-slide-up flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[#0d0d10] shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-white/5 px-4 py-3 sm:px-5">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold">
                  <Quote size={16} className="text-[var(--accent)]" /> Share Lyric Quote
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Tap 1–3 consecutive lines, pick a background and ratio — no watermark, just the lyric and track.
                </p>
              </div>
              <IconButton label="Close lyric quote" small onClick={() => setModal('none')}>
                <X size={17} />
              </IconButton>
            </div>

            <div className="scroll-area flex max-h-[88vh] min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:flex-row md:p-5">
              {/* Line picker + style controls */}
              <div className="flex min-w-0 flex-shrink-0 flex-col gap-3 md:flex-1 md:flex-shrink">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
                    Lyric lines
                  </p>
                  <span className="tabular-nums rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-bold text-[var(--text-muted)]">
                    {quoteLines.length}/3 selected
                  </span>
                </div>
                {quoteSource.length === 0 ? (
                  <p className="rounded-xl border border-white/10 bg-black/20 p-3 text-xs text-[var(--text-muted)]">
                    No lyrics available for this track yet. Add custom lyrics first, then come back to share a quote.
                  </p>
                ) : (
                  <div className="scroll-area max-h-36 overflow-y-auto rounded-xl border border-white/10 bg-black/20 p-1.5 md:max-h-64">
                    {quoteSource.map((line, index) => {
                      const selected =
                        quoteSel != null && index >= quoteSel.start && index < quoteSel.start + quoteSel.count;
                      return (
                        <button
                          key={`${index}-${line.slice(0, 16)}`}
                          type="button"
                          onClick={() => selectQuoteLine(index)}
                          aria-pressed={selected}
                          className={cx(
                            'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors',
                            selected
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'text-[var(--text-muted)] hover:bg-white/5 hover:text-[var(--text)]',
                          )}
                        >
                          <span
                            className={cx(
                              'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full border text-[9px] font-bold',
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-black'
                                : 'border-white/15 text-transparent',
                            )}
                          >
                            ✓
                          </span>
                          <span className="truncate">{line}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
                    Background
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['gradient', 'Album Color Gradient'],
                        ['cover', 'Blurred Cover Art'],
                        ['obsidian', 'Deep Obsidian'],
                        ['glass', 'Frosted Glass'],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setQuoteBg(value)}
                        aria-pressed={quoteBg === value}
                        className={cx('chip', quoteBg === value && 'active')}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
                    Ratio
                  </span>
                  <div className="flex items-center gap-1.5">
                    {(['9:16', '1:1'] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setQuoteRatio(value)}
                        aria-pressed={quoteRatio === value}
                        className={cx('chip', quoteRatio === value && 'active')}
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Preview + save/copy */}
              <div className="flex flex-shrink-0 flex-col items-center gap-3 md:w-[260px]">
                <div className="relative w-full max-w-[240px]">
                  <canvas
                    ref={quoteCanvasRef}
                    className="story-canvas"
                    style={quoteRatio === '1:1' ? { aspectRatio: '1 / 1' } : undefined}
                    aria-label="Lyric quote preview"
                  />
                  {quoteBusy ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-[22px] bg-black/45 text-xs text-white/80">
                      <Loader2 size={22} className="animate-spin" />
                      Rendering...
                    </div>
                  ) : null}
                  {quoteLines.length === 0 ? (
                    <div className="absolute inset-0 flex items-center justify-center rounded-[22px] bg-black/45 p-4 text-center text-xs text-white/70">
                      Pick a lyric line to preview
                    </div>
                  ) : null}
                </div>
                {quoteError ? <p className="text-center text-xs text-red-300">{quoteError}</p> : null}
                <div className="flex w-full flex-col gap-2">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={quoteBusy || !quoteReady}
                    onClick={saveQuoteCard}
                  >
                    {quoteBusy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save Image
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={quoteBusy || !quoteReady}
                    onClick={copyQuoteCard}
                  >
                    <Copy size={15} /> Copy
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== Add / Paste Custom Lyrics modal ===== */}
      {modal === 'custom' ? (
        <div
          className="animate-overlay-in absolute inset-0 z-40 flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Add or paste custom lyrics"
        >
          <div className="animate-fade-slide-up flex max-h-[86vh] w-full max-w-xl flex-col rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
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

      {/* ===== Karaoke mode: full-screen expanded lyrics ===== */}
      {karaoke && track ? (
        <div
          className="animate-fade-slide-up fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#07070a]"
          data-no-swipe
          role="dialog"
          aria-modal="true"
          aria-label="Karaoke mode"
        >
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage: `radial-gradient(115% 80% at 50% 0%, ${withAlpha(colorA, 0.52)} 0%, transparent 62%), radial-gradient(100% 75% at 50% 100%, ${withAlpha(colorB, 0.4)} 0%, transparent 65%)`,
            }}
            aria-hidden="true"
          />
          <div className="relative z-10 flex flex-shrink-0 flex-col items-center px-6 pt-[max(env(safe-area-inset-top),20px)] text-center">
            <p className="max-w-xl truncate text-sm font-bold text-white/90">{displayTitle}</p>
            <p className="mt-0.5 max-w-xl truncate text-xs font-semibold text-white/45">
              {displayArtist}
              {displayAlbum && !isJunkAlbum(displayAlbum) && displayAlbum !== 'Unknown Album'
                ? ` \u00b7 ${displayAlbum}`
                : ''}
            </p>
          </div>

          <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-6 text-center">
            {karaokeLyrics.length > 0 ? (
              <>
                <p className="karaoke-line karaoke-prev mb-6 min-h-[1.6em] max-w-3xl text-xl font-bold leading-snug text-white/25 sm:text-2xl">
                  {karaokePrev}
                </p>
                <p
                  key={`${karaokeIndex}-${karaokeActive}`}
                  className="karaoke-line karaoke-active max-w-4xl text-3xl font-extrabold leading-tight tracking-tight text-white sm:text-5xl"
                >
                  {karaokeActive}
                </p>
                <p className="karaoke-line karaoke-next mt-6 min-h-[1.6em] max-w-3xl text-xl font-bold leading-snug text-white/25 sm:text-2xl">
                  {karaokeNext}
                </p>
              </>
            ) : (
              <p className="scroll-area max-h-full max-w-2xl overflow-y-auto whitespace-pre-line text-2xl font-bold leading-relaxed text-white/80 sm:text-3xl">
                {lyrics?.text || 'No synced lyrics for this track yet.'}
              </p>
            )}
          </div>

          {/* Floating mini play/pause + close bar */}
          <div className="relative z-10 flex justify-center pb-[max(env(safe-area-inset-bottom),22px)]">
            <div className="flex items-center gap-3 rounded-full border border-white/10 bg-black/55 px-3 py-2 shadow-2xl backdrop-blur-2xl">
              <span className="tabular-nums min-w-[44px] text-right text-[11px] font-semibold text-white/55">
                {formatTime(player.currentTime)}
              </span>
              <button
                type="button"
                onClick={togglePlay}
                aria-label={player.isPlaying ? 'Pause' : 'Play'}
                className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-xl transition-transform duration-150 hover:bg-white/[0.06]"
              >
                {player.isPlaying ? (
                  <Pause size={20} fill="currentColor" />
                ) : (
                  <Play size={20} fill="currentColor" className="translate-x-[2px]" />
                )}
              </button>
              <span className="tabular-nums min-w-[44px] text-[11px] font-semibold text-white/55">
                {duration > 0 ? formatTime(duration) : '--:--'}
              </span>
              <span className="h-6 w-px bg-white/10" aria-hidden="true" />
              <button
                type="button"
                onClick={toggleVocalReducer}
                aria-label="Sing — toggle vocal reducer"
                aria-pressed={player.vocalReducer}
                title="Sing / Vocal Reducer"
                className={cx(
                  'flex h-9 items-center gap-1.5 rounded-full border px-3 text-[11px] font-bold transition-colors',
                  player.vocalReducer
                    ? 'border-emerald-300/50 bg-emerald-500/20 text-emerald-300'
                    : 'border-white/10 bg-white/[0.04] text-white/70 hover:text-white',
                )}
              >
                <Mic2 size={15} /> Sing
              </button>
              <IconButton label="Close karaoke mode" onClick={() => setKaraoke(false)}>
                <ChevronDown size={19} />
              </IconButton>
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== Mobile: expanded scrollable lyrics card (peek-up sheet) ===== */}
      {isMobilePlayer && track && mobileLyricsOpen ? (
        <div
          className="animate-overlay-in absolute inset-0 z-30 flex flex-col justify-end bg-black/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Lyrics card"
          data-no-swipe
          onClick={() => setMobileLyricsOpen(false)}
        >
          <div
            className="animate-sheet-up flex h-[92%] w-full flex-col overflow-hidden rounded-t-3xl border-t border-white/10 bg-zinc-950/92 shadow-[0_-24px_80px_rgba(0,0,0,0.75)] backdrop-blur-2xl saturate-150"
            onClick={(event) => event.stopPropagation()}
            data-no-swipe
          >
            <div
              className="flex flex-shrink-0 flex-col items-center pt-2.5"
              onTouchStart={(event) => {
                lyricsSheetDragStartY.current = event.touches[0]?.clientY ?? null;
              }}
              onTouchEnd={(event) => {
                const start = lyricsSheetDragStartY.current;
                lyricsSheetDragStartY.current = null;
                if (start == null) return;
                const end = event.changedTouches[0]?.clientY ?? start;
                if (end - start > 60) setMobileLyricsOpen(false);
              }}
            >
              <div className="h-1 w-10 rounded-full bg-white/25" aria-hidden="true" />
            </div>
            <div className="flex flex-shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-white/45">Lyrics</p>
                <p className="truncate text-sm font-bold text-white">{displayTitle}</p>
              </div>
              <div className="flex flex-shrink-0 items-center gap-0.5 text-white/75">
                <button
                  type="button"
                  onClick={() => {
                    setMobileLyricsOpen(false);
                    setKaraoke(true);
                  }}
                  aria-label="Open karaoke mode"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 transition-transform duration-150 hover:bg-white/[0.06]"
                >
                  <Maximize2 size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileLyricsOpen(false);
                    openLyricShare();
                  }}
                  disabled={quoteSource.length === 0}
                  aria-label="Share lyric quote"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 transition-transform duration-150 hover:bg-white/[0.06] disabled:opacity-35"
                >
                  <Share2 size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => setMobileLyricsOpen(false)}
                  aria-label="Close lyrics"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 transition-transform duration-150 hover:bg-white/[0.06]"
                >
                  <ChevronDown size={20} />
                </button>
              </div>
            </div>
            <div className="relative flex min-h-0 flex-1 flex-col px-1 pb-[max(env(safe-area-inset-bottom),16px)]">
              {status === 'loading' ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 text-white/60">
                  <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
                  <p className="text-xs">Looking up lyrics for {displayTitle}...</p>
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
        </div>
      ) : null}

      {/* ===== Mobile: frosted ••• action sheet ===== */}
      {isMobilePlayer && track && mobileSheet ? (
        <div
          className="animate-overlay-in absolute inset-0 z-40 flex items-end justify-center bg-black/55 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Track actions"
          data-no-swipe
          onClick={() => setMobileSheet(false)}
        >
          <div
            className="animate-sheet-up flex w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-b-0 border-white/10 bg-zinc-900/85 pb-[max(env(safe-area-inset-bottom),12px)] shadow-[0_-24px_80px_rgba(0,0,0,0.75)] backdrop-blur-2xl saturate-150"
            onClick={(event) => event.stopPropagation()}
            data-no-swipe
          >
            <div className="flex flex-col items-center pt-2.5">
              <div className="h-1 w-10 rounded-full bg-white/25" aria-hidden="true" />
            </div>
            <div className="flex items-center gap-3 px-4 pb-3 pt-2">
              <div className="h-11 w-11 flex-shrink-0 overflow-hidden rounded-xl border border-white/10">
                <Cover
                  src={displayCoverArt}
                  alt={displayAlbum || displayTitle}
                  rounded="rounded-xl"
                  className="h-11 w-11"
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-white">{displayTitle}</p>
                <p className="truncate text-xs text-white/60">{displayArtist}</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileSheet(false)}
                aria-label="Close actions"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-transform duration-150 hover:bg-white/[0.06]"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex flex-col gap-0.5 px-2 pb-2">
              <button
                type="button"
                className={mobileSheetItemClass}
                disabled={downloading}
                onClick={() => {
                  setMobileSheet(false);
                  void download(track);
                }}
              >
                <span className={mobileSheetIconClass}>
                  {downloading ? (
                    <Loader2 size={16} className="animate-spin text-[var(--accent)]" />
                  ) : (
                    <Download size={16} />
                  )}
                </span>
                <span className="flex-1">Download MP3</span>
                {downloading ? <span className="text-[11px] text-white/50">Preparing…</span> : null}
              </button>
              <button
                type="button"
                className={mobileSheetItemClass}
                disabled={offline || caching}
                onClick={() => {
                  setMobileSheet(false);
                  void cache(track);
                }}
              >
                <span className={mobileSheetIconClass}>
                  {caching ? (
                    <Loader2 size={16} className="animate-spin text-[var(--accent)]" />
                  ) : (
                    <CloudDownload size={16} />
                  )}
                </span>
                <span className="flex-1">Save Offline</span>
                {offline ? <Check size={16} className="text-emerald-400" /> : null}
              </button>
              <button
                type="button"
                className={mobileSheetItemClass}
                aria-pressed={player.studioPolish}
                onClick={() => {
                  setStudioPolish(!player.studioPolish);
                  setMobileSheet(false);
                }}
              >
                <span className={mobileSheetIconClass}>
                  <Waves size={16} />
                </span>
                <span className="flex-1">Studio Polish</span>
                {player.studioPolish ? <Check size={16} className="text-emerald-400" /> : null}
              </button>
              <button
                type="button"
                className={cx(mobileSheetItemClass, abActive && 'text-emerald-300')}
                aria-pressed={abActive}
                onClick={() => {
                  cycleABLoop();
                  setMobileSheet(false);
                }}
              >
                <span className={mobileSheetIconClass}>
                  <Repeat2 size={16} />
                </span>
                <span className="flex-1">A-B Loop</span>
                {abStart != null ? <span className="text-[11px] font-semibold text-white/50">{abLabel}</span> : null}
              </button>
              <button
                type="button"
                className={mobileSheetItemClass}
                aria-pressed={mode === 'video'}
                onClick={() => {
                  setMobileSheet(false);
                  switchMode(mode === 'video' ? 'lyrics' : 'video');
                }}
              >
                <span className={mobileSheetIconClass}>
                  <MonitorPlay size={16} />
                </span>
                <span className="flex-1">Music Video Mode</span>
                {mode === 'video' ? <Check size={16} className="text-emerald-400" /> : null}
              </button>
              <button
                type="button"
                className={mobileSheetItemClass}
                aria-pressed={vinyl}
                onClick={() => {
                  setVinyl((current) => !current);
                  setMobileSheet(false);
                }}
              >
                <span className={mobileSheetIconClass}>
                  <Disc3 size={16} />
                </span>
                <span className="flex-1">8SPINE Vinyl</span>
                {vinyl ? <Check size={16} className="text-emerald-400" /> : null}
              </button>
              <button
                type="button"
                className={mobileSheetItemClass}
                onClick={() => {
                  setMobileSheet(false);
                  setShareError(null);
                  setModal('share');
                }}
              >
                <span className={mobileSheetIconClass}>
                  <Camera size={16} />
                </span>
                <span className="flex-1">Share Story Card</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== Mobile: queue sheet ===== */}
      {isMobilePlayer && track && queueSheetOpen ? (
        <div
          className="animate-overlay-in absolute inset-0 z-40 flex items-end justify-center bg-black/55 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Playback queue"
          data-no-swipe
          onClick={() => setQueueSheetOpen(false)}
        >
          <div
            className="animate-sheet-up flex max-h-[76%] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-b-0 border-white/10 bg-zinc-900/85 shadow-[0_-24px_80px_rgba(0,0,0,0.75)] backdrop-blur-2xl saturate-150"
            onClick={(event) => event.stopPropagation()}
            data-no-swipe
          >
            <div className="flex flex-col items-center pt-2.5">
              <div className="h-1 w-10 rounded-full bg-white/25" aria-hidden="true" />
            </div>
            <div className="flex flex-shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-2">
              <div className="flex items-center gap-2">
                <ListMusic size={16} className="text-white/60" />
                <p className="text-sm font-bold text-white">Queue</p>
                <span className="tabular-nums rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white/60">
                  {player.queue.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setQueueSheetOpen(false)}
                aria-label="Close queue"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-transform duration-150 hover:bg-white/[0.06]"
              >
                <X size={16} />
              </button>
            </div>
            <div className="scroll-area min-h-0 flex-1 px-2 pb-[max(env(safe-area-inset-bottom),14px)] pt-1">
              {player.queue.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-white/55">
                  Nothing queued yet. Play a playlist or album to line up tracks.
                </p>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {player.queue.map((item, index) => {
                    const active = index === player.queueIndex;
                    return (
                      <button
                        key={`${item.id}-${index}`}
                        type="button"
                        onClick={() => {
                          jumpToQueueIndex(index);
                          setQueueSheetOpen(false);
                        }}
                        aria-current={active ? 'true' : undefined}
                        className={cx(
                          'flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors',
                          active ? 'bg-white/10' : 'hover:bg-white/5',
                        )}
                      >
                        <Cover
                          src={item.coverArt}
                          alt={item.album || item.title}
                          rounded="rounded-lg"
                          className="h-10 w-10"
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className={cx(
                              'block truncate text-[13px] font-semibold',
                              active ? 'text-emerald-400' : 'text-white',
                            )}
                          >
                            {sanitizeTrack(item).title}
                          </span>
                          <span className="block truncate text-[11px] text-white/55">
                            {sanitizeTrack(item).artist}
                          </span>
                        </span>
                        {active ? <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-emerald-400" /> : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
