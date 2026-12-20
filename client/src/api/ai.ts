/**
 * Smart AI playlist generation + server health helpers.
 *
 * Playlists are generated server-side: the built-in Smart Keyword & Mood
 * Expansion Engine resolves real playable tracks across SoundCloud and
 * Audiomack with no API keys (or uses an optional OpenAI-compatible LLM from Settings).
 */

import type { AiCandidate, HealthResponse, SpotifyEntry, Track } from '../types';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { apiJson, resolveApiUrl } from './base';

interface RemoteAiTrack {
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
  license?: string;
  shareUrl?: string;
  addedAt?: number;
}

interface AiRemotePlaylistResponse {
  title?: string;
  description?: string;
  reason?: string;
  fallback?: boolean;
  provider?: string;
  queries?: string[];
  ids?: string[];
  tracks?: RemoteAiTrack[];
  stats?: { soundcloud?: number; audiomack?: number };
}

export interface GeneratedPlaylist {
  tracks: Track[];
  title: string;
  reason: string;
  fallback: boolean;
  provider: string;
  queries: string[];
}

const VALID_SOURCES: ReadonlyArray<Track['source']> = [
  'local-device',
  'soundcloud',
  'audiomack',
  'youtube',
  'subsonic',
  'navidrome',
];

function normalizeRemoteTrack(raw: RemoteAiTrack, index: number): Track | null {
  if (!raw || !raw.title) return null;
  const rawId = raw.id || `${raw.source || 'remote'}:${raw.sourceId || index}`;
  const guessedSource: Track['source'] =
    rawId.startsWith('soundcloud:')
      ? 'soundcloud'
      : rawId.startsWith('audiomack:')
        ? 'audiomack'
        : rawId.startsWith('youtube:')
          ? 'youtube'
          : 'soundcloud';
  const source = VALID_SOURCES.includes(raw.source as Track['source'])
    ? (raw.source as Track['source'])
    : guessedSource;
  const sourceId = raw.sourceId || rawId.replace(/^[a-z-]+:/, '');
  const fallbackAudioUrl =
    source === 'soundcloud'
      ? `/api/soundcloud/stream?id=${encodeURIComponent(sourceId)}`
      : source === 'audiomack'
        ? `/api/audiomack/stream?id=${encodeURIComponent(sourceId)}`
        : source === 'youtube'
          ? `/api/youtube/audio-stream?videoId=${encodeURIComponent(sourceId)}`
          : undefined;
  const audioUrl = raw.audioUrl || fallbackAudioUrl;
  if (!audioUrl && source !== 'youtube') return null;
  return {
    id: rawId,
    title: raw.title.trim() || 'Untitled',
    artist: raw.artist?.trim() || 'Unknown Artist',
    album:
      raw.album?.trim() ||
      (source === 'soundcloud'
        ? 'SoundCloud Underground'
        : source === 'audiomack'
          ? 'Audiomack'
          : 'YouTube'),
    duration: Number(raw.duration) || 0,
    coverArt: raw.coverArt || PLACEHOLDER_COVER,
    audioUrl: audioUrl ? resolveApiUrl(audioUrl) : undefined,
    source,
    sourceId,
    genre: raw.genre,
    year: raw.year,
    license: raw.license,
    shareUrl: raw.shareUrl,
    addedAt: raw.addedAt ?? Date.now() + index,
  };
}

/**
 * Generates a playlist of real remote tracks from a free-form prompt.
 * The `library` argument is kept for call-site compatibility; the server now
 * resolves tracks from SoundCloud + Audiomack directly.
 */
export async function generateAiPlaylist(
  prompt: string,
  _library: Track[],
  count = 12,
): Promise<GeneratedPlaylist> {
  const data = await apiJson<AiRemotePlaylistResponse>('/api/ai/playlist', {
    method: 'POST',
    body: { prompt, count },
    timeoutMs: 90000,
  });

  const tracks = (data.tracks ?? [])
    .map((track, index) => normalizeRemoteTrack(track, index))
    .filter((track): track is Track => Boolean(track));

  if (tracks.length === 0) {
    throw new Error('The playlist generator could not resolve any playable tracks. Try a different prompt.');
  }

  return {
    tracks,
    title: data.title?.trim() || `Smart Mix: ${prompt.slice(0, 40)}`,
    reason: data.reason || data.description || 'Resolved from SoundCloud and Audiomack.',
    fallback: data.fallback !== false,
    provider: data.provider || 'builtin',
    queries: data.queries ?? [],
  };
}

/** Matches one Spotify export entry across SoundCloud, Audiomack and YouTube using iTunes metadata. */
export async function matchSpotifyEntry(entry: SpotifyEntry): Promise<Track | null> {
  const params = new URLSearchParams({ title: entry.title, artist: entry.artist });
  if (entry.album) params.set('album', entry.album);
  const data = await apiJson<{ matched?: boolean; match?: RemoteAiTrack | null }>(
    `/api/spotify/match?${params.toString()}`,
    { timeoutMs: 30000 },
  );
  if (!data.matched || !data.match) return null;
  return normalizeRemoteTrack(data.match, 0);
}

export async function getHealth(): Promise<HealthResponse> {
  return apiJson<HealthResponse>('/api/health', { timeoutMs: 6000 });
}

/**
 * Kept for compatibility with code paths that only curate existing local
 * library candidates through the legacy endpoint.
 */
export async function generateLibraryPlaylist(
  prompt: string,
  tracks: Track[],
  count = 12,
): Promise<GeneratedPlaylist> {
  const candidates: AiCandidate[] = tracks.map(({ id, title, artist, album, genre, year }) => ({
    id,
    title,
    artist,
    album,
    genre,
    year,
  }));
  const data = await apiJson<{ ids: string[]; title: string; reason: string; fallback: boolean }>(
    '/api/ai-playlist',
    { method: 'POST', body: { prompt, candidates, count }, timeoutMs: 45000 },
  );
  const byId = new Map(tracks.map((track) => [track.id, track] as const));
  const picked = data.ids.map((id) => byId.get(id)).filter((track): track is Track => Boolean(track));
  if (picked.length === 0) {
    throw new Error('The playlist generator could not match any of your tracks. Try a more descriptive prompt.');
  }
  return {
    tracks: picked,
    title: data.title,
    reason: data.reason,
    fallback: data.fallback,
    provider: data.fallback ? 'builtin-library' : 'llm',
    queries: [],
  };
}
