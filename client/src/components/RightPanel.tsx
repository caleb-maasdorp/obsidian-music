import { ListMusic, Loader2, Mic2, Trash2, X, Zap, Plus, ArrowLeft, ArrowRight } from 'lucide-react';
import { useTrackLyrics } from '../hooks/useLyrics';
import { useStore } from '../store';
// @ts-ignore
// @ts-ignore
import { cx } from '../utils/format';
import { Cover } from './common';
import { LyricsSourceNote, LyricsView } from './LyricsView';
import { TrackRow } from './TrackRow';

/** Desktop slide-over panel hosting the queue and synced lyrics. */
export function RightPanel() {
  const player = useStore((state) => state.player);
  const setShowQueue = useStore((state) => state.setShowQueue);
  const removeFromQueue = useStore((state) => state.removeFromQueue);
  const setShowLyrics = useStore((state) => state.setShowLyrics);
  const seekTo = useStore((state) => state.seekTo);

  const open = player.showQueue || player.showLyrics;
  const mode: 'queue' | 'lyrics' = player.showLyrics ? 'lyrics' : 'queue';
  const track = player.currentTrack;
  const { status, lyrics } = useTrackLyrics(track);

  return (
    <aside
      className={cx(
        'right-panel glass w-80 shrink-0 border-l border-white/10 bg-zinc-950/95 hidden lg:block',
        !open && 'closed',
      )}
      aria-label={mode === 'queue' ? 'Playback queue' : 'Lyrics'}
      aria-hidden={!open}
    >
      <div className="flex items-center gap-1 border-b border-[var(--border)] px-3 py-3">
        <button
          type="button"
          onClick={() => setShowQueue(true)}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold transition-colors',
            mode === 'queue'
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]',
          )}>
          <ListMusic size={15} /> Queue
          <span className="tabular-nums text-[11px] opacity-70">{player.queue.length}</span>
        </button>
        <button
          type="button"
          onClick={() => setShowLyrics(true)}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold transition-colors',
            mode === 'lyrics'
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]',
          )}>
          <Mic2 size={15} /> Lyrics
        </button>
        <button
          type="button"
          aria-label="Close panel"
          title="Close panel"
          className="icon-btn icon-btn-sm ml-auto"
          onClick={() => {
            setShowQueue(false);
            setShowLyrics(false);
          }}>
          <X size={17} />
        </button>
      </div>

      {!track ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--text-faint)]">
            {mode === 'queue' ? <ListMusic size={22} /> : <Mic2 size={22} />}
          </span>
          <p className="text-sm font-semibold">Nothing playing yet</p>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            Play a track from your library and {mode === 'queue' ? 'your queue' : 'its lyrics'} will appear here.
          </p>
        </div>
      ) : mode === 'queue' ? (
        <>
          <div className="border-b border-[var(--border)] px-4 py-3">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
              Now playing
            </p>
            <div className="mt-2 flex items-center gap-3">
              <Cover src={track.coverArt} alt={track.album || track.title} className="h-11 w-11" rounded="rounded-lg" />
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-semibold text-[var(--accent)]">{track.title}</p>
                <p className="truncate text-xs text-[var(--text-muted)]">{track.artist}</p>
              </div>
            </div>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setShowQueue(true)}
                disabled={player.queue.length === 0}
              >
                <Zap size={12} /> Play Next
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setShowQueue(true)}
                disabled={player.queue.length === 0}
              >
                <Plus size={12} /> Add to Queue
              </button>
            </div>
          </div>

          <div className="flex gap-2 px-4 py-1.5 border-b border-[var(--border)]">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                // @ts-ignore
                setState((prev) => {
                  if (prev.player.queue.length === 0) return prev;
                  const newQueue = [...prev.player.queue];
                  const first = newQueue[0];
                  newQueue.splice(0, 1);
                  newQueue.push(first);
                  return { player: { ...prev.player, queue: newQueue } };
                });
              }}>
              <ArrowLeft size={12} /> Move Up
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                // @ts-ignore
                setState((prev) => {
                  if (prev.player.queue.length <= 1) return prev;
                  const newQueue = [...prev.player.queue];
                  const last = newQueue.pop();
                  newQueue.unshift(last);
                  return { player: { ...prev.player, queue: newQueue } };
                });
              }}>
              <ArrowRight size={12} /> Move Down
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => {
                // @ts-ignore
                setState((prev) => {
                  if (prev.player.queue.length === 0) return prev;
                  return { player: { ...prev.player, queue: [] } };
                });
              }}>
              <Trash2 size={12} /> Clear
            </button>
          </div>

          <div className="scroll-area flex-1 px-2 py-3">
            <p className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
              Up next &middot; {Math.max(0, player.queue.length - 1)} track
              {player.queue.length - 1 === 1 ? '' : 's'}
            </p>
            {player.queue.length <= 1 ? (
              <p className="px-2 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
                Nothing else is queued. Play a playlist or album to line up more tracks.
              </p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {player.queue.map((item, index) => {
                  if (item.id === track.id && index === player.queueIndex) return null;
                  return (
                    <TrackRow
                      key={`${item.id}-${index}`}
                      track={item}
                      context={player.queue}
                      onRemove={() => removeFromQueue(index)}
                      removeLabel="Remove from queue"
                      showAlbum={false}
                    />
                  );
                })}
              </div>
            )}
          </div>

          {player.queue.length > 1 ? (
            <div className="border-t border-[var(--border)] px-4 py-2.5">
              <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
                <Trash2 size={12} /> Remove tracks you no longer want up next.
              </p>
            </div>
          ) : null}
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3">
            <Cover src={track.coverArt} alt={track.album || track.title} className="h-11 w-11" rounded="rounded-lg" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-semibold">{track.title}</p>
              <p className="truncate text-xs text-[var(--text-muted)]">{track.artist}</p>
            </div>
            <LyricsSourceNote lyrics={lyrics} />

          {lyrics?.source === 'genius' && lyrics?.geniusCredits && (
            <div className="flex items-center gap-2 text-[10px] text-[var(--text-faint)] mt-1">
              {lyrics?.geniusCredits?.producers?.length
                ? (
                    <span>Prod: {lyrics.geniusCredits.producers.join(', ')}</span>
                  )
                : null}
              {lyrics?.geniusCredits?.writers?.length
                ? (
                    <span>Wrt: {lyrics.geniusCredits.writers.join(', ')}</span>
                  )
                : null}
            </div>
          )}

          </div>

          {status === 'loading' ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[var(--text-muted)]">
              <Loader2 size={22} className="animate-spin text-[var(--accent)]" />
              <p className="text-xs">Looking up lyrics on LRCLIB...</p>
            </div>
          ) : (
            <div className="min-h-0 flex-1">
              <LyricsView
                lyrics={lyrics}
                currentTime={player.currentTime}
                onSeek={lyrics?.type === 'lrc' ? seekTo : undefined}
              />
            </div>
          )}
        </div>
      )}
    </aside>
  );
}