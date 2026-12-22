/**
 * Catalog helpers: resolve Apple Music / iTunes catalog tracks to playable
 * SoundCloud or Audiomack streams via the API server, while keeping official
 * studio metadata (album, year, artwork, track number) on the Track object.
 */

import { apiJson, resolveApiUrl } from '../api/base';
import { useStore } from '../store';
import type { CatalogAlbum, CatalogTrack, Track } from '../types';
import { sanitizeTrack } from './metadata';
import { PLACEHOLDER_COVER } from './placeholder';

export interface CatalogTrackInput {
  title: string;
  artist: string;
  album?: string;
  coverArt?: string;
  year?: number;
  trackNumber?: number;
  genre?: string;
  duration?: number;
  shareUrl?: string;
  source?: Track['source'];
  sourceId?: string;
  audioUrl?: string;
}

interface ResolvedServerTrack {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  coverArt?: string;
  audioUrl?: string;
  source?: string;
  sourceId?: string;
  genre?: string;
  year?: number;
  shareUrl?: string;
}

interface ResolveResponse {
  matched?: boolean;
  track?: ResolvedServerTrack | null;
}

function norm(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function toTrackSource(value: string | undefined): Track['source'] | undefined {
  if (value === 'soundcloud' || value === 'audiomack' || value === 'youtube') return value;
  return undefined;
}

/** Converts an iTunes catalog track + album context into a resolution input. */
export function catalogTrackInput(track: CatalogTrack, album?: CatalogAlbum): CatalogTrackInput {
  const source = toTrackSource(track.source);
  return {
    title: track.title,
    artist: album?.artist || track.artist,
    album: album?.title || track.album,
    coverArt: track.artworkFull || track.artworkUrl100 || album?.coverArt || '',
    year: track.year ?? album?.year,
    trackNumber: track.trackNumber,
    genre: track.genre || album?.genre || '',
    duration: track.trackTimeMillis && track.trackTimeMillis > 0 ? Math.round(track.trackTimeMillis / 1000) : 0,
    shareUrl: track.shareUrl || album?.shareUrl,
    source,
    sourceId: track.sourceId,
    audioUrl: track.audioUrl,
  };
}

/**
 * Resolves a catalog track to a playable stream Track. Reuses a matching
 * library track when present, otherwise asks /api/stream/resolve.
 * Returns null when no playable underground stream matches.
 */
export async function resolveCatalogTrack(input: CatalogTrackInput): Promise<Track | null> {
  const wantedTitle = norm(input.title);
  const wantedArtist = norm(input.artist);
  if (!wantedTitle || !wantedArtist) return null;

  const library = useStore.getState().library;
  const existing = library.find(
    (track) =>
      Boolean(track.audioUrl) &&
      norm(track.title) === wantedTitle &&
      norm(track.artist) === wantedArtist,
  );
  if (existing) {
    return {
      ...existing,
      album: input.album || existing.album,
      coverArt: input.coverArt || existing.coverArt,
      year: input.year ?? existing.year,
      trackNumber: input.trackNumber ?? existing.trackNumber,
      genre: input.genre || existing.genre,
      duration: input.duration && input.duration > 0 ? input.duration : existing.duration,
    };
  }

  // Fallback SoundCloud / Audiomack tracklists already carry a playable stream.
  if (input.audioUrl && input.source) {
    const sourceId = input.sourceId || norm(input.title).replace(/\s+/g, '-') || `track-${Date.now()}`;
    return sanitizeTrack({
      id: `${input.source}:${sourceId}`,
      title: input.title || 'Untitled',
      artist: input.artist || 'Unknown Artist',
      album: input.album || 'Single',
      duration: input.duration && input.duration > 0 ? input.duration : 0,
      trackNumber: input.trackNumber,
      year: input.year,
      genre: input.genre || undefined,
      coverArt: input.coverArt || PLACEHOLDER_COVER,
      audioUrl: resolveApiUrl(input.audioUrl),
      source: input.source,
      sourceId,
      shareUrl: input.shareUrl,
      addedAt: Date.now(),
    });
  }

  const params = new URLSearchParams({ artist: input.artist, title: input.title });
  if (input.album) params.set('album', input.album);
  if (input.duration && input.duration > 0) params.set('duration', String(input.duration));
  const data = await apiJson<ResolveResponse>(`/api/stream/resolve?${params.toString()}`, {
    timeoutMs: 30000,
  });
  const raw = data.track;
  if (!raw || !raw.audioUrl) return null;

  const source: Track['source'] =
    raw.source === 'audiomack' ? 'audiomack' : raw.source === 'youtube' ? 'youtube' : 'soundcloud';
  const sourceId = raw.sourceId || String(raw.id || '').replace(/^[a-z-]+:/, '');
  const rawId = raw.id && raw.id.includes(':') ? raw.id : `${source}:${sourceId}`;

  return sanitizeTrack({
    id: rawId,
    title: input.title || raw.title || 'Untitled',
    artist: input.artist || raw.artist || 'Unknown Artist',
    album: input.album || raw.album || 'Single',
    duration: input.duration && input.duration > 0 ? input.duration : Number(raw.duration) || 0,
    trackNumber: input.trackNumber,
    year: input.year ?? raw.year,
    genre: input.genre || raw.genre || undefined,
    coverArt: input.coverArt || raw.coverArt || PLACEHOLDER_COVER,
    audioUrl: resolveApiUrl(raw.audioUrl),
    source,
    sourceId,
    shareUrl: input.shareUrl || raw.shareUrl,
    addedAt: Date.now(),
  });
}

/** Resolves several catalog tracks in parallel and keeps the playable ones in order. */
export async function resolveCatalogQueue(inputs: CatalogTrackInput[]): Promise<Track[]> {
  const settled = await Promise.all(
    inputs.map((input) =>
      resolveCatalogTrack(input).catch(() => null),
    ),
  );
  return settled.filter((track): track is Track => Boolean(track));
}
