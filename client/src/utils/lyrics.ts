/**
 * Lyrics: LRC parsing + LRCLIB lookup (through the Obsidian API server) with IndexedDB caching.
 */

import { apiJson } from '../api/base';
import type { LyricsData, LyricsLine, Track } from '../types';
import { getCachedLyrics, setCachedLyrics } from './idb';

interface LrclibResult {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string;
  syncedLyrics: string;
}

const inflight = new Map<string, Promise<LyricsData | null>>();

export function lyricsCacheKey(track: Pick<Track, 'title' | 'artist' | 'duration'>): string {
  return `${track.artist.toLowerCase().trim()}|${track.title.toLowerCase().trim()}|${Math.round(track.duration || 0)}`;
}

/**
 * Parses an LRC document into sorted, timestamped lines.
 * Supports multiple timestamps per line, [mm:ss.xx] / [mm:ss:xx] forms and
 * strips enhanced <mm:ss.xx> word timings.
 */
export function parseLrc(lrc: string): LyricsLine[] {
  const lines: LyricsLine[] = [];
  const timeTag = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const wordTag = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

  for (const rawLine of lrc.split(/\r?\n/)) {
    const text = rawLine.replace(timeTag, '').replace(wordTag, '').trim();
    timeTag.lastIndex = 0;

    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = timeTag.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fractionRaw = match[3] ?? '0';
      const fraction = Number(fractionRaw) / Math.pow(10, fractionRaw.length);
      times.push(minutes * 60 + seconds + fraction);
    }
    if (times.length === 0 || !text) continue;
    for (const time of times) lines.push({ time, text });
  }

  return lines.sort((a, b) => a.time - b.time);
}

export function hasUsableLyrics(lyrics: LyricsData | undefined): lyrics is LyricsData {
  if (!lyrics) return false;
  if (lyrics.lines && lyrics.lines.length > 0) return true;
  return Boolean(lyrics.text && lyrics.text.trim().length > 0);
}

/** Returns the index of the lyric line active at `time`, or -1 before the first line. */
export function findActiveLyricIndex(lines: LyricsLine[] | undefined, time: number): number {
  if (!lines || lines.length === 0) return -1;
  let low = 0;
  let high = lines.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].time <= time + 0.15) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer;
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/\((?:feat\.?|ft\.?|with)[^)]*\)/g, '')
    .replace(/\[(?:feat\.?|ft\.?|with)[^\]]*\]/g, '')
    .replace(/\s*-\s*(?:remaster(?:ed)?|radio edit|live|acoustic|version).*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function pickBestResult(results: LrclibResult[], track: Pick<Track, 'title' | 'artist' | 'duration'>): LrclibResult | null {
  const wantedTitle = normalizeTitle(track.title);
  const wantedArtist = normalizeTitle(track.artist);
  const scored = results
    .filter((result) => result.syncedLyrics || result.plainLyrics || result.instrumental)
    .map((result) => {
      let score = 0;
      const title = normalizeTitle(result.trackName);
      const artist = normalizeTitle(result.artistName);
      if (title === wantedTitle) score += 4;
      else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 2;
      if (artist && wantedArtist && (artist.includes(wantedArtist) || wantedArtist.includes(artist))) score += 3;
      if (track.duration > 0 && result.duration > 0) {
        const delta = Math.abs(result.duration - track.duration);
        if (delta <= 3) score += 3;
        else if (delta <= 8) score += 1;
      }
      if (result.syncedLyrics) score += 2;
      return { result, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored.length > 0 ? scored[0].result : null;
}

/**
 * Resolves lyrics for a track: embedded -> cache -> LRCLIB.
 * Never throws; returns null when no lyrics could be found or the network is unreachable.
 */
export async function getLyricsForTrack(track: Track): Promise<LyricsData | null> {
  if (hasUsableLyrics(track.lyrics)) return track.lyrics;

  const key = lyricsCacheKey(track);
  const cached = await getCachedLyrics(key);
  if (hasUsableLyrics(cached)) return cached;

  const running = inflight.get(key);
  if (running) return running;

  const task = (async (): Promise<LyricsData | null> => {
    try {
      const params = new URLSearchParams({
        track: track.title,
        artist: track.artist,
        duration: String(Math.round(track.duration || 0)),
      });
      if (track.album && track.album !== 'Unknown Album') params.set('album', track.album);
      const data = await apiJson<{ results: LrclibResult[] }>(`/api/lrclib/search?${params.toString()}`, {
        timeoutMs: 15000,
      });
      const best = pickBestResult(data.results ?? [], track);
      if (!best) {
        // Fallback to Genius if LRCLIB has no results
        try {
          const geniusData = await apiJson<{ results: any }>(`/api/genius/search?q=${encodeURIComponent(track.title)} ${encodeURIComponent(track.artist)}`, {
            timeoutMs: 15000,
          });
          if (geniusData?.results?.length) {
            // Use first result - client will handle manual selection later
            return { type: 'plain', text: 'Genius lyrics lookup available in manual search', lastUpdated: Date.now(), source: 'genius' };
          }
        } catch {
          // Genius fallback failed, continue with missing lyrics
        }
        return null;
      }

      let lyrics: LyricsData;
      if (best.instrumental && !best.syncedLyrics && !best.plainLyrics) {
        lyrics = {
          type: 'plain',
          text: 'Instrumental track - no lyrics.',
          lastUpdated: Date.now(),
          source: 'lrclib',
        };
      } else if (best.syncedLyrics) {
        const lines = parseLrc(best.syncedLyrics);
        lyrics = lines.length > 0
          ? { type: 'lrc', text: best.syncedLyrics, lines, lastUpdated: Date.now(), source: 'lrclib' }
          : { type: 'plain', text: best.plainLyrics || best.syncedLyrics, lastUpdated: Date.now(), source: 'lrclib' };
      } else if (best.plainLyrics) {
        lyrics = { type: 'plain', text: best.plainLyrics, lastUpdated: Date.now(), source: 'lrclib' };
      } else {
        return null;
      }

      await setCachedLyrics(key, lyrics);
      return lyrics;
    } catch {
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}
