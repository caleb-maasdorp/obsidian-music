/**
 * Client-side deterministic track-quality gate.
 *
 * Mirrors the server's `shouldRejectDeterministic` (server/lib/trackFilter.ts)
 * so TopBar instant matches are scrubbed locally, even before the server's
 * centralized filter has a chance to run. This is a pure, fast, synchronous
 * gate — no AI involved.
 */

import type { Track } from '../types';

/** Deterministic reject patterns — always active unless the query has an exempt word. */
const DETERMINISTIC_REGEX =
  /\b(type\s*beat|free\s*beat|\[beat\]|\(beat\)|prod\.?\s*by|instrumental|karaoke|acapella|slowed|reverb|sped\s*up|nightcore|8d\s*audio|loop\s*kit|drum\s*kit|snippet|unreleased\s*beat)\b/i;

/** Words that, when present in the query, disable the gate. */
const EXEMPT_WORDS: readonly string[] = ['beat', 'instrumental', 'karaoke', 'slowed', 'sped up'];

/**
 * Returns true if `track` should be rejected by the deterministic gate.
 * The gate is disabled when `query` explicitly contains an exempt word.
 */
export function shouldRejectDeterministic(track: Track, query: string): boolean {
  const lowerQuery = query.toLowerCase();
  if (EXEMPT_WORDS.some((w) => lowerQuery.includes(w))) {
    return false;
  }

  const titleMatch = DETERMINISTIC_REGEX.test(track.title);
  const artistMatch = DETERMINISTIC_REGEX.test(track.artist ?? '');
  const genreMatch = track.genre ? DETERMINISTIC_REGEX.test(track.genre) : false;

  return titleMatch || artistMatch || genreMatch;
}

/** Filter out tracks rejected by the deterministic gate. */
export function filterDeterministicTracks(tracks: Track[], query: string): Track[] {
  return tracks.filter((t) => !shouldRejectDeterministic(t, query));
}
