/**
 * Standalone on-device resolver module.
 *
 * Everything the app needs to run without the Obsidian API server:
 *   - platform detection + one-shot health probe
 *   - an on-device `/api/*` dispatcher used by `apiJson` when standalone
 *   - SoundCloud, Audiomack, YouTube and iTunes resolvers (HTTPS only)
 *   - LRCLIB lyrics, ID3v2 tagging and iOS Files export
 */

import { Directory, Filesystem } from '@capacitor/filesystem';
import { ID3Writer } from 'browser-id3-writer';
import type { ImageType } from 'browser-id3-writer';
import type {
  AlbumDetails,
  ArtistProfile,
  CatalogAlbum,
  CatalogArtist,
  CatalogTrack,
  EnrichedMetadata,
  HealthResponse,
  SearchResults,
  Track,
} from '../types';
import { shouldRejectDeterministic } from '../utils/trackFilter';
import {
  arrayBufferToBase64,
  asRecord,
  clampInt,
  ensureHttpsUrl,
  ensureStandaloneProbe,
  hashString,
  isNativePlatform,
  isStandaloneMode,
  markServerReachable,
  markServerUnreachable,
  normalizeText,
  pickString,
  probeStandaloneMode,
  sanitizeSearchQuery,
  standaloneRequest,
  type TrackPayload,
} from './standalone-core';
import {
  audiomackTrendingStandaloneRaw,
  getAudiomackPlaylistTracksStandalone,
  resolveAudiomackStreamStandalone,
  searchAudiomackAlbumsStandalone,
  searchAudiomackPlaylistsStandalone,
  searchAudiomackStandaloneRaw,
  type AudiomackPlaylistPayload,
} from './standalone-audiomack';
import {
  fetchSoundCloudAudioStandalone,
  getSoundCloudPlaylistTracksStandalone,
  resolveSoundCloudRemote,
  resolveSoundCloudUrlStandalone,
  searchSoundCloudPlaylistsStandalone,
  searchSoundCloudStandaloneRaw,
  soundCloudTrendingStandaloneRaw,
  syncSoundCloudProfileStandalone,
  type CommunityPlaylistPayload,
} from './standalone-soundcloud';
import {
  enrichMetadataStandalone,
  findItunesAlbumDetailsStandalone,
  itunesArtistAlbumsByIdStandalone,
  itunesArtistAlbumsStandalone,
  itunesArtistByIdStandalone,
  itunesArtistTopTracksStandalone,
  itunesRelatedArtistsStandalone,
  itunesSearchAlbumsStandalone,
  itunesSearchArtistsStandalone,
  itunesSearchTracksStandalone,
  newReleasesForArtistsStandalone,
  recommendationsForSeedsStandalone,
  artistStatsSeed,
  type ItunesAlbum,
  type ItunesTrack,
} from './standalone-itunes';
import {
  fetchYouTubeAudioStandalone,
  fetchYouTubePlaylistStandalone,
  findYouTubeVideoStandalone,
  resolveYouTubeAudioStreamStandalone,
  resolveYouTubeProgressiveMp4Standalone,
  searchYouTubeStandaloneRaw,
} from './standalone-youtube';

export {
  ensureHttpsUrl,
  ensureStandaloneProbe,
  isNativePlatform,
  isStandaloneMode,
  markServerReachable,
  markServerUnreachable,
  probeStandaloneMode,
  sanitizeSearchQuery,
};

export class StandaloneApiError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = 'StandaloneApiError';
    this.status = status;
  }
}

function fail(message: string, status = 502): never {
  throw new StandaloneApiError(message, status);
}

// ===== URL / lazy stream helpers used by the audio engine & downloads =====

function soundCloudIdOf(track: Track): string {
  const raw = track.sourceId || track.id || '';
  return String(raw).replace(/^soundcloud:/, '').replace(/[^0-9]/g, '');
}

function audiomackIdOf(track: Track): string {
  const raw = track.sourceId || track.id || '';
  return String(raw).replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
}

function youtubeIdOf(track: Track): string {
  const raw = track.sourceId || track.id || '';
  const direct = String(raw).replace(/^youtube:/, '');
  if (/^[A-Za-z0-9_-]{6,15}$/.test(direct)) return direct;
  const fromUrl = /(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,15})/.exec(track.audioUrl || track.streamUrl || '');
  return fromUrl?.[1] ?? '';
}

/**
 * Resolves a playable direct HTTPS URL for a track entirely on-device.
 * Used by the audio engine (playback) and the download manager.
 */
export async function resolveStandaloneStreamUrl(track: Track): Promise<string> {
  if (track.source === 'local-device') throw new Error('Local device tracks do not need remote resolution.');
  if (track.source === 'soundcloud') {
    const id = soundCloudIdOf(track);
    if (id) {
      const remote = await resolveSoundCloudRemote(id);
      // iOS plays HLS natively in <audio>; Chromium/Electron does not, so
      // stitch the signed segments into a local blob for desktop playback.
      if (remote.kind === 'hls' && !isNativePlatform()) {
        const audio = await fetchSoundCloudAudioStandalone(id);
        return URL.createObjectURL(new Blob([audio.buffer], { type: audio.mime || 'audio/mp4' }));
      }
      return remote.url;
    }
    if (track.shareUrl && /soundcloud\.com/i.test(track.shareUrl)) {
      const remote = await resolveSoundCloudUrlStandalone(track.shareUrl);
      if (remote.kind === 'hls' && !isNativePlatform() && remote.track?.id) {
        const audio = await fetchSoundCloudAudioStandalone(String(remote.track.id));
        return URL.createObjectURL(new Blob([audio.buffer], { type: audio.mime || 'audio/mp4' }));
      }
      return remote.url;
    }
    throw new Error('Could not determine the SoundCloud track id.');
  }
  if (track.source === 'audiomack') {
    const id = audiomackIdOf(track);
    if (!id) throw new Error('Could not determine the Audiomack track id.');
    return resolveAudiomackStreamStandalone(id);
  }
  if (track.source === 'youtube' || track.source === 'itunes') {
    if (track.source === 'itunes' && track.audioUrl && /^https:\/\//i.test(track.audioUrl) && !/\/api\//.test(track.audioUrl)) {
      return track.audioUrl;
    }
    const id = youtubeIdOf(track);
    if (id) {
      const stream = await resolveYouTubeAudioStreamStandalone(id);
      return stream.url;
    }
    if (track.audioUrl && /^https:\/\//i.test(track.audioUrl) && !/\/api\//.test(track.audioUrl)) {
      return track.audioUrl;
    }
    throw new Error('Could not determine the YouTube video id.');
  }
  if (track.audioUrl && /^https:\/\//i.test(track.audioUrl) && !/\/api\//.test(track.audioUrl)) {
    return track.audioUrl;
  }
  throw new Error('This track has no playable stream on this device.');
}

/** Downloads complete audio bytes on-device for ID3 tagging + Files export. */
export async function fetchTrackAudioStandalone(
  track: Track,
): Promise<{ buffer: ArrayBuffer; mime: string; ext: string }> {
  if (track.source === 'soundcloud') {
    const id = soundCloudIdOf(track);
    if (!id) throw new Error('Could not determine the SoundCloud track id.');
    return fetchSoundCloudAudioStandalone(id);
  }
  if (track.source === 'audiomack') {
    const id = audiomackIdOf(track);
    if (!id) throw new Error('Could not determine the Audiomack track id.');
    const url = await resolveAudiomackStreamStandalone(id);
    const result = await standaloneRequest(url, {
      headers: { Accept: '*/*', Range: 'bytes=0-' },
      responseType: 'arraybuffer',
      timeoutMs: 180000,
    });
    if (!result.ok || !result.buffer || result.buffer.byteLength < 512) {
      throw new Error('Audiomack download failed');
    }
    return { buffer: result.buffer, mime: 'audio/mp4', ext: 'm4a' };
  }
  if (track.source === 'youtube') {
    const id = youtubeIdOf(track);
    if (!id) throw new Error('Could not determine the YouTube video id.');
    return fetchYouTubeAudioStandalone(id);
  }
  const url = await resolveStandaloneStreamUrl(track);
  const result = await standaloneRequest(url, {
    headers: { Accept: '*/*', Range: 'bytes=0-' },
    responseType: 'arraybuffer',
    timeoutMs: 180000,
  });
  if (!result.ok || !result.buffer || result.buffer.byteLength < 512) {
    throw new Error('Audio download failed');
  }
  const mime = result.headers['content-type'] || 'audio/mpeg';
  return { buffer: result.buffer, mime, ext: /mp4|m4a|aac/i.test(mime) ? 'm4a' : 'mp3' };
}

// ===== Converter helpers =====

function payloadToTrack(payload: TrackPayload, addedAt = Date.now()): Track {
  const source = (payload.source as Track['source']) || 'soundcloud';
  const sourceId = payload.sourceId || String(payload.id || '').replace(/^[a-z-]+:/, '');
  return {
    id: payload.id || `${source}:${sourceId}`,
    title: payload.title?.trim() || 'Untitled',
    artist: payload.artist?.trim() || 'Unknown Artist',
    album: payload.album?.trim() || 'Single',
    duration: Number(payload.duration) || 0,
    coverArt: payload.coverArt || '',
    audioUrl: payload.audioUrl,
    streamUrl: payload.streamUrl || payload.audioUrl,
    source,
    sourceId,
    genre: payload.genre,
    year: payload.year,
    license: payload.license,
    shareUrl: payload.shareUrl,
    addedAt: payload.addedAt ?? addedAt,
  };
}

function payloadRejected(payload: Pick<TrackPayload, 'title' | 'artist' | 'genre'>, query: string): boolean {
  return shouldRejectDeterministic(
    { title: payload.title || '', artist: payload.artist || '', genre: payload.genre } as Track,
    query,
  );
}

function rerankPayloads(tracks: TrackPayload[], hints: Array<{ dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] } | undefined>): TrackPayload[] {
  const dismissedIds = new Set((hints[0]?.dismissedIds ?? []).map((id) => String(id)));
  const dismissedArtists = new Set((hints[0]?.dismissedArtists ?? []).map((name) => normalizeText(name)));
  const followed = new Set((hints[0]?.followedArtists ?? []).map((name) => normalizeText(name)));
  const kept = tracks.filter((track) => {
    if (dismissedIds.has(track.id) || (track.sourceId && dismissedIds.has(track.sourceId))) return false;
    if (dismissedArtists.has(normalizeText(track.artist || ''))) return false;
    return true;
  });
  if (followed.size === 0) return kept;
  return kept
    .map((track, index) => ({ track, index, boost: followed.has(normalizeText(track.artist || '')) ? 1 : 0 }))
    .sort((a, b) => b.boost - a.boost || a.index - b.index)
    .map((entry) => entry.track);
}

function splitCsv(value: string | null): string[] {
  return (value || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

// ===== Catalog / discovery conversion =====

function scoreLooseMatch(query: string, title: string, artist: string): number {
  const q = normalizeText(query);
  const titleN = normalizeText(title);
  const artistN = normalizeText(artist);
  const words = q.split(/\s+/).filter(Boolean);
  if (!q) return 0;
  const titleHits = words.filter((word) => titleN.includes(word)).length;
  const artistHit = words.some((word) => artistN.includes(word));
  let score = 0;
  if (titleN.includes(q)) score += 100;
  else if (words.length > 1 && titleHits >= 1) score += 60;
  if (artistHit) score += 30;
  score += 5 * words.filter((word) => titleN.includes(word) || artistN.includes(word)).length;
  if (words.length > 1 && !titleN.includes(q) && titleHits <= 1) score = Math.min(score, 20);
  return score;
}

function numericEntityId(value: string, fallbackSeed: string): number {
  const parsed = Number(String(value || '').replace(/[^0-9]/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : hashString(fallbackSeed) || 1;
}

function catalogTrackFromPayload(
  payload: TrackPayload,
  album: Pick<CatalogAlbum, 'id' | 'title' | 'artist' | 'coverArt' | 'genre' | 'year'>,
  index: number,
): CatalogTrack {
  const cover = payload.coverArt || album.coverArt || '';
  const sourceId = payload.sourceId || String(payload.id || '').replace(/^[^:]+:/, '');
  return {
    trackId: numericEntityId(sourceId, `${album.id}-${index}-${payload.title}`),
    title: payload.title || 'Untitled',
    artist: payload.artist || album.artist || 'Unknown Artist',
    album: album.title || payload.album || 'Single',
    year: album.year,
    trackTimeMillis: payload.duration && payload.duration > 0 ? Math.round(payload.duration * 1000) : 0,
    genre: payload.genre || album.genre || undefined,
    trackNumber: index + 1,
    artworkUrl100: cover,
    artworkFull: cover,
    shareUrl: payload.shareUrl,
    source: payload.source,
    sourceId,
    audioUrl: payload.audioUrl || payload.streamUrl || '',
  };
}

function communityPlaylistToAlbum(candidate: CommunityPlaylistPayload | AudiomackPlaylistPayload): CatalogAlbum {
  const id = numericEntityId(candidate.id, `${candidate.title}|${candidate.creator}`);
  const trackCount = Math.max(0, Number(candidate.trackCount) || 0);
  const kind: CatalogAlbum['kind'] = trackCount > 0 && trackCount <= 2 ? 'Single' : trackCount > 2 && trackCount <= 5 ? 'EP' : trackCount > 0 ? 'Album' : undefined;
  return {
    id,
    title: candidate.title || 'Unknown Album',
    artist: candidate.creator || 'Unknown Artist',
    genre: candidate.genre || '',
    trackCount,
    coverArt: candidate.coverArt || '',
    shareUrl: candidate.shareUrl || '',
    kind,
  };
}

function buildAlbumFromTracks(
  base: { id?: number; title: string; artist: string; genre?: string; coverArt?: string; shareUrl?: string },
  tracks: TrackPayload[],
): AlbumDetails {
  const playable = tracks.filter((track) => Boolean(track && (track.audioUrl || track.streamUrl)));
  const first = playable[0];
  const title = base.title || first?.album || 'Unknown Album';
  const artist = base.artist || first?.artist || 'Unknown Artist';
  const coverArt = base.coverArt || first?.coverArt || '';
  const trackCount = playable.length;
  const kind: CatalogAlbum['kind'] = trackCount > 0 && trackCount <= 2 ? 'Single' : trackCount > 2 && trackCount <= 5 ? 'EP' : trackCount > 0 ? 'Album' : undefined;
  const album: CatalogAlbum = {
    id: base.id ?? numericEntityId('', `${title}|${artist}`),
    title,
    artist,
    genre: base.genre || first?.genre || '',
    trackCount,
    coverArt,
    shareUrl: base.shareUrl || first?.shareUrl || '',
    kind,
  };
  return {
    album,
    tracks: playable.slice(0, 50).map((track, index) => catalogTrackFromPayload(track, album, index)),
  };
}

async function resolveCommunityAlbumStandalone(
  rawId: string,
  artist: string,
  title: string,
): Promise<AlbumDetails | null> {
  const query = [title, artist].filter(Boolean).join(' ').trim() || rawId;
  const prefixed = /^(soundcloud|audiomack):([0-9]+)$/i.exec(rawId.trim());
  if (prefixed) {
    const source = prefixed[1].toLowerCase();
    const id = prefixed[2];
    try {
      const tracks =
        source === 'audiomack'
          ? await getAudiomackPlaylistTracksStandalone(id)
          : await getSoundCloudPlaylistTracksStandalone(id);
      if (tracks.length > 0) {
        return buildAlbumFromTracks(
          {
            id: numericEntityId(id, `${source}:${id}`),
            title,
            artist,
            coverArt: tracks.find((track) => track.coverArt)?.coverArt || '',
          },
          tracks,
        );
      }
    } catch {
      // Fall through to search-based resolution.
    }
  }

  const candidates: Array<CommunityPlaylistPayload | AudiomackPlaylistPayload> = [];
  if (query) {
    const [scPlaylists, amAlbums, amPlaylists] = await Promise.all([
      searchSoundCloudPlaylistsStandalone(query, 6).catch(() => [] as CommunityPlaylistPayload[]),
      searchAudiomackAlbumsStandalone(query, 6).catch(() => [] as AudiomackPlaylistPayload[]),
      searchAudiomackPlaylistsStandalone(query, 6).catch(() => [] as AudiomackPlaylistPayload[]),
    ]);
    candidates.push(...scPlaylists, ...amAlbums, ...amPlaylists);
  }
  const seenCollections = new Set<string>();
  const ranked = candidates
    .filter((candidate) => {
      if (!candidate?.id || seenCollections.has(candidate.id)) return false;
      seenCollections.add(candidate.id);
      return true;
    })
    .map((candidate, index) => ({
      candidate,
      score: scoreLooseMatch(query, candidate.title, candidate.creator),
      index,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3);

  if (ranked.length > 0) {
    const fetched = await Promise.all(
      ranked.map(async ({ candidate }) => {
        try {
          const tracks =
            candidate.source === 'audiomack'
              ? await getAudiomackPlaylistTracksStandalone(candidate.id)
              : await getSoundCloudPlaylistTracksStandalone(candidate.id);
          return { candidate, tracks };
        } catch {
          return { candidate, tracks: [] as TrackPayload[] };
        }
      }),
    );
    const best = fetched.find((item) => item.tracks.some((track) => Boolean(track.audioUrl || track.streamUrl)));
    if (best) {
      const albumRow = communityPlaylistToAlbum(best.candidate);
      return buildAlbumFromTracks(
        {
          id: albumRow.id,
          title: title || albumRow.title,
          artist: artist || albumRow.artist,
          genre: albumRow.genre,
          coverArt: albumRow.coverArt,
          shareUrl: albumRow.shareUrl,
        },
        best.tracks,
      );
    }
  }

  // Final fallback: resolve playable tracks by the album query.
  const queries = Array.from(new Set([query, artist].filter(Boolean)));
  for (const searchQuery of queries) {
    const [sc, am] = await Promise.allSettled([
      searchSoundCloudStandaloneRaw(searchQuery, 1, 10),
      searchAudiomackStandaloneRaw(searchQuery, 1, 10),
    ]);
    const batches: TrackPayload[][] = [];
    if (sc.status === 'fulfilled') batches.push(sc.value.tracks);
    if (am.status === 'fulfilled') batches.push(am.value.tracks);
    const merged: TrackPayload[] = [];
    const seen = new Set<string>();
    const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
    for (let index = 0; index < maxLen && merged.length < 12; index += 1) {
      for (const batch of batches) {
        const track = batch[index];
        if (!track || !(track.audioUrl || track.streamUrl)) continue;
        if (seen.has(track.id)) continue;
        seen.add(track.id);
        merged.push(track);
        if (merged.length >= 12) break;
      }
    }
    if (merged.length > 0) return buildAlbumFromTracks({ title, artist }, merged);
  }
  if (title || artist) return buildAlbumFromTracks({ title, artist }, []);
  return null;
}

// ===== Multi-source stream matching =====

const NOISE_TITLE_PATTERN = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;

interface ScoredTrack {
  track: TrackPayload;
  score: number;
}

function durationDelta(wantedDuration: number, trackDuration: number): number {
  if (wantedDuration <= 90 || trackDuration <= 0) return 0;
  const ratio = trackDuration / wantedDuration;
  if (ratio >= 0.75 && ratio <= 1.4) return 3;
  if (ratio >= 0.4) return -1;
  return -4;
}

function scoreCandidate(
  wanted: { title: string; artist: string; album?: string; duration?: number },
  track: TrackPayload,
  bonus: number,
  youtube: boolean,
): number | null {
  if (!track.audioUrl && !track.streamUrl) return null;
  const query = `${wanted.artist} ${wanted.title}`.trim();
  const asksNoise = NOISE_TITLE_PATTERN.test(query);
  if (!asksNoise && NOISE_TITLE_PATTERN.test(track.title || '')) return null;
  if (payloadRejected(track, asksNoise ? 'beat' : '')) return null;
  const wantedTitle = normalizeText(wanted.title);
  const wantedArtist = normalizeText(wanted.artist);
  const wantedAlbum = normalizeText(wanted.album || '');
  const ct = normalizeText(track.title || '');
  const ca = normalizeText(track.artist || '');
  if (youtube) {
    const combined = `${ct} ${ca}`;
    const titleContained = ct.includes(wantedTitle) || (wantedTitle.includes(ct) && ca.includes(wantedArtist));
    if (!titleContained) return null;
    let score = ct.includes(wantedTitle) ? 3 : 4.5;
    if (ca.includes(wantedArtist) || wantedArtist.includes(ca) || combined.includes(wantedArtist)) score += 4;
    else score += 1;
    if (/\b(official|audio|lyric|music video)\b/i.test(track.title || '')) score += 0.5;
    score += durationDelta(wanted.duration ?? 0, track.duration ?? 0);
    return score + bonus;
  }
  const titleExact = ct === wantedTitle;
  const titleMatches = titleExact || ct.includes(wantedTitle) || wantedTitle.includes(ct);
  if (!titleMatches) return null;
  let score = (titleExact ? 5 : 2.5) + bonus;
  const artistMatches = ca === wantedArtist || ca.includes(wantedArtist) || wantedArtist.includes(ca);
  if (artistMatches) score += 4;
  else if (ca && wantedArtist && (ca.includes(wantedArtist) || wantedArtist.includes(ca))) score += 2;
  if (wantedAlbum && normalizeText(track.album || '').includes(wantedAlbum)) score += 1;
  if (/\b(official|audio|lyrics)\b/i.test(track.title || '')) score += 0.3;
  score += durationDelta(wanted.duration ?? 0, track.duration ?? 0);
  return score;
}

async function searchAllSources(query: string, excludeSource: string, limit: number) {
  const [sc, am, yt] = await Promise.allSettled([
    excludeSource === 'soundcloud' ? Promise.resolve(null) : searchSoundCloudStandaloneRaw(query, 1, limit),
    excludeSource === 'audiomack' ? Promise.resolve(null) : searchAudiomackStandaloneRaw(query, 1, limit),
    excludeSource === 'youtube' ? Promise.resolve(null) : searchYouTubeStandaloneRaw(query, 1, limit),
  ]);
  const scTracks = sc.status === 'fulfilled' && sc.value ? sc.value.tracks : [];
  const amTracks = am.status === 'fulfilled' && am.value ? am.value.tracks : [];
  const ytTracks = yt.status === 'fulfilled' && yt.value ? yt.value.tracks : [];
  return { scTracks, amTracks, ytTracks };
}

async function resolveMultiSourceTrack(params: {
  artist: string;
  title: string;
  album?: string;
  duration?: number;
  excludeSource?: string;
}): Promise<{ track: TrackPayload | null; score: number; candidates: TrackPayload[] }> {
  const query = `${params.artist} ${params.title}`.trim();
  const { scTracks, amTracks, ytTracks } = await searchAllSources(query, params.excludeSource ?? '', 8);
  const scored: ScoredTrack[] = [];
  for (const track of scTracks) {
    const score = scoreCandidate(params, track, 0.3, false);
    if (score !== null) scored.push({ track, score });
  }
  for (const track of amTracks) {
    const score = scoreCandidate(params, track, 0.1, false);
    if (score !== null) scored.push({ track, score });
  }
  for (const track of ytTracks) {
    const score = scoreCandidate(params, track, -0.15, true);
    if (score !== null) scored.push({ track, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const candidates: TrackPayload[] = [];
  for (const candidate of scored) {
    const key = `${candidate.track.source}:${candidate.track.sourceId || candidate.track.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate.track);
    if (candidates.length >= 3) break;
  }
  const best = scored[0];
  return {
    track: best && best.score >= 2.5 ? best.track : null,
    score: best?.score ?? 0,
    candidates,
  };
}

// ===== Playlist / taste / AI helpers =====

function interleavePlaylists(a: Array<CommunityPlaylistPayload | AudiomackPlaylistPayload>, b: Array<CommunityPlaylistPayload | AudiomackPlaylistPayload>, limit: number) {
  const out: Array<CommunityPlaylistPayload | AudiomackPlaylistPayload> = [];
  const maxLen = Math.max(a.length, b.length);
  for (let index = 0; index < maxLen && out.length < limit; index += 1) {
    if (a[index]) out.push(a[index]);
    if (out.length >= limit) break;
    if (b[index]) out.push(b[index]);
  }
  return out;
}

const PROMPT_STOP_WORDS = new Set([
  'make', 'me', 'a', 'an', 'the', 'playlist', 'of', 'for', 'with', 'and', 'some', 'songs', 'song', 'music', 'mix',
  'that', 'to', 'listen', 'please', 'create', 'generate', 'give', 'about', 'like', 'sounds', 'sound', 'track', 'tracks',
  'on', 'in', 'my', 'i', 'want', 'need', 'feeling', 'vibe', 'vibes',
]);

function promptToQueries(prompt: string): { queries: string[]; tokens: string[] } {
  const cleaned = sanitizeSearchQuery(prompt).toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
  const tokens = Array.from(new Set(cleaned.split(/\s+/).filter((word) => word.length > 1 && !PROMPT_STOP_WORDS.has(word))));
  const queries: string[] = [];
  if (tokens.length > 0) {
    queries.push(tokens.join(' '));
    if (tokens.length > 2) queries.push(tokens.slice(0, 2).join(' '));
    queries.push(`${tokens[0]} music`);
  }
  if (queries.length === 0) queries.push('underground indie');
  return { queries: Array.from(new Set(queries)).slice(0, 3), tokens };
}

async function generateStandalonePlaylist(prompt: string, count: number) {
  const safeCount = clampInt(count, 12, 1, 30);
  const { queries, tokens } = promptToQueries(prompt);
  const batches: TrackPayload[][] = [];
  for (const query of queries) {
    const [sc, am] = await Promise.allSettled([
      searchSoundCloudStandaloneRaw(query, 1, 8),
      searchAudiomackStandaloneRaw(query, 1, 8),
    ]);
    const groups: TrackPayload[][] = [];
    if (sc.status === 'fulfilled') groups.push(sc.value.tracks);
    if (am.status === 'fulfilled') groups.push(am.value.tracks);
    const merged: TrackPayload[] = [];
    const maxLen = Math.max(0, ...groups.map((group) => group.length));
    for (let index = 0; index < maxLen && merged.length < 8; index += 1) {
      for (const group of groups) {
        const track = group[index];
        if (track) merged.push(track);
        if (merged.length >= 8) break;
      }
    }
    batches.push(merged.filter((track) => !payloadRejected(track, tokens.join(' '))));
  }
  const picked: TrackPayload[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLen && picked.length < safeCount; index += 1) {
    for (const batch of batches) {
      const track = batch[index];
      if (!track || seen.has(track.id)) continue;
      seen.add(track.id);
      picked.push(track);
      if (picked.length >= safeCount) break;
    }
  }
  const title = `Smart Mix: ${sanitizeSearchQuery(prompt).slice(0, 40) || 'Discover'}`;
  return {
    title,
    description: `Generated on-device from SoundCloud and Audiomack for "${tokens.join(' ') || 'underground music'}".`,
    reason: 'Resolved on-device from SoundCloud and Audiomack.',
    fallback: true,
    provider: 'builtin',
    queries,
    tracks: picked,
  };
}

// ===== LRCLIB =====

const LRCLIB_UA = 'ObsidianMusic/1.2.0 (iOS standalone app; https://github.com/obsidian-music)';

interface LrclibRowRaw {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
}

async function lrclibSearchStandalone(params: {
  track?: string;
  artist?: string;
  album?: string;
  duration?: number;
}): Promise<
  Array<{
    id: number;
    trackName: string;
    artistName: string;
    albumName: string;
    duration: number;
    instrumental: boolean;
    plainLyrics: string;
    syncedLyrics: string;
  }>
> {
  const search = new URLSearchParams();
  if (params.track) search.set('track_name', params.track);
  if (params.artist) search.set('artist_name', params.artist);
  if (params.album) search.set('album_name', params.album);
  if (params.duration && params.duration > 0) search.set('duration', String(Math.round(params.duration)));
  if (!params.track && !params.artist) return [];
  const response = await standaloneRequest(`https://lrclib.net/api/search?${search.toString()}`, {
    headers: { 'User-Agent': LRCLIB_UA, Accept: 'application/json' },
    timeoutMs: 12000,
  });
  if (!response.ok) {
    if (response.status === 404) return [];
    fail(`LRCLIB responded with HTTP ${response.status}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(response.text);
  } catch {
    return [];
  }
  const rows = Array.isArray(raw) ? raw : [];
  return rows.map((item) => {
    const record = asRecord(item) as LrclibRowRaw;
    return {
      id: Number(record.id) || 0,
      trackName: String(record.trackName ?? ''),
      artistName: String(record.artistName ?? ''),
      albumName: String(record.albumName ?? ''),
      duration: Number(record.duration) || 0,
      instrumental: Boolean(record.instrumental),
      plainLyrics: String(record.plainLyrics ?? ''),
      syncedLyrics: String(record.syncedLyrics ?? ''),
    };
  });
}

// ===== On-device API dispatcher =====

export interface StandaloneRequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  timeoutMs?: number;
}

function paramsObject(searchParams: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  searchParams.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function decorateWithOfficial(track: TrackPayload, official: EnrichedMetadata | null): TrackPayload {
  if (!official || !official.enriched) return track;
  return {
    ...track,
    title: official.officialTitle || track.title,
    artist: official.officialArtist || track.artist,
    album: official.officialAlbum || track.album,
    year: official.year ?? track.year,
    genre: official.genre || track.genre,
    coverArt: official.artworkFull || track.coverArt,
    duration: official.durationMillis && official.durationMillis > 0 ? Math.round(official.durationMillis / 1000) : track.duration,
  };
}

/**
 * Handles an `/api/*` request entirely on-device. Only called in standalone
 * mode (Capacitor native shell or unreachable server).
 */
export async function standaloneApiJson<T>(
  pathWithQuery: string,
  options: StandaloneRequestOptions = {},
): Promise<T> {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'https://standalone.local');
  } catch {
    fail('Invalid API path');
  }
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const query = paramsObject(url.searchParams);
  const body = asRecord(options.body);
  const method = (options.method ?? 'GET').toUpperCase();

  // ---------- health ----------
  if (pathname === '/api/health') {
    const health: HealthResponse = {
      status: 'ok',
      timestamp: Date.now(),
      version: '1.2.0-standalone',
      services: {
        soundcloud: true,
        soundcloudPublic: true,
        audiomack: true,
        youtube: true,
        ai: true,
        aiBuiltin: true,
        lrclib: true,
        itunes: true,
      },
      modes: {
        soundcloud: 'on-device',
        audiomack: 'on-device-signed',
        youtube: 'on-device-innertube',
        metadata: 'on-device-itunes',
        lyrics: 'on-device-lrclib',
        ai: 'on-device-builtin',
      },
    };
    return health as T;
  }

  // ---------- SoundCloud ----------
  if (pathname === '/api/soundcloud/search' && method === 'GET') {
    const q = sanitizeSearchQuery(query.q || '');
    const page = clampInt(query.page, 1, 1, 100);
    const limit = clampInt(query.limit, 24, 1, 50);
    if (!q) return { tracks: [], total: 0, page, limit: 0, source: 'soundcloud' } as T;
    const result = await searchSoundCloudStandaloneRaw(q, page, limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, q));
    const reranked = rerankPayloads(filtered, [
      {
        dismissedIds: splitCsv(query.dismissed_ids || null),
        dismissedArtists: splitCsv(query.dismissed_artists || null),
        followedArtists: splitCsv(query.followed_artists || null),
      },
    ]);
    return { ...result, tracks: reranked } as T;
  }
  if (pathname === '/api/soundcloud/trending' && method === 'GET') {
    const limit = clampInt(query.limit, 12, 1, 40);
    const result = await soundCloudTrendingStandaloneRaw(limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, ''));
    return { tracks: filtered, total: result.total, page: 1, limit, source: 'soundcloud' } as T;
  }
  if (pathname === '/api/soundcloud/resolve' && method === 'GET') {
    const rawId = query.id || '';
    const rawUrl = query.url || '';
    const rawTrack = query.track || '';
    if (!rawId && !rawUrl && !rawTrack) fail('Provide id, url or track', 400);
    if (rawUrl) {
      const remote = await resolveSoundCloudUrlStandalone(rawUrl);
      return {
        id: `soundcloud:${remote.track.id}`,
        sourceId: String(remote.track.id),
        source: 'soundcloud',
        audioUrl: `/api/soundcloud/stream?id=${remote.track.id}`,
        streamUrl: remote.url,
        mime: remote.mime,
      } as T;
    }
    if (rawId) {
      const remote = await resolveSoundCloudRemote(rawId);
      return {
        id: `soundcloud:${remote.track.id ?? rawId}`,
        sourceId: String(remote.track.id ?? rawId).replace(/^soundcloud:/, ''),
        source: 'soundcloud',
        audioUrl: `/api/soundcloud/stream?id=${remote.track.id ?? rawId}`,
        streamUrl: remote.url,
        mime: remote.mime,
      } as T;
    }
    const slug = rawTrack.replace(/^soundcloud:/, '').replace(/[-_]+/g, ' ').trim();
    const result = await searchSoundCloudStandaloneRaw(slug, 1, 1);
    const first = result.tracks[0];
    if (!first?.sourceId) fail('SoundCloud track could not be resolved');
    const remote = await resolveSoundCloudRemote(first.sourceId);
    return {
      id: `soundcloud:${first.sourceId}`,
      sourceId: first.sourceId,
      source: 'soundcloud',
      audioUrl: `/api/soundcloud/stream?id=${first.sourceId}`,
      streamUrl: remote.url,
      mime: remote.mime,
    } as T;
  }
  if (pathname === '/api/soundcloud/stream' && method === 'GET') {
    const raw = query.id || query.trackId || query.url || query.track || '';
    const remote = /^https?:\/\//i.test(raw)
      ? await resolveSoundCloudUrlStandalone(raw)
      : await resolveSoundCloudRemote(raw);
    // JSON callers only use this for resolving URLs; audio playback uses the
    // direct stream URL through the engine.
    return { url: remote.url, mime: remote.mime, kind: remote.kind } as T;
  }

  // ---------- Audiomack ----------
  if (pathname === '/api/audiomack/search' && method === 'GET') {
    const q = sanitizeSearchQuery(query.q || '');
    const page = clampInt(query.page, 1, 1, 100);
    const limit = clampInt(query.limit, 24, 1, 50);
    if (!q) return { tracks: [], total: 0, page, limit: 0, source: 'audiomack' } as T;
    const result = await searchAudiomackStandaloneRaw(q, page, limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, q));
    const reranked = rerankPayloads(filtered, [
      {
        dismissedIds: splitCsv(query.dismissed_ids || null),
        dismissedArtists: splitCsv(query.dismissed_artists || null),
        followedArtists: splitCsv(query.followed_artists || null),
      },
    ]);
    return { ...result, tracks: reranked } as T;
  }
  if (pathname === '/api/audiomack/trending' && method === 'GET') {
    const limit = clampInt(query.limit, 12, 1, 50);
    const tracks = await audiomackTrendingStandaloneRaw(limit);
    const filtered = tracks.filter((track) => !payloadRejected(track, ''));
    return { tracks: filtered, total: filtered.length, page: 1, limit, source: 'audiomack' } as T;
  }
  if (pathname === '/api/audiomack/resolve' && method === 'GET') {
    const raw = query.id || query.url || '';
    if (!raw) fail('Provide id or url', 400);
    const id = raw.replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
    if (!id) fail('Provide a valid Audiomack id', 400);
    const streamUrl = await resolveAudiomackStreamStandalone(id);
    return {
      id: `audiomack:${id}`,
      sourceId: id,
      trackId: id,
      source: 'audiomack',
      audioUrl: `/api/audiomack/stream?id=${id}`,
      streamUrl,
      mime: 'audio/mp4',
      ext: 'm4a',
    } as T;
  }
  if (pathname === '/api/audiomack/stream' && method === 'GET') {
    const id = (query.id || query.trackId || query.track || '').replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
    if (!id) fail('Missing numeric id parameter', 400);
    const streamUrl = await resolveAudiomackStreamStandalone(id);
    return { url: streamUrl, mime: 'audio/mp4' } as T;
  }

  // ---------- YouTube ----------
  if (pathname === '/api/youtube/search' && method === 'GET') {
    const q = sanitizeSearchQuery(query.q || '');
    const page = clampInt(query.page, 1, 1, 100);
    const limit = clampInt(query.limit, 24, 1, 50);
    if (!q) return { tracks: [], total: 0, page, limit: 0, source: 'youtube' } as T;
    const result = await searchYouTubeStandaloneRaw(q, page, limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, q));
    const reranked = rerankPayloads(filtered, [
      {
        dismissedIds: splitCsv(query.dismissed_ids || null),
        dismissedArtists: splitCsv(query.dismissed_artists || null),
        followedArtists: splitCsv(query.followed_artists || null),
      },
    ]);
    return { ...result, tracks: reranked } as T;
  }
  if (pathname === '/api/youtube/playlist' && method === 'GET') {
    const raw = query.url || query.id || '';
    if (!raw) fail('Provide a playlist URL or ID', 400);
    return (await fetchYouTubePlaylistStandalone(raw, clampInt(query.limit, 24, 1, 50))) as T;
  }
  if (pathname === '/api/youtube/video' && method === 'GET') {
    const result = await findYouTubeVideoStandalone(
      { artist: query.artist, title: query.title, q: query.q },
      async (artist, title) => {
        try {
          const meta = await enrichMetadataStandalone(artist, title, '');
          return meta.enriched ? meta : null;
        } catch {
          return null;
        }
      },
    );
    return result as T;
  }
  if (pathname === '/api/youtube/video-stream' && method === 'GET') {
    const id = query.videoId || '';
    const stream = await resolveYouTubeProgressiveMp4Standalone(id).catch(() => null);
    if (!stream?.url) fail('No directly playable MP4 stream for this video', 404);
    return { url: stream.url, mime: stream.mime, itag: stream.itag } as T;
  }
  if (pathname === '/api/youtube/audio-stream' && method === 'GET') {
    const id = query.videoId || '';
    const stream = await resolveYouTubeAudioStreamStandalone(id);
    return { url: stream.url, mime: stream.mime, ext: stream.ext } as T;
  }

  // ---------- Metadata enrichment ----------
  if (pathname === '/api/metadata/enrich' && method === 'GET') {
    const rawArtist = sanitizeSearchQuery(query.artist || '');
    const rawTitle = sanitizeSearchQuery(query.title || '');
    const rawAlbum = sanitizeSearchQuery(query.album || '');
    if (!rawArtist || !rawTitle) fail('Both artist and title are required', 400);
    const direct = await enrichMetadataStandalone(rawArtist, rawTitle, rawAlbum, query.streamUrl || query.url || '');
    if (direct.enriched) return direct as T;
    // Fall back to SoundCloud artwork/metadata for underground releases.
    try {
      const sc = await searchSoundCloudStandaloneRaw(`${rawArtist} ${rawTitle}`, 1, 6);
      const wantedTitle = normalizeText(rawTitle);
      const wantedArtist = normalizeText(rawArtist);
      const match = sc.tracks.find((candidate) => {
        const ct = normalizeText(candidate.title || '');
        const ca = normalizeText(candidate.artist || '');
        const titleOk = ct.includes(wantedTitle) || wantedTitle.includes(ct);
        const artistOk = ca.includes(wantedArtist) || wantedArtist.includes(ca) || ct.includes(wantedArtist);
        return titleOk && artistOk;
      });
      if (match) {
        const fallback: EnrichedMetadata = {
          enriched: true,
          officialTitle: rawTitle,
          officialArtist: rawArtist,
          officialAlbum: rawAlbum || (match.album && match.album !== 'Single' ? match.album : ''),
          releaseDate: null,
          year: match.year,
          genre: match.genre,
          durationMillis: match.duration ? match.duration * 1000 : undefined,
          artworkUrl100: match.coverArt || '',
          artworkFull: match.coverArt || '',
          artistAvatar: match.coverArt || '',
          shareUrl: match.shareUrl,
          source: 'soundcloud',
          streamUrl: query.streamUrl || match.audioUrl,
        };
        return fallback as T;
      }
    } catch {
      // Fall through to noMatch.
    }
    return { enriched: false, noMatch: true, streamUrl: query.streamUrl || query.url || undefined } as T;
  }

  // ---------- LRCLIB + Genius ----------
  if (pathname === '/api/lrclib/search' && method === 'GET') {
    const results = await lrclibSearchStandalone({
      track: sanitizeSearchQuery(query.track || query.track_name || query.q || ''),
      artist: sanitizeSearchQuery(query.artist || query.artist_name || ''),
      album: sanitizeSearchQuery(query.album || query.album_name || ''),
      duration: Number(query.duration) || 0,
    });
    return { results } as T;
  }
  if (pathname === '/api/genius/search') {
    return { results: [], source: 'genius', standalone: true } as T;
  }

  // ---------- Discover ----------
  if (pathname === '/api/discover/recommendations' && method === 'GET') {
    const seeds = splitCsv(query.seeds || null);
    const exclude = splitCsv(query.exclude || null);
    const data = await recommendationsForSeedsStandalone(seeds, exclude);
    return { ...data, seeds } as T;
  }
  if (pathname === '/api/discover/new-releases' && method === 'GET') {
    const artists = splitCsv(query.artists || null);
    const limit = clampInt(query.limit, 12, 1, 30);
    if (artists.length === 0) return { albums: [], drops: [], artists: [] } as T;
    const [albums, dropBatches] = await Promise.all([
      newReleasesForArtistsStandalone(artists, limit),
      Promise.all(
        artists.slice(0, 3).map((artist) =>
          searchSoundCloudStandaloneRaw(artist, 1, 4)
            .then((result) => result.tracks)
            .catch(() => [] as TrackPayload[]),
        ),
      ),
    ]);
    const drops: TrackPayload[] = [];
    const seenDrops = new Set<string>();
    const maxLen = Math.max(0, ...dropBatches.map((batch) => batch.length));
    for (let index = 0; index < maxLen && drops.length < 12; index += 1) {
      for (const batch of dropBatches) {
        const track = batch[index];
        if (!track || !track.audioUrl) continue;
        if (seenDrops.has(track.id)) continue;
        seenDrops.add(track.id);
        drops.push(track);
        if (drops.length >= 12) break;
      }
    }
    return { albums, drops, artists } as T;
  }
  if (pathname === '/api/discover/artists' && method === 'GET') {
    const q = sanitizeSearchQuery(query.q || '');
    const limit = clampInt(query.limit, 12, 1, 25);
    if (!q) return { artists: [] } as T;
    const artists = await itunesSearchArtistsStandalone(q, limit);
    return { artists: artists.map((artist) => ({ ...artist, avatarUrl: artist.avatarUrl || artist.coverArt })) } as T;
  }
  if (pathname === '/api/discover/albums' && method === 'GET') {
    const q = sanitizeSearchQuery(query.q || '');
    const limit = clampInt(query.limit, 12, 1, 25);
    if (!q) return { albums: [] } as T;
    const [itunes, playlists, amAlbums] = await Promise.all([
      itunesSearchAlbumsStandalone(q, limit).catch(() => [] as ItunesAlbum[]),
      searchSoundCloudPlaylistsStandalone(q, limit).catch(() => [] as CommunityPlaylistPayload[]),
      searchAudiomackAlbumsStandalone(q, limit).catch(() => [] as AudiomackPlaylistPayload[]),
    ]);
    const candidates: Array<{ album: CatalogAlbum; score: number; source: number }> = [
      ...itunes.map((album, index) => ({ album: { ...album, kind: album.kind }, score: scoreLooseMatch(q, album.title, album.artist), source: index })),
      ...playlists.map((playlist, index) => ({
        album: communityPlaylistToAlbum(playlist),
        score: scoreLooseMatch(q, playlist.title, playlist.creator),
        source: 1000 + index,
      })),
      ...amAlbums.map((album, index) => ({
        album: communityPlaylistToAlbum(album),
        score: scoreLooseMatch(q, album.title, album.creator),
        source: 2000 + index,
      })),
    ];
    const ranked = candidates
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.source - b.source)
      .slice(0, limit);
    return { albums: ranked.map((entry) => entry.album) } as T;
  }
  if (pathname === '/api/discover/artist-albums' && method === 'GET') {
    const artist = sanitizeSearchQuery(query.artist || '');
    const limit = clampInt(query.limit, 8, 1, 30);
    if (!artist) return { albums: [] } as T;
    const albums = await itunesArtistAlbumsStandalone(artist, limit);
    return { albums } as T;
  }
  if (pathname === '/api/discover/artist' && method === 'GET') {
    const rawId = query.id || '';
    const name = sanitizeSearchQuery(query.name || query.artist || '');
    const parsedId = rawId ? Number.parseInt(rawId, 10) : undefined;
    if (!name && (!parsedId || !Number.isFinite(parsedId))) fail('Provide an artist name or id', 400);
    let artist: CatalogArtist | null = null;
    let itunesIdentity = false;
    if (parsedId && Number.isFinite(parsedId)) {
      artist = await itunesArtistByIdStandalone(parsedId).catch(() => null);
      if (artist) itunesIdentity = true;
    }
    if (!artist && name) {
      const matches = await itunesSearchArtistsStandalone(name, 5).catch(() => [] as CatalogArtist[]);
      const wanted = normalizeText(name);
      artist =
        matches.find((item) => {
          const key = normalizeText(item.name);
          return key === wanted || key.includes(wanted) || wanted.includes(key);
        }) ??
        matches[0] ??
        null;
      if (artist) itunesIdentity = true;
    }
    if (!artist && (name || (parsedId && Number.isFinite(parsedId)))) {
      const fallbackName = name || `Artist ${parsedId}`;
      const fallbackId = parsedId && Number.isFinite(parsedId) ? parsedId : hashString(fallbackName) || 1;
      artist = { id: fallbackId, name: fallbackName, genre: '', coverArt: '', shareUrl: '' };
    }
    if (!artist) fail('Artist not found', 404);

    let topSongs: CatalogTrack[] = [];
    let albums: CatalogAlbum[] = [];
    let related: CatalogArtist[] = [];
    let fallbackAvatar = '';
    if (itunesIdentity) {
      const [topItunes, albumsById, relatedItunes] = await Promise.all([
        itunesArtistTopTracksStandalone(artist.id, artist.name, 10).catch(() => [] as ItunesTrack[]),
        itunesArtistAlbumsByIdStandalone(artist.id, 12).catch(() => [] as ItunesAlbum[]),
        itunesRelatedArtistsStandalone(artist.name, artist.genre, 6).catch(() => [] as CatalogArtist[]),
      ]);
      topSongs = topItunes;
      albums = albumsById.length > 0 ? albumsById : await itunesArtistAlbumsStandalone(artist.name, 12).catch(() => []);
      related = relatedItunes;
    }
    if (topSongs.length === 0 || albums.length === 0) {
      const artistName = artist.name;
      const [sc, am, scPlaylists, amAlbums] = await Promise.all([
        searchSoundCloudStandaloneRaw(artistName, 1, 12).catch(() => ({ tracks: [] as TrackPayload[], total: 0, page: 1, limit: 12, source: 'soundcloud' as const, fallback: true })),
        searchAudiomackStandaloneRaw(artistName, 1, 12).catch(() => ({ tracks: [] as TrackPayload[], total: 0, page: 1, limit: 12, source: 'audiomack' as const })),
        searchSoundCloudPlaylistsStandalone(artistName, 6).catch(() => [] as CommunityPlaylistPayload[]),
        searchAudiomackAlbumsStandalone(artistName, 6).catch(() => [] as AudiomackPlaylistPayload[]),
      ]);
      const batches = [sc.tracks, am.tracks];
      const merged: TrackPayload[] = [];
      const seenTracks = new Set<string>();
      const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
      for (let index = 0; index < maxLen && merged.length < 12; index += 1) {
        for (const batch of batches) {
          const track = batch[index];
          if (!track || !(track.audioUrl || track.streamUrl)) continue;
          if (seenTracks.has(track.id)) continue;
          seenTracks.add(track.id);
          merged.push(track);
          if (merged.length >= 12) break;
        }
      }
      const albumRowBase: Pick<CatalogAlbum, 'id' | 'title' | 'artist' | 'coverArt' | 'genre' | 'year'> = {
        id: 0,
        title: 'Single',
        artist: artistName,
        coverArt: '',
        genre: '',
      };
      if (topSongs.length === 0) {
        topSongs = merged
          .filter((track) => !payloadRejected(track, artistName))
          .map((track, index) => {
            const parsed = payloadToTrack(track);
            return catalogTrackFromPayload(track, { ...albumRowBase, title: parsed.album || 'Single', coverArt: parsed.coverArt }, index);
          });
      }
      if (albums.length === 0) {
        const seenAlbums = new Set<string>();
        for (const candidate of [...scPlaylists, ...amAlbums]) {
          const key = `${normalizeText(candidate.title)}|${normalizeText(candidate.creator)}`;
          if (!key || seenAlbums.has(key)) continue;
          seenAlbums.add(key);
          albums.push(communityPlaylistToAlbum(candidate));
          if (albums.length >= 12) break;
        }
      }
      fallbackAvatar =
        merged.find((track) => Boolean(track.artistAvatar))?.artistAvatar ||
        scPlaylists.find((playlist) => Boolean(playlist.coverArt))?.coverArt ||
        merged.find((track) => Boolean(track.coverArt))?.coverArt ||
        '';
    }
    const coverCandidate = artist.coverArt || albums[0]?.coverArt || topSongs[0]?.artworkFull || fallbackAvatar;
    const avatar = coverCandidate;
    const stats = artistStatsSeed(artist.name, albums.length, topSongs.length);
    const profile: ArtistProfile = {
      artist: { ...artist, coverArt: avatar || coverCandidate, avatarUrl: avatar || coverCandidate },
      stats,
      topSongs,
      albums,
      related,
    };
    return profile as T;
  }
  if (pathname === '/api/discover/album' && method === 'GET') {
    const rawId = query.id || '';
    const rawArtist = sanitizeSearchQuery(query.artist || '');
    const rawTitle = sanitizeSearchQuery(query.title || '');
    const albumId = rawId ? Number.parseInt(rawId, 10) : undefined;
    if (!rawArtist && !rawTitle && (!albumId || !Number.isFinite(albumId))) {
      fail('Provide an album id or artist + title', 400);
    }
    const prefixedCollection = /^(soundcloud|audiomack):/i.test(rawId);
    let details: AlbumDetails | null = null;
    if (!prefixedCollection) {
      details = await findItunesAlbumDetailsStandalone(
        albumId && Number.isFinite(albumId) ? albumId : undefined,
        rawArtist,
        rawTitle,
      ).catch(() => null);
    }
    if (!details) {
      details = await resolveCommunityAlbumStandalone(rawId, rawArtist, rawTitle).catch(() => null);
    }
    if (!details && prefixedCollection && (rawArtist || rawTitle)) {
      details = await findItunesAlbumDetailsStandalone(undefined, rawArtist, rawTitle).catch(() => null);
    }
    if (!details) fail('Album not found', 404);
    return details as T;
  }

  // ---------- Stream resolution ----------
  if (pathname === '/api/stream/resolve' && method === 'GET') {
    const source = (query.source || '').toLowerCase();
    const rawSourceId = query.id || '';
    if ((source === 'youtube' || source === 'soundcloud' || source === 'audiomack') && rawSourceId) {
      const id =
        source === 'youtube'
          ? (/^[A-Za-z0-9_-]{6,15}$/.exec(rawSourceId.replace(/^youtube:/, ''))?.[0] ?? '')
          : rawSourceId.replace(new RegExp(`^${source}:`, 'g'), '').replace(/[^0-9]/g, '');
      if (!id) fail(`Provide a valid ${source} id`, 400);
      const audioUrl =
        source === 'youtube'
          ? `/api/youtube/audio-stream?videoId=${encodeURIComponent(id)}`
          : `/api/${source}/stream?id=${id}`;
      const title = query.title || 'Untitled';
      const artist = query.artist || 'Unknown Artist';
      const track: TrackPayload = {
        id: `${source}:${id}`,
        title,
        artist,
        album: query.album || 'Single',
        duration: 0,
        coverArt: source === 'youtube' ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '',
        audioUrl,
        streamUrl: audioUrl,
        source,
        sourceId: id,
        shareUrl:
          source === 'youtube'
            ? `https://www.youtube.com/watch?v=${id}`
            : source === 'soundcloud'
              ? 'https://soundcloud.com/'
              : `https://audiomack.com/song/${id}`,
        addedAt: Date.now(),
      };
      return { matched: true, score: 10, query: `${title} ${artist}`.trim(), source, track } as T;
    }
    const artist = sanitizeSearchQuery(query.artist || '');
    const title = sanitizeSearchQuery(query.title || '');
    if (!artist || !title) fail('Both artist and title are required', 400);
    const result = await resolveMultiSourceTrack({
      artist,
      title,
      album: query.album || '',
      duration: Number(query.duration) || 0,
      excludeSource: (query.excludeSource || '').toLowerCase(),
    });
    return {
      matched: Boolean(result.track),
      track: result.track,
      score: result.score,
      query: `${artist} ${title}`.trim(),
    } as T;
  }

  // ---------- Spotify / AI matching ----------
  if (pathname === '/api/spotify/match' && method === 'GET') {
    const artist = sanitizeSearchQuery(query.artist || '');
    const title = sanitizeSearchQuery(query.title || '');
    const album = sanitizeSearchQuery(query.album || '');
    const preferredSource = (query.source || 'auto') as 'auto' | 'soundcloud' | 'audiomack' | 'youtube';
    if (!artist || !title) fail('artist and title are required', 400);
    let official: EnrichedMetadata | null = null;
    try {
      official = await enrichMetadataStandalone(artist, title, album);
    } catch {
      official = null;
    }
    const canonicalTitle = official?.officialTitle || title;
    const canonicalArtist = official?.officialArtist || artist;
    const queryText = `${canonicalArtist} ${canonicalTitle}`.trim();
    const { scTracks, amTracks, ytTracks } = await searchAllSources(queryText, '', 8);
    const wanted = { title: canonicalTitle, artist: canonicalArtist, album, duration: official?.durationMillis ? official.durationMillis / 1000 : 0 };
    const scored: ScoredTrack[] = [];
    for (const track of scTracks) {
      const score = scoreCandidate(wanted, track, 0.3, false);
      if (score !== null) scored.push({ track, score });
    }
    for (const track of amTracks) {
      const score = scoreCandidate(wanted, track, 0.2, false);
      if (score !== null) scored.push({ track, score });
    }
    for (const track of ytTracks) {
      const score = scoreCandidate(wanted, track, -0.15, true);
      if (score !== null) scored.push({ track, score });
    }
    const pool = (preferredSource === 'auto' ? scored : scored.filter((entry) => entry.track.source === preferredSource)).sort(
      (a, b) => b.score - a.score,
    );
    const minScore = preferredSource === 'auto' ? 3.5 : 2;
    const best = pool[0];
    const matched = Boolean(best && best.score >= minScore);
    const matchedTrack = matched && best ? decorateWithOfficial(best.track, official) : null;
    const alternatives: TrackPayload[] = [];
    const seenAlt = new Set<string>();
    for (const candidate of pool) {
      const key = `${candidate.track.source}:${candidate.track.sourceId || candidate.track.id}`;
      if (seenAlt.has(key)) continue;
      seenAlt.add(key);
      alternatives.push(decorateWithOfficial(candidate.track, official));
      if (alternatives.length >= 3) break;
    }
    return {
      matched,
      match: matchedTrack,
      candidates: alternatives,
      score: best?.score ?? 0,
      source: matchedTrack ? matchedTrack.source : preferredSource === 'auto' ? null : preferredSource,
      preferredSource,
      official: official?.enriched
        ? {
            title: official.officialTitle,
            artist: official.officialArtist,
            album: official.officialAlbum,
            year: official.year,
            durationMillis: official.durationMillis,
            artworkFull: official.artworkFull,
          }
        : null,
    } as T;
  }
  if (pathname === '/api/ai/playlist' && method === 'POST') {
    const prompt = pickString(body, ['prompt']);
    const count = clampInt(body.count, 12, 1, 30);
    return (await generateStandalonePlaylist(prompt, count)) as T;
  }
  if (pathname === '/api/ai-playlist' && method === 'POST') {
    const prompt = pickString(body, ['prompt']);
    const count = clampInt(body.count, 12, 1, 30);
    const candidates = Array.isArray(body.candidates) ? body.candidates.map(asRecord) : [];
    const { tokens } = promptToQueries(prompt);
    const scored = candidates
      .map((candidate) => {
        const haystack = normalizeText(
          `${pickString(candidate, ['title'])} ${pickString(candidate, ['artist'])} ${pickString(candidate, ['album'])} ${pickString(candidate, ['genre'])}`,
        );
        let score = 0;
        for (const token of tokens) {
          if (haystack.includes(token)) score += 1;
        }
        return { id: pickString(candidate, ['id']), score };
      })
      .filter((entry) => entry.id && entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, count);
    const ids = scored.length > 0 ? scored.map((entry) => entry.id) : candidates.slice(0, count).map((candidate) => pickString(candidate, ['id'])).filter(Boolean);
    return {
      ids,
      title: `Smart Mix: ${sanitizeSearchQuery(prompt).slice(0, 40) || 'Library'}`,
      reason: 'Matched on-device from your library.',
      fallback: true,
    } as T;
  }

  // ---------- Community playlists ----------
  if (pathname === '/api/playlists/search' && method === 'GET') {
    const q = sanitizeSearchQuery(query.q || '');
    const limit = clampInt(query.limit, 18, 1, 30);
    const sourceFilter = (query.source || '').toLowerCase();
    if (!q) return { playlists: [], total: 0, page: 1, limit, source: sourceFilter || 'all' } as T;
    const [sc, am] = await Promise.all([
      sourceFilter === 'audiomack' ? Promise.resolve([]) : searchSoundCloudPlaylistsStandalone(q, limit).catch(() => []),
      sourceFilter === 'soundcloud' ? Promise.resolve([]) : searchAudiomackPlaylistsStandalone(q, limit).catch(() => []),
    ]);
    const playlists = interleavePlaylists(sc, am, limit);
    return { playlists, total: playlists.length, page: 1, limit, source: sourceFilter || 'all' } as T;
  }
  if (pathname === '/api/playlists/tracks' && method === 'GET') {
    const rawId = query.id || '';
    const source = (query.source || '').toLowerCase() || (rawId.startsWith('audiomack:') ? 'audiomack' : 'soundcloud');
    if (!rawId) fail('Playlist id required', 400);
    const tracks =
      source === 'audiomack'
        ? await getAudiomackPlaylistTracksStandalone(rawId)
        : await getSoundCloudPlaylistTracksStandalone(rawId);
    return { tracks, total: tracks.length, source } as T;
  }

  // ---------- Taste / profile sync ----------
  if (pathname === '/api/taste/soundcloud' && method === 'GET') {
    const username = sanitizeSearchQuery(query.username || '');
    if (!username) fail('Enter a SoundCloud profile URL or username.', 400);
    return (await syncSoundCloudProfileStandalone(username, clampInt(query.limit, 20, 1, 50))) as T;
  }

  // ---------- Device sync (requires a shared server) ----------
  if (pathname.startsWith('/api/sync/')) {
    fail('Device sync needs an Obsidian API server on your network. Run the desktop app or server and open this device while it is reachable.', 501);
  }

  // ---------- Generic proxy (Internet Archive etc.) ----------
  if (pathname === '/api/proxy' && method === 'GET') {
    const rawTarget = query.url || '';
    if (!rawTarget) fail('Missing url parameter', 400);
    let parsed: URL;
    try {
      parsed = new URL(rawTarget);
    } catch {
      fail('Invalid url parameter', 400);
    }
    if (parsed.protocol !== 'https:') parsed.protocol = 'https:';
    if (!/^https:$/.test(parsed.protocol)) fail('Only HTTPS URLs can be proxied', 400);
    const response = await standaloneRequest(parsed.toString(), {
      headers: { Accept: 'application/json, text/plain, */*' },
      timeoutMs: options.timeoutMs ?? 30000,
    });
    if (!response.ok) fail(`Upstream responded with HTTP ${response.status}`);
    const text = (response.text || '').trim();
    if (!text) return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  fail(`On-device standalone mode does not support ${method} ${pathname}`, 404);
}

// ===== Legacy standalone helpers (kept for direct callers) =====

export async function searchSoundCloudStandalone(
  query: string,
  page = 1,
  limit = 20,
  hints?: { dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] },
): Promise<SearchResults> {
  const safeQuery = sanitizeSearchQuery(query);
  if (!safeQuery) return { tracks: [], total: 0, page, totalPages: 1 };
  try {
    const result = await searchSoundCloudStandaloneRaw(safeQuery, page, limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, safeQuery));
    const reranked = rerankPayloads(filtered, [hints]);
    const now = Date.now();
    const tracks = reranked.map((track, index) => payloadToTrack({ ...track, coverArt: track.coverArt || '' }, now + index));
    return { tracks, total: Math.max(result.total, tracks.length), page, totalPages: Math.max(1, Math.ceil(result.total / limit)) };
  } catch {
    return { tracks: [], total: 0, page, totalPages: 1 };
  }
}

export async function searchAudiomackStandalone(
  query: string,
  page = 1,
  limit = 20,
  hints?: { dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] },
): Promise<SearchResults> {
  const safeQuery = sanitizeSearchQuery(query);
  if (!safeQuery) return { tracks: [], total: 0, page, totalPages: 1 };
  try {
    const result = await searchAudiomackStandaloneRaw(safeQuery, page, limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, safeQuery));
    const reranked = rerankPayloads(filtered, [hints]);
    const now = Date.now();
    const tracks = reranked.map((track, index) => payloadToTrack({ ...track, coverArt: track.coverArt || '' }, now + index));
    return { tracks, total: Math.max(result.total, tracks.length), page, totalPages: Math.max(1, Math.ceil(result.total / limit)) };
  } catch {
    return { tracks: [], total: 0, page, totalPages: 1 };
  }
}

export async function searchYouTubeStandalone(query: string, page = 1, limit = 20): Promise<SearchResults> {
  const safeQuery = sanitizeSearchQuery(query);
  if (!safeQuery) return { tracks: [], total: 0, page, totalPages: 1, source: 'youtube' };
  try {
    const result = await searchYouTubeStandaloneRaw(safeQuery, page, limit);
    const filtered = result.tracks.filter((track) => !payloadRejected(track, safeQuery));
    const now = Date.now();
    const tracks = filtered.map((track, index) => payloadToTrack(track, now + index));
    return { tracks, total: tracks.length, page, totalPages: 1, source: 'youtube' };
  } catch {
    return { tracks: [], total: 0, page, totalPages: 1, source: 'youtube' };
  }
}

export async function searchiTunesStandalone(
  query: string,
  entity: 'music' | 'song' | 'album' = 'music',
  page = 1,
): Promise<SearchResults> {
  const safeQuery = sanitizeSearchQuery(query);
  if (!safeQuery) return { tracks: [], total: 0, page, totalPages: 1 };
  try {
    const tracksRaw = await itunesSearchTracksStandalone(safeQuery, 20);
    const now = Date.now();
    const tracks: Track[] = tracksRaw
      .filter((item) => Boolean(item.previewUrl))
      .map((item, index) => ({
        id: `itunes:${item.trackId}`,
        title: item.title,
        artist: item.artist,
        album: item.album || 'Single',
        duration: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 0,
        coverArt: item.artworkFull || item.artworkUrl100 || '',
        audioUrl: item.previewUrl,
        streamUrl: item.previewUrl,
        source: 'itunes',
        sourceId: String(item.trackId),
        genre: item.genre,
        year: item.year,
        shareUrl: item.shareUrl,
        addedAt: now + index,
      }));
    void entity;
    return { tracks, total: tracks.length, page, totalPages: 1 };
  } catch {
    return { tracks: [], total: 0, page, totalPages: 1 };
  }
}

/** On-device LRCLIB lookup returning the best synced/plain lyrics. */
export async function searchLrcLidStandalone(
  track: Pick<Track, 'title' | 'artist'>,
  duration?: number,
): Promise<{ lyrics: string | null; utf8: boolean } | null> {
  const safeTitle = sanitizeSearchQuery(track.title || '');
  const safeArtist = sanitizeSearchQuery(track.artist || '');
  if (!safeTitle) return { lyrics: null, utf8: false };
  try {
    const rows = await lrclibSearchStandalone({ track: safeTitle, artist: safeArtist, duration });
    const wantedTitle = normalizeText(safeTitle);
    const wantedArtist = normalizeText(safeArtist);
    const ranked = rows
      .filter((row) => row.syncedLyrics || row.plainLyrics)
      .map((row) => {
        let score = 0;
        const t = normalizeText(row.trackName);
        const a = normalizeText(row.artistName);
        if (t === wantedTitle) score += 4;
        else if (t.includes(wantedTitle) || wantedTitle.includes(t)) score += 2;
        if (a && wantedArtist && (a.includes(wantedArtist) || wantedArtist.includes(a))) score += 3;
        if (row.syncedLyrics) score += 2;
        return { row, score };
      })
      .sort((a, b) => b.score - a.score);
    const best = ranked[0]?.row;
    if (!best) return { lyrics: null, utf8: false };
    return { lyrics: best.syncedLyrics || best.plainLyrics || null, utf8: true };
  } catch {
    return { lyrics: null, utf8: false };
  }
}

// ===== iOS Files export =====

function sanitizeFileNamePart(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f-\x9f]/g, '_')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'Untitled';
}

/**
 * Saves a tagged audio file to Documents/Obsidian Music/ (exposed in the iOS
 * Files app). If a cover is supplied and the blob is an MP3, ID3v2.3 tags are
 * embedded with browser-id3-writer; already-tagged MP3s are written as-is.
 */
export async function saveTrackWithId3AndExport(
  track: Track,
  audioBlob: Blob,
  coverBase64?: string,
  filename?: string,
): Promise<string> {
  const baseName = filename
    ? sanitizeFileNamePart(filename.replace(/\.(mp3|m4a|webm|ogg|flac|wav)$/i, ''))
    : `${sanitizeFileNamePart(track.title)} - ${sanitizeFileNamePart(track.artist || 'Unknown')}`;
  const isMp3 = audioBlob.type === 'audio/mpeg' || audioBlob.type === 'audio/mp3';
  const ext = isMp3 ? 'mp3' : audioBlob.type.includes('mp4') || audioBlob.type.includes('m4a') ? 'm4a' : audioBlob.type.includes('webm') ? 'webm' : 'mp3';
  const safeFileName = `${baseName}.${ext}`;

  let outputBlob = audioBlob;
  if (isMp3 && coverBase64) {
    try {
      const buffer = await audioBlob.arrayBuffer();
      const writer = new ID3Writer(buffer);
      writer.setFrame('TIT2', track.title || 'Untitled');
      writer.setFrame('TPE1', [track.artist || 'Unknown Artist']);
      writer.setFrame('TALB', track.album || 'Unknown Album');
      if (track.year && Number.isFinite(track.year)) writer.setFrame('TYER', track.year);
      if (track.trackNumber && Number.isFinite(track.trackNumber)) writer.setFrame('TRCK', String(track.trackNumber));
      if (track.genre) writer.setFrame('TCON', [track.genre]);
      const clean = coverBase64.replace(/^data:[^;]+;base64,/, '');
      const binary = atob(clean);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      writer.setFrame('APIC', {
        type: 3 as unknown as ImageType,
        data: bytes.buffer,
        description: 'Cover',
      });
      const tag = writer.addTag();
      outputBlob = new Blob([tag], { type: 'audio/mpeg' });
    } catch (error) {
      console.warn('[standalone] ID3 tagging failed; exporting untagged audio:', error);
    }
  }

  const base64 = arrayBufferToBase64(await outputBlob.arrayBuffer());
  const path = `Obsidian Music/${safeFileName}`;
  await Filesystem.writeFile({
    path,
    data: base64,
    directory: Directory.Documents,
    recursive: true,
  });
  return path;
}

export const IS_STANDALONE = isStandaloneMode();
export const IS_STANDALONE_GUARD = IS_STANDALONE;
