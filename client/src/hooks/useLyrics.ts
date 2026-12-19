import { useEffect, useState } from 'react';
import { useStore } from '../store';
import type { LyricsData, Track } from '../types';
import { getLyricsForTrack, hasUsableLyrics } from '../utils/lyrics';

export type LyricsStatus = 'loading' | 'ready' | 'missing';

export interface LyricsState {
  status: LyricsStatus;
  lyrics: LyricsData | null;
}

/**
 * Resolves lyrics for a track: embedded -> IndexedDB cache -> LRCLIB via the API server.
 * Successful lookups are written back onto the track in the store so every view shares them.
 */
export function useTrackLyrics(track: Track | null): LyricsState {
  const [state, setState] = useState<LyricsState>(() => {
    if (track && hasUsableLyrics(track.lyrics)) return { status: 'ready', lyrics: track.lyrics };
    return { status: track ? 'loading' : 'missing', lyrics: null };
  });

  useEffect(() => {
    let cancelled = false;

    if (!track) {
      setState({ status: 'missing', lyrics: null });
      return;
    }
    if (hasUsableLyrics(track.lyrics)) {
      setState({ status: 'ready', lyrics: track.lyrics });
      return;
    }

    setState({ status: 'loading', lyrics: null });
    getLyricsForTrack(track)
      .then((lyrics) => {
        if (cancelled) return;
        if (lyrics && hasUsableLyrics(lyrics)) {
          setState({ status: 'ready', lyrics });
          useStore.getState().updateTrack(track.id, { lyrics });
        } else {
          setState({ status: 'missing', lyrics: null });
        }
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'missing', lyrics: null });
      });

    return () => {
      cancelled = true;
    };
  }, [track]);

  return state;
}
