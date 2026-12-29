import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CircleAlert,
  CloudDownload,
  Disc3,
  Download,
  ExternalLink,
  ListMusic,
  Loader2,
  MoreHorizontal,
  Music2,
  Play,
  Plus,
  Search,
  Users,
  Zap,
} from 'lucide-react';
import { getErrorMessage, apiJson, resolveApiUrl } from '../api/base';
import { searchAudiomack } from '../api/audiomack.adapter';
import { searchSoundCloud } from '../api/soundcloud.adapter';
import { searchYouTube } from '../api/audiomack.adapter';
import { useDownloadTrack, useOfflineCacheTrack } from '../hooks/useTrackActions';
import { useStore } from '../store';
import type { CatalogAlbum, CatalogArtist, Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { sanitizeTrack } from '../utils/metadata';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { loadTaste, toggleFollowedArtist, takeSearchIntent } from '../utils/taste';
import { Cover, IconButton, SectionCard, SourceBadge } from './common';

type Tab = 'tracks' | 'playlists' | 'artists' | 'albums';
type SourceFilter = 'soundcloud' | 'audiomack' | 'youtube';

const TABS: Array<{ id: Tab; label: string; icon: typeof Music2 }> = [
  { id: 'tracks', label: 'Tracks', icon: Music2 },
  { id: 'playlists', label: 'Community Playlists', icon: ListMusic },
  { id: 'artists', label: 'Artists', icon: Users },
  { id: 'albums', label: 'Albums', icon: Disc3 },
];

const SOURCE_FILTERS: Array<{ id: SourceFilter; label: string }> = [
  { id: 'soundcloud', label: 'SoundCloud' },
  { id: 'audiomack', label: 'Audiomack' },
  { id: 'youtube', label: 'YouTube' },
];

const menuItemClass =
  'flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-[var(--text)] transition-colors hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed';

interface ServerTrack {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  coverArt?: string;
  audioUrl?: string;
  source?: string;
  sourceId?: string;
  genre?: string;
  year?: number;
  shareUrl?: string;
  addedAt?: number;
}

function normalizeServerTrack(raw: ServerTrack, fallbackSource: SourceFilter, index: number): Track | null {
  if (!raw || !raw.title) return null;
  const source = (raw.source === 'soundcloud' || raw.source === 'audiomack' || raw.source === 'youtube'
    ? raw.source
    : fallbackSource) as Track['source'];
  const sourceId = raw.sourceId || String(raw.id || '').replace(/^[a-z-]+:/, '');
  const rawId = raw.id && raw.id.includes(':') ? raw.id : `${source}:${sourceId || index}`;
  const audioUrl =
    source === 'youtube'
      ? raw.audioUrl || ''
      : raw.audioUrl || (source === 'audiomack' ? `/api/audiomack/stream?id=${sourceId}` : `/api/soundcloud/stream?id=${sourceId}`);
  return sanitizeTrack({
    id: rawId,
    title: raw.title.trim() || 'Untitled',
    artist: raw.artist?.trim() || 'Unknown Artist',
    album: raw.album?.trim() || 'Single',
    duration: Number(raw.duration) || 0,
    coverArt: raw.coverArt || PLACEHOLDER_COVER,
    audioUrl: audioUrl ? resolveApiUrl(audioUrl) : undefined,
    source,
    sourceId,
    genre: raw.genre,
    year: raw.year,
    shareUrl: raw.shareUrl,
    addedAt: raw.addedAt ?? Date.now() + index,
  });
}

interface CommunityPlaylist {
  id: string;
  source: 'soundcloud' | 'audiomack';
  title: string;
  creator: string;
  description: string;
  trackCount: number;
  duration: number;
  coverArt: string;
  genre: string;
  shareUrl: string;
}

function interleave<T>(groups: T[][]): T[] {
  const out: T[] = [];
  const max = Math.max(0, ...groups.map((group) => group.length));
  for (let index = 0; index < max; index += 1) {
    for (const group of groups) {
      if (group[index]) out.push(group[index]);
    }
  }
  return out;
}

export function SearchView() {
  const intent = useMemo(() => takeSearchIntent(), []);
  const [tab, setTab] = useState<Tab>(intent?.tab ?? 'tracks');
  const [sources, setSources] = useState<Set<SourceFilter>>(() => new Set<SourceFilter>(['soundcloud', 'audiomack', 'youtube']));
  const [query, setQuery] = useState(intent?.query ?? '');
  const [submitted, setSubmitted] = useState(intent?.query ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tracks, setTracks] = useState<Track[]>([]);
  const [total, setTotal] = useState(0);
  const [playlists, setPlaylists] = useState<CommunityPlaylist[]>([]);
  const [artists, setArtists] = useState<CatalogArtist[]>([]);
  const [albums, setAlbums] = useState<CatalogAlbum[]>([]);
  const [taste, setTaste] = useState(loadTaste);

  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const [expandedPlaylist, setExpandedPlaylist] = useState<string | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<Record<string, Track[]>>({});
  const [playlistBusy, setPlaylistBusy] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const requestRef = useRef(0);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const runSearchRef = useRef<((q: string, tab: Tab, sources: SourceFilter[]) => Promise<void>) | null>(null);
  const sourcesRef = useRef(sources);

  useEffect(() => {
    if (!openMenuId) return;
    const onDown = (event: PointerEvent) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(event.target as Node)) {
        setOpenMenuId(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenuId]);

  const addTracks = useStore((state) => state.addTracks);
  const createPlaylist = useStore((state) => state.createPlaylist);
  const playTrack = useStore((state) => state.playTrack);
  const previewDrop = useStore((state) => state.previewDrop);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const openTrackContextMenu = useStore((state) => state.openTrackContextMenu);
  const notify = useStore((state) => state.notify);
  const library = useStore((state) => state.library);
  const stats = useStore((state) => state.stats);
  const dismissSearchResult = useStore((state) => state.dismissSearchResult);
  const dismissedTrackIds = useStore((state) => state.dismissedTrackIds);
  const dismissedArtists = useStore((state) => state.dismissedArtists);
  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  const selectedSources = useMemo(() => Array.from(sources), [sources]);

  const dynamicChips = useMemo(() => {
    // --- Artist chips: scored from followed artists + Spotify seeds + library + listening stats ---
    const artistScore = new Map<string, { name: string; score: number }>();
    const addArtist = (name: string, weight: number) => {
      const trimmed = name?.trim();
      if (!trimmed || trimmed.length < 2) return;
      const key = trimmed.toLowerCase();
      const existing = artistScore.get(key);
      if (existing) {
        existing.score += weight;
      } else {
        artistScore.set(key, { name: trimmed, score: weight });
      }
    };
    taste.followedArtists.forEach((a) => addArtist(a, 3));
    taste.seeds.forEach((s) => addArtist(s, 2));
    [...taste.spotifyEntries, ...taste.lastfmEntries].slice(0, 20).forEach((e) => addArtist(e.artist, 1));
    library.slice(0, 50).forEach((t) => addArtist(t.artist, 1));
    Object.entries(stats.artists).forEach(([name, stat]) => {
      if (stat.plays > 0) addArtist(name, 1);
    });
    const topArtists = [...artistScore.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((v) => v.name);

    // --- Vibe/chip genres: scored from library genres + listening stats genres ---
    const genreScore = new Map<string, { name: string; score: number }>();
    const addGenre = (genre: string | undefined, weight: number) => {
      const trimmed = genre?.trim();
      if (!trimmed || trimmed.length < 2) return;
      const key = trimmed.toLowerCase();
      const existing = genreScore.get(key);
      if (existing) {
        existing.score += weight;
      } else {
        genreScore.set(key, { name: trimmed, score: weight });
      }
    };
    library.slice(0, 50).forEach((t) => addGenre(t.genre, 1));
    Object.values(stats.tracks).forEach((s) => addGenre(s.genre, 1));
    const topGenres = [...genreScore.values()]
      .filter((v) => v.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((v) => v.name);

    return { topArtists, topGenres };
  }, [taste.followedArtists, taste.seeds, taste.spotifyEntries, taste.lastfmEntries, library, stats]);

  const runSearch = async (nextQuery: string, nextTab: Tab, nextSources: SourceFilter[]) => {
    const trimmed = nextQuery.trim();
    if (!trimmed) {
      setError('Type a track, artist, album or playlist to search.');
      return;
    }
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    setError(null);
    setExpandedPlaylist(null);
    try {
      if (nextTab === 'tracks') {
        const active = nextSources.length > 0 ? nextSources : (['soundcloud', 'audiomack', 'youtube'] as SourceFilter[]);
        const jobs = active.map(async (source) => {
          const hints = { dismissedIds: dismissedTrackIds, dismissedArtists, followedArtists: taste.followedArtists };
          if (source === 'soundcloud') return (await searchSoundCloud(trimmed, 1, 16, hints)).tracks;
          if (source === 'audiomack') return (await searchAudiomack(trimmed, 1, 16, hints)).tracks;
          return (await searchYouTube(trimmed, 1, 12, hints)).tracks;
        });
        const settled = await Promise.allSettled(jobs);
        if (requestRef.current !== requestId) return;
        const groups = settled
          .filter((item): item is PromiseFulfilledResult<Track[]> => item.status === 'fulfilled')
          .map((item) => item.value);
        if (groups.length === 0) {
          const firstError = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
          throw new Error(firstError ? getErrorMessage(firstError.reason) : 'Search failed.');
        }
        const merged = interleave(groups);
        setTracks(merged);
        setTotal(merged.length);
      } else if (nextTab === 'playlists') {
        const params = new URLSearchParams({ q: trimmed, limit: '18' });
        if (activePlaylistSource(nextSources)) params.set('source', activePlaylistSource(nextSources) as string);
        const data = await apiJson<{ playlists?: CommunityPlaylist[] }>(`/api/playlists/search?${params.toString()}`, {
          timeoutMs: 30000,
        });
        if (requestRef.current !== requestId) return;
        setPlaylists(data.playlists ?? []);
      } else if (nextTab === 'artists') {
        const data = await apiJson<{ artists?: CatalogArtist[] }>(
          `/api/discover/artists?q=${encodeURIComponent(trimmed)}&limit=18`,
          { timeoutMs: 30000 },
        );
        if (requestRef.current !== requestId) return;
        setArtists(data.artists ?? []);
      } else {
        const data = await apiJson<{ albums?: CatalogAlbum[] }>(
          `/api/discover/albums?q=${encodeURIComponent(trimmed)}&limit=18`,
          { timeoutMs: 30000 },
        );
        if (requestRef.current !== requestId) return;
        setAlbums(data.albums ?? []);
      }
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setError(getErrorMessage(err));
      setTracks([]);
      setPlaylists([]);
      setArtists([]);
      setAlbums([]);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  };

  function activePlaylistSource(active: SourceFilter[]): 'soundcloud' | 'audiomack' | null {
    if (active.length === 1 && active[0] !== 'youtube') return active[0];
    return null;
  }

  useEffect(() => {
    if (intent?.query) {
      void runSearch(intent.query, intent.tab, Array.from(sources));
    }
    // Only run once for the initial search handoff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the ref always pointing at the latest runSearch for event-driven handoffs.
  useEffect(() => {
    runSearchRef.current = runSearch;
  });

  // Live handoff from the TopBar autocomplete while SearchView is already mounted.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ query?: string; tab?: Tab }>).detail;
      const nextQuery = detail?.query?.trim();
      if (!nextQuery) return;
      const nextTab: Tab = detail?.tab ?? 'tracks';
      setQuery(nextQuery);
      setSubmitted(nextQuery);
      setTab(nextTab);
      void runSearchRef.current?.(nextQuery, nextTab, Array.from(sourcesRef.current));
    };
    window.addEventListener('obsidian:topbar-search', handler);
    return () => window.removeEventListener('obsidian:topbar-search', handler);
  }, []);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(query);
    void runSearch(query, tab, selectedSources);
  };

  const switchTab = (nextTab: Tab) => {
    setTab(nextTab);
    setError(null);
    if (submitted.trim()) {
      void runSearch(query, nextTab, selectedSources);
    }
  };

  const toggleSource = (source: SourceFilter) => {
    setSources((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  };

  const runSuggestion = (value: string) => {
    setQuery(value);
    setSubmitted(value);
    void runSearch(value, tab, selectedSources);
  };

  const handleAdd = (track: Track) => {
    addTracks([track]);
    setAddedIds((prev) => new Set(prev).add(track.id));
    notify(`Added "${track.title}" to your library.`, 'success');
  };

  const dismissTrack = (track: Track) => {
  // Call the store action to dismiss this track/artist
  // This sets pendingUndoTrack and shows the undo toast with "Hide all by [Artist]" option
  dismissSearchResult(track, false); // hideArtist=false: only dismiss this track, not artist
};

const handlePlay = (track: Track, queue: Track[]) => {
    if (!track.audioUrl && track.source !== 'youtube') {
      if (track.shareUrl) window.open(track.shareUrl, '_blank', 'noopener');
      else notify('This track has no audio stream.', 'info');
      return;
    }
    addTracks([track]);
    playTrack(track, queue.filter((item) => item.audioUrl || item.source === 'youtube'));
  };

  const loadPlaylistTracks = async (playlist: CommunityPlaylist): Promise<Track[]> => {
    if (playlistTracks[playlist.id]) return playlistTracks[playlist.id];
    const data = await apiJson<{ tracks?: ServerTrack[] }>(
      `/api/playlists/tracks?id=${encodeURIComponent(playlist.id)}&source=${playlist.source}`,
      { timeoutMs: 30000 },
    );
    const mapped = (data.tracks ?? [])
      .map((raw, index) => normalizeServerTrack(raw, playlist.source, index))
      .filter((track): track is Track => Boolean(track));
    setPlaylistTracks((prev) => ({ ...prev, [playlist.id]: mapped }));
    return mapped;
  };

  const handleTogglePlaylist = async (playlist: CommunityPlaylist) => {
    if (expandedPlaylist === playlist.id) {
      setExpandedPlaylist(null);
      return;
    }
    setExpandedPlaylist(playlist.id);
    if (playlistTracks[playlist.id]) return;
    setPlaylistBusy(playlist.id);
    try {
      await loadPlaylistTracks(playlist);
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setPlaylistBusy(null);
    }
  };

  const handleImportPlaylist = async (playlist: CommunityPlaylist) => {
    setPlaylistBusy(playlist.id);
    try {
      const loaded = await loadPlaylistTracks(playlist);
      if (loaded.length === 0) {
        notify('This playlist has no playable tracks.', 'info');
        return;
      }
      addTracks(loaded);
      const id = createPlaylist({
        title: playlist.title,
        description: playlist.description || `Imported from ${playlist.source === 'audiomack' ? 'Audiomack' : 'SoundCloud'} by ${playlist.creator}`,
        trackIds: loaded.map((track) => track.id),
        source: 'imported',
        coverArt: playlist.coverArt || loaded[0]?.coverArt,
      });
      setAddedIds((prev) => {
        const next = new Set(prev);
        loaded.forEach((track) => next.add(track.id));
        return next;
      });
      notify(`Saved "${playlist.title}" with ${loaded.length} tracks.`, 'success');
      void id;
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setPlaylistBusy(null);
    }
  };

  const searchFor = (value: string) => {
    setQuery(value);
    setSubmitted(value);
    setTab('tracks');
    void runSearch(value, 'tracks', selectedSources);
  };

  const toggleFollow = (artist: CatalogArtist) => {
    setTaste((prev) => toggleFollowedArtist(prev, artist.name));
  };

  const isFollowing = (name: string) =>
    taste.followedArtists.some((item) => item.toLowerCase() === name.toLowerCase());

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 sm:px-6">
      <div className="mb-4 flex items-center">
        <div className="inline-flex max-w-full flex-nowrap overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1 min-w-0 scrollbar-none">
          {TABS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchTab(item.id)}
                aria-pressed={tab === item.id}
                className={cx(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-colors',
                  tab === item.id
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]',
                )}
              >
                <Icon size={14} /> {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mb-4 flex flex-col gap-2 sm:flex-row min-w-0">
        <div className="relative flex-1">
          <Search size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)]" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              tab === 'tracks'
                ? 'Search tracks...'
                : tab === 'playlists'
                  ? 'Search community playlists...'
                  : tab === 'artists'
                    ? 'Search artists...'
                    : 'Search albums...'
            }
            className="input"
            style={{ paddingLeft: '2.75rem' }}
            aria-label="Search query"
            enterKeyHint="search"
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
          Search
        </button>
      </form>

      {tab === 'tracks' || tab === 'playlists' ? (
        <div className="mb-4 flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-xs font-medium text-[var(--text-faint)]">Sources:</span>
          {SOURCE_FILTERS.map((source) => {
            const active = sources.has(source.id);
            const playlistUnsupported = tab === 'playlists' && source.id === 'youtube';
            return (
              <button
                key={source.id}
                type="button"
                disabled={playlistUnsupported}
                onClick={() => toggleSource(source.id)}
                aria-pressed={active}
                title={playlistUnsupported ? 'YouTube does not expose community playlists here' : `Toggle ${source.label}`}
                className={cx('chip', active && 'active', playlistUnsupported && 'opacity-40')}
              >
                {active ? <Check size={12} /> : null}
                {source.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {!submitted && !loading && !error ? (
        <>
          {/* ===== Because You Listen To ===== */}
          {dynamicChips.topArtists.length > 0 ? (
            <div className="mb-5 flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-xs font-medium text-[var(--text-faint)]">Because You Listen To</span>
              {dynamicChips.topArtists.map((artistName) => {
                const active = submitted.toLowerCase() === artistName.toLowerCase();
                const following = isFollowing(artistName);
                return (
                  <button
                    key={artistName}
                    type="button"
                    className={cx(
                      'flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors',
                      active ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'hover:bg-[var(--surface-3)]',
                    )}
                    style={following && !active ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
                    onClick={() => {
                      if (active) {
                        setQuery('');
                        setSubmitted('');
                        setTracks([]);
                        setTotal(0);
                        setError(null);
                      } else {
                        runSuggestion(artistName);
                      }
                    }}
                  >
                    {active || following ? <Check size={12} /> : null}
                    <span>{artistName}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* ===== Mood & Subgenre Tiles ===== */}
          {dynamicChips.topGenres.length > 0 ? (
            <div className="mb-5 flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-xs font-medium text-[var(--text-faint)]">Your Vibe:</span>
              {dynamicChips.topGenres.map((genre) => {
                const active = submitted.toLowerCase() === genre.toLowerCase();
                return (
                  <button
                    key={genre}
                    type="button"
                    className={cx('chip', active && 'active')}
                    onClick={() => {
                      if (active) {
                        setQuery('');
                        setSubmitted('');
                        setTracks([]);
                        setTotal(0);
                        setError(null);
                      } else {
                        runSuggestion(genre);
                      }
                    }}
                  >
                    {genre}
                  </button>
                );
              })}
            </div>
          ) : null}
        </>
      ) : null}

      {error ? (
        <div className="mb-4 flex items-start gap-3 rounded-2xl border border-red-400/25 bg-red-400/10 px-4 py-3 text-sm text-red-200">
          <CircleAlert size={18} className="mt-0.5 flex-shrink-0" />
          <div>
            <p className="font-semibold">Search failed</p>
            <p className="mt-0.5 text-red-200/80">{error}</p>
          </div>
        </div>
      ) : null}

      {loading ? (
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
            <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
            <p className="text-sm text-[var(--text-muted)]">Searching...</p>
          </div>
        </SectionCard>
      ) : null}

      {!loading && submitted && !error && tab === 'tracks' ? (
        tracks.length === 0 ? (
          <SectionCard>
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm font-semibold">Nothing matched that search</p>
              <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                Try a different spelling, a shorter phrase, or toggle another source filter.
              </p>
            </div>
          </SectionCard>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-[var(--text-muted)]">
                Showing {tracks.length} result{tracks.length === 1 ? '' : 's'} for &ldquo;{submitted}&rdquo;
                {total > tracks.length ? ` of ${total}` : ''}
              </p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const fresh = tracks.filter((track) => !addedIds.has(track.id) && track.source !== 'youtube');
                  if (fresh.length === 0) {
                    notify('All playable results are already in your library.', 'info');
                    return;
                  }
                  addTracks(fresh);
                  setAddedIds((prev) => {
                    const next = new Set(prev);
                    fresh.forEach((track) => next.add(track.id));
                    return next;
                  });
                  notify(`Added ${fresh.length} track${fresh.length === 1 ? '' : 's'} to your library.`, 'success');
                }}
              >
                <Plus size={14} /> Add all
              </button>
            </div>
            <SectionCard className="p-2 sm:p-3">
              <div className="stagger-list flex flex-col gap-0.5 min-w-0">
                {tracks.map((track) => {
                  const added = addedIds.has(track.id);
                  const isYouTube = track.source === 'youtube' || !track.audioUrl;
                  const downloading = downloadBusyId === track.id;
                  const caching = cacheBusyId === track.id;
                  return (
                    <div
                      key={track.id}
                      className="group flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-[var(--surface-2)] sm:px-3"
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openTrackContextMenu(track, e.clientX, e.clientY);
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => handlePlay(track, tracks)}
                        className="relative h-11 w-11 flex-shrink-0 overflow-hidden rounded-xl"
                        aria-label={`Play ${track.title}`}
                        title={isYouTube ? 'Open on YouTube' : 'Play'}
                      >
                        <Cover src={track.coverArt} alt={track.album || track.title} className="h-11 w-11" />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                          <Play size={16} fill="currentColor" className="translate-x-[1px]" />
                        </span>
                      </button>
                      <div className="min-w-0 flex-1 pr-2">
                        <p className="truncate text-[13.5px] font-semibold">{track.title}</p>
                        <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[var(--text-muted)]">
                          <span className="truncate">{track.artist}</span>
                          <button
                            type="button"
                            title="Hide track & train search"
                            className="ml-1 text-[var(--text-faint)] hover:text-red-400 text-xs transition-colors"
                            onClick={() => dismissTrack(track)}
                          >
                            ×
                          </button>
                          <span className="text-[var(--text-faint)]">&middot;</span>
                          <span className="hidden truncate sm:inline">{track.album}</span>
                        </p>
                      </div>
                      <SourceBadge source={track.source} className="hidden lg:inline-flex" />
                      <span className="tabular-nums hidden w-11 flex-shrink-0 text-right text-xs text-[var(--text-muted)] sm:block">
                        {track.duration > 0 ? formatTime(track.duration) : '--:--'}
                      </span>

                      {/* Desktop inline secondary actions (sm+) */}
                      <div className="hidden flex-shrink-0 items-center gap-0.5 sm:flex">
                        {isYouTube ? (
                          track.shareUrl ? (
                            <a
                              href={track.shareUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="icon-btn icon-btn-sm"
                              title="Open on YouTube"
                              aria-label="Open on YouTube"
                            >
                              <ExternalLink size={15} />
                            </a>
                          ) : null
                        ) : (
                          <>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              onClick={() => previewDrop(track, tracks)}
                              title="Preview Drop (15s from 30%)"
                              aria-label="Preview Drop"
                            >
                              <Zap size={15} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              disabled={downloading}
                              onClick={() => void download(track)}
                              title="Download audio file"
                              aria-label="Download audio file"
                            >
                              {downloading ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              disabled={caching}
                              onClick={() => void cache(track)}
                              title="Save for offline playback"
                              aria-label="Save for offline playback"
                            >
                              {caching ? <Loader2 size={15} className="animate-spin" /> : <CloudDownload size={15} />}
                            </button>
                          </>
                        )}
                      </div>

                      {/* Mobile: compact ••• popover for secondary actions */}
                      <div
                        className="relative flex flex-shrink-0 sm:hidden"
                        ref={openMenuId === track.id ? mobileMenuRef : undefined}
                      >
                        <IconButton
                          label="More actions"
                          small
                          active={openMenuId === track.id}
                          onClick={() => setOpenMenuId((current) => (current === track.id ? null : track.id))}
                        >
                          <MoreHorizontal size={16} />
                        </IconButton>
                        {openMenuId === track.id ? (
                          <div className="popover-surface absolute right-0 top-full z-30 mt-1 w-48 rounded-2xl border border-white/10 bg-black/55 p-1.5 shadow-2xl backdrop-blur-2xl">
                            {isYouTube ? (
                              track.shareUrl ? (
                                <a
                                  href={track.shareUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={menuItemClass}
                                  onClick={() => setOpenMenuId(null)}
                                >
                                  <ExternalLink size={14} /> Open on YouTube
                                </a>
                              ) : null
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className={menuItemClass}
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    previewDrop(track, tracks);
                                  }}
                                >
                                  <Zap size={14} /> Preview Drop
                                </button>
                                <button
                                  type="button"
                                  className={menuItemClass}
                                  disabled={downloading}
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void download(track);
                                  }}
                                >
                                  {downloading ? (
                                    <Loader2 size={14} className="animate-spin" />
                                  ) : (
                                    <Download size={14} />
                                  )}
                                  Download MP3
                                </button>
                                <button
                                  type="button"
                                  className={menuItemClass}
                                  disabled={caching}
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void cache(track);
                                  }}
                                >
                                  {caching ? (
                                    <Loader2 size={14} className="animate-spin" />
                                  ) : (
                                    <CloudDownload size={14} />
                                  )}
                                  Save Offline
                                </button>
                              </>
                            )}
                          </div>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        className={cx('btn btn-sm flex-shrink-0', added ? 'btn-ghost' : 'btn-primary')}
                        disabled={added}
                        onClick={() => handleAdd(track)}
                      >
                        {added ? 'Added' : <><Plus size={14} /> Add</>}
                      </button>
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          </>
        )
      ) : null}

      {!loading && submitted && !error && tab === 'playlists' ? (
        playlists.length === 0 ? (
          <SectionCard>
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm font-semibold">No community playlists found</p>
              <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                Try another keyword or check that SoundCloud or Audiomack is enabled in the source filters.
              </p>
            </div>
          </SectionCard>
        ) : (
          <div className="stagger-list grid gap-4 sm:grid-cols-2 xl:grid-cols-3 min-w-0">
            {playlists.map((playlist) => {
              const expanded = expandedPlaylist === playlist.id;
              const busy = playlistBusy === playlist.id;
              const loaded = playlistTracks[playlist.id] ?? [];
              return (
                <div key={playlist.id} className="bg-zinc-900/60 border border-white/10 rounded-2xl p-4">
                  <div className="flex gap-3">
                    <Cover src={playlist.coverArt} alt={playlist.title} className="h-16 w-16" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold">{playlist.title}</p>
                      <p className="truncate text-xs text-[var(--text-muted)]">
                        {playlist.creator} &middot; {playlist.trackCount} tracks
                      </p>
                      <div className="mt-1.5 flex items-center gap-2">
                        <SourceBadge source={playlist.source} />
                        {playlist.genre ? (
                          <span className="truncate text-[11px] text-[var(--text-faint)]">{playlist.genre}</span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  {playlist.description ? (
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[var(--text-muted)]">
                      {playlist.description}
                    </p>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void handleTogglePlaylist(playlist)}
                    >
                      {busy ? <Loader2 size={14} className="animate-spin" /> : <ListMusic size={14} />}
                      {expanded ? 'Hide tracks' : 'View tracks'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() => void handleImportPlaylist(playlist)}
                    >
                      <Plus size={14} /> Save playlist
                    </button>
                    {playlist.shareUrl ? (
                      <a
                        href={playlist.shareUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="icon-btn icon-btn-sm"
                        title="Open original playlist"
                        aria-label="Open original playlist"
                      >
                        <ExternalLink size={14} />
                      </a>
                    ) : null}
                  </div>
                  {expanded ? (
                    <div className="mt-3 flex flex-col gap-1 border-t border-white/10 pt-3">
                      {busy && loaded.length === 0 ? (
                        <p className="py-2 text-center text-xs text-[var(--text-muted)]">Loading tracks...</p>
                      ) : loaded.length === 0 ? (
                        <p className="py-2 text-center text-xs text-[var(--text-muted)]">No playable tracks in this playlist.</p>
                      ) : (
                        loaded.slice(0, 30).map((track, index) => (
                          <div key={`${track.id}-${index}`} className="flex items-center gap-2 rounded-xl px-1 py-1.5 hover:bg-white/5">
                            <button
                              type="button"
                              className="relative h-9 w-9 flex-shrink-0 overflow-hidden rounded-lg"
                              onClick={() => handlePlay(track, loaded)}
                              aria-label={`Play ${track.title}`}
                            >
                              <Cover src={track.coverArt} alt={track.title} className="h-9 w-9" rounded="rounded-lg" />
                            </button>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-semibold">{track.title}</p>
                              <p className="truncate text-[11px] text-[var(--text-muted)]">{track.artist}</p>
                            </div>
                            <span className="tabular-nums text-[10.5px] text-[var(--text-faint)]">
                              {track.duration > 0 ? formatTime(track.duration) : ''}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )
      ) : null}

      {!loading && submitted && !error && tab === 'artists' ? (
        artists.length === 0 ? (
          <SectionCard>
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm font-semibold">No artists found</p>
              <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                Try another artist name. Artist metadata comes from the Apple iTunes catalog.
              </p>
            </div>
          </SectionCard>
        ) : (
          <div className="stagger-list grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-w-0">
            {artists.map((artist) => {
              const following = isFollowing(artist.name);
              const portrait = artist.avatarUrl || artist.coverArt;
              const open = () => openArtistPage({ id: artist.id, name: artist.name });
              return (
                <div
                  key={artist.id}
                  className="media-card flex flex-col items-center rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-center"
                >
                  <button
                    type="button"
                    onClick={open}
                    className="avatar-ring h-24 w-24 overflow-hidden"
                    title={`Open ${artist.name}`}
                    aria-label={`Open artist ${artist.name}`}
                  >
                    <Cover src={portrait} alt={artist.name} className="h-full w-full" rounded="rounded-full" />
                  </button>
                  <button
                    type="button"
                    onClick={open}
                    className="mt-3 w-full truncate text-sm font-bold transition-colors hover:text-[var(--accent)]"
                  >
                    {artist.name}
                  </button>
                  <p className="w-full truncate text-xs text-[var(--text-muted)]">{artist.genre || 'Artist'}</p>
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    <button type="button" className="btn btn-sm btn-primary" onClick={open}>
                      <Users size={13} /> View Artist
                    </button>
                    <button
                      type="button"
                      className={cx('btn btn-sm', following && 'btn-ghost')}
                      onClick={() => toggleFollow(artist)}
                    >
                      {following ? <><Check size={13} /> Following</> : <><Plus size={13} /> Follow</>}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : null}

      {!loading && submitted && !error && tab === 'albums' ? (
        albums.length === 0 ? (
          <SectionCard>
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm font-semibold">No albums found</p>
              <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                Try another album or artist name. Albums are searched across the Apple iTunes catalog, SoundCloud and Audiomack collections.
              </p>
            </div>
          </SectionCard>
        ) : (
          <div className="stagger-list grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-w-0">
            {albums.map((album) => (
              <div
                key={album.id}
                className="media-card flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
              >
                <button
                  type="button"
                  onClick={() => openAlbumPage({ id: album.id, title: album.title, artist: album.artist })}
                  className="album-cover-btn aspect-square w-full"
                  title={`Open album ${album.title}`}
                  aria-label={`Open album ${album.title} by ${album.artist}`}
                >
                  <Cover src={album.coverArt} alt={album.title} className="h-full w-full" rounded="rounded-[inherit]" />
                  <span className="album-float-play" aria-hidden="true">
                    <Play size={17} fill="currentColor" className="translate-x-[1px]" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => openAlbumPage({ id: album.id, title: album.title, artist: album.artist })}
                  className="mt-3 w-full truncate text-left text-sm font-bold transition-colors hover:text-[var(--accent)]"
                >
                  {album.title}
                </button>
                <p className="w-full truncate text-left text-xs text-[var(--text-muted)]">
                  {album.artist}
                  {album.year ? ` \u00b7 ${album.year}` : ''}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => openAlbumPage({ id: album.id, title: album.title, artist: album.artist })}
                  >
                    <Disc3 size={13} /> Open Album
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => searchFor(`${album.artist} ${album.title}`)}
                    title="Search tracks from this album"
                  >
                    <Search size={13} /> Tracks
                  </button>
                  {album.shareUrl ? (
                    <a
                      href={album.shareUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="icon-btn icon-btn-sm"
                      title="Open in Apple Music"
                      aria-label="Open in Apple Music"
                    >
                      <ExternalLink size={14} />
                    </a>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
