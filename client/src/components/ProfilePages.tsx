import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  CircleAlert,
  Disc3,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  Search,
  Users,
} from 'lucide-react';
import { apiJson, getErrorMessage } from '../api/base';
import { useStore, type ProfilePageRef } from '../store';
import type {
  AlbumDetails,
  ArtistProfile,
  CatalogAlbum,
  CatalogArtist,
  CatalogTrack,
  Track,
} from '../types';
import { catalogTrackInput, resolveCatalogQueue, resolveCatalogTrack } from '../utils/catalog';
import { downloadPlaylistFiles } from '../utils/downloads';
import { cx, formatTime } from '../utils/format';
import { loadTaste, setSearchIntent, toggleFollowedArtist, type TasteProfile } from '../utils/taste';
import { Cover, IconButton, SectionCard } from './common';

function formatCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return value.toLocaleString();
}

function isFollowingName(taste: TasteProfile, name: string): boolean {
  const key = name.trim().toLowerCase();
  return taste.followedArtists.some((item) => item.toLowerCase() === key);
}

function artistAvatar(artist: CatalogArtist): string {
  return artist.avatarUrl || artist.coverArt;
}

function BackButton() {
  const closeProfilePage = useStore((state) => state.closeProfilePage);
  return (
    <button type="button" className="btn btn-sm mb-4" onClick={closeProfilePage}>
      <ArrowLeft size={14} /> Back
    </button>
  );
}

function FollowButton({
  name,
  taste,
  setTaste,
  className,
}: {
  name: string;
  taste: TasteProfile;
  setTaste: (updater: (prev: TasteProfile) => TasteProfile) => void;
  className?: string;
}) {
  const following = isFollowingName(taste, name);
  return (
    <button
      type="button"
      className={cx('btn', following ? 'btn-ghost' : 'btn-primary', className)}
      aria-pressed={following}
      onClick={() => setTaste((prev) => toggleFollowedArtist(prev, name))}
    >
      {following ? <Check size={14} /> : <Plus size={14} />}
      {following ? 'Following' : 'Follow'}
    </button>
  );
}

function AlbumTile({ album, onOpen }: { album: CatalogAlbum; onOpen: () => void }) {
  return (
    <div className="media-card group min-w-0 rounded-2xl border border-transparent">
      <button
        type="button"
        onClick={onOpen}
        className="album-cover-btn aspect-square w-full"
        title={`Open album ${album.title}`}
        aria-label={`Open album ${album.title} by ${album.artist}`}
      >
        <Cover src={album.coverArt} alt={album.title} className="h-full w-full" rounded="rounded-[inherit]" />
        <span className="album-float-play" aria-hidden="true">
          <Play size={17} fill="currentColor" className="translate-x-[1px]" />
        </span>
      </button>
      <button type="button" onClick={onOpen} className="mt-2.5 block w-full truncate text-left text-[13px] font-semibold hover:text-[var(--text)]">
        {album.title}
      </button>
      <p className="truncate text-xs text-[var(--text-muted)]">
        {album.artist}
        {album.year ? ` \u00b7 ${album.year}` : ''}
      </p>
    </div>
  );
}

function RelatedArtistCard({
  artist,
  taste,
  setTaste,
}: {
  artist: CatalogArtist;
  taste: TasteProfile;
  setTaste: (updater: (prev: TasteProfile) => TasteProfile) => void;
}) {
  const openArtistPage = useStore((state) => state.openArtistPage);
  const open = () => openArtistPage({ id: artist.id, name: artist.name });
  return (
    <div className="media-card flex min-w-0 flex-col items-center rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-center">
      <button
        type="button"
        onClick={open}
        className="avatar-ring h-20 w-20 overflow-hidden sm:h-24 sm:w-24"
        title={`Open ${artist.name}`}
        aria-label={`Open artist ${artist.name}`}
      >
        <Cover src={artistAvatar(artist)} alt={artist.name} className="h-full w-full" rounded="rounded-full" />
      </button>
      <button type="button" onClick={open} className="mt-3 w-full truncate text-[13px] font-bold hover:text-[var(--accent)]">
        {artist.name}
      </button>
      <p className="w-full truncate text-[11px] text-[var(--text-faint)]">{artist.genre || 'Artist'}</p>
      <FollowButton name={artist.name} taste={taste} setTaste={setTaste} className="btn-sm mt-2.5" />
    </div>
  );
}

function ArtistPage({ artistId, name }: { artistId?: number; name: string }) {
  const closeProfilePage = useStore((state) => state.closeProfilePage);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const setActiveView = useStore((state) => state.setActiveView);
  const notify = useStore((state) => state.notify);

  const [profile, setProfile] = useState<ArtistProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [taste, setTasteState] = useState<TasteProfile>(() => loadTaste());

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProfile(null);
    const params = new URLSearchParams();
    if (artistId) params.set('id', String(artistId));
    params.set('name', name);
    apiJson<ArtistProfile>(`/api/discover/artist?${params.toString()}`, { timeoutMs: 35000 })
      .then((data) => {
        if (!cancelled) setProfile(data);
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [artistId, name]);

  const setTaste = (updater: (prev: TasteProfile) => TasteProfile) => {
    setTasteState((prev) => updater(prev));
  };

  const playCatalog = async (track: CatalogTrack, queue: CatalogTrack[] | undefined, busyKeyValue: string) => {
    if (busyKey) return;
    setBusyKey(busyKeyValue);
    try {
      if (queue && queue.length > 1) {
        const inputs = queue.slice(0, 8).map((item) => catalogTrackInput(item));
        const playable = await resolveCatalogQueue(inputs);
        if (playable.length === 0) {
          notify(`No playable underground streams found for ${name}.`, 'info');
          return;
        }
        const state = useStore.getState();
        state.addTracks(playable);
        state.playQueue(playable, 0);
      } else {
        const playable = await resolveCatalogTrack(catalogTrackInput(track));
        if (!playable) {
          notify(`No playable underground stream found for "${track.title}".`, 'info');
          return;
        }
        const state = useStore.getState();
        state.addTracks([playable]);
        state.playTrack(playable, [playable]);
      }
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const searchArtistTracks = () => {
    setSearchIntent(name, 'tracks');
    setActiveView('search');
  };

  if (loading) {
    return (
      <div>
        <BackButton />
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
            <p className="text-sm text-[var(--text-muted)]">Loading {name}...</p>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (error || !profile) {
    return (
      <div>
        <BackButton />
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <CircleAlert size={26} className="text-[var(--text-muted)]" />
            <p className="text-base font-bold">Could not load artist</p>
            <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
              {error || 'The artist profile is unavailable right now.'}
            </p>
            <button type="button" className="btn btn-sm" onClick={closeProfilePage}>
              Back to browsing
            </button>
          </div>
        </SectionCard>
      </div>
    );
  }

  const { artist, stats, topSongs, albums, related } = profile;
  const following = isFollowingName(taste, artist.name);

  return (
    <div>
      <BackButton />

      <section className="profile-hero mb-6 p-5 sm:p-7">
        <img src={artist.coverArt || artist.avatarUrl || ''} alt="" className="profile-hero-bg" aria-hidden="true" />
        <div className="profile-hero-scrim" aria-hidden="true" />
        <div className="relative z-10 flex flex-col items-center gap-5 text-center sm:flex-row sm:items-end sm:text-left">
          <Cover
            src={artistAvatar(artist)}
            alt={artist.name}
            className="avatar-ring h-32 w-32 flex-shrink-0 sm:h-40 sm:w-40"
            rounded="rounded-full"
          />
          <div className="min-w-0 flex-1">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-black/30 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">
              <BadgeCheck size={12} className="text-[var(--accent)]" /> Artist
            </p>
            <h1 className="mt-2 break-words text-3xl font-extrabold tracking-tight sm:text-4xl">{artist.name}</h1>
            <p className="mt-1 text-sm text-[var(--text-muted)]">{artist.genre || 'Underground Artist'}</p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 sm:justify-start">
              <div>
                <p className="tabular-nums text-lg font-extrabold leading-tight">{formatCount(stats.monthlyListeners)}</p>
                <p className="text-[11px] font-medium text-[var(--text-faint)]">Monthly listeners</p>
              </div>
              <div>
                <p className="tabular-nums text-lg font-extrabold leading-tight">{formatCount(stats.followers)}</p>
                <p className="text-[11px] font-medium text-[var(--text-faint)]">Followers</p>
              </div>
              <div>
                <p className="tabular-nums text-lg font-extrabold leading-tight">{stats.albumCount}</p>
                <p className="text-[11px] font-medium text-[var(--text-faint)]">Albums &amp; singles</p>
              </div>
              <div>
                <p className="tabular-nums text-lg font-extrabold leading-tight">{stats.trackCount}</p>
                <p className="text-[11px] font-medium text-[var(--text-faint)]">Catalog tracks</p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(busyKey) || topSongs.length === 0}
                onClick={() => topSongs[0] && void playCatalog(topSongs[0], topSongs, 'top-songs')}
              >
                {busyKey === 'top-songs' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} fill="currentColor" />}
                Play Top Songs
              </button>
              <FollowButton name={artist.name} taste={taste} setTaste={setTaste} />
              <button type="button" className="btn btn-ghost" onClick={searchArtistTracks}>
                <Search size={14} /> Search Tracks
              </button>
              {artist.shareUrl ? (
                <a
                  href={artist.shareUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="icon-btn"
                  title="Open artist in Apple Music"
                  aria-label="Open artist in Apple Music"
                >
                  <ExternalLink size={16} />
                </a>
              ) : null}
            </div>
            {following ? (
              <p className="mt-2 text-[11px] font-medium text-[var(--text-faint)]">
                Following - new releases appear on your Home screen.
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="mb-6">
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-bold tracking-tight">Top Songs</h2>
            <p className="text-xs text-[var(--text-muted)]">Playable underground streams resolved from the official catalog.</p>
          </div>
        </div>
        {topSongs.length === 0 ? (
          <SectionCard>
            <p className="py-4 text-center text-xs text-[var(--text-muted)]">No top songs found for this artist.</p>
          </SectionCard>
        ) : (
          <SectionCard className="p-2 sm:p-3">
            <div className="stagger-list flex flex-col gap-0.5">
              {topSongs.map((song, index) => {
                const key = `song-${song.trackId}-${index}`;
                const busy = busyKey === key;
                return (
                  <div
                    key={key}
                    className="group flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-[var(--surface-2)] sm:px-3"
                  >
                    <span className="tabular-nums hidden w-5 flex-shrink-0 text-center text-xs text-[var(--text-faint)] sm:block">
                      {index + 1}
                    </span>
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => void playCatalog(song, undefined, key)}
                      className="relative h-11 w-11 flex-shrink-0 overflow-hidden rounded-xl"
                      aria-label={`Play ${song.title}`}
                      title={`Play ${song.title}`}
                    >
                      <Cover
                        src={song.artworkFull || song.artworkUrl100 || artistAvatar(artist)}
                        alt={song.album || song.title}
                        className="h-11 w-11"
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                        {busy ? (
                          <Loader2 size={16} className="animate-spin text-white" />
                        ) : (
                          <Play size={16} fill="currentColor" className="translate-x-[1px] text-white" />
                        )}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => void playCatalog(song, undefined, key)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block truncate text-[13.5px] font-semibold">{song.title}</span>
                      <span className="block truncate text-xs text-[var(--text-muted)]">
                        {song.album || artist.name}
                        {song.year ? ` \u00b7 ${song.year}` : ''}
                      </span>
                    </button>
                    <span className="tabular-nums hidden w-11 flex-shrink-0 text-right text-xs text-[var(--text-muted)] sm:block">
                      {song.trackTimeMillis && song.trackTimeMillis > 0
                        ? formatTime(Math.round(song.trackTimeMillis / 1000))
                        : '--:--'}
                    </span>
                    <IconButton
                      label={`Play ${song.title}`}
                      small
                      disabled={Boolean(busyKey)}
                      onClick={() => void playCatalog(song, undefined, key)}
                    >
                      {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                    </IconButton>
                  </div>
                );
              })}
            </div>
          </SectionCard>
        )}
      </section>

      <section className="mb-6">
        <div className="mb-3">
          <h2 className="text-base font-bold tracking-tight">Albums &amp; Singles</h2>
          <p className="text-xs text-[var(--text-muted)]">Open any release for the 1000x1000 artwork, tracklist and tagged download.</p>
        </div>
        {albums.length === 0 ? (
          <SectionCard>
            <p className="py-4 text-center text-xs text-[var(--text-muted)]">No albums or singles found in the catalog.</p>
          </SectionCard>
        ) : (
          <div className="stagger-list grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {albums.map((album) => (
              <AlbumTile
                key={album.id}
                album={album}
                onOpen={() => openAlbumPage({ id: album.id, title: album.title, artist: album.artist })}
              />
            ))}
          </div>
        )}
      </section>

      <section className="mb-4">
        <div className="mb-3 flex items-center gap-2">
          <Users size={17} className="text-[var(--accent)]" />
          <div>
            <h2 className="text-base font-bold tracking-tight">Related Underground Artists</h2>
            <p className="text-xs text-[var(--text-muted)]">Real portraits resolved from SoundCloud and the Apple Music catalog.</p>
          </div>
        </div>
        {related.length === 0 ? (
          <SectionCard>
            <p className="py-4 text-center text-xs text-[var(--text-muted)]">No related artists found right now.</p>
          </SectionCard>
        ) : (
          <div className="stagger-list grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {related.map((item) => (
              <RelatedArtistCard key={`${item.id}-${item.name}`} artist={item} taste={taste} setTaste={setTaste} />
            ))}
          </div>
        )}
        {related.length > 0 ? (
          <p className="mt-3 text-center text-[11px] text-[var(--text-faint)]">
            <button
              type="button"
              className="underline-offset-4 hover:text-[var(--text-muted)] hover:underline"
              onClick={() => {
                const first = related[0];
                if (first) openArtistPage({ id: first.id, name: first.name });
              }}
            >
              Explore {related[0].name}
            </button>
          </p>
        ) : null}
      </section>
    </div>
  );
}

function AlbumPage({ albumId, title, artist }: { albumId?: number; title: string; artist: string }) {
  const closeProfilePage = useStore((state) => state.closeProfilePage);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const notify = useStore((state) => state.notify);

  const [details, setDetails] = useState<AlbumDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [downloadLabel, setDownloadLabel] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetails(null);
    const params = new URLSearchParams();
    if (albumId) params.set('id', String(albumId));
    if (artist) params.set('artist', artist);
    if (title) params.set('title', title);
    apiJson<AlbumDetails>(`/api/discover/album?${params.toString()}`, { timeoutMs: 35000 })
      .then((data) => {
        if (!cancelled) setDetails(data);
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [albumId, artist, title]);

  const resolveAlbumTracks = async (album: CatalogAlbum, tracks: CatalogTrack[]): Promise<Track[]> => {
    const inputs = tracks.map((track) => catalogTrackInput(track, album));
    const resolved: Track[] = [];
    for (let index = 0; index < inputs.length; index += 4) {
      const batch = inputs.slice(index, index + 4);
      const settled = await Promise.all(
        batch.map((input) => resolveCatalogTrack(input).catch(() => null)),
      );
      for (const track of settled) {
        if (track) resolved.push(track);
      }
    }
    return resolved;
  };

  const playAlbum = async () => {
    if (!details || busyKey) return;
    setBusyKey('album');
    try {
      const playable = await resolveAlbumTracks(details.album, details.tracks);
      if (playable.length === 0) {
        notify(`No playable underground streams found for "${details.album.title}".`, 'info');
        return;
      }
      const state = useStore.getState();
      state.addTracks(playable);
      state.playQueue(playable, 0);
      notify(`Playing ${playable.length} track${playable.length === 1 ? '' : 's'} from "${details.album.title}".`, 'success');
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const playOne = async (track: CatalogTrack, index: number) => {
    if (!details || busyKey) return;
    const key = `track-${track.trackId}-${index}`;
    setBusyKey(key);
    try {
      const playable = await resolveCatalogTrack(catalogTrackInput(track, details.album));
      if (!playable) {
        notify(`No playable underground stream found for "${track.title}".`, 'info');
        return;
      }
      const state = useStore.getState();
      state.addTracks([playable]);
      state.playTrack(playable, [playable]);
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const downloadAlbum = async () => {
    if (!details || downloadLabel) return;
    const { album, tracks } = details;
    if (tracks.length === 0) {
      notify('This album has no tracks to download.', 'info');
      return;
    }
    setDownloadLabel(`Preparing ${tracks.length} tracks...`);
    try {
      const resolved: Track[] = [];
      for (let index = 0; index < tracks.length; index += 4) {
        const batch = tracks.slice(index, index + 4);
        const settled = await Promise.all(
          batch.map((track) => resolveCatalogTrack(catalogTrackInput(track, album)).catch(() => null)),
        );
        for (const track of settled) {
          if (track) resolved.push(track);
        }
        setDownloadLabel(`Resolving streams ${Math.min(index + batch.length, tracks.length)}/${tracks.length}...`);
      }
      if (resolved.length === 0) {
        notify(`No playable streams found to download "${album.title}".`, 'info');
        return;
      }
      const result = await downloadPlaylistFiles(resolved, (done, total) => {
        setDownloadLabel(`Downloading tagged files ${done}/${total}...`);
      });
      if (result.failed.length > 0) {
        notify(
          `Downloaded ${result.ok} of ${resolved.length} tagged track${resolved.length === 1 ? '' : 's'}. ${result.failed.length} failed.`,
          result.ok > 0 ? 'success' : 'error',
        );
      } else {
        notify(
          `Downloaded ${result.ok} tagged track${result.ok === 1 ? '' : 's'} from "${album.title}".`,
          'success',
        );
      }
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setDownloadLabel(null);
    }
  };

  if (loading) {
    return (
      <div>
        <BackButton />
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
            <p className="text-sm text-[var(--text-muted)]">Loading album...</p>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (error || !details) {
    return (
      <div>
        <BackButton />
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <CircleAlert size={26} className="text-[var(--text-muted)]" />
            <p className="text-base font-bold">Could not load album</p>
            <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
              {error || 'The album details are unavailable right now.'}
            </p>
            <button type="button" className="btn btn-sm" onClick={closeProfilePage}>
              Back to browsing
            </button>
          </div>
        </SectionCard>
      </div>
    );
  }

  const { album, tracks } = details;

  return (
    <div>
      <BackButton />

      <section className="profile-hero mb-6 p-5 sm:p-7">
        <img src={album.coverArt} alt="" className="profile-hero-bg" aria-hidden="true" />
        <div className="profile-hero-scrim" aria-hidden="true" />
        <div className="relative z-10 flex flex-col items-center gap-6 text-center md:flex-row md:items-end md:text-left">
          <div className="relative w-full max-w-[270px] flex-shrink-0 md:w-64">
            <div
              className="absolute -inset-4 rounded-[38px] opacity-55 blur-3xl"
              style={{ background: 'linear-gradient(135deg, var(--accent-soft), transparent 72%)' }}
              aria-hidden="true"
            />
            <Cover
              src={album.coverArt}
              alt={album.title}
              className="relative aspect-square w-full shadow-2xl"
              rounded="rounded-3xl"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-black/30 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">
              <Disc3 size={12} className="text-[var(--accent)]" /> Album
              {album.year ? <span className="text-[var(--text-faint)]">/ {album.year}</span> : null}
            </p>
            <h1 className="mt-2 break-words text-3xl font-extrabold tracking-tight sm:text-4xl">{album.title}</h1>
            <button
              type="button"
              onClick={() => openArtistPage({ name: album.artist })}
              className="mt-2 text-sm font-semibold text-[var(--text-muted)] underline-offset-4 transition-colors hover:text-[var(--text)] hover:underline"
            >
              {album.artist}
            </button>
            <p className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-[var(--text-faint)] md:justify-start">
              <span>{tracks.length} track{tracks.length === 1 ? '' : 's'}</span>
              {album.genre ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{album.genre}</span>
                </>
              ) : null}
              {album.releaseDate ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{album.releaseDate.slice(0, 10)}</span>
                </>
              ) : null}
            </p>
            {album.copyright ? (
              <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-[var(--text-faint)]">{album.copyright}</p>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 md:justify-start">
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(busyKey) || Boolean(downloadLabel) || tracks.length === 0}
                onClick={() => void playAlbum()}
              >
                {busyKey === 'album' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} fill="currentColor" />}
                Play Album
              </button>
              <button
                type="button"
                className="btn"
                disabled={Boolean(downloadLabel) || tracks.length === 0}
                onClick={() => void downloadAlbum()}
              >
                {downloadLabel ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                Download Tagged Album
              </button>
              {album.shareUrl ? (
                <a
                  href={album.shareUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="icon-btn"
                  title="Open album in Apple Music"
                  aria-label="Open album in Apple Music"
                >
                  <ExternalLink size={16} />
                </a>
              ) : null}
            </div>
            {downloadLabel ? (
              <p className="mt-2 text-[11px] font-medium text-[var(--accent)]">{downloadLabel}</p>
            ) : null}
          </div>
        </div>
      </section>

      <SectionCard className="p-2 sm:p-3">
        <div className="flex items-center justify-between px-2 pb-1 pt-2 sm:px-3">
          <h2 className="text-base font-bold tracking-tight">Tracklist</h2>
          <span className="text-[11px] font-medium text-[var(--text-faint)]">
            1000x1000 artwork - tagged album downloads
          </span>
        </div>
        {tracks.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">No tracks found for this album.</p>
        ) : (
          <div className="stagger-list flex flex-col gap-0.5">
            {tracks.map((track, index) => {
              const key = `track-${track.trackId}-${index}`;
              const busy = busyKey === key;
              return (
                <div
                  key={key}
                  className="group flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-[var(--surface-2)] sm:px-3"
                >
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void playOne(track, index)}
                    className="relative flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[var(--text-faint)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
                    aria-label={`Play ${track.title}`}
                    title={`Play ${track.title}`}
                  >
                    {busy ? (
                      <Loader2 size={15} className="animate-spin text-[var(--accent)]" />
                    ) : (
                      <>
                        <span className="tabular-nums group-hover:opacity-0">{track.trackNumber ?? index + 1}</span>
                        <Play
                          size={15}
                          fill="currentColor"
                          className="absolute opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void playOne(track, index)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-[13.5px] font-semibold">{track.title}</span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">
                      {track.artist || album.artist}
                      {track.genre ? ` \u00b7 ${track.genre}` : ''}
                    </span>
                  </button>
                  <span className="tabular-nums hidden w-11 flex-shrink-0 text-right text-xs text-[var(--text-muted)] sm:block">
                    {track.trackTimeMillis && track.trackTimeMillis > 0
                      ? formatTime(Math.round(track.trackTimeMillis / 1000))
                      : '--:--'}
                  </span>
                  <IconButton
                    label={`Play ${track.title}`}
                    small
                    disabled={Boolean(busyKey)}
                    onClick={() => void playOne(track, index)}
                  >
                    {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                  </IconButton>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

/** Renders the currently open Artist or Album page inside the main content area. */
export function ProfilePage({ page }: { page: ProfilePageRef }) {
  if (page.type === 'artist') {
    return <ArtistPage key={`artist:${page.id ?? page.name}`} artistId={page.id} name={page.name} />;
  }
  return <AlbumPage key={`album:${page.id ?? `${page.artist}:${page.title}`}`} albumId={page.id} title={page.title} artist={page.artist} />;
}
