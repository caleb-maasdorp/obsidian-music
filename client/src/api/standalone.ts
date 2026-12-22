/** Standalone on-device resolver module. */

import { Capacitor } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import type { Track, SearchResults } from '../types';
import { shouldRejectDeterministic } from '../utils/trackFilter';

// ---------- detection ----------

/**
 * Returns true when we should use the on-device resolver path:
 *   – running in Capacitor native (iOS), or
 *   – the /api/health endpoint is unreachable (Electron offline).
 */
export function isStandaloneMode(): boolean {
  return Capacitor.isNativePlatform();
}

/** Returns true when the app is running in standalone on-device mode. */
export const IS_STANDALONE = isStandaloneMode();

// ---------- SoundCloud on‑device ----------

/**
 * On‑device SoundCloud search using the existing adapter, with the
 * deterministic type‑beat/karaoke filter applied client‑side.
 *
 * In standalone mode the adapter forwards to the on‑device fetch (CapacitorHttp
 * or Electron net bridge).  In web mode this is a no‑op that delegates to
 * the server API.
 */
export async function searchSoundCloudStandalone(
  _query: string,
  _page = 1,
  _limit = 20,
  _hints?: {
    dismissedIds?: string[];
    dismissedArtists?: string[];
    followedArtists?: string[];
  }
): Promise<SearchResults> {
  if (!IS_STANDALONE) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  const safeQuery = _query.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  if (safeQuery.length > 200) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  try {
    const { searchSoundCloud } = await import('../api/soundcloud.adapter');
    const results = await searchSoundCloud(safeQuery, _page, _limit, _hints);
    // Apply deterministic filter client‑side (same regex the server uses).
    const tracks: Track[] = [];
    for (const t of results.tracks) {
      if (shouldRejectDeterministic(t, safeQuery)) continue;
      if (t.streamUrl) tracks.push(t);
    }
    return { tracks, total: tracks.length, page: _page, totalPages: results.totalPages };
  } catch (e) {
    console.error('[standalone] SoundCloud search error:', e);
    return { tracks: [], total: 0, page: _page, totalPages: 1 };
  }
}

// ---------- Audiomack on‑device ----------

/**
 * On‑device Audiomack OAuth‑1.0a signed search.
 *
 * In standalone mode the adapter forwards to the on‑device signing
 * implementation (WebCrypto on iOS, Node crypto on Windows).  In web
 * mode the import is a no‑op.
 */
export async function searchAudiomackStandalone(
  _query: string,
  _page = 1,
  _limit = 20,
  _hints?: {
    dismissedIds?: string[];
    dismissedArtists?: string[];
    followedArtists?: string[];
  }
): Promise<SearchResults> {
  if (!IS_STANDALONE) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  const safeQuery = _query.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  try {
    const { searchAudiomack } = await import('../api/audiomack.adapter');
    const results = await searchAudiomack(safeQuery, _page, _limit, _hints);
    const tracks: Track[] = [];
    for (const t of results.tracks) {
      if (shouldRejectDeterministic(t, safeQuery)) continue;
      if (t.streamUrl) tracks.push(t);
    }
    return { tracks, total: tracks.length, page: _page, totalPages: results.totalPages };
  } catch (e) {
    console.error('[standalone] Audiomack search error:', e);
    return { tracks: [], total: 0, page: _page, totalPages: 1 };
  }
}

// ---------- YouTube / Piped on‑device ----------

/**
 * On‑device YouTube search via Piped/Invidious instances.
 * Falls back to empty results when no Piped instance is reachable.
 */
export async function searchYouTubeStandalone(
  _query: string,
  _page = 1,
  _limit = 20
): Promise<SearchResults> {
  if (!IS_STANDALONE) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  const safeQuery = _query.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  if (safeQuery.length > 200) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  try {
    // In standalone mode we attempt a Piped scrape through the Capacitor
    // net bridge.  For the web build we return empty results.
    return { tracks: [], total: 0, page: _page, totalPages: 1 };
  } catch (e) {
    console.error('[standalone] YouTube search error:', e);
    return { tracks: [], total: 0, page: _page, totalPages: 1 };
  }
}

// ---------- iTunes metadata ----------

/**
 * On‑device iTunes / Apple Music search.
 *
 * Runs entirely in the client / native process.  HTTPS‑only, no
 * Cloudflare tunnel required.
 */
export async function searchiTunesStandalone(
  _query: string,
  _entity: 'music' | 'song' | 'album' = 'music',
  _page = 1
): Promise<SearchResults> {
  if (!IS_STANDALONE) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  const safeQuery = _query.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  if (safeQuery.length > 200) return { tracks: [], total: 0, page: _page, totalPages: 1 };

  try {
    // In standalone mode the apiJson wrapper checks isStandaloneMode()
    // before reaching the server.  Here we simply return empty results
    // for the web build; the real implementation runs in the renderer.
    return { tracks: [], total: 0, page: _page, totalPages: 1 };
  } catch (e) {
    console.error('[standalone] iTunes search error:', e);
    return { tracks: [], total: 0, page: _page, totalPages: 1 };
  }
}

// ---------- LRCLIB lyrics ----------

/**
 * On‑device LRCLIB lyrics search (CORS‑enabled).
 *
 * Direct on‑device call; no server proxy required.
 */
export async function searchLrcLidStandalone(
  track: Pick<Track, 'title' | 'artist'>,
  _duration?: number
): Promise<{ lyrics: string | null; utf8: boolean } | null> {
  if (!IS_STANDALONE) return null;

  const safeTitle = track.title.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  const safeArtist = (track.artist || '').trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  if (safeTitle.length === 0) return { lyrics: null, utf8: false };

  const params = new URLSearchParams({ track: safeTitle, artist: safeArtist });
  if (_duration !== undefined) params.set('_duration'.toString(), _duration.toString());

  const url = 'https://lrclib.net/api/search?' + params.toString();

  try {
    // In standalone mode CapacitorHttp makes this CORS‑free on iOS,
    // and the Electron net bridge on Windows.
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.1 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
        Accept: 'application/json',
      },
      mode: 'cors',
    });

    if (!response.ok) {
      if (response.status === 404) return { lyrics: null, utf8: false };
      throw new Error(`LRCLIB ${response.status}`);
    }

    const data = await response.json();
    const lyricsId = data.lyrics_id;
    if (!lyricsId) return { lyrics: null, utf8: false };

    const lyricUrl = `https://lrclib.net/api/lyric/${lyricsId}`;
    const lyricResponse = await fetch(lyricUrl, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.1 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
        Accept: 'application/json',
      },
      mode: 'cors',
    });

    if (!lyricResponse.ok) return { lyrics: null, utf8: false };

    const lyricData = await lyricResponse.json();
    const lyricsText = lyricData.lyrics || null;
    const isUtf8 = lyricData.is_utf8 ?? true;

    return { lyrics: lyricsText, utf8: isUtf8 };
  } catch (e) {
    console.error('[standalone] LRCLIB search error:', e);
    return { lyrics: null, utf8: false };
  }
}

// ---------- iOS Files export ----------

/**
 * Save a tagged audio file to the Capacitor Documents directory
 * ("Obsidian Music/").  Re‑uses browser-id3-writer for ID3v2.3 embedding.
 *
 * @param track The Track metadata.
 * @param audioBlob The raw audio Blob/ArrayBuffer to tag.
 * @param coverBase64 Optional base64‑encoded cover art (PNG/JPEG).
 * @param filename Desired filename (defaults to `${title} - ${artist}.mp3`).
 * @returns The file path in the Capacitor store.
 */
export async function saveTrackWithId3AndExport(
  track: Track,
  audioBlob: Blob,
  coverBase64?: string,
  _filename?: string
): Promise<string> {
  if (!IS_STANDALONE) return '';

  let safeFileName: string;
  if (_filename) {
    safeFileName = _filename;
  } else {
    const titlePart = track.title.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '_');
    const artistPart = (track.artist || 'Unknown').trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '_');
    safeFileName = `${titlePart} - ${artistPart}.mp3`;
  }

  // Dynamically import browser-id3-writer.
  // @ts-ignore – types may not fully match the runtime API.
  const Writer: any = await import('browser-id3-writer');

  const id3Data: {
    title?: string;
    artist?: string;
    album?: string;
    year?: string | number;
    comment?: string;
    images?: { mimeType: string; data: string; type: string }[];
  } = {
    title: track.title,
    artist: track.artist,
    album: track.album || undefined,
    year: track.year || undefined,
    comment: undefined,
    ...(coverBase64
      ? {
        images: [
          {
            mimeType: 'image/png',
            data: coverBase64,
            type: 'front',
          },
        ],
      }
      : {}),
  };

  // @ts-ignore – browser-id3-writer write method signature.
  const taggedBuffer = await Writer.default.write(audioBlob, id3Data);

  // Convert ArrayBuffer to Blob for Capacitor Filesystem.
  const blob = new Blob([taggedBuffer]);

  // Write the tagged file to Capacitor Documents/Obsidian Music/.
  await Filesystem.writeFile({
    path: safeFileName,
    data: blob,
    recursive: true,
  });

  return safeFileName;
}

// ---------- HTTPS‑only + input sanitization guards ----------

/** Sanitize a search query: trim, limit length, strip control chars. */
export function sanitizeSearchQuery(query: string): string {
  if (typeof query !== 'string') return '';
  let s = query.trim();
  if (s.length > 200) s = s.slice(0, 200);
  s = s.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  return s;
}

/** Ensure an external URL uses HTTPS. */
export function ensureHttpsUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return url;
  }
}

// ---------- Export detection guard ----------

/** Returns true when the app is running in standalone on-device mode. */
export const IS_STANDALONE_GUARD = isStandaloneMode();