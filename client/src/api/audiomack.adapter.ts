/**
 * Audiomack adapter.
 * Search goes through the Obsidian API server, which proxies the public
 * Audiomack web endpoints without requiring an API key.
 */

import type { SearchResults, Track } from '../types';
import { sanitizeTrack } from '../utils/metadata';
import { apiJson, resolveApiUrl } from './base';

export interface AudiomackTrackPayload {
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
  shareUrl?: string;
  year?: number;
  addedAt?: number;
}

/** Converts an API track payload into the client Track shape. */
export function normalizeAudiomackTrack(payload: AudiomackTrackPayload, fallbackAddedAt = Date.now()): Track {
  const rawId = String(payload.id || payload.sourceId || '');
  const sourceId = payload.sourceId || rawId.replace(/^audiomack:/, '');
  return sanitizeTrack({
    id: rawId.startsWith('audiomack:') ? rawId : `audiomack:${sourceId}`,
    title: payload.title?.trim() || 'Untitled',
    artist: payload.artist?.trim() || 'Unknown Artist',
    album: payload.album?.trim() || 'Single',
    duration: Number(payload.duration) || 0,
    coverArt: payload.coverArt || 'https://static.audiomack.com/images/default-icons/avatar-default-1400x1400.png',
    audioUrl: resolveApiUrl(payload.audioUrl || `/api/audiomack/stream?id=${encodeURIComponent(sourceId)}`),
    source: 'audiomack',
    sourceId,
    genre: payload.genre,
    year: payload.year,
    shareUrl: payload.shareUrl,
    addedAt: payload.addedAt ?? fallbackAddedAt,
  });
}

export interface AudiomackSearchResponse {
  tracks?: AudiomackTrackPayload[];
  total?: number;
  page?: number;
  limit?: number;
  source?: string;
}

/** Search Audiomack tracks by query. */
export async function searchAudiomack(query: string, page = 1, limit = 24, hints?: { dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] }): Promise<SearchResults> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
  });
  if (hints?.dismissedIds?.length) params.set('dismissed_ids', hints.dismissedIds.join(','));
  if (hints?.dismissedArtists?.length) params.set('dismissed_artists', hints.dismissedArtists.join(','));
  if (hints?.followedArtists?.length) params.set('followed_artists', hints.followedArtists.join(','));
  const data = await apiJson<AudiomackSearchResponse>(`/api/audiomack/search?${params.toString()}`, {
    timeoutMs: 30000,
  });
  const tracks = (data.tracks ?? []).map((track) => normalizeAudiomackTrack(track, Date.now()));
  const total = Math.max(data.total ?? tracks.length, tracks.length);
  return {
    tracks,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** Trending Audiomack tracks (normalized). */
export async function getAudiomackTrending(limit = 12): Promise<Track[]> {
  const data = await apiJson<AudiomackSearchResponse>(`/api/audiomack/trending?limit=${limit}`, {
    timeoutMs: 30000,
  });
  const now = Date.now();
  return (data.tracks ?? []).map((track, index) => normalizeAudiomackTrack(track, now + index));
}

/** Shape returned by the server's keyless YouTube scraper. */
interface ServerYouTubeTrack {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  coverArt?: string;
  sourceId?: string;
  shareUrl?: string;
  addedAt?: number;
}

/** Search YouTube videos (keyless, via the Obsidian API server). */
export async function searchYouTube(query: string, page = 1, limit = 24, hints?: { dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] }): Promise<SearchResults> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
  });
  if (hints?.dismissedIds?.length) params.set('dismissed_ids', hints.dismissedIds.join(','));
  if (hints?.dismissedArtists?.length) params.set('dismissed_artists', hints.dismissedArtists.join(','));
  if (hints?.followedArtists?.length) params.set('followed_artists', hints.followedArtists.join(','));
  const data = await apiJson<{ tracks?: ServerYouTubeTrack[]; total?: number }>(
    `/api/youtube/search?${params.toString()}`,
    { timeoutMs: 25000 },
  );
  const now = Date.now();
  const tracks: Track[] = (data.tracks ?? []).map((item, index): Track => {
    const videoId = (item.sourceId || item.id || '').replace(/^youtube:/, '');
    return sanitizeTrack({
      id: item.id || `youtube:${videoId}`,
      title: item.title?.trim() || 'Untitled',
      artist: item.artist?.trim() || 'Unknown Artist',
      album: item.album || 'Single',
      duration: Number(item.duration) || 0,
      coverArt: item.coverArt || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      audioUrl: `/api/youtube/audio-stream?videoId=${videoId}`,
      streamUrl: `/api/youtube/audio-stream?videoId=${videoId}`,
      sourceId: videoId,
      source: 'youtube',
      shareUrl: item.shareUrl || `https://www.youtube.com/watch?v=${videoId}`,
      addedAt: item.addedAt ?? now + index,
    });
  });
  const total = Math.max(data.total ?? tracks.length, tracks.length);
  return {
    tracks,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    source: 'youtube',
  };
}