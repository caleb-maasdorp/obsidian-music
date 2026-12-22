import { createPortal } from 'react-dom';
import { useEffect, useMemo } from 'react';
import { Activity, Clock, Disc3, Headphones, ListPlus, Music2, Play, X } from 'lucide-react';
import { useStore } from '../store';
import type { Track, TrackListeningStat } from '../types';
import { coverForArtist, topStatBreakdown } from '../utils/stats';
import { Cover } from './common';

function formatMinutes(totalSeconds: number): string {
  const minutes = Math.max(0, totalSeconds) / 60;
  if (minutes >= 100) return Math.round(minutes).toLocaleString();
  return minutes >= 10 ? minutes.toFixed(0) : minutes.toFixed(1);
}

function statToTrack(stat: TrackListeningStat): Track {
  return {
    id: stat.trackId,
    title: stat.title,
    artist: stat.artist,
    album: stat.album || 'Single',
    duration: 0,
    genre: stat.genre,
    coverArt: stat.coverArt,
    source: stat.source,
    addedAt: stat.lastPlayedAt || Date.now(),
  };
}

export function StatsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const stats = useStore((state) => state.stats);
  const library = useStore((state) => state.library);
  const queue = useStore((state) => state.player.queue);
  const playTrack = useStore((state) => state.playTrack);
  const createPlaylist = useStore((state) => state.createPlaylist);
  const notify = useStore((state) => state.notify);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const topTracks = useMemo(
    () =>
      Object.values(stats.tracks)
        .filter((stat) => stat.plays > 0)
        .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds || b.lastPlayedAt - a.lastPlayedAt)
        .slice(0, 5),
    [stats.tracks],
  );

  const topArtists = useMemo(
    () =>
      Object.values(stats.artists)
        .filter((stat) => stat.plays > 0)
        .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
        .slice(0, 5),
    [stats.artists],
  );

  const breakdown = useMemo(() => topStatBreakdown(stats), [stats]);

  const trackById = useMemo(() => {
    const map = new Map<string, Track>();
    for (const track of library) map.set(track.id, track);
    for (const track of queue) if (!map.has(track.id)) map.set(track.id, track);
    return map;
  }, [library, queue]);

  const handlePlay = (stat: TrackListeningStat, list: TrackListeningStat[]) => {
    const selected = trackById.get(stat.trackId) ?? statToTrack(stat);
    const contextQueue = list.map((item) => trackById.get(item.trackId) ?? statToTrack(item));
    playTrack(selected, contextQueue.some((item) => item.id === selected.id) ? contextQueue : [...contextQueue, selected]);
    onClose();
  };

  const handleSaveRotation = () => {
    const rankedIds = Object.values(stats.tracks)
      .filter((stat) => stat.plays > 0)
      .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
      .map((stat) => stat.trackId);
    const playableIds = rankedIds.filter((id) => trackById.has(id)).slice(0, 25);
    const ids = playableIds.length > 0 ? playableIds : rankedIds.slice(0, 25);
    if (ids.length === 0) {
      notify('Play a few tracks first to build your Top Rotation.', 'info');
      return;
    }
    const cover = stats.tracks[ids[0]]?.coverArt;
    createPlaylist({
      title: 'Top Rotation',
      description: `Your most-played tracks, captured ${new Date().toLocaleDateString()}.`,
      trackIds: ids,
      source: 'manual',
      coverArt: cover,
    });
    notify(`Saved Top Rotation with ${ids.length} track${ids.length === 1 ? '' : 's'}.`, 'success');
  };

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/65 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Replay and listening stats"
      onClick={onClose}
    >
      <div
        className="animate-sheet-up flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-[var(--border)] bg-[#0e0e12] shadow-2xl sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Activity size={18} />
            </span>
            <div>
              <h2 className="text-base font-bold">Replay &amp; Stats</h2>
              <p className="text-[11px] text-[var(--text-muted)]">Your listening history at a glance.</p>
            </div>
          </div>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Close stats" onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        <div className="scroll-area flex-1 overflow-y-auto px-5 py-4">
          {/* Summary cards */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-2xl bg-[var(--surface-2)] p-3.5">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
                <Clock size={12} /> Total Minutes
              </p>
              <p className="mt-1 tabular-nums text-2xl font-extrabold">{formatMinutes(stats.totalSeconds)}</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface-2)] p-3.5">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
                <Headphones size={12} /> Tracks Played
              </p>
              <p className="mt-1 tabular-nums text-2xl font-extrabold">{stats.totalPlays.toLocaleString()}</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface-2)] p-3.5">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
                <Disc3 size={12} /> Top Genre
              </p>
              <p className="mt-1 truncate text-base font-extrabold" title={breakdown.topGenre}>
                {breakdown.topGenre}
              </p>
            </div>
            <div className="rounded-2xl bg-[var(--surface-2)] p-3.5">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
                <Music2 size={12} /> Top Source
              </p>
              <p className="mt-1 truncate text-base font-extrabold capitalize" title={breakdown.topSource}>
                {breakdown.topSource}
              </p>
            </div>
          </div>

          {/* Top artists */}
          <section className="mt-5">
            <h3 className="text-sm font-bold">Top 5 Artists</h3>
            {topArtists.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--text-muted)]">Play some music to see your favorite artists.</p>
            ) : (
              <div className="mt-3 grid grid-cols-5 gap-2">
                {topArtists.map((artist) => (
                  <div key={artist.name} className="flex min-w-0 flex-col items-center text-center">
                    <div className="h-14 w-14 overflow-hidden rounded-full border border-[var(--border-strong)] bg-black/40 sm:h-16 sm:w-16">
                      <Cover
                        src={artist.coverArt || coverForArtist(stats, artist.name)}
                        alt={artist.name}
                        className="h-full w-full"
                        rounded="rounded-full"
                      />
                    </div>
                    <p className="mt-1.5 w-full truncate text-[11px] font-semibold" title={artist.name}>
                      {artist.name}
                    </p>
                    <p className="tabular-nums text-[10px] text-[var(--text-muted)]">
                      {artist.plays} play{artist.plays === 1 ? '' : 's'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Top tracks */}
          <section className="mt-5">
            <h3 className="text-sm font-bold">Top 5 Tracks</h3>
            {topTracks.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--text-muted)]">Your most replayed tracks will show up here.</p>
            ) : (
              <div className="mt-2.5 flex flex-col gap-1.5">
                {topTracks.map((stat, index) => (
                  <div
                    key={stat.trackId}
                    className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-2"
                  >
                    <span className="w-4 text-center text-xs font-bold text-[var(--text-faint)]">{index + 1}</span>
                    <Cover src={stat.coverArt} alt={stat.title} className="h-10 w-10" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold">{stat.title}</p>
                      <p className="truncate text-[11px] text-[var(--text-muted)]">{stat.artist}</p>
                    </div>
                    <span className="tabular-nums whitespace-nowrap text-[11px] font-semibold text-[var(--text-muted)]">
                      {stat.plays} play{stat.plays === 1 ? '' : 's'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handlePlay(stat, topTracks)}
                      aria-label={`Play ${stat.title}`}
                      title={`Play ${stat.title}`}
                      className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] transition-transform hover:scale-105"
                    >
                      <Play size={14} fill="currentColor" className="translate-x-[1px]" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-5 py-3.5">
          <p className="hidden text-[11px] text-[var(--text-faint)] sm:block">
            Stats sync across paired devices via QR.
          </p>
          <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={handleSaveRotation}>
            <ListPlus size={15} /> Save Top Rotation as Playlist
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
