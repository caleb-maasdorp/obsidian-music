import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  CircleAlert,
  Disc3,
  Link2,
  ListMusic,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  Users,
  MonitorPlay,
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
import type { CatalogAlbum, CatalogArtist, SpotifyEntry, Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { sanitizeTrack } from '../utils/metadata';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { parseSpotifyExport } from '../utils/spotify';
import {
  loadTaste,
  mergeTaste,
  setSearchIntent,
  toggleFollowedArtist,
  type TasteProfile,
} from '../utils/taste';
import { Cover, PageHeader, SourceBadge } from './common';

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

function toTrack(raw: RawServerTrack, fallbackSource: 'soundcloud' | 'audiomack' | 'youtube', index: number): Track | null {
  if (!raw || !raw.title) return null;
  const source = (raw.source === 'soundcloud' || raw.source === 'audiomack' || raw.source === 'youtube'
    ? raw.source
    : fallbackSource) as Track['source'];
  const sourceId = raw.sourceId || String(raw.id || '').replace(/^[a-z-]+:/, '');
  const rawId = raw.id && raw.id.includes(':') ? raw.id : `${source}:${sourceId || index}`;
  const audioUrl =
    source === 'youtube'
      ? raw.audioUrl || `/api/youtube/audio-stream?videoId=${sourceId}`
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
        const key = name.toLowerCase();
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

const GLASS = 'bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6';

export function HomeView() {
  const setActiveView = useStore((state) => state.setActiveView);
  const addTracks = useStore((state) => state.addTracks);
  const playTrack = useStore((state) => state.playTrack);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const notify = useStore((state) => state.notify);
  const currentTrackId = useStore((state) => state.player.currentTrack?.id);

  const [taste, setTaste] = useState<TasteProfile>(() => loadTaste());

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
  const [showNewReleases, setShowNewReleases] = useState(false);
  const [releasesLoading, setReleasesLoading] = useState(false);
  const [trending, setTrending] = useState<Track[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(false);

  // Deduplicate artists by normalized name (so e.g. `Sade` and `Sadé` collapse to one card)
  const dedupedRecommendedArtists = useMemo(() => {
    const seen = new Set<string>();
    return recommendedArtists.filter((artist) => {
      const key = artist.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [recommendedArtists]);

  const followed = taste.followedArtists;

  // ===== Recommendations (iTunes artists + albums from taste seeds) =====
  const fetchRecommendations = useCallback(async (activeTaste: TasteProfile) => {
    setRecsLoading(true);
    try {
      const seeds = [
        ...activeTaste.followedArtists,
        ...activeTaste.seeds,
        ...topArtistsFromEntries(activeTaste.spotifyEntries, 4),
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
      setRecommendedArtists((data.artists ?? []).slice(0, 8));
      setRecommendedAlbums((data.albums ?? []).slice(0, 10));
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
          .filter((item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof searchSoundCloud>>> => item.status === 'fulfilled')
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
        ...topArtistsFromEntries(activeTaste.spotifyEntries, 2),
        ...activeTaste.seeds.slice(0, 2),
      ]
        .map((value) => value.trim())
        .filter(Boolean)
        .slice(0, 2);
      const queries = seedQueries.length > 0 ? seedQueries : ['SA underground'];
      const results = await Promise.allSettled([
        getSoundCloudTrending(10),
        getAudiomackTrending(8),
        ...queries.map((query) => searchSoundCloud(query, 1, 6).then((result) => result.tracks)),
        ...(queries.includes('SA underground') ? [] : [searchSoundCloud('SA underground', 1, 6).then((result) => result.tracks)]),
      ]);
      const groups: Track[][] = [];
      for (const item of results) {
        if (item.status === 'fulfilled') groups.push(item.value);
      }
      // First two fulfilled groups are the trending providers; the rest are search results.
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
  }, []);

  useEffect(() => {
    void fetchFollowedReleases(followed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followed.join('|')]);

  const refreshAll = (activeTaste: TasteProfile) => {
    void fetchRecommendations(activeTaste);
    void fetchFollowedReleases(activeTaste.followedArtists);
    void fetchTrending(activeTaste);
  };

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
        `Synced ${entries.length} Spotify track${entries.length === 1 ? '' : 's'} from ${file.name}. Recover the playlist from Playlists when ready.`,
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
      const authors = Array.from(new Set(tracks.map((track) => track.artist).filter((artist) => artist && artist !== 'YouTube'))).slice(0, 8);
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

  const isFollowing = (name: string) =>
    taste.followedArtists.some((item) => item.toLowerCase() === name.toLowerCase());

  const openSearch = (query: string, tab: 'tracks' | 'artists' | 'albums' = 'tracks') => {
    setSearchIntent(query, tab);
    setActiveView('search');
  };

  const playShelfTrack = (track: Track, queue: Track[]) => {
    if (!track.audioUrl) return;
    addTracks([track]);
    playTrack(track, queue);
  };

  const renderTrackShelf = (items: Track[], emptyLabel: string, loading: boolean) => {
    if (loading) {
      return (
        <div className="flex items-center gap-2 py-8 text-xs text-[var(--text-muted)]">
          <Loader2 size={15} className="animate-spin text-[var(--accent)]" /> Loading picks...
        </div>
      );
    }
    if (items.length === 0) {
      return <p className="py-6 text-xs text-[var(--text-muted)]">{emptyLabel}</p>;
    }
    return (
      <div className="stagger-list scroll-area flex gap-4 overflow-x-auto px-1 pb-3 pt-1">
        {items.map((track) => {
          const isCurrent = currentTrackId === track.id;
          return (
            <div key={track.id} className="media-card group w-36 flex-shrink-0 rounded-2xl sm:w-40">
              <div className="relative aspect-square overflow-hidden rounded-2xl border border-[var(--border)] bg-black/30 shadow-lg">
                <Cover src={track.coverArt} alt={track.album || track.title} className="h-full w-full" rounded="rounded-2xl" />
                <button
                  type="button"
                  onClick={() => playShelfTrack(track, items)}
                  aria-label={`Play ${track.title}`}
                  title={`Play ${track.title}`}
                  className={cx(
                    'absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-xl',
                    isCurrent
                      ? 'opacity-100'
                      : 'translate-y-1 opacity-0 group-hover:translate-y-0 group-hover:opacity-100',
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
              <p className={cx('mt-2 truncate text-[13px] font-semibold', isCurrent && 'text-[var(--accent)]')}>
                {track.title}
              </p>
              <p className="truncate text-xs text-[var(--text-muted)]">{track.artist}</p>
            </div>
          );
        })}
      </div>
    );
  };

  const renderArtistCards = (artists: CatalogArtist[]) => (
    <div className="stagger-list scroll-area flex gap-4 overflow-x-auto px-1 pb-3 pt-1">
      {artists.map((artist) => {
        const following = isFollowing(artist.name);
        const portrait = artist.avatarUrl || artist.coverArt;
        const open = () => openArtistPage({ id: artist.id, name: artist.name });
        return (
          <div key={artist.id} className="media-card w-36 flex-shrink-0 rounded-2xl p-1.5 text-center sm:w-40">
            <button
              type="button"
              onClick={open}
              className="avatar-ring mx-auto block h-28 w-28 overflow-hidden sm:h-32 sm:w-32"
              title={`Open artist ${artist.name}`}
              aria-label={`Open artist ${artist.name}`}
            >
              <Cover src={portrait} alt={artist.name} className="h-full w-full" rounded="rounded-full" />
            </button>
            <button
              type="button"
              onClick={open}
              className="mt-2 w-full truncate text-[13px] font-semibold transition-colors hover:text-[var(--accent)]"
              title={`Open artist ${artist.name}`}
            >
              {artist.name}
            </button>
            <p className="truncate text-[11px] text-[var(--text-faint)]">{artist.genre || 'Artist'}</p>
            <button
              type="button"
              onClick={() => handleToggleFollow(artist.name)}
              className={cx('chip mt-1.5', following && 'active')}
            >
              {following ? <Check size={11} /> : <Plus size={11} />}
              {following ? 'Following' : 'Follow'}
            </button>
          </div>
        );
      })}
    </div>
  );

  const renderAlbumCards = (albums: CatalogAlbum[]) => (
    <div className="stagger-list scroll-area flex gap-4 overflow-x-auto px-1 pb-3 pt-1">
      {albums.map((album) => (
        <div key={album.id} className="media-card group w-36 flex-shrink-0 rounded-2xl sm:w-40">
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
            className="mt-2 block w-full truncate text-left text-[13px] font-semibold transition-colors hover:text-[var(--accent)]"
          >
            {album.title}
          </button>
          <p className="truncate text-xs text-[var(--text-muted)]">
            {album.artist}
            {album.year ? ` \u00b7 ${album.year}` : ''}
          </p>
        </div>
      ))}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="Home"
        subtitle="Free, legal underground music from SoundCloud and Audiomack - synced to your taste."
        icon={<Sparkles size={20} />}
        actions={
          <>
            <button type="button" className="btn" onClick={() => refreshAll(taste)}>
              <RefreshCw size={15} /> Refresh
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setActiveView('playlists')}>
              <Sparkles size={15} /> AI Playlist
            </button>
            <button
              type="button"
              className="relative flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--surface-2)] hover:bg-[var(--surface-3)]"
              onClick={() => setShowNewReleases(true)}
            >
              <CircleAlert size={17} className="hidden sm:inline absolute -top-1 -right-1 bg-emerald-500 text-[var(--surface-0)] rounded-full w-4 h-4 text-xs font-bold" />
              <MonitorPlay size={18} className="text-[var(--accent)]" />
            </button>
          </>
        }
      />

      {/* ===== What's New Drawer ===== */}
      {showNewReleases && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md">
          <div className="rounded-2xl max-w-2xl w-full max-h-[80vh] overflow-y-auto p-6 bg-[var(--surface-0)]">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold">What's New</h2>
              <button
                type="button"
                onClick={() => setShowNewReleases(false)}
                className="text-[var(--text-muted)] hover:text-[var(--accent)]"
              >
                <CircleAlert size={14} /> Close
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <section>
                <h3 className="text-base font-medium mb-3">New Albums</h3>
                <div className="space-y-3">
                  {newReleaseAlbums.map((album) => {
                    const kind = album.kind ?? 'Album';
                    const kindLabel = kind === 'Single' ? 'Single' : kind === 'EP' ? 'EP' : 'Album';
                    return (
                      <div
                        key={album.id}
                        className="rounded-xl border border-white/10 p-3 hover:bg-[var(--surface-3)] transition-colors"
                      >
                        <Cover src={album.coverArt} alt={album.title} className="h-20 w-20 object-cover rounded" />
                        <div className="ml-3">
                          <p className="font-semibold truncate">{album.title}</p>
                          <p className="text-xs text-[var(--text-muted)]">{album.artist}</p>
                          <p className="text-[10px] font-semibold text-emerald-400">{kindLabel}</p>
                        </div>
                      </div>
                    );
                  })}
                  {newReleaseAlbums.length === 0 && (
                    <p className="text-xs text-[var(--text-muted)]">No new releases yet.</p>
                  )}
                </div>
              </section>
              <section>
                <h3 className="text-base font-medium mb-3">SoundCloud Drops</h3>
                <div className="space-y-3">
                  {soundcloudDrops.map((track) => (
                    <div
                      key={track.id}
                      className="rounded-xl border border-white/10 p-3 hover:bg-[var(--surface-3)] transition-colors"
                    >
                      <Cover src={track.coverArt} alt={track.title} className="h-20 w-20 object-cover rounded" />
                      <div className="ml-3">
                        <p className="font-semibold truncate">{track.title}</p>
                        <p className="text-xs text-[var(--text-muted)]">{track.artist}</p>
                      </div>
                    </div>
                  ))}
                  {soundcloudDrops.length === 0 && (
                    <p className="text-xs text-[var(--text-muted)]">No new drops yet.</p>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ===== Taste DNA Sync Card ===== */}
      <section className={cx(GLASS, 'mb-6')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Sparkles size={17} className="text-[var(--accent)]" /> Taste DNA Sync
            </h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
              Sync a public SoundCloud profile, upload your own Spotify export (Exportify CSV or JSON), or paste a public
              YouTube Music playlist URL. Everything stays in your browser and powers the shelves below.
            </p>
          </div>
          {taste.seeds.length > 0 ? (
            <button
              type="button"
              className="chip active max-w-[240px]"
              title={taste.seeds.join(', ')}
              onClick={() => openSearch(taste.seeds[0] ?? '', 'tracks')}
            >
              <Sparkles size={11} /> <span className="truncate">Taste seeds: {taste.seeds.slice(0, 3).join(', ')}</span>
            </button>
          ) : null}
        </div>

        {syncError ? (
          <p className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
            <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> {syncError}
          </p>
        ) : null}

        <div className="mt-4 grid gap-3 lg:grid-cols-3">
          {/* SoundCloud */}
          <form onSubmit={handleSoundcloudSync} className="rounded-2xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                <Link2 size={15} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold">SoundCloud Profile</p>
                <p className="truncate text-[11px] text-[var(--text-faint)]">
                  {taste.soundcloudUsername
                    ? `Synced: @${taste.soundcloudUsername}${taste.soundcloudTrackCount ? ` \u00b7 ${taste.soundcloudTrackCount} tracks` : ''}`
                    : 'Public username or profile URL'}
                </p>
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <input
                className="input flex-1 text-xs"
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
          <div className="rounded-2xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
                <Upload size={15} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold">Spotify Export</p>
                <p className="truncate text-[11px] text-[var(--text-faint)]">
                  {taste.spotifyFileName
                    ? `Synced: ${taste.spotifyFileName} (${taste.spotifyEntries.length} tracks)`
                    : 'Exportify CSV or JSON export'}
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
          <form onSubmit={handleYoutubeSync} className="rounded-2xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-red-500/15 text-red-300">
                <MonitorPlay size={15} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold">YouTube Music Playlist</p>
                <p className="truncate text-[11px] text-[var(--text-faint)]">
                  {taste.youtubePlaylistUrl
                    ? taste.youtubePlaylistTitle || `Synced: ${taste.youtubePlaylistUrl}`
                    : 'Public playlist URL or ID'}
                </p>
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <input
                className="input flex-1 text-xs"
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
      </section>

      {/* ===== Recommended Artists & Albums ===== */}
      <section className={cx(GLASS, 'mb-6')}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Users size={17} className="text-[var(--accent)]" /> Recommended Artists &amp; Albums
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Picked from your taste seeds using the Apple iTunes catalog.
            </p>
          </div>
          {recsLoading ? <Loader2 size={16} className="animate-spin text-[var(--accent)]" /> : null}
        </div>

        {recsLoading && recommendedArtists.length === 0 && recommendedAlbums.length === 0 ? (
          <p className="py-6 text-xs text-[var(--text-muted)]">Loading recommendations...</p>
        ) : (
          <div className="flex flex-col gap-6">
            <div>
              <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
                Artists
              </h3>
              {dedupedRecommendedArtists.length > 0 ? (
                renderArtistCards(dedupedRecommendedArtists)
              ) : (
                <p className="text-xs text-[var(--text-muted)]">No artist recommendations right now.</p>
              )}
            </div>
            <div>
              <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
                Albums
              </h3>
              {recommendedAlbums.length > 0 ? (
                renderAlbumCards(recommendedAlbums)
              ) : (
                <p className="text-xs text-[var(--text-muted)]">No album recommendations right now.</p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ===== New Releases from Followed Artists ===== */}
      <section className={cx(GLASS, 'mb-6')}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Disc3 size={17} className="text-[var(--accent)]" /> New Releases from Followed Artists
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              iTunes Lookup releases and fresh SoundCloud drops from artists you follow.
            </p>
          </div>
          {releasesLoading ? <Loader2 size={16} className="animate-spin text-[var(--accent)]" /> : null}
        </div>

        {followed.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-black/20 px-4 py-6 text-center">
            <p className="text-sm font-semibold">Follow artists to see their releases here</p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
              Follow an artist from the Recommended shelf above (or from Search &rarr; Artists) and their newest albums
              plus SoundCloud drops will appear automatically.
            </p>
            {dedupedRecommendedArtists.length > 0 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm mt-3"
                onClick={() => handleToggleFollow(dedupedRecommendedArtists[0].name)}
              >
                <Plus size={14} /> Follow {dedupedRecommendedArtists[0].name}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            <div>
              <h3 className="mb-3 flex flex-wrap items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
                iTunes New Releases
                <span className="normal-case tracking-normal text-[var(--text-muted)]">
                  Following: {followed.slice(0, 6).join(', ')}
                </span>
              </h3>
              {releasesLoading && newReleaseAlbums.length === 0 ? (
                <p className="py-4 text-xs text-[var(--text-muted)]">Checking iTunes Lookup...</p>
              ) : newReleaseAlbums.length > 0 ? (
                renderAlbumCards(newReleaseAlbums)
              ) : (
                <p className="py-2 text-xs text-[var(--text-muted)]">No recent albums found for your followed artists.</p>
              )}
            </div>
            <div>
              <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
                SoundCloud Drops
              </h3>
              {renderTrackShelf(
                soundcloudDrops,
                releasesLoading ? '' : 'No recent SoundCloud tracks found for your followed artists.',
                releasesLoading,
              )}
            </div>
          </div>
        )}
      </section>

      {/* ===== Underground & Trending Picks ===== */}
      <section className={cx(GLASS, 'mb-6')}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <ListMusic size={17} className="text-[var(--accent)]" /> Underground &amp; Trending Picks
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              SA Underground, hip-hop and synced-taste picks from SoundCloud and Audiomack.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {trendingLoading ? <Loader2 size={16} className="animate-spin text-[var(--accent)]" /> : null}
            <button type="button" className="btn btn-sm" onClick={() => setActiveView('search')}>
              <Search size={14} /> Search all
            </button>
          </div>
        </div>
        {renderTrackShelf(
          trending,
          'No trending picks loaded. Check that the API server is running and try Refresh.',
          trendingLoading,
        )}
      </section>
    </div>
  );
}
