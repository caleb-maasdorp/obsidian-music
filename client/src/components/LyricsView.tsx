import { useEffect, useMemo, useRef } from 'react';
import { Mic2 } from 'lucide-react';
import { findActiveLyricIndex } from '../utils/lyrics';
import type { LyricsData } from '../types';
import { cx } from '../utils/format';

interface LyricsViewProps {
  lyrics: LyricsData | null;
  currentTime: number;
  onSeek?: (time: number) => void;
  /** 'compact' fits inside the slide-over panel; 'full' is the big fullscreen treatment. */
  size?: 'compact' | 'full';
}

export function LyricsView({ lyrics, currentTime, onSeek, size = 'compact' }: LyricsViewProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const lastActiveRef = useRef<number>(-2);

  const lines = useMemo(() => (lyrics?.type === 'lrc' ? lyrics.lines ?? [] : []), [lyrics]);
  const activeIndex = useMemo(() => findActiveLyricIndex(lines, currentTime), [lines, currentTime]);

  useEffect(() => {
    lastActiveRef.current = -2;
  }, [lyrics]);

  useEffect(() => {
    if (activeIndex === lastActiveRef.current) return;
    lastActiveRef.current = activeIndex;
    const scroller = scrollerRef.current;
    const active = activeRef.current;
    if (!scroller || !active) return;

    const targetTop =
      active.offsetTop - scroller.clientHeight / 2 + active.clientHeight / 2;
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    const clamped = Math.max(0, Math.min(maxTop, targetTop));

    try {
      scroller.scrollTo({ top: clamped, behavior: 'smooth' });
    } catch {
      scroller.scrollTop = clamped;
    }
  }, [activeIndex]);

  if (!lyrics || !lyrics.text.trim()) {
    return (
      <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--text-muted)]">
          <Mic2 size={22} />
        </span>
        <p className="text-sm font-semibold text-[var(--text)]">No lyrics found</p>
        <p className="max-w-xs text-xs leading-relaxed text-[var(--text-muted)]">
          LRCLIB has no match for this track yet. Embedded lyrics and previously found lyrics are shown here
          automatically.
        </p>
      </div>
    );
  }

  if (lyrics.type === 'lrc' && lines.length > 0) {
    return (
      <div
        ref={scrollerRef}
        className={cx(
          'lyric-synced scroll-area relative h-full',
          size === 'full' && 'lyric-full',
          size === 'full' ? 'px-1 py-[38vh]' : 'px-1 py-[26vh]',
        )}
      >
        {lines.map((line, index) => {
          const isActive = index === activeIndex;
          const isPast = index < activeIndex;
          return (
            <button
              key={`${line.time}-${index}`}
              ref={isActive ? activeRef : undefined}
              type="button"
              onClick={() => onSeek?.(Math.max(0, line.time))}
              className={cx(
                'lyric-line',
                isActive && 'active',
                isPast && (size === 'full' ? 'lyric-past' : 'opacity-60'),
                !isActive && !isPast && size === 'full' && 'lyric-blurred',
                size === 'full' && 'md:px-4',
              )}
              aria-current={isActive ? 'true' : undefined}
              title={onSeek ? 'Jump to this line' : undefined}
            >
              {line.text}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="scroll-area h-full px-3 py-4">
      <p className="whitespace-pre-line text-[15px] leading-8 text-[var(--text-muted)]">{lyrics.text}</p>
      {lyrics.source === 'embedded' ? (
        <p className="mt-4 text-[11px] uppercase tracking-wider text-[var(--text-faint)]">From file tags</p>
      ) : null}
    </div>
  );
}

/** Small header used in the lyrics slide-over and fullscreen lyrics tab. */
export function LyricsSourceNote({ lyrics }: { lyrics: LyricsData | null }) {
  if (!lyrics) return null;
  const label =
    lyrics.type === 'lrc'
      ? 'Synced lyrics'
      : lyrics.source === 'embedded'
        ? 'Embedded lyrics'
        : lyrics.source === 'manual'
          ? 'Your lyrics'
          : 'Plain lyrics';
  const credit = lyrics.source === 'lrclib' ? 'LRCLIB' : lyrics.source === 'embedded' ? 'File tags' : null;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-[10.5px] font-semibold text-[var(--text-muted)]">
      {label}
      {credit ? <span className="text-[var(--text-faint)]">/ {credit}</span> : null}
    </span>
  );
}
