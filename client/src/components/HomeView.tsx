import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Bell,
  Check,
  Disc3,
  Link2,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiJson, getErrorMessage, resolveApiUrl } from '../api/base';
import { getAudiomackTrending } from '../api/audiomack.adapter';
import {
  getSoundCloudTrending,
  normalizeSoundCloudTrack,
  searchSoundCloud,
  type SoundCloudTrackPayload,
} from '../api/soundcloud.adapter';
import { useStore } from '../store';
import type { AlbumDetails, CatalogAlbum, CatalogArtist, CatalogTrack, SpotifyEntry, Track } from '../types';
import { catalogTrackInput, resolveCatalogQueue } from '../utils/catalog';
import { cx, formatTime } from '../utils/format';
import { sanitizeTrack } from '../utils/metadata';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { parseSpotifyExport } from '../utils/spotify';
import {
  loadListeningHistory,
  loadTaste,
  mergeTaste,
  setSearchIntent,
  toggleFollowedArtist,
  type TasteProfile,
} from '../utils/taste';
import { Cover, SourceBadge } from './common';
import { StatsModal } from './StatsModal';

interface RawServerTrack {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  coverArt?: string;
  audioUrl?: string;
  source?: string;
  sourceId?: string;
  shareUrl?: string;
  addedAt?: number;
}

const CARD = 'w-40 sm:w-44 shrink-0 p-3 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] transition-colors duration-150';

function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function toTrack(
  raw: RawServerTrack,
  fallbackSource: 'soundcloud' | 'audiomack' | 'youtube',
  index: number,
): Track | null {
  if (!raw || !raw.title) return null;
  const source = (
    raw.source === 'soundcloud' || raw.source === 'audiomack' || raw.source === 'youtube'
      ? raw.source
      : fallbackSource
  ) as Track['source'];
  const sourceId = raw.sourceId || String(raw.id || '').replace(/^[a-z-]+:/, '');
  const rawId = raw.id && raw.id.includes(':') ? raw.id : `${source}:${sourceId || index}`;
  const audioUrl =
    source === 'youtube'
      ? raw.audioUrl || `/api/youtube/audio-stream?videoId=${sourceId}`
      : raw.audioUrl ||
        (source === 'audiomack'
          ? `/api/audiomack/stream?id=${sourceId}`
          : `/api/soundcloud/stream?id=${sourceId}`);
  return sanitizeTrack({
    id: rawId,
    title: raw.title.trim() || 'Untitled',
    artist: raw.artist?.trim() || 'Unknown Artist',
    album: raw.album?.trim() || 'Single',
    duration: Number(raw.duration) || 0,
    coverArt: raw.coverArt || PLACEHOLDER_COVER,
    audioUrl: resolveApiUrl(audioUrl),
    source,
    sourceId,
    shareUrl: raw.shareUrl,
    addedAt: raw.addedAt ?? Date.now() + index,
  });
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

function topArtistsFromEntries(entries: SpotifyEntry[], limit = 8): string[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const entry of entries) {
    entry.artist
      .split(/[,&]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((name) => {
        const key = normalizeKey(name);
        const current = counts.get(key);
        if (current) current.count += 1;
        else counts.set(key, { name, count: 1 });
      });
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((item) => item.name);
}

function historyArtists(limit = 8): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const entry of loadListeningHistory()) {
    const meta = entry.meta;
    const artist = meta && typeof meta === 'object' && typeof meta.artist === 'string' ? meta.artist : '';
    if (!artist) continue;
    const key = normalizeKey(artist);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(artist.trim());
    if (names.length >= limit) break;
  }
  return names;
}

function dedupeArtists<T extends { name: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = normalizeKey(item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

interface ArtistCard {
  id?: number;
  name: string;
  genre: string;
  avatarUrl?: string;
  coverArt?: string;
}

export function HomeView() {
  const setActiveView = useStore((state) => state.setActiveView);
  const addTracks = useStore((state) => state.addTracks);
  const playTrack = useStore((state) => state.playTrack);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const notify = useStore((state) => state.notify);
  const currentTrackId = useStore((state) => state.player.currentTrack?.id);

  const [taste, setTaste] = useState<TasteProfile>(() => loadTaste());
  const externalEntries = useMemo(
    () => [...taste.spotifyEntries, ...taste.lastfmEntries],
    [taste.spotifyEntries, taste.lastfmEntries],
  );
  const [showSyncPanel, setShowSyncPanel] = useState(false);
  const [showNewReleases, setShowNewReleases] = useState(false);
  const [showStats, setShowStats] = useState(false);

  // Taste DNA Sync inputs
  const [soundcloudInput, setSoundcloudInput] = useState(() => loadTaste().soundcloudUsername);
  const [youtubeInput, setYoutubeInput] = useState(() => loadTaste().youtubePlaylistUrl);
  const [scBusy, setScBusy] = useState(false);
  const [spotifyBusy, setSpotifyBusy] = useState(false);
  const [ytBusy, setYtBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const spotifyInputRef = useRef<HTMLInputElement | null>(null);

  // Shelves
  const [recommendedArtists, setRecommendedArtists] = useState<CatalogArtist[]>([]);
  const [recommendedAlbums, setRecommendedAlbums] = useState<CatalogAlbum[]>([]);
  const [recsLoading, setRecsLoading] = useState(false);
  const [newReleaseAlbums, setNewReleaseAlbums] = useState<CatalogAlbum[]>([]);
  const [soundcloudDrops, setSoundcloudDrops] = useState<Track[]>([]);
  const [releasesLoading, setReleasesLoading] = useState(false);
  const [trending, setTrending] = useState<Track[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [albumBusyId, setAlbumBusyId] = useState<number | null>(null);

  useEffect(() => {
    if (!showNewReleases) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowNewReleases(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [showNewReleases]);

  // ===== Recommendations (iTunes artists + albums from taste seeds) =====
  const fetchRecommendations = useCallback(async (activeTaste: TasteProfile) => {
    setRecsLoading(true);
    try {
      const seeds = [
        ...activeTaste.followedArtists,
        ...activeTaste.seeds,
        ...topArtistsFromEntries([...activeTaste.spotifyEntries, ...activeTaste.lastfmEntries], 4),
        ...historyArtists(4),
      ]
        .map((seed) => seed.trim())
        .filter(Boolean)
        .slice(0, 6);
      const params = new URLSearchParams();
      if (seeds.length > 0) params.set('seeds', seeds.join(','));
      const data = await apiJson<{ artists?: CatalogArtist[]; albums?: CatalogAlbum[] }>(
        `/api/discover/recommendations?${params.toString()}`,
        { timeoutMs: 30000 },
      );
      setRecommendedArtists((data.artists ?? []).slice(0, 12));
      setRecommendedAlbums((data.albums ?? []).slice(0, 12));
    } catch {
      setRecommendedArtists([]);
      setRecommendedAlbums([]);
    } finally {
      setRecsLoading(false);
    }
  }, []);

  // ===== New releases from followed artists (iTunes lookup + SoundCloud drops) =====
  const fetchFollowedReleases = useCallback(async (artists: string[]) => {
    if (artists.length === 0) {
      setNewReleaseAlbums([]);
      setSoundcloudDrops([]);
      return;
    }
    setReleasesLoading(true);
    try {
      const params = new URLSearchParams({ artists: artists.join(','), limit: '12' });
      const [albumsResult, ...scResults] = await Promise.allSettled([
        apiJson<{ albums?: CatalogAlbum[] }>(`/api/discover/new-releases?${params.toString()}`, {
          timeoutMs: 30000,
        }),
        ...artists.slice(0, 3).map((artist) => searchSoundCloud(artist, 1, 4)),
      ]);
      if (albumsResult.status === 'fulfilled') {
        setNewReleaseAlbums((albumsResult.value.albums ?? []).slice(0, 10));
      } else {
        setNewReleaseAlbums([]);
      }
      const drops = interleave(
        scResults
          .filter(
            (item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof searchSoundCloud>>> =>
              item.status === 'fulfilled',
          )
          .map((item) => item.value.tracks),
      );
      const unique: Track[] = [];
      const seen = new Set<string>();
      for (const track of drops) {
        if (seen.has(track.id)) continue;
        seen.add(track.id);
        unique.push(track);
      }
      setSoundcloudDrops(unique.slice(0, 12));
    } finally {
      setReleasesLoading(false);
    }
  }, []);

  // ===== Underground & Trending Picks =====
  const fetchTrending = useCallback(async (activeTaste: TasteProfile) => {
    setTrendingLoading(true);
    try {
      const seedQueries = [
        ...topArtistsFromEntries([...activeTaste.spotifyEntries, ...activeTaste.lastfmEntries], 2),
        ...activeTaste.seeds.slice(0, 2),
        ...historyArtists(2),
      ]
        .map((value) => value.trim())
        .filter(Boolean)
        .slice(0, 2);
      const queries = seedQueries.length > 0 ? seedQueries : ['SA underground'];
      const results = await Promise.allSettled([
        getSoundCloudTrending(10),
        getAudiomackTrending(8),
        ...queries.map((query) => searchSoundCloud(query, 1, 6).then((result) => result.tracks)),
        ...(queries.includes('SA underground')
          ? []
          : [searchSoundCloud('SA underground', 1, 6).then((result) => result.tracks)]),
      ]);
      const groups: Track[][] = [];
      for (const item of results) {
        if (item.status === 'fulfilled') groups.push(item.value);
      }
      const ordered: Track[][] = [];
      const trendGroups = groups.filter((group) => group.some((track) => track.source === 'audiomack'));
      const restGroups = groups.filter((group) => !trendGroups.includes(group));
      if (restGroups.length > 0) ordered.push(restGroups[0]);
      if (trendGroups.length > 0) ordered.push(trendGroups[0]);
      ordered.push(...restGroups.slice(1));
      const merged = interleave(ordered);
      const unique: Track[] = [];
      const seen = new Set<string>();
      for (const track of merged) {
        if (seen.has(track.id) || track.source === 'youtube' || !track.audioUrl) continue;
        seen.add(track.id);
        unique.push(track);
      }
      setTrending(unique.slice(0, 16));
    } catch {
      setTrending([]);
    } finally {
      setTrendingLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRecommendations(taste);
    void fetchTrending(taste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void fetchFollowedReleases(taste.followedArtists);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taste.followedArtists.join('|')]);

  const refreshAll = (activeTaste: TasteProfile) => {
    void fetchRecommendations(activeTaste);
    void fetchFollowedReleases(activeTaste.followedArtists);
    void fetchTrending(activeTaste);
  };

  // Refresh shelves when Spotify / Last.fm background sync updates the taste profile.
  useEffect(() => {
    const onTasteChanged = () => {
      const next = loadTaste();
      setTaste(next);
      setSoundcloudInput(next.soundcloudUsername);
      setYoutubeInput(next.youtubePlaylistUrl);
      refreshAll(next);
    };
    window.addEventListener('obsidian-taste-changed', onTasteChanged);
    return () => window.removeEventListener('obsidian-taste-changed', onTasteChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateTasteState = (next: TasteProfile) => {
    setTaste(next);
  };

  // ===== Taste DNA Sync: SoundCloud profile =====
  const handleSoundcloudSync = async (event: FormEvent) => {
    event.preventDefault();
    const raw = soundcloudInput.trim();
    if (!raw) {
      setSyncError('Enter a SoundCloud profile URL or username.');
      return;
    }
    setScBusy(true);
    setSyncError(null);
    try {
      const data = await apiJson<{
        profile?: {
          username?: string;
          name?: string;
          avatarUrl?: string;
          followers?: number;
          trackCount?: number;
        };
        tracks?: SoundCloudTrackPayload[];
        seeds?: string[];
      }>(`/api/taste/soundcloud?username=${encodeURIComponent(raw)}&limit=20`, { timeoutMs: 45000 });
      const now = Date.now();
      const tracks = (data.tracks ?? [])
        .map((payload, index) => normalizeSoundCloudTrack(payload, now + index))
        .filter((track) => Boolean(track.audioUrl));
      const profile = data.profile ?? {};
      if (tracks.length > 0) addTracks(tracks);
      const seedNames = (data.seeds ?? []).slice(0, 12);
      const next = mergeTaste(taste, {
        soundcloudUsername: profile.username || raw,
        soundcloudName: profile.name || profile.username || raw,
        soundcloudAvatar: profile.avatarUrl || '',
        soundcloudFollowers: profile.followers ?? 0,
        soundcloudTrackCount: profile.trackCount ?? tracks.length,
        seeds: [...seedNames, profile.username].filter((value): value is string => Boolean(value)),
      });
      updateTasteState(next);
      notify(
        `Synced ${profile.username || raw}: ${tracks.length} track${tracks.length === 1 ? '' : 's'} added to your library.`,
        'success',
      );
      refreshAll(next);
    } catch (error) {
      setSyncError(getErrorMessage(error));
    } finally {
      setScBusy(false);
    }
  };

  // ===== Taste DNA Sync: Spotify export (CSV / JSON) =====
  const handleSpotifyFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setSpotifyBusy(true);
    setSyncError(null);
    try {
      const text = await file.text();
      const entries = parseSpotifyExport(text, file.name);
      const topArtists = topArtistsFromEntries(entries, 10);
      const next = mergeTaste(taste, {
        spotifyFileName: file.name,
        spotifyEntries: entries,
        seeds: topArtists,
      });
      updateTasteState(next);
      notify(
        `Synced ${entries.length} Spotify track${entries.length === 1 ? '' : 's'} from ${file.name}.`,
        'success',
      );
      refreshAll(next);
    } catch (error) {
      setSyncError(getErrorMessage(error));
    } finally {
      setSpotifyBusy(false);
    }
  };

  // ===== Taste DNA Sync: YouTube Music playlist =====
  const handleYoutubeSync = async (event: FormEvent) => {
    event.preventDefault();
    const raw = youtubeInput.trim();
    if (!raw) {
      setSyncError('Paste a public YouTube Music playlist URL or playlist ID.');
      return;
    }
    setYtBusy(true);
    setSyncError(null);
    try {
      const data = await apiJson<{
        playlistId?: string;
        tracks?: RawServerTrack[];
        total?: number;
      }>(`/api/youtube/playlist?url=${encodeURIComponent(raw)}&limit=30`, { timeoutMs: 30000 });
      const tracks = (data.tracks ?? [])
        .map((item, index) => toTrack(item, 'youtube', index))
        .filter((track): track is Track => Boolean(track));
      const authors = Array.from(
        new Set(tracks.map((track) => track.artist).filter((artist) => artist && artist !== 'YouTube')),
      ).slice(0, 8);
      const next = mergeTaste(taste, {
        youtubePlaylistUrl: raw,
        youtubePlaylistTitle: `YouTube Music playlist (${tracks.length} track${tracks.length === 1 ? '' : 's'})`,
        youtubeTrackCount: tracks.length,
        seeds: authors,
      });
      updateTasteState(next);
      notify(
        `Synced YouTube Music playlist: ${tracks.length} track${tracks.length === 1 ? '' : 's'} analyzed for taste seeds.`,
        'success',
      );
      refreshAll(next);
    } catch (error) {
      setSyncError(getErrorMessage(error));
    } finally {
      setYtBusy(false);
    }
  };

  const handleToggleFollow = (name: string) => {
    const next = toggleFollowedArtist(taste, name);
    updateTasteState(next);
    void fetchFollowedReleases(next.followedArtists);
  };

  const isFollowing = (name: string) => {
    const key = normalizeKey(name);
    return taste.followedArtists.some((item) => normalizeKey(item) === key);
  };

  const openSearch = (query: string, tab: 'tracks' | 'artists' | 'albums' = 'tracks') => {
    setSearchIntent(query, tab);
    setActiveView('search');
  };

  const playShelfTrack = (track: Track, queue: Track[]) => {
    if (!track.audioUrl) {
      notify('No playable stream is available for this track.', 'info');
      return;
    }
    addTracks([track]);
    playTrack(track, queue);
  };

  const playAlbum = async (album: CatalogAlbum) => {
    if (albumBusyId !== null) return;
    setAlbumBusyId(album.id);
    try {
      const params = new URLSearchParams();
      if (album.id) params.set('id', String(album.id));
      if (album.artist) params.set('artist', album.artist);
      if (album.title) params.set('title', album.title);
      const details = await apiJson<AlbumDetails>(`/api/discover/album?${params.toString()}`, {
        timeoutMs: 35000,
      });
      const resolvedAlbum = details.album ?? album;
      const inputs = (details.tracks ?? [])
        .slice(0, 10)
        .map((track: CatalogTrack) => catalogTrackInput(track, resolvedAlbum));
      const playable = await resolveCatalogQueue(inputs);
      if (playable.length === 0) {
        notify(`No playable streams found for "${album.title}".`, 'info');
        return;
      }
      addTracks(playable);
      playTrack(playable[0], playable);
    } catch (error) {
      notify(getErrorMessage(error), 'error');
    } finally {
      setAlbumBusyId(null);
    }
  };

  // Real artists from followed, synced (Spotify / YouTube / SoundCloud seeds) and listening history,
  // enriched with photos from the recommendations catalog and strictly deduped by normalized name.
  const artistCards = useMemo<ArtistCard[]>(() => {
    const catalogByName = new Map<string, CatalogArtist>();
    for (const artist of recommendedArtists) {
      const key = normalizeKey(artist.name);
      if (key && !catalogByName.has(key)) catalogByName.set(key, artist);
    }

    const names: string[] = [
      ...taste.followedArtists,
      ...topArtistsFromEntries(externalEntries, 10),
      ...historyArtists(10),
      ...taste.seeds,
      ...recommendedArtists.map((artist) => artist.name),
    ];

    const base = dedupeArtists(names.map((name) => ({ name })));
    return base.slice(0, 16).map(({ name }) => {
      const match = catalogByName.get(normalizeKey(name));
      return {
        id: match?.id,
        name,
        genre: match?.genre || (isFollowing(name) ? 'Following' : 'Artist'),
        avatarUrl: match?.avatarUrl,
        coverArt: match?.coverArt,
      };
    });
  }, [taste.followedArtists, externalEntries, taste.seeds, recommendedArtists]);

  const followedAlbumShelf = useMemo(() => {
    const seen = new Set<string>();
    const out: CatalogAlbum[] = [];
    for (const album of [...newReleaseAlbums, ...recommendedAlbums]) {
      const key = `${normalizeKey(album.title)}|${normalizeKey(album.artist)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(album);
    }
    return out;
  }, [newReleaseAlbums, recommendedAlbums]);

  const topTracks = useMemo(() => {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const track of [...trending, ...soundcloudDrops]) {
      if (seen.has(track.id)) continue;
      seen.add(track.id);
      out.push(track);
    }
    return out;
  }, [trending, soundcloudDrops]);

  const renderTrackShelf = (items: Track[], emptyLabel: string, loading: boolean) => {
    if (loading && items.length === 0) {
      return (
        <div className="flex items-center gap-2 py-8 text-xs text-[var(--text-muted)]">
          <Loader2 size={15} className="animate-spin text-emerald-400" /> Loading picks...
        </div>
      );
    }
    if (items.length === 0) {
      return <p className="py-6 text-xs text-[var(--text-muted)]">{emptyLabel}</p>;
    }
    return (
      <div className="scroll-area flex gap-3 overflow-x-auto pb-3 pt-1">
        {items.map((track) => {
          const isCurrent = currentTrackId === track.id;
          return (
            <div key={track.id} className={cx(CARD, 'group')}>
              <div className="relative aspect-square w-full overflow-hidden rounded-lg border border-white/[0.06] bg-black/30">
                <Cover src={track.coverArt} alt={track.album || track.title} className="h-full w-full" rounded="rounded-lg" />
                <button
                  type="button"
                  onClick={() => playShelfTrack(track, items)}
                  aria-label={`Play ${track.title}`}
                  title={`Play ${track.title}`}
                  className={cx(
                    'absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500 text-black shadow-xl transition-all duration-150 hover:scale-105',
                    isCurrent ? 'opacity-100' : 'translate-y-1 opacity-0 group-hover:translate-y-0 group-hover:opacity-100',
                  )}
                >
                  <Play size={17} fill="currentColor" className="translate-x-[1px]" />
                </button>
                <span className="absolute left-2 top-2">
                  <SourceBadge source={track.source} className="bg-black/50 backdrop-blur" />
                </span>
                {track.duration > 0 ? (
                  <span className="tabular-nums absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white/90">
                    {formatTime(track.duration)}
                  </span>
                ) : null}
              </div>
              <p
                className={cx('mt-2.5 truncate text-[13px] font-semibold', isCurrent ? 'text-emerald-400' : 'text-white')}
                title={track.title}
              >
                {track.title}
              </p>
              <p className="mt-0.5 truncate text-xs text-zinc-400" title={track.artist}>
                {track.artist}
              </p>
            </div>
          );
        })}
      </div>
    );
  };

  const renderAlbumShelf = (albums: CatalogAlbum[], loading = false) => {
    if (loading && albums.length === 0) {
      return (
        <div className="flex items-center gap-2 py-8 text-xs text-[var(--text-muted)]">
          <Loader2 size={15} className="animate-spin text-emerald-400" /> Loading albums...
        </div>
      );
    }
    if (albums.length === 0) {
      return <p className="py-6 text-xs text-[var(--text-muted)]">No albums to show yet.</p>;
    }
    return (
      <div className="scroll-area flex gap-3 overflow-x-auto pb-3 pt-1">
        {albums.map((album) => (
          <div key={`${album.id}-${album.title}`} className={cx(CARD, 'group')}>
            <div className="relative aspect-square w-full overflow-hidden rounded-lg border border-white/[0.06] bg-black/30">
              <button
                type="button"
                onClick={() => openAlbumPage({ id: album.id, title: album.title, artist: album.artist })}
                className="block h-full w-full"
                aria-label={`Open album ${album.title}`}
              >
                <Cover src={album.coverArt} alt={album.title} className="h-full w-full" rounded="rounded-lg" />
              </button>
              <button
                type="button"
                onClick={() => void playAlbum(album)}
                aria-label={`Play ${album.title}`}
                title={`Play ${album.title}`}
                disabled={albumBusyId === album.id}
                className="absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500 text-black shadow-xl transition-all duration-150 hover:scale-105 disabled:opacity-70"
              >
                {albumBusyId === album.id ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Play size={17} fill="currentColor" className="translate-x-[1px]" />
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={() => openAlbumPage({ id: album.id, title: album.title, artist: album.artist })}
              className="mt-2.5 block w-full truncate text-left text-[13px] font-semibold text-white transition-colors hover:underline"
              title={album.title}
            >
              {album.title}
            </button>
            <p className="mt-0.5 truncate text-xs text-zinc-400" title={album.artist}>
              {album.artist}
              {album.year ? ` Â· ${album.year}` : ''}
            </p>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="pb-28">
      <StatsModal open={showStats} onClose={() => setShowStats(false)} />
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight sm:text-3xl">
            <Sparkles size={22} className="text-emerald-400" /> Home
          </h1>
          <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
            Free, legal underground music from SoundCloud and Audiomack, synced to your taste.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-sm" onClick={() => refreshAll(taste)}>
            <RefreshCw size={14} /> Refresh
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setShowStats(true)}>
            <Activity size={14} /> Replay &amp; Stats
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setActiveView('playlists')}>
            <Sparkles size={14} /> AI Playlist
          </button>
          <button
            type="button"
            onClick={() => setShowSyncPanel((value) => !value)}
            aria-expanded={showSyncPanel}
            className={cx('btn btn-sm', showSyncPanel && 'btn-primary')}
          >
            {showSyncPanel ? <X size={14} /> : <Link2 size={14} />} Sync Taste
          </button>
          <button
            type="button"
            onClick={() => setShowNewReleases(true)}
            aria-label="What's New"
            title="What's New"
            className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-white/[0.05] text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
          >
            <Bell size={17} />
            {newReleaseAlbums.length + soundcloudDrops.length > 0 ? (
              <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-[#0e0e11]" />
            ) : null}
          </button>
        </div>
      </div>

      {/* ===== Collapsible Taste DNA Sync Drawer ===== */}
      {showSyncPanel ? (
        <section className="mb-6 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold">
                <Sparkles size={17} className="text-emerald-400" /> Taste DNA Sync
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-400">
                Sync a public SoundCloud profile, upload a Spotify export (Exportify CSV or JSON), paste a public
                YouTube Music playlist, or connect Spotify / Last.fm accounts in Settings for automatic library
                updates. Everything stays in your browser and powers the shelves below.
              </p>
            </div>
            {taste.seeds.length > 0 ? (
              <button
                type="button"
                className="chip active max-w-[260px]"
                title={taste.seeds.join(', ')}
                onClick={() => openSearch(taste.seeds[0] ?? '', 'tracks')}
              >
                <Sparkles size={11} />
                <span className="truncate">Seeds: {taste.seeds.slice(0, 3).join(', ')}</span>
              </button>
            ) : null}
          </div>

          {syncError ? (
            <p className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
              <X size={14} className="mt-0.5 flex-shrink-0" /> {syncError}
            </p>
          ) : null}

          <div className="mt-4 grid gap-3 lg:grid-cols-3">
            {/* SoundCloud */}
            <form onSubmit={handleSoundcloudSync} className="rounded-xl border border-white/[0.08] bg-black/20 p-4">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
                  <Link2 size={15} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-bold">SoundCloud Profile</p>
                  <p className="truncate text-[11px] text-zinc-500">
                    {taste.soundcloudUsername
                      ? `Synced: @${taste.soundcloudUsername}${
                          taste.soundcloudTrackCount ? ` Â· ${taste.soundcloudTrackCount} tracks` : ''
                        }`
                      : 'Public username or profile URL'}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <input
                  className="input min-w-0 flex-1 text-xs"
                  value={soundcloudInput}
                  onChange={(event) => setSoundcloudInput(event.target.value)}
                  placeholder="soundcloud.com/artist or username"
                  disabled={scBusy}
                  aria-label="SoundCloud username or profile URL"
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={scBusy}>
                  {scBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Sync
                </button>
              </div>
            </form>

            {/* Spotify export */}
            <div className="rounded-xl border border-white/[0.08] bg-black/20 p-4">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
                  <Upload size={15} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-bold">Spotify Export</p>
                  <p className="truncate text-[11px] text-zinc-500">
                    {taste.spotifyFileName
                      ? `Synced: ${taste.spotifyFileName} (${taste.spotifyEntries.length} tracks)`
                      : taste.spotifyEntries.length > 0
                        ? `Synced ${taste.spotifyEntries.length} tracks`
                        : 'Exportify CSV/JSON or account in Settings'}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <input
                  ref={spotifyInputRef}
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  className="sr-only"
                  onChange={(event) => void handleSpotifyFile(event)}
                  aria-label="Upload Spotify CSV or JSON export"
                />
                <button
                  type="button"
                  className="btn btn-sm flex-1"
                  disabled={spotifyBusy}
                  onClick={() => spotifyInputRef.current?.click()}
                >
                  {spotifyBusy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                  {taste.spotifyEntries.length > 0 ? 'Replace export' : 'Choose CSV / JSON'}
                </button>
                {taste.spotifyEntries.length > 0 ? (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setActiveView('playlists')}>
                    Recover
                  </button>
                ) : null}
              </div>
            </div>

            {/* YouTube Music playlist */}
            <form onSubmit={handleYoutubeSync} className="rounded-xl border border-white/[0.08] bg-black/20 p-4">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-red-500/15 text-red-300">
                  <Music2 size={15} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-bold">YouTube Music Playlist</p>
                  <p className="truncate text-[11px] text-zinc-500">
                    {taste.youtubePlaylistUrl
                      ? taste.youtubePlaylistTitle || `Synced: ${taste.youtubePlaylistUrl}`
                      : 'Public playlist URL or ID'}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <input
                  className="input min-w-0 flex-1 text-xs"
                  value={youtubeInput}
                  onChange={(event) => setYoutubeInput(event.target.value)}
                  placeholder="youtube.com/playlist?list=..."
                  disabled={ytBusy}
                  aria-label="YouTube Music public playlist URL or ID"
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={ytBusy}>
                  {ytBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Sync
                </button>
              </div>
            </form>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-black/20 px-4 py-3">
            <div className="min-w-0">
              <p className="text-xs font-bold">Automatic Spotify &amp; Last.fm library sync</p>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                Connect an account once in Settings and new liked, loved, recent and top tracks are matched into your
                library automatically.
              </p>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setActiveView('settings')}>
              <Link2 size={13} /> Connect accounts
            </button>
          </div>
        </section>
      ) : null}

      {/* ===== Favorite Artists (real followed / synced / history) ===== */}
      <section className="mb-8">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Your Artists</h2>
            <p className="text-xs text-zinc-500">
              Followed, synced and recently played artists — deduplicated automatically.
            </p>
          </div>
          {recsLoading ? <Loader2 size={16} className="animate-spin text-emerald-400" /> : null}
        </div>
        {artistCards.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center">
            <Users size={22} className="mx-auto mb-2 text-zinc-500" />
            <p className="text-sm font-semibold">No artists yet</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-zinc-400">
              Sync a SoundCloud profile, Spotify export or YouTube playlist from Sync Taste to build your artist shelf.
            </p>
          </div>
        ) : (
          <div className="scroll-area flex gap-3 overflow-x-auto pb-3 pt-1">
            {artistCards.map((artist) => {
              const following = isFollowing(artist.name);
              const portrait = artist.avatarUrl || artist.coverArt;
              const open = () => openArtistPage({ id: artist.id, name: artist.name });
              return (
                <div
                  key={normalizeKey(artist.name)}
                  className="w-40 shrink-0 p-3 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] transition-colors duration-150 flex flex-col items-center text-center gap-2"
                >
                  <button
                    type="button"
                    onClick={open}
                    className="h-28 w-28 overflow-hidden rounded-full shadow-lg ring-1 ring-white/10"
                    title={`Open artist ${artist.name}`}
                    aria-label={`Open artist ${artist.name}`}
                  >
                    <Cover
                      src={portrait}
                      alt={artist.name}
                      className="h-28 w-28"
                      rounded="rounded-full"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={open}
                    className="w-full truncate text-[13.5px] font-semibold text-white transition-colors hover:underline"
                    title={artist.name}
                  >
                    {artist.name}
                  </button>
                  <p className="w-full truncate text-[11px] text-zinc-500">{artist.genre || 'Artist'}</p>
                  <button
                    type="button"
                    onClick={() => handleToggleFollow(artist.name)}
                    className={cx('chip mt-auto', following && 'active')}
                  >
                    {following ? <Check size={11} /> : <Plus size={11} />}
                    {following ? 'Following' : 'Follow'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ===== Top Picks (real playable tracks) ===== */}
      <section className="mb-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
              <ListMusic size={18} className="text-emerald-400" /> Top Picks For You
            </h2>
            <p className="text-xs text-zinc-500">
              Underground and trending tracks from SoundCloud and Audiomack, tuned to your taste.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {trendingLoading ? <Loader2 size={16} className="animate-spin text-emerald-400" /> : null}
            <button type="button" className="btn btn-sm" onClick={() => openSearch(taste.seeds[0] || 'SA underground', 'tracks')}>
              <Search size={14} /> Search all
            </button>
          </div>
        </div>
        {renderTrackShelf(
          topTracks,
          'No picks loaded. Check that the API server is running and try Refresh.',
          trendingLoading || releasesLoading,
        )}
      </section>

      {/* ===== Recommended Albums (real playable albums) ===== */}
      <section className="mb-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
              <Disc3 size={18} className="text-emerald-400" /> Recommended Albums
            </h2>
            <p className="text-xs text-zinc-500">
              iTunes catalog albums from your taste seeds and followed artists.
            </p>
          </div>
          {recsLoading || releasesLoading ? <Loader2 size={16} className="animate-spin text-emerald-400" /> : null}
        </div>
        {renderAlbumShelf(followedAlbumShelf, recsLoading || releasesLoading)}
      </section>

      {/* ===== Followed Artists' New Releases ===== */}
      {taste.followedArtists.length > 0 ? (
        <section className="mb-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
                <Bell size={17} className="text-emerald-400" /> New From Followed Artists
              </h2>
              <p className="truncate text-xs text-zinc-500">Following: {taste.followedArtists.slice(0, 8).join(', ')}</p>
            </div>
            {releasesLoading ? <Loader2 size={16} className="animate-spin text-emerald-400" /> : null}
          </div>
          {renderTrackShelf(
            soundcloudDrops,
            'No recent SoundCloud tracks found for your followed artists.',
            releasesLoading,
          )}
        </section>
      ) : null}

      {/* ===== What's New Modal ===== */}
      {showNewReleases
        ? createPortal(
            <div
              className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
              onClick={() => setShowNewReleases(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="What's New"
                onClick={(event) => event.stopPropagation()}
                className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-y-auto rounded-2xl border border-white/10 bg-[#111114] shadow-2xl"
              >
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
                  <div>
                    <h2 className="text-lg font-bold">What's New</h2>
                    <p className="text-xs text-zinc-500">Fresh albums and SoundCloud drops from your taste.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowNewReleases(false)}
                    aria-label="Close What's New"
                    className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <X size={18} />
                  </button>
                </div>
                <div className="grid gap-5 overflow-y-auto p-5 sm:grid-cols-2">
              <section>
                <h3 className="mb-3 flex items-center gap-2 text-sm font-bold">
                  <Disc3 size={15} className="text-emerald-400" /> New Albums
                </h3>
                <div className="flex flex-col gap-2">
                  {followedAlbumShelf.length === 0 ? (
                    <p className="text-xs text-zinc-500">No new releases yet.</p>
                  ) : (
                    followedAlbumShelf.map((album) => (
                      <button
                        key={`${album.id}-${album.title}`}
                        type="button"
                        onClick={() => {
                          setShowNewReleases(false);
                          openAlbumPage({ id: album.id, title: album.title, artist: album.artist });
                        }}
                        className="flex items-center gap-3 rounded-xl border border-white/[0.06] p-2 text-left transition-colors hover:bg-white/[0.06]"
                      >
                        <Cover src={album.coverArt} alt={album.title} className="h-12 w-12" rounded="rounded-lg" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-white">{album.title}</span>
                          <span className="block truncate text-xs text-zinc-400">
                            {album.artist}
                            {album.kind ? ` Â· ${album.kind}` : ''}
                          </span>
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </section>
              <section>
                <h3 className="mb-3 flex items-center gap-2 text-sm font-bold">
                  <Music2 size={15} className="text-emerald-400" /> SoundCloud Drops
                </h3>
                <div className="flex flex-col gap-2">
                  {soundcloudDrops.length === 0 ? (
                    <p className="text-xs text-zinc-500">No new drops yet.</p>
                  ) : (
                    soundcloudDrops.map((track) => (
                      <button
                        key={track.id}
                        type="button"
                        onClick={() => {
                          setShowNewReleases(false);
                          playShelfTrack(track, soundcloudDrops);
                        }}
                        className="flex items-center gap-3 rounded-xl border border-white/[0.06] p-2 text-left transition-colors hover:bg-white/[0.06]"
                      >
                        <Cover src={track.coverArt} alt={track.title} className="h-12 w-12" rounded="rounded-lg" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-white">{track.title}</span>
                          <span className="block truncate text-xs text-zinc-400">{track.artist}</span>
                        </span>
                        <Play size={14} className="shrink-0 text-zinc-400" />
                      </button>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>,
        document.body,
      )
        : null}
    </div>
  );
}

