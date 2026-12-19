/**
 * Audiomack adapter.
 * Search goes through the Obsidian API server, which proxies the public
 * Audiomack web endpoints without requiring an API key.
 */

import type { SearchResults, Track } from '../types';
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
  return {
    id: rawId.startsWith('audiomack:') ? rawId : `audiomack:${sourceId}`,
    title: payload.title?.trim() || 'Untitled',
    artist: payload.artist?.trim() || 'Unknown Artist',
    album: payload.album?.trim() || 'Audiomack',
    duration: Number(payload.duration) || 0,
    coverArt: payload.coverArt || 'https://static.audiomack.com/images/default-icons/avatar-default-1400x1400.png',
    audioUrl: resolveApiUrl(payload.audioUrl || `/api/audiomack/stream?id=${encodeURIComponent(sourceId)}`),
    source: 'audiomack',
    sourceId,
    genre: payload.genre,
    year: payload.year,
    shareUrl: payload.shareUrl,
    addedAt: payload.addedAt ?? fallbackAddedAt,
  };
}

export interface AudiomackSearchResponse {
  tracks?: AudiomackTrackPayload[];
  total?: number;
  page?: number;
  limit?: number;
  source?: string;
}

/** Search Audiomack tracks by query. */
export async function searchAudiomack(query: string, page = 1, limit = 24): Promise<SearchResults> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
  });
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

/** YouTube search interface. */
export interface YouTubeSearchResult {
  kind?: string;
  id?: {
    kind?: string;
    videoId?: string;
  };
  snippet?: {
    publishedAt?: string;
    channelId?: string;
    title?: string;
    description?: string;
    thumbnails?: {
      default?: {
        url?: string;
        width?: number;
        height?: number;
      };
      medium?: {
        url?: string;
        width?: number;
        height?: number;
      };
      high?: {
        url?: string;
        width?: number;
        height?: number;
      };
    };
    channelTitle?: string;
    liveBroadcastContent?: string;
  };
}

/** YouTube search response. */
export interface YouTubeSearchResponse {
  kind: string;
  etag: string;
  pageInfo: {
    totalResults: number;
    resultsPerPage: number;
  };
  items: YouTubeSearchResult[];
}

/** Search YouTube videos by query. */
export async function searchYouTube(query: string, page = 1, limit = 24): Promise<SearchResults> {
  const apiKey = import.meta.env.VITE_YOUTUBE_API_KEY;
  if (!apiKey) {
    // YouTube API key not configured; return empty results
    return { tracks: [], total: 0, page, totalPages: 1, source: 'youtube' };
  }
  const params = new URLSearchParams({
    key: apiKey,
    q: query,
    part: 'snippet',
    maxResults: String(limit),
    type: 'video',
  });
  const data = await apiJson<YouTubeSearchResponse>(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
    timeoutMs: 15000,
  });
  const videos: Track[] = (data.items ?? []).map((item): Track => {
    const videoId = item.id?.videoId;
    const title = item.snippet?.title || 'Untitled';
    const artist = ''; // YouTube doesn't provide artist in search results
    return {
      id: `youtube:${videoId}`,
      title,
      artist,
      album: 'YouTube',
      duration: 0,
      coverArt: item.snippet?.thumbnails?.high?.url || '',
      audioUrl: '',
      sourceId: videoId,
      source: 'youtube',
      genre: '',
      year: undefined,
      shareUrl: '',
      addedAt: Date.now(),
    };
  });
  const total = data.pageInfo?.totalResults ?? videos.length;
  return {
    tracks: videos as Track[],
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    source: 'youtube',
  };
}