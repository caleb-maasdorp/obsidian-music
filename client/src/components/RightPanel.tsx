import { useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, ListMusic, Loader2, Mic2, Trash2, X, Zap, Plus } from 'lucide-react';
import { useTrackLyrics } from '../hooks/useLyrics';
import { useStore } from '../store';
import { cx } from '../utils/format';
import { Cover } from './common';
import { LyricsSourceNote, LyricsView } from './LyricsView';

/** Desktop slide-over panel hosting the queue and synced lyrics. */
export function RightPanel() {
  const player = useStore((state) => state.player);
  const setShowQueue = useStore((state) => state.setShowQueue);
  const removeFromQueue = useStore((state) => state.removeFromQueue);
  const moveQueueItem = useStore((state) => state.moveQueueItem);
  const clearQueue = useStore((state) => state.clearQueue);
  const setShowLyrics = useStore((state) => state.setShowLyrics);
  const seekTo = useStore((state) => state.seekTo);
  const jumpToQueueIndex = useStore((state) => state.jumpToQueueIndex);
  const openArtistPage = useStore((state) => state.openArtistPage);

  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const open = player.showQueue || player.showLyrics;
  const mode: 'queue' | 'lyrics' = player.showLyrics ? 'lyrics' : 'queue';
  const track = player.currentTrack;
  const { status, lyrics } = useTrackLyrics(track);

  if (!open) return null;

  const upcoming = player.queue.slice(player.queueIndex + 1);

  return (
    <aside
      className={cx(
        'right-panel hidden lg:flex rounded-xl border border-white/[0.06] bg-[#0e0e11] shrink-0',
      )}
      aria-label={mode === 'queue' ? 'Playback queue' : 'Lyrics'}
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

          <div className="scroll-area flex-1 px-2 py-3">
            <div className="flex items-center justify-between gap-2 px-2 pb-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
                Up next &middot; {upcoming.length} track
                {upcoming.length === 1 ? '' : 's'}
              </p>
              {upcoming.length > 0 ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--danger)]"
                  onClick={() => clearQueue()}
                >
                  <Trash2 size={11} /> Clear
                </button>
              ) : null}
            </div>
            {upcoming.length === 0 ? (
              <p className="px-2 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
                Nothing else is queued. Play a playlist or album to line up more tracks, or use Play Next on any track.
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {upcoming.map((item, idx) => {
                  const absoluteIndex = player.queueIndex + 1 + idx;
                  const canMoveUp = idx > 0;
                  const canMoveDown = idx < upcoming.length - 1;
                  return (
                    <div
                      key={`${item.id}-${absoluteIndex}`}
                      draggable
                      onDragStart={(event) => {
                        setDragIndex(absoluteIndex);
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', String(absoluteIndex));
                      }}
                      onDragOver={(event) => {
                        if (dragIndex === null) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        const from = dragIndex ?? Number(event.dataTransfer.getData('text/plain'));
                        if (Number.isInteger(from) && from >= 0 && from !== absoluteIndex) {
                          moveQueueItem(from, absoluteIndex);
                        }
                        setDragIndex(null);
                      }}
                      onDragEnd={() => setDragIndex(null)}
                      className={cx(
                        'group flex items-center gap-2 rounded-xl border border-transparent px-1.5 py-1.5 transition-colors hover:border-white/[0.06] hover:bg-white/[0.04]',
                        dragIndex === absoluteIndex && 'border-[var(--accent)]/40 bg-[var(--accent-soft)] opacity-70',
                      )}
                    >
                      <span className="tabular-nums w-4 flex-shrink-0 text-center text-[11px] font-bold text-[var(--text-faint)]">
                        {idx + 1}
                      </span>
                      <GripVertical
                        size={14}
                        className="flex-shrink-0 cursor-grab text-[var(--text-faint)] opacity-50 group-hover:opacity-100"
                        aria-hidden="true"
                      />
                      <Cover
                        src={item.coverArt}
                        alt={item.album || item.title}
                        className="h-9 w-9 flex-shrink-0"
                        rounded="rounded-lg"
                      />
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => jumpToQueueIndex(absoluteIndex)}
                          title={`Play ${item.title}`}
                          className="block w-full truncate text-left text-[12.5px] font-semibold transition-colors hover:text-[var(--accent)] hover:underline"
                        >
                          {item.title}
                        </button>
                        <button
                          type="button"
                          onClick={() => openArtistPage({ name: item.artist })}
                          title={`Open ${item.artist}`}
                          className="block w-full truncate text-left text-[11px] text-[var(--text-muted)] transition-colors hover:text-[var(--text)] hover:underline"
                        >
                          {item.artist}
                        </button>
                      </div>
                      <div className="flex flex-shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          aria-label={`Move ${item.title} up`}
                          title="Move up"
                          disabled={!canMoveUp}
                          onClick={() => moveQueueItem(absoluteIndex, absoluteIndex - 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${item.title} down`}
                          title="Move down"
                          disabled={!canMoveDown}
                          onClick={() => moveQueueItem(absoluteIndex, absoluteIndex + 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${item.title} from queue`}
                          title="Remove from queue"
                          onClick={() => removeFromQueue(absoluteIndex)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-red-500/15 hover:text-red-300"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {upcoming.length > 0 ? (
            <div className="border-t border-[var(--border)] px-4 py-2.5">
              <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
                <GripVertical size={12} /> Drag to reorder, click a title to play it now.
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