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

function activeTop(active: HTMLButtonElement, scroller: HTMLDivElement): number {
  const targetTop = active.offsetTop - scroller.clientHeight / 2 + active.clientHeight / 2;
  const maxTop = scroller.scrollHeight - scroller.clientHeight;
  return Math.max(0, Math.min(maxTop, targetTop));
}

export function LyricsView({ lyrics, currentTime, onSeek, size = 'full' }: LyricsViewProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const lastActiveRef = useRef<number>(-2);

  const lines = useMemo(
    () => (lyrics?.type === 'lrc' ? lyrics.lines ?? [] : []),
    [lyrics]
  );
  const activeIndex = useMemo(
    () => findActiveLyricIndex(lines, currentTime),
    [lines, currentTime]
  );

  useEffect(() => {
    lastActiveRef.current = -2;
  }, [lyrics]);

  useEffect(() => {
    if (activeIndex === lastActiveRef.current) return;
    lastActiveRef.current = activeIndex;
    const scroller = scrollerRef.current;
    const active = activeRef.current;
    if (!scroller || !active) return;

    scroller.scrollTo({ top: activeTop(active, scroller), behavior: 'smooth' });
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
          'lyric-synced scroll-area relative h-full overflow-hidden',
          size === 'full' && 'lyric-full',
          // Generous top/bottom spacer padding so upcoming lines are never cut off
          size === 'full' && 'py-[35%]',
          size === 'full' && 'px-6 max-w-2xl mx-auto',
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
                'lyric-line flex items-center select-none',
                // Active lyric: large, bright white, extra bold, left-aligned, scaled up
                isActive && 'active',
                isActive && 'text-left',
                isActive && '!text-[2xl] sm:!text-[3xl] !font-extrabold leading-snug',
                isActive && '!text-white opacity-100',
                // Inactive (upcoming) lyric: dim white, softly blurred, left-aligned
                !isActive && 'text-left',
                !isActive && 'blur-[0.6px] !text-white/30 hover:!text-white/70',
                // Past lyric: unblurred but still dim
                isPast && 'blur-0',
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

  // For plain lyrics (including Genius plain lyrics), display with section headers
  const plainText = lyrics.text;
  const linesFromPlain = plainText
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      // Check if line is a section header like [Verse], [Chorus], etc.
      if (/^\[(.+)\]$/.test(line)) {
        return { isHeader: true, text: line };
      }
      return { isHeader: false, text: line };
    });

  return (
    <div className="scroll-area h-full px-3 py-4">
      {linesFromPlain.map((line, index) => {
        if (line.isHeader) {
          return (
            <p
              key={`header-${index}`}
              className="text-[12px] font-medium text-[var(--text-faint)] mb-2"
            >
              {line.text}
            </p>
          );
        }
        return (
          <p
            key={`lyric-${index}`}
            className="whitespace-pre-line text-[15px] leading-8 text-[var(--text)]"
          >
            {line.text}
          </p>
        );
      })}
      {/* Source badge */}
      {lyrics.source && (
        <p
          className="mt-2 text-[10px] uppercase tracking-wider text-[var(--text-faint)]"
        >
          {lyrics.source === 'genius'
            ? 'Genius'
            : lyrics.source === 'lrclib'
            ? 'LRCLIB'
            : null}
        </p>
      )}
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