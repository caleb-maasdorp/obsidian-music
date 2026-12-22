/**
 * SoundCloud Underground & Indie adapter.
 * Search, trending picks and playback all go through the Obsidian API server,
 * which streams progressive or stitched HLS audio from the public SoundCloud
 * web player without requiring an API key.
 */

import type { SearchResults, Track } from '../types';
import { sanitizeTrack } from '../utils/metadata';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { apiJson, resolveApiUrl } from './base';

export interface SoundCloudTrackPayload {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  coverArt?: string;
  audioUrl: string;
  sourceId?: string;
  source?: string;
  genre?: string;
  license?: string;
  shareUrl?: string;
  year?: number;
  addedAt?: number;
}

interface SoundCloudSearchResponse {
  tracks?: SoundCloudTrackPayload[];
  total?: number;
  page?: number;
  limit?: number;
  source?: string;
  disabled?: boolean;
}

/** Converts an API track payload into the client Track shape. */
export function normalizeSoundCloudTrack(payload: SoundCloudTrackPayload, fallbackAddedAt = Date.now()): Track {
  const rawId = String(payload.id || payload.sourceId || '');
  const sourceId = payload.sourceId || rawId.replace(/^soundcloud:/, '');
  return sanitizeTrack({
    id: rawId.startsWith('soundcloud:') ? rawId : `soundcloud:${sourceId}`,
    title: payload.title?.trim() || 'Untitled',
    artist: payload.artist?.trim() || 'Unknown Artist',
    album: payload.album?.trim() || 'Single',
    duration: Number(payload.duration) || 0,
    coverArt: payload.coverArt || PLACEHOLDER_COVER,
    audioUrl: resolveApiUrl(payload.audioUrl || `/api/soundcloud/stream?id=${encodeURIComponent(sourceId)}`),
    source: 'soundcloud',
    sourceId,
    genre: payload.genre,
    year: payload.year,
    license: payload.license,
    shareUrl: payload.shareUrl,
    addedAt: payload.addedAt ?? fallbackAddedAt,
  });
}

export async function searchSoundCloud(query: string, page = 1, limit = 24, hints?: { dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] }): Promise<SearchResults> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
  });
  if (hints?.dismissedIds?.length) params.set('dismissed_ids', hints.dismissedIds.join(','));
  if (hints?.dismissedArtists?.length) params.set('dismissed_artists', hints.dismissedArtists.join(','));
  if (hints?.followedArtists?.length) params.set('followed_artists', hints.followedArtists.join(','));
  const data = await apiJson<SoundCloudSearchResponse>(`/api/soundcloud/search?${params.toString()}`, {
    timeoutMs: 30000,
  });
  const now = Date.now();
  const tracks = (data.tracks ?? []).map((track, index) => normalizeSoundCloudTrack(track, now + index));
  const total = Math.max(data.total ?? tracks.length, tracks.length);
  return {
    tracks,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** Mixed underground/indie picks for the Home screen. */
export async function getSoundCloudTrending(limit = 12): Promise<Track[]> {
  const data = await apiJson<SoundCloudSearchResponse>(`/api/soundcloud/trending?limit=${limit}`, {
    timeoutMs: 30000,
  });
  const now = Date.now();
  return (data.tracks ?? []).map((track, index) => normalizeSoundCloudTrack(track, now + index));
}
