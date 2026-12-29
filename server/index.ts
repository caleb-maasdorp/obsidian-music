/**
 * Obsidian Music PWA - API server
 *
 * All routes are registered before the 404 catch-all.
 * Zero configuration: public SoundCloud / Audiomack / YouTube / iTunes /
 * LRCLIB web endpoints are proxied and normalized for the client.
 */

import express from 'express';
import type { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  USER_AGENT,
  clampInt,
  hashString,
  mapLimit,
  normalizeText,
  resolveDataDir,
  tokenize,
  type ClientTrack,
} from './lib/common.ts';
import { filterAuthenticTracks, rerankSearchResults } from './lib/trackFilter.ts';
import {
  getSoundCloudClientId,
  soundCloudApiGet,
  soundCloudTrackToClient,
  searchSoundCloud,
  soundCloudPicks,
  resolveSoundCloudStream,
  probeSoundCloudStream,
  fetchSoundCloudAudio,
  upgradeArtwork,
} from './lib/soundcloud.ts';
import {
  searchAudiomack,
  audiomackTrending,
  resolveAudiomackStream,
  fetchAudiomackAudio,
  searchAudiomackPlaylists,
  searchAudiomackAlbums,
  getAudiomackPlaylistTracks,
  scoreTrackMatch,
  type CommunityPlaylist,
} from './lib/audiomack.ts';
import { fetchYouTubePlaylist, rankMusicVideoCandidates, searchYouTube, youtubeAudioStreamUrl } from './lib/youtube.ts';
import { resolveProgressiveMp4, resolveAudioStream, type VideoFormat, type YtAudioStream } from './lib/youtube-stream.ts';
import {
  recommendationsForSeeds,
  newReleasesForArtists,
  itunesArtistAlbums,
  itunesArtistAlbumsById,
  itunesArtistById,
  itunesArtistTopTracks,
  itunesRelatedArtists,
  findItunesAlbumDetails,
  itunesSearchArtists,
  itunesSearchAlbums,
  type ItunesAlbum,
  type ItunesArtist,
  type ItunesTrack,
} from './lib/itunes.ts';
import {
  applyMetadataToClientTrack,
  cleanClientTrack,
  enrichClientTrack,
  enrichClientTracks,
  enrichTrackMetadata,
  isJunkAlbum,
  parseTrackMetadata,
} from './lib/metadata.ts';
import { searchGenius, fetchGeniusLyricsAndCredits, type GeniusCredits } from './lib/genius.ts';
import {
  prepareTaggedDownload,
  fetchRemoteAudio,
  contentDispositionAttachment,
  type AudioPayload,
} from './lib/download.ts';
import {
  buildAiPlaylist,
  buildSmartPlan,
  buildSmartQueries,
  buildSmartTitle,
} from './lib/ai.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isServerlessRuntime = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY,
);

const envCandidates = [
  path.join(__dirname, '.env'),
  path.resolve(__dirname, '..', '.env'),
];
const envPath = envCandidates.find((candidate) => fs.existsSync(candidate)) || envCandidates[0];
const envExamplePath = path.resolve(__dirname, '..', '.env.example');
if (!isServerlessRuntime && !fs.existsSync(envPath) && fs.existsSync(envExamplePath)) {
  try {
    fs.copyFileSync(envExamplePath, envPath);
  } catch (error) {
    console.error('[env] could not create .env from example:', error);
  }
}
dotenv.config({ path: envPath, quiet: true });

const app = express();
const PORT = Number.parseInt(process.env.PORT ?? '4000', 10) || 4000;
const HOST = process.env.HOST || '0.0.0.0';
const VERSION = '1.2.0';

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(
  cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    methods: ['GET', 'POST', 'HEAD', 'OPTIONS'],
    credentials: false,
  }),
);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

function queryString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function headerValue(req: Request, name: string): string {
  return String(req.headers[name] ?? '').trim();
}

function soundCloudOverride(req: Request): string {
  return headerValue(req, 'x-soundcloud-client-id') || (process.env.SOUNDCLOUD_CLIENT_ID || '').trim();
}

/** Resolves a timeout-bounded fallback so optional metadata lookups never stall responses. */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** Cleans and iTunes-enriches a track list without ever stalling the response. */
async function enrichTracksSafe(tracks: ClientTrack[], timeoutMs = 9000): Promise<ClientTrack[]> {
  const cleaned = tracks.map(cleanClientTrack);
  if (cleaned.length === 0) return cleaned;
  return withTimeout(enrichClientTracks(cleaned, 6).catch(() => cleaned), timeoutMs, cleaned);
}

/**
 * Resolves a real artist portrait: SoundCloud profile avatar_url first, then the
 * artist's top iTunes album cover, then the supplied fallback image.
 */
async function resolveArtistAvatar(name: string, fallback = '', override = ''): Promise<string> {
  const wanted = normalizeText(name);
  if (!wanted) return fallback;
  const emptySc = { tracks: [] as ClientTrack[] };
  const [sc, albums] = await Promise.all([
    withTimeout(searchSoundCloud(name, 1, 8, override).catch(() => emptySc), 3800, emptySc),
    withTimeout(itunesSearchAlbums(name, 3).catch(() => [] as ItunesAlbum[]), 4200, [] as ItunesAlbum[]),
  ]);
  const scMatch = sc.tracks.find((track) => {
    if (!track.artistAvatar) return false;
    const candidate = normalizeText(track.artist);
    return candidate === wanted || candidate.includes(wanted) || wanted.includes(candidate);
  });
  if (scMatch?.artistAvatar) return scMatch.artistAvatar;
  const albumMatch =
    albums.find((album) => {
      if (!album.coverArt) return false;
      const candidate = normalizeText(album.artist);
      return candidate === wanted || candidate.includes(wanted) || wanted.includes(candidate);
    }) ?? albums.find((album) => album.coverArt);
  if (albumMatch?.coverArt) return albumMatch.coverArt;
  return fallback;
}

async function withResolvedArtistAvatar(artist: ItunesArtist, override = ''): Promise<ItunesArtist> {
  const avatarUrl = await resolveArtistAvatar(artist.name, artist.coverArt, override);
  return { ...artist, avatarUrl: avatarUrl || artist.coverArt, coverArt: avatarUrl || artist.coverArt };
}

function matchTitleArtist(candidateTitle: string, candidateArtist: string, title: string, artist: string): boolean {
  const ct = normalizeText(candidateTitle);
  const ca = normalizeText(candidateArtist);
  const wt = normalizeText(title);
  const wa = normalizeText(artist);
  const titleOk = Boolean(wt) && Boolean(ct) && (ct === wt || ct.includes(wt) || wt.includes(ct));
  const artistOk = Boolean(wa) && Boolean(ca) && (ca === wa || ca.includes(wa) || wa.includes(ca));
  return titleOk && artistOk;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected server error';
}

/** Allows browser <audio> to fetch cross-origin streams directly. */
function setStreamCors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Type, Content-Length, Content-Range, Accept-Ranges');
}

/** Pipes an upstream fetch response through, honoring status, Range and headers. */
async function pipeUpstreamAudio(res: Response, upstream: globalThis.Response, fallbackType: string): Promise<void> {
  if (!upstream.ok && upstream.status !== 206) {
    res.status(502).json({ error: `Upstream audio responded with HTTP ${upstream.status}` });
    return;
  }
  setStreamCors(res);
  res.status(upstream.status);
  res.setHeader('Cache-Control', 'public, max-age=1800');
  const forwarded = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
  for (const name of forwarded) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  if (!res.getHeader('content-type')) res.setHeader('Content-Type', fallbackType);
  if (!res.getHeader('accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');
  if (!upstream.body) {
    res.end();
    return;
  }
  const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
  stream.on('error', () => res.end());
  stream.pipe(res);
}

// ===== Health =====

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: Date.now(),
    version: VERSION,
    services: {
      soundcloud: true,
      soundcloudPublic: true,
      audiomack: true,
      youtube: true,
      ai: Boolean(process.env.LLM_ENDPOINT || process.env.LLM_API_KEY),
      aiBuiltin: true,
      lrclib: true,
      itunes: true,
    },
    modes: {
      soundcloud: 'public-web',
      audiomack: 'public-signed',
      youtube: 'keyless-scrape',
      metadata: 'itunes',
      lyrics: 'lrclib',
      ai: 'builtin + optional llm',
    },
  });
});

// ===== Metadata enrichment (Apple iTunes Search API) =====

app.get('/api/metadata/enrich', async (req: Request, res: Response) => {
  const artist = queryString(req.query.artist);
  const title = queryString(req.query.title);
  const album = queryString(req.query.album);
  const streamUrl = queryString(req.query.streamUrl) || queryString(req.query.url);
  if (!artist || !title) {
    res.status(400).json({ error: 'Both artist and title are required' });
    return;
  }
  try {
    const parsed = parseTrackMetadata({ artist, title, album });
    const meta = await enrichTrackMetadata(
      parsed.artist,
      parsed.title,
      isJunkAlbum(parsed.album) ? '' : parsed.album,
    );
    if (meta) {
      const officialArtist = meta.officialArtist || parsed.artist;
      const officialTitle = meta.officialTitle || parsed.title;
      const artistAvatar = await resolveArtistAvatar(officialArtist, meta.artworkFull, soundCloudOverride(req));
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.json({
        enriched: true,
        officialTitle,
        officialArtist,
        officialAlbum: meta.officialAlbum || '',
        releaseDate: meta.releaseDate ?? null,
        year: meta.year,
        genre: meta.genre,
        durationMillis: meta.durationMillis,
        trackNumber: meta.trackNumber,
        artworkUrl100: meta.artworkUrl100,
        artworkFull: meta.artworkFull,
        artistAvatar,
        previewUrl: meta.previewUrl,
        shareUrl: meta.shareUrl,
        source: 'itunes',
        streamUrl: streamUrl || undefined,
      });
      return;
    }
    // iTunes may not carry underground singles; fall back to public SoundCloud artwork/metadata.
    try {
      const sc = await searchSoundCloud(`${parsed.artist} ${parsed.title}`, 1, 6, soundCloudOverride(req));
      const wantedTitle = normalizeText(parsed.title);
      const wantedArtist = normalizeText(parsed.artist);
      const fallbackTrack = sc.tracks.find((candidate) => {
        const candidateTitle = normalizeText(candidate.title);
        const candidateArtist = normalizeText(candidate.artist);
        const titleOk = candidateTitle.includes(wantedTitle) || wantedTitle.includes(candidateTitle);
        const artistOk =
          candidateArtist.includes(wantedArtist) ||
          wantedArtist.includes(candidateArtist) ||
          candidateTitle.includes(wantedArtist);
        return titleOk && artistOk;
      });
      if (fallbackTrack) {
        const fallbackAlbum = !isJunkAlbum(fallbackTrack.album)
          ? fallbackTrack.album
          : !isJunkAlbum(parsed.album)
            ? parsed.album
            : '';
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.json({
          enriched: true,
          officialTitle: parsed.title,
          officialArtist: parsed.artist,
          officialAlbum: fallbackAlbum,
          releaseDate: null,
          year: fallbackTrack.year,
          genre: fallbackTrack.genre,
          durationMillis: fallbackTrack.duration ? fallbackTrack.duration * 1000 : undefined,
          artworkUrl100: fallbackTrack.coverArt,
          artworkFull: fallbackTrack.coverArt,
          artistAvatar: fallbackTrack.artistAvatar || fallbackTrack.coverArt,
          previewUrl: undefined,
          shareUrl: fallbackTrack.shareUrl,
          source: 'soundcloud',
          streamUrl: streamUrl || fallbackTrack.audioUrl,
        });
        return;
      }
    } catch {
      // Fall through to noMatch below.
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enriched: false, noMatch: true, streamUrl: streamUrl || undefined });
  } catch (error) {
    console.error('[enrich] failed:', error);
    res.status(502).json({ error: 'Metadata enrichment failed' });
  }
});

// ===== SoundCloud (public web API) =====

app.get('/api/soundcloud/search', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  const page = clampInt(req.query.page, 1, 1, 100);
  const limit = clampInt(req.query.limit, 24, 1, 50);
  if (!query) {
    res.json({ tracks: [], total: 0, page, limit: 0, source: 'soundcloud' });
    return;
  }
  try {
    const result = await searchSoundCloud(query, page, limit, soundCloudOverride(req));
    const tracks = await enrichTracksSafe(result.tracks);

    // Build AI config from request headers (attached by client apiJson).
    const aiKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const aiModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const aiBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = aiKey ? { endpoint: aiBaseUrl || 'https://api.openai.com/v1', key: aiKey, model: aiModel } : null;

    const filteredTracks = await filterAuthenticTracks(tracks, query, llm);

    // Taste-weighted reranking: filter dismissed, boost exact-artist & followed
    const hints = {
      dismissedIds: queryString(req.query.dismissed_ids).split(',').filter(Boolean),
      dismissedArtists: queryString(req.query.dismissed_artists).split(',').filter(Boolean),
      followedArtists: queryString(req.query.followed_artists).split(',').filter(Boolean),
    };
    const reranked = rerankSearchResults(filteredTracks, query, hints);

    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ ...result, tracks: reranked });
  } catch (error) {
    console.error('[soundcloud] search failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'SoundCloud search failed' });
  }
});

app.get('/api/soundcloud/trending', async (req: Request, res: Response) => {
  const limit = clampInt(req.query.limit, 12, 1, 40);
  try {
    const result = await soundCloudPicks(limit, soundCloudOverride(req));
    const tracks = await enrichTracksSafe(result.tracks);

    // Build AI config from request headers.
    const aiKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const aiModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const aiBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = aiKey ? { endpoint: aiBaseUrl || 'https://api.openai.com/v1', key: aiKey, model: aiModel } : null;

    const filteredTracks = await filterAuthenticTracks(tracks, '', llm);

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ tracks: filteredTracks, total: result.total, page: 1, limit, source: 'soundcloud' });
  } catch (error) {
    console.error('[soundcloud] trending failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'SoundCloud trending failed' });
  }
});

app.get('/api/soundcloud/resolve', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id);
  const rawUrl = queryString(req.query.url);
  const rawTrack = queryString(req.query.track);
  if (!rawId && !rawUrl && !rawTrack) {
    res.status(400).json({ error: 'Provide id, url or track' });
    return;
  }
  try {
    const clientId = await getSoundCloudClientId(soundCloudOverride(req));
    void clientId;
    let track: Record<string, unknown>;
    if (rawUrl) {
      track = await soundCloudApiGet<Record<string, unknown>>('/resolve', { url: rawUrl });
    } else if (rawId && /^\d+$/.test(rawId.replace(/^soundcloud:/, ''))) {
      track = await soundCloudApiGet<Record<string, unknown>>(`/tracks/${rawId.replace(/^soundcloud:/, '')}`);
    } else {
      // Resolve a permalink (e.g. soundcloud.com/artist/track-slug) or search fallback.
      const candidateUrl = rawTrack.startsWith('http')
        ? rawTrack
        : `https://soundcloud.com/${rawTrack.replace(/^\/+/, '')}`;
      try {
        track = await soundCloudApiGet<Record<string, unknown>>('/resolve', { url: candidateUrl });
      } catch {
        const result = await searchSoundCloud(rawTrack, 1, 1, soundCloudOverride(req));
        const first = result.tracks[0];
        if (!first) throw new Error('SoundCloud track could not be resolved');
        const resolvedTrack = await enrichClientTrack(first);
        res.json({ ...resolvedTrack, uploader: resolvedTrack.artist, artworkUrl: resolvedTrack.coverArt, mime: 'audio/mpeg', ext: 'mp3', source: 'soundcloud', trackId: resolvedTrack.sourceId });
        return;
      }
    }
    const mapped = await enrichClientTrack(soundCloudTrackToClient(track as Parameters<typeof soundCloudTrackToClient>[0]));

    // Apply deterministic + AI track filter to the resolved track.
    const llmKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const llmModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const llmBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = llmKey ? { endpoint: llmBaseUrl || 'https://api.openai.com/v1', key: llmKey, model: llmModel } : null;
    const filtered = await filterAuthenticTracks([mapped], '', llm);
    const finalTrack = filtered[0] ?? mapped;

    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({
      ...finalTrack,
      trackId: finalTrack.sourceId,
      uploader: finalTrack.artist,
      artworkUrl: finalTrack.coverArt,
      mime: 'audio/mpeg',
      ext: 'mp3',
      source: 'soundcloud',
    });
  } catch (error) {
    console.error('[soundcloud] resolve failed:', error);
    res.status(502).json({ error: 'SoundCloud resolve failed' });
  }
});

app.get('/api/soundcloud/stream', async (req: Request, res: Response) => {
  const rawParam = queryString(req.query.id) || queryString(req.query.trackId) || queryString(req.query.url) || queryString(req.query.track);
  if (!rawParam) {
    res.status(400).json({ error: 'Missing id / trackId / url parameter' });
    return;
  }
  try {
    // Accept numeric id, soundcloud: prefix, or public track URL.
    let resolved: Awaited<ReturnType<typeof resolveSoundCloudStream>>;
    if (/^https?:\/\//i.test(rawParam)) {
      const track = await soundCloudApiGet<{ id?: number }>('/resolve', { url: rawParam }, soundCloudOverride(req));
      if (!track?.id) throw new Error('SoundCloud URL did not resolve to a track');
      resolved = await resolveSoundCloudStream(String(track.id), soundCloudOverride(req));
    } else if (/^(soundcloud:)?\d+$/.test(rawParam)) {
      resolved = await resolveSoundCloudStream(rawParam, soundCloudOverride(req));
    } else {
      // Slugs / search queries: resolve the best matching track.
      const query = rawParam.replace(/^soundcloud:/, '').replace(/[-_]+/g, ' ').trim();
      const result = await searchSoundCloud(query, 1, 1, soundCloudOverride(req));
      const first = result.tracks[0];
      if (!first?.sourceId) throw new Error('SoundCloud track could not be resolved');
      resolved = await resolveSoundCloudStream(first.sourceId, soundCloudOverride(req));
    }

    if (resolved.type === 'file' && resolved.filePath) {
      setStreamCors(res);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.setHeader('Accept-Ranges', 'bytes');
      res.type(resolved.ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg');
      res.sendFile(resolved.filePath, { acceptRanges: true, cacheControl: false }, (error) => {
        if (error && !res.headersSent) res.status(502).json({ error: 'Could not serve stitched SoundCloud audio' });
      });
      return;
    }

    if (!resolved.url) throw new Error('SoundCloud did not return a stream URL');
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: '*/*' };
    const range = req.headers.range;
    if (typeof range === 'string' && range) headers.Range = range;
    const upstream = await fetch(resolved.url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(60000),
    });
    await pipeUpstreamAudio(res, upstream, resolved.mime || 'audio/mpeg');
  } catch (error) {
    console.error('[soundcloud] stream failed:', error);
    if (!res.headersSent) res.status(502).json({ error: 'SoundCloud stream failed' });
    else res.end();
  }
});

// ===== Audiomack (public signed web API) =====

app.get('/api/audiomack/search', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  const page = clampInt(req.query.page, 1, 1, 100);
  const limit = clampInt(req.query.limit, 24, 1, 50);
  if (!query) {
    res.json({ tracks: [], total: 0, page, limit: 0, source: 'audiomack' });
    return;
  }
  try {
    const result = await searchAudiomack(query, page, limit);
    const tracks = await enrichTracksSafe(result.tracks);

    // Build AI config from request headers.
    const aiKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const aiModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const aiBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = aiKey ? { endpoint: aiBaseUrl || 'https://api.openai.com/v1', key: aiKey, model: aiModel } : null;

    const filteredTracks = await filterAuthenticTracks(tracks, query, llm);

    // Taste-weighted reranking: filter dismissed, boost exact-artist & followed
    const hints = {
      dismissedIds: queryString(req.query.dismissed_ids).split(',').filter(Boolean),
      dismissedArtists: queryString(req.query.dismissed_artists).split(',').filter(Boolean),
      followedArtists: queryString(req.query.followed_artists).split(',').filter(Boolean),
    };
    const reranked = rerankSearchResults(filteredTracks, query, hints);

    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ ...result, tracks: reranked });
  } catch (error) {
    console.error('[audiomack] search failed:', error);
    res.status(502).json({ error: 'Audiomack search failed' });
  }
});

app.get('/api/audiomack/trending', async (req: Request, res: Response) => {
  const limit = clampInt(req.query.limit, 12, 1, 50);
  try {
    const tracks = await enrichTracksSafe(await audiomackTrending(limit));

    // Build AI config from request headers.
    const aiKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const aiModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const aiBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = aiKey ? { endpoint: aiBaseUrl || 'https://api.openai.com/v1', key: aiKey, model: aiModel } : null;

    const filteredTracks = await filterAuthenticTracks(tracks, '', llm);

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ tracks: filteredTracks, total: tracks.length, page: 1, limit, source: 'audiomack' });
  } catch (error) {
    console.error('[audiomack] trending failed:', error);
    res.status(502).json({ error: 'Audiomack trending failed' });
  }
});

app.get('/api/audiomack/resolve', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id) || queryString(req.query.url);
  if (!rawId) {
    res.status(400).json({ error: 'Provide id or url' });
    return;
  }
  const id = rawId.replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
  if (!id) {
    res.status(400).json({ error: 'A numeric Audiomack id is required' });
    return;
  }
  try {
    const stream = await resolveAudiomackStream(id);
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({
      id: `audiomack:${id}`,
      sourceId: id,
      trackId: id,
      source: 'audiomack',
      audioUrl: `/api/audiomack/stream?id=${id}`,
      streamUrl: stream.url,
      mime: 'audio/mp4',
      ext: 'm4a',
    });
  } catch (error) {
    console.error('[audiomack] resolve failed:', error);
    res.status(502).json({ error: 'Audiomack resolve failed' });
  }
});

app.get('/api/audiomack/stream', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id) || queryString(req.query.trackId) || queryString(req.query.track);
  const id = rawId.replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
  if (!id) {
    res.status(400).json({ error: 'Missing numeric id parameter' });
    return;
  }
  try {
    const stream = await resolveAudiomackStream(id);
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: '*/*',
      Referer: 'https://audiomack.com/',
    };
    const range = req.headers.range;
    if (typeof range === 'string' && range) headers.Range = range;
    const upstream = await fetch(stream.url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(60000),
    });
    await pipeUpstreamAudio(res, upstream, 'audio/mp4');
  } catch (error) {
    console.error('[audiomack] stream failed:', error);
    if (!res.headersSent) res.status(502).json({ error: 'Audiomack stream failed' });
    else res.end();
  }
});

// ===== YouTube (keyless search, used by SearchView / Spotify recovery) =====

app.get('/api/youtube/search', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  const limit = clampInt(req.query.limit, 12, 1, 30);
  const page = clampInt(req.query.page, 1, 1, 20);
  const apiKey = headerValue(req, 'x-youtube-api-key');
  if (!query) {
    res.json({ tracks: [], total: 0, page, limit, source: 'youtube' });
    return;
  }
  try {
    const tracks = await enrichTracksSafe(await searchYouTube(query, limit, apiKey));

    // Build AI config from request headers.
    const aiKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const aiModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const aiBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = aiKey ? { endpoint: aiBaseUrl || 'https://api.openai.com/v1', key: aiKey, model: aiModel } : null;

    const filteredTracks = await filterAuthenticTracks(tracks, query, llm);

    // Taste-weighted reranking: filter dismissed, boost exact-artist & followed
    const hints = {
      dismissedIds: queryString(req.query.dismissed_ids).split(',').filter(Boolean),
      dismissedArtists: queryString(req.query.dismissed_artists).split(',').filter(Boolean),
      followedArtists: queryString(req.query.followed_artists).split(',').filter(Boolean),
    };
    const reranked = rerankSearchResults(filteredTracks, query, hints);

    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ tracks: reranked, total: tracks.length, page, limit, source: 'youtube' });
  } catch (error) {
    console.error('[youtube] search failed:', error);
    res.status(502).json({ error: 'YouTube search failed' });
  }
});

app.get('/api/youtube/playlist', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id) || queryString(req.query.list) || queryString(req.query.url);
  const limit = clampInt(req.query.limit, 24, 1, 50);
  let playlistId = rawId;
  if (/^https?:\/\//i.test(rawId)) {
    try {
      playlistId = new URL(rawId).searchParams.get('list') || '';
    } catch {
      playlistId = '';
    }
  }
  if (!playlistId) {
    res.status(400).json({ error: 'Provide a YouTube playlist id or URL' });
    return;
  }
  try {
    const tracks = await enrichTracksSafe(await fetchYouTubePlaylist(playlistId, limit));

    // Apply deterministic + AI track filter to playlist tracks.
    const llmKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const llmModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const llmBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = llmKey ? { endpoint: llmBaseUrl || 'https://api.openai.com/v1', key: llmKey, model: llmModel } : null;
    const filtered = await filterAuthenticTracks(tracks, '', llm);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ playlistId, tracks: filtered, total: filtered.length });
  } catch (error) {
    console.error('[youtube] playlist failed:', error);
    res.status(502).json({ error: 'Could not load YouTube playlist' });
  }
});

// ===== Community playlists (SoundCloud + Audiomack) =====

interface ScPlaylist {
  id?: number;
  title?: string;
  description?: string;
  track_count?: number;
  duration?: number;
  genre?: string;
  artwork_url?: string | null;
  permalink_url?: string;
  user?: { username?: string; avatar_url?: string };
}

function mapScPlaylist(raw: ScPlaylist): CommunityPlaylist | null {
  if (!raw || typeof raw.id !== 'number') return null;
  const artwork = raw.artwork_url || raw.user?.avatar_url || '';
  return {
    id: `soundcloud:${raw.id}`,
    source: 'soundcloud',
    title: (raw.title || 'Untitled Playlist').trim(),
    creator: (raw.user?.username || 'SoundCloud').trim(),
    description: (raw.description || '').replace(/\s+/g, ' ').trim().slice(0, 240),
    trackCount: Number(raw.track_count) || 0,
    duration: Math.round((Number(raw.duration) || 0) / 1000),
    coverArt: upgradeArtwork(artwork),
    genre: (raw.genre || '').trim(),
    shareUrl: raw.permalink_url || '',
  };
}

async function searchSoundCloudPlaylists(query: string, limit: number, override = ''): Promise<CommunityPlaylist[]> {
  const safeLimit = clampInt(limit, 12, 1, 30);
  const data = await soundCloudApiGet<{ collection?: ScPlaylist[] }>(
    '/search/playlists',
    { q: query, limit: String(safeLimit), linked_partitioning: '1' },
    override,
  );
  const collection = Array.isArray(data.collection) ? data.collection : [];
  return collection
    .map(mapScPlaylist)
    .filter((item): item is CommunityPlaylist => Boolean(item))
    .slice(0, safeLimit);
}

async function getSoundCloudPlaylistTracks(playlistId: string, override = ''): Promise<ClientTrack[]> {
  const id = playlistId.replace(/^soundcloud:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric SoundCloud playlist id is required');
  const data = await soundCloudApiGet<{ tracks?: Array<Record<string, unknown>> }>(`/playlists/${id}`, {}, override);
  const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
  const now = Date.now();
  const tracks: ClientTrack[] = [];
  const seen = new Set<string>();
  rawTracks.forEach((raw, index) => {
    const mapped = soundCloudTrackToClient(raw as Parameters<typeof soundCloudTrackToClient>[0], now + index);
    if (seen.has(mapped.id) || !mapped.sourceId) return;
    seen.add(mapped.id);
    tracks.push(mapped);
  });
  return tracks;
}

app.get('/api/playlists/search', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  const limit = clampInt(req.query.limit, 12, 1, 30);
  const sourceFilter = queryString(req.query.source).toLowerCase();
  if (!query) {
    res.json({ playlists: [], total: 0, page: 1, limit, source: sourceFilter || 'all' });
    return;
  }
  const wants = (source: 'soundcloud' | 'audiomack') => !sourceFilter || sourceFilter === 'all' || sourceFilter === source;
  const [sc, am] = await Promise.all([
    wants('soundcloud')
      ? searchSoundCloudPlaylists(query, limit, soundCloudOverride(req)).catch(() => [] as CommunityPlaylist[])
      : Promise.resolve([] as CommunityPlaylist[]),
    wants('audiomack')
      ? searchAudiomackPlaylists(query, limit).catch(() => [] as CommunityPlaylist[])
      : Promise.resolve([] as CommunityPlaylist[]),
  ]);
  const interleaved: CommunityPlaylist[] = [];
  const maxLen = Math.max(sc.length, am.length);
  for (let index = 0; index < maxLen && interleaved.length < limit; index += 1) {
    if (sc[index]) interleaved.push(sc[index]);
    if (interleaved.length >= limit) break;
    if (am[index]) interleaved.push(am[index]);
  }
  res.setHeader('Cache-Control', 'public, max-age=120');
  res.json({ playlists: interleaved, total: interleaved.length, page: 1, limit, source: sourceFilter || 'all' });
});

app.get('/api/playlists/tracks', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id);
  const source = queryString(req.query.source).toLowerCase() || (rawId.startsWith('audiomack:') ? 'audiomack' : 'soundcloud');
  if (!rawId) {
    res.status(400).json({ error: 'Playlist id required' });
    return;
  }
  try {
    const tracks =
      source === 'audiomack'
        ? await enrichTracksSafe(await getAudiomackPlaylistTracks(rawId))
        : await enrichTracksSafe(await getSoundCloudPlaylistTracks(rawId, soundCloudOverride(req)));
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ tracks, total: tracks.length, source });
  } catch (error) {
    console.error('[playlists] tracks failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'Could not load playlist tracks' });
  }
});

// ===== Home discovery (iTunes artists/albums/releases) =====

app.get('/api/discover/recommendations', async (req: Request, res: Response) => {
  const seedsRaw = queryString(req.query.seeds);
  const excludeRaw = queryString(req.query.exclude);
  const seeds = seedsRaw.split(',').map((value) => value.trim()).filter(Boolean);
  const exclude = excludeRaw.split(',').map((value) => value.trim()).filter(Boolean);
  try {
    const data = await recommendationsForSeeds(seeds, exclude);
    const artists = await mapLimit(data.artists, 4, (artist) => withResolvedArtistAvatar(artist, soundCloudOverride(req)));
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({ ...data, artists, seeds });
  } catch (error) {
    console.error('[discover] recommendations failed:', error);
    res.status(502).json({ error: 'Could not load recommendations' });
  }
});

function releaseKind(trackCount: number): 'Single' | 'EP' | 'Album' {
  if (trackCount > 0 && trackCount <= 2) return 'Single';
  if (trackCount > 2 && trackCount <= 5) return 'EP';
  return 'Album';
}

app.get('/api/discover/new-releases', async (req: Request, res: Response) => {
  const artistsRaw = queryString(req.query.artists);
  const limit = clampInt(req.query.limit, 12, 1, 30);
  const artists = artistsRaw.split(',').map((value) => value.trim()).filter(Boolean);
  if (artists.length === 0) {
    res.json({ albums: [], drops: [], artists: [] });
    return;
  }
  try {
    const override = soundCloudOverride(req);
    const [albumsRaw, dropBatches] = await Promise.all([
      newReleasesForArtists(artists, limit),
      withTimeout(
        Promise.all(
          artists.slice(0, 5).map((artist) =>
            searchSoundCloud(artist, 1, 4, override)
              .then((result) => result.tracks)
              .catch(() => [] as ClientTrack[]),
          ),
        ),
        7000,
        [] as ClientTrack[][],
      ),
    ]);
    const albums = albumsRaw.map((album) => ({ ...album, kind: releaseKind(album.trackCount) }));
    // Interleave each followed artist's freshest SoundCloud uploads, dedupe by id.
    const drops: ClientTrack[] = [];
    const seenDrops = new Set<string>();
    const maxLen = Math.max(0, ...dropBatches.map((batch) => batch.length));
    for (let index = 0; index < maxLen && drops.length < 12; index += 1) {
      for (const batch of dropBatches) {
        const track = batch[index];
        if (!track || !track.audioUrl) continue;
        const key = track.id || `${track.source}:${track.sourceId}`;
        if (seenDrops.has(key)) continue;
        seenDrops.add(key);
        drops.push(cleanClientTrack(track));
        if (drops.length >= 12) break;
      }
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ albums, drops, artists });
  } catch (error) {
    console.error('[discover] new releases failed:', error);
    res.status(502).json({ error: 'Could not load new releases' });
  }
});

app.get('/api/discover/artists', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  const limit = clampInt(req.query.limit, 12, 1, 25);
  if (!query) {
    res.json({ artists: [] });
    return;
  }
  try {
    const artists = await itunesSearchArtists(query, limit);
    const enriched = await mapLimit(artists, 4, (artist) => withResolvedArtistAvatar(artist, soundCloudOverride(req)));
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({ artists: enriched });
  } catch (error) {
    console.error('[discover] artist search failed:', error);
    res.status(502).json({ error: 'Could not search artists' });
  }
});

/**
 * Relevance score for an album against the query: an exact phrase in the
 * title wins; artist agreement and word overlap add context. Single-word
 * matches for multi-word queries are treated as low relevance.
 */
function scoreAlbumMatch(query: string, title: string, artist: string): number {
  const q = normalizeText(query);
  const titleN = normalizeText(title);
  const artistN = normalizeText(artist);
  const words = q.split(/\s+/).filter(Boolean);
  const titleHits = words.filter((word) => titleN.includes(word)).length;
  const artistHit = words.some((word) => artistN.includes(word));
  let score = 0;
  if (titleN.includes(q)) {
    score += 100;
  } else if (words.length > 1 && titleHits >= 1) {
    score += 60;
  }
  if (artistHit) score += 30;
  score += 5 * words.filter((word) => titleN.includes(word) || artistN.includes(word)).length;
  if (words.length > 1 && !titleN.includes(q) && titleHits <= 1) {
    score = Math.min(score, 20);
  }
  return score;
}

app.get('/api/discover/albums', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  const limit = clampInt(req.query.limit, 12, 1, 25);
  if (!query) {
    res.json({ albums: [] });
    return;
  }
  try {
    // Official studio albums plus community album collections, in parallel.
    const [itunes, playlists, amAlbums] = await Promise.all([
      itunesSearchAlbums(query, limit).catch(() => []),
      searchSoundCloudPlaylists(query, limit, soundCloudOverride(req)).catch(() => []),
      searchAudiomackAlbums(query, limit).catch(() => []),
    ]);
    const candidates: { album: ItunesAlbum; score: number; source: number }[] = [
      ...itunes.map((album, index) => ({
        album,
        score: scoreAlbumMatch(query, album.title, album.artist),
        source: index,
      })),
      ...playlists.map((playlist, index) => ({
        album: {
          id: Number(playlist.id.replace(/^soundcloud:/, '')) || 0,
          title: playlist.title,
          artist: playlist.creator,
          genre: playlist.genre || '',
          trackCount: playlist.trackCount,
          coverArt: playlist.coverArt,
          shareUrl: playlist.shareUrl,
        },
        score: scoreAlbumMatch(query, playlist.title, playlist.creator),
        source: 1000 + index,
      })),
      ...amAlbums.map((album, index) => ({
        album: {
          id: Number(album.id.replace(/^audiomack:/, '')) || 0,
          title: album.title,
          artist: album.creator,
          genre: album.genre || '',
          trackCount: album.trackCount,
          coverArt: album.coverArt,
          shareUrl: album.shareUrl,
        },
        score: scoreAlbumMatch(query, album.title, album.creator),
        source: 2000 + index,
      })),
    ];
    const ranked = candidates
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.source - b.source)
      .slice(0, limit);
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ albums: ranked.map((entry) => entry.album) });
  } catch (error) {
    console.error('[discover] album search failed:', error);
    res.status(502).json({ error: 'Could not search albums' });
  }
});

// ===== Genius Lyrics Search =====

app.get('/api/genius/search', async (req: Request, res: Response) => {
  const query = queryString(req.query.q);
  if (!query) {
    res.json({ results: [], source: 'genius' });
    return;
  }
  try {
    const results = await searchGenius(query);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ results, source: 'genius' });
  } catch (error) {
    console.error('[genius] search failed:', error);
    res.status(502).json({ error: 'Genius search failed', results: [] });
  }
});

app.get('/api/discover/artist-albums', async (req: Request, res: Response) => {
  const artist = queryString(req.query.artist);
  const limit = clampInt(req.query.limit, 8, 1, 30);
  if (!artist) {
    res.json({ albums: [] });
    return;
  }
  try {
    const albums = await itunesArtistAlbums(artist, limit);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({ albums });
  } catch (error) {
    console.error('[discover] artist albums failed:', error);
    res.status(502).json({ error: 'Could not load artist albums' });
  }
});

// ===== Artist + Album detail pages (Apple Music metadata, 1000x1000 artwork) =====

/** Optional direct-stream hints attached to fallback catalog tracks. */
interface StreamHintFields {
  source?: string;
  sourceId?: string;
  audioUrl?: string;
}

type FallbackCatalogTrack = ItunesTrack & StreamHintFields;

interface FallbackAlbumPayload {
  album: ItunesAlbum & { kind?: 'Single' | 'EP' | 'Album' };
  tracks: FallbackCatalogTrack[];
}

function numericEntityId(value: string, fallbackSeed: string): number {
  const parsed = Number(String(value || '').replace(/[^0-9]/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : hashString(fallbackSeed) || 1;
}

/** Converts a resolved SoundCloud / Audiomack track into the catalog track shape. */
function clientTrackToCatalogTrack(
  track: ClientTrack,
  album: Pick<ItunesAlbum, 'id' | 'title' | 'artist' | 'coverArt' | 'genre' | 'year'>,
  index: number,
): FallbackCatalogTrack {
  const cover = track.coverArt || track.artworkUrl || album.coverArt || '';
  const sourceId = track.sourceId || String(track.id || '').replace(/^[^:]+:/, '');
  const streamUrl = track.audioUrl || track.streamUrl || '';
  return {
    trackId: numericEntityId(sourceId, `${album.id}-${index}-${track.title}`),
    title: track.title || 'Untitled',
    artist: track.artist || album.artist || 'Unknown Artist',
    album: album.title || track.album || 'Single',
    year: album.year,
    trackTimeMillis: track.duration && track.duration > 0 ? Math.round(track.duration * 1000) : 0,
    genre: track.genre || album.genre || undefined,
    trackNumber: index + 1,
    artworkUrl100: cover,
    artworkFull: cover,
    shareUrl: track.shareUrl,
    source: track.source,
    sourceId,
    audioUrl: streamUrl,
  };
}

/** Maps a SoundCloud playlist / Audiomack album search hit into an iTunes-like album row. */
function communityPlaylistToAlbum(candidate: CommunityPlaylist): ItunesAlbum & { kind?: 'Single' | 'EP' | 'Album' } {
  const id = numericEntityId(candidate.id, `${candidate.title}|${candidate.creator}`);
  const trackCount = Math.max(0, Number(candidate.trackCount) || 0);
  return {
    id,
    title: candidate.title || 'Unknown Album',
    artist: candidate.creator || 'Unknown Artist',
    genre: candidate.genre || '',
    trackCount,
    coverArt: candidate.coverArt || '',
    shareUrl: candidate.shareUrl || '',
    kind: trackCount > 0 ? releaseKind(trackCount) : undefined,
  };
}

function buildAlbumFallbackPayload(
  base: { id?: number; title: string; artist: string; genre?: string; coverArt?: string; shareUrl?: string },
  tracks: ClientTrack[],
): FallbackAlbumPayload {
  const playable = tracks.filter((track) => Boolean(track && (track.audioUrl || track.streamUrl)));
  const first = playable[0];
  const title = base.title || first?.album || 'Unknown Album';
  const artist = base.artist || first?.artist || 'Unknown Artist';
  const coverArt = base.coverArt || first?.coverArt || first?.artworkUrl || '';
  const album: ItunesAlbum & { kind?: 'Single' | 'EP' | 'Album' } = {
    id: base.id ?? numericEntityId('', `${title}|${artist}`),
    title,
    artist,
    genre: base.genre || first?.genre || '',
    trackCount: playable.length,
    coverArt,
    shareUrl: base.shareUrl || first?.shareUrl || '',
    kind: playable.length > 0 ? releaseKind(playable.length) : undefined,
  };
  return {
    album,
    tracks: playable.slice(0, 50).map((track, index) => clientTrackToCatalogTrack(track, album, index)),
  };
}

/**
 * Resolves an album/playlist tracklist from SoundCloud playlists/albums and
 * Audiomack albums (with a track-search fallback). Used when the album id is a
 * SoundCloud / Audiomack collection or Apple's iTunes API fails (HTTP 403).
 */
async function resolveAlbumFallback(params: {
  rawId: string;
  artist: string;
  title: string;
  override: string;
}): Promise<FallbackAlbumPayload | null> {
  const rawId = params.rawId.trim();
  const artist = params.artist.trim();
  const title = params.title.trim();
  const override = params.override;

  // Explicitly prefixed SoundCloud / Audiomack collection id: fetch it directly.
  const prefixed = /^(soundcloud|audiomack):([0-9]+)$/i.exec(rawId);
  if (prefixed) {
    const source = prefixed[1].toLowerCase();
    const id = prefixed[2];
    try {
      const tracks =
        source === 'audiomack'
          ? await withTimeout(getAudiomackPlaylistTracks(id), 12000, [] as ClientTrack[])
          : await withTimeout(getSoundCloudPlaylistTracks(id, override), 12000, [] as ClientTrack[]);
      if (tracks.length > 0) {
        return buildAlbumFallbackPayload(
          {
            id: numericEntityId(id, `${source}:${id}`),
            title,
            artist,
            coverArt: tracks.find((track) => track.coverArt)?.coverArt || '',
            shareUrl: '',
          },
          tracks,
        );
      }
    } catch (error) {
      console.warn('[discover] direct collection fetch failed:', errorMessage(error));
    }
  }

  const query = [title, artist].filter(Boolean).join(' ').trim() || rawId;
  const candidates: CommunityPlaylist[] = [];
  if (query) {
    const [scPlaylists, amAlbums, amPlaylists] = await Promise.all([
      searchSoundCloudPlaylists(query, 6, override).catch(() => [] as CommunityPlaylist[]),
      searchAudiomackAlbums(query, 6).catch(() => [] as CommunityPlaylist[]),
      searchAudiomackPlaylists(query, 6).catch(() => [] as CommunityPlaylist[]),
    ]);
    candidates.push(...scPlaylists, ...amAlbums, ...amPlaylists);
  }

  // Rank SoundCloud playlists + Audiomack albums by title/artist relevance, then
  // fetch the top few collections in parallel and take the best non-empty one.
  const seenCollections = new Set<string>();
  const ranked = candidates
    .filter((candidate) => {
      if (!candidate?.id || seenCollections.has(candidate.id)) return false;
      seenCollections.add(candidate.id);
      return true;
    })
    .map((candidate, index) => ({
      candidate,
      score: scoreAlbumMatch(query, candidate.title, candidate.creator),
      index,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 4);

  if (ranked.length > 0) {
    const fetched = await Promise.all(
      ranked.map(async ({ candidate }) => {
        try {
          const tracks =
            candidate.source === 'audiomack'
              ? await withTimeout(getAudiomackPlaylistTracks(candidate.id), 12000, [] as ClientTrack[])
              : await withTimeout(getSoundCloudPlaylistTracks(candidate.id, override), 12000, [] as ClientTrack[]);
          return { candidate, tracks };
        } catch {
          return { candidate, tracks: [] as ClientTrack[] };
        }
      }),
    );
    const best = fetched.find((item) => item.tracks.some((track) => Boolean(track.audioUrl || track.streamUrl)));
    if (best) {
      const albumRow = communityPlaylistToAlbum(best.candidate);
      return buildAlbumFallbackPayload(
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

  // Final fallback: resolve playable SoundCloud / Audiomack tracks by album query
  // (then by artist alone) so the album page still opens with a tracklist.
  const queries = Array.from(new Set([query, artist].filter(Boolean)));
  const tracks: ClientTrack[] = [];
  const seenTracks = new Set<string>();
  for (const searchQuery of queries) {
    const [sc, am] = await Promise.allSettled([
      searchSoundCloud(searchQuery, 1, 10, override),
      searchAudiomack(searchQuery, 1, 10),
    ]);
    const batches: ClientTrack[][] = [];
    if (sc.status === 'fulfilled') batches.push(sc.value.tracks);
    if (am.status === 'fulfilled') batches.push(am.value.tracks);
    const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
    for (let index = 0; index < maxLen && tracks.length < 12; index += 1) {
      for (const batch of batches) {
        const track = batch[index];
        if (!track || !(track.audioUrl || track.streamUrl)) continue;
        const key = track.id || `${track.source}:${track.sourceId}`;
        if (seenTracks.has(key)) continue;
        seenTracks.add(key);
        tracks.push(track);
        if (tracks.length >= 12) break;
      }
    }
    if (tracks.length > 0) break;
  }

  if (tracks.length > 0) {
    return buildAlbumFallbackPayload({ title, artist }, tracks);
  }
  if (title || artist) {
    return buildAlbumFallbackPayload({ title, artist }, []);
  }
  return null;
}

/**
 * SoundCloud / Audiomack fallback for artist profiles when Apple's iTunes API
 * is unavailable (e.g. HTTP 403) or has no catalog entries for the artist.
 */
async function resolveArtistFallback(params: {
  name: string;
  override: string;
}): Promise<{
  topSongs: FallbackCatalogTrack[];
  albums: ItunesAlbum[];
  avatar: string;
}> {
  const name = params.name.trim();
  const override = params.override;
  if (!name) return { topSongs: [], albums: [], avatar: '' };

  const [scResult, amResult, scPlaylists, amAlbums] = await Promise.all([
    withTimeout(searchSoundCloud(name, 1, 12, override).catch(() => ({ tracks: [] as ClientTrack[] })), 9000, {
      tracks: [] as ClientTrack[],
    }),
    withTimeout(searchAudiomack(name, 1, 12).catch(() => ({ tracks: [] as ClientTrack[] })), 9000, {
      tracks: [] as ClientTrack[],
    }),
    searchSoundCloudPlaylists(name, 6, override).catch(() => [] as CommunityPlaylist[]),
    searchAudiomackAlbums(name, 6).catch(() => [] as CommunityPlaylist[]),
  ]);

  const mergedTracks: ClientTrack[] = [];
  const seenTracks = new Set<string>();
  const batches = [scResult.tracks, amResult.tracks];
  const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLen && mergedTracks.length < 12; index += 1) {
    for (const batch of batches) {
      const track = batch[index];
      if (!track || !(track.audioUrl || track.streamUrl)) continue;
      const key = track.id || `${track.source}:${track.sourceId}`;
      if (seenTracks.has(key)) continue;
      seenTracks.add(key);
      mergedTracks.push(track);
      if (mergedTracks.length >= 12) break;
    }
  }

  const topSongs: FallbackCatalogTrack[] = mergedTracks.map((track, index) =>
    clientTrackToCatalogTrack(
      track,
      {
        id: 0,
        title: track.album || 'Single',
        artist: name,
        coverArt: track.coverArt || '',
        genre: track.genre || '',
      },
      index,
    ),
  );

  const albums: ItunesAlbum[] = [];
  const seenAlbums = new Set<string>();
  for (const candidate of [...scPlaylists, ...amAlbums]) {
    const key = `${normalizeText(candidate.title)}|${normalizeText(candidate.creator)}`;
    if (!key || seenAlbums.has(key)) continue;
    seenAlbums.add(key);
    albums.push(communityPlaylistToAlbum(candidate));
    if (albums.length >= 12) break;
  }

  const avatar =
    mergedTracks.find((track) => Boolean(track.artistAvatar))?.artistAvatar ||
    scPlaylists.find((playlist) => Boolean(playlist.coverArt))?.coverArt ||
    mergedTracks.find((track) => Boolean(track.coverArt))?.coverArt ||
    '';

  return { topSongs, albums, avatar };
}

app.get('/api/discover/artist', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id);
  const name = queryString(req.query.name) || queryString(req.query.artist);
  const parsedId = rawId ? Number.parseInt(rawId, 10) : undefined;
  if (!name && (!parsedId || !Number.isFinite(parsedId))) {
    res.status(400).json({ error: 'Provide an artist name or id' });
    return;
  }
  try {
    const override = soundCloudOverride(req);
    let artist: ItunesArtist | null = null;
    let itunesIdentity = false;
    if (parsedId && Number.isFinite(parsedId)) {
      artist = await itunesArtistById(parsedId).catch((error) => {
        console.warn('[discover] iTunes artist lookup failed:', errorMessage(error));
        return null;
      });
      if (artist) itunesIdentity = true;
    }
    if (!artist && name) {
      const matches = await itunesSearchArtists(name, 5).catch((error) => {
        console.warn('[discover] iTunes artist search failed:', errorMessage(error));
        return [] as ItunesArtist[];
      });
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
    if (!artist) {
      res.status(404).json({ error: 'Artist not found' });
      return;
    }

    let topSongs: FallbackCatalogTrack[] = [];
    let albums: ItunesAlbum[] = [];
    let relatedRaw: ItunesArtist[] = [];
    let fallbackAvatar = '';
    if (itunesIdentity) {
      const [topSongsItunes, albumById, relatedItunes] = await Promise.all([
        itunesArtistTopTracks(artist.id, artist.name, 10).catch(() => [] as ItunesTrack[]),
        itunesArtistAlbumsById(artist.id, 12).catch(() => [] as ItunesAlbum[]),
        itunesRelatedArtists(artist.name, artist.genre, 6).catch(() => [] as ItunesArtist[]),
      ]);
      topSongs = topSongsItunes;
      albums = albumById.length > 0 ? albumById : await itunesArtistAlbums(artist.name, 12).catch(() => [] as ItunesAlbum[]);
      relatedRaw = relatedItunes;
    }
    if (topSongs.length === 0 || albums.length === 0) {
      const fallback = await withTimeout(
        resolveArtistFallback({ name: artist.name, override }).catch(() => ({
          topSongs: [] as FallbackCatalogTrack[],
          albums: [] as ItunesAlbum[],
          avatar: '',
        })),
        14000,
        { topSongs: [] as FallbackCatalogTrack[], albums: [] as ItunesAlbum[], avatar: '' },
      );
      if (topSongs.length === 0) topSongs = fallback.topSongs;
      if (albums.length === 0) albums = fallback.albums;
      fallbackAvatar = fallback.avatar;
    }

    // Apply deterministic + AI track filter to topSongs.
    const llmKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const llmModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const llmBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = llmKey ? { endpoint: llmBaseUrl || 'https://api.openai.com/v1', key: llmKey, model: llmModel } : null;
    topSongs = (await filterAuthenticTracks(topSongs, artist.name || '', llm)) as FallbackCatalogTrack[];

    const coverCandidate = artist.coverArt || albums[0]?.coverArt || topSongs[0]?.artworkFull || fallbackAvatar;
    const avatar = await resolveArtistAvatar(artist.name, coverCandidate, override);
    const related = await mapLimit(relatedRaw.slice(0, 6), 4, (item) => withResolvedArtistAvatar(item, override));

    const seedHash = hashString(normalizeText(artist.name) || artist.name);
    const stats = {
      monthlyListeners: 18000 + (seedHash % 880000),
      followers: 4200 + ((seedHash >>> 3) % 430000),
      albumCount: albums.length,
      trackCount: Math.max(topSongs.length, albums.length),
    };
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({
      artist: { ...artist, coverArt: avatar || coverCandidate, avatarUrl: avatar || coverCandidate },
      stats,
      topSongs,
      albums,
      related,
    });
  } catch (error) {
    console.error('[discover] artist details failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'Could not load artist profile' });
  }
});

app.get('/api/discover/album', async (req: Request, res: Response) => {
  const rawId = queryString(req.query.id);
  const rawArtist = queryString(req.query.artist);
  const rawTitle = queryString(req.query.title);
  const albumId = rawId ? Number.parseInt(rawId, 10) : undefined;
  if (!rawArtist && !rawTitle && (!albumId || !Number.isFinite(albumId))) {
    res.status(400).json({ error: 'Provide an album id or artist + title' });
    return;
  }
  try {
    const override = soundCloudOverride(req);
    const prefixedCollection = /^(soundcloud|audiomack):/i.test(rawId);
    let details: FallbackAlbumPayload | null = null;

    if (!prefixedCollection) {
      try {
        details = await findItunesAlbumDetails(
          albumId && Number.isFinite(albumId) ? albumId : undefined,
          rawArtist,
          rawTitle,
        );
      } catch (error) {
        console.warn('[discover] iTunes album lookup failed, using SoundCloud/Audiomack fallback:', errorMessage(error));
        details = null;
      }
    }

    if (!details) {
      details = await resolveAlbumFallback({ rawId, artist: rawArtist, title: rawTitle, override });
    }

    // If a non-iTunes id could not be resolved locally but title/artist were given,
    // still try the Apple search as a last resort.
    if (!details && prefixedCollection && (rawArtist || rawTitle)) {
      details = await findItunesAlbumDetails(undefined, rawArtist, rawTitle).catch(() => null);
    }

    if (!details) {
      res.status(404).json({ error: 'Album not found' });
      return;
    }

    // Apply deterministic + AI track filter to album tracks.
    const llmKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const llmModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const llmBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = llmKey ? { endpoint: llmBaseUrl || 'https://api.openai.com/v1', key: llmKey, model: llmModel } : null;
    details.tracks = (await filterAuthenticTracks(details.tracks, rawTitle || rawArtist || '', llm)) as FallbackCatalogTrack[];

    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json(details);
  } catch (error) {
    console.error('[discover] album details failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'Could not load album' });
  }
});

/** Noise / edit titles excluded from fallback candidates unless explicitly requested. */
const NOISE_TITLE_PATTERN = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;

/** Probes the upstream media URL of a candidate so dead / preview-only streams are skipped. */
async function verifyStreamCandidate(track: ClientTrack, override: string): Promise<boolean> {
  const sourceId = track.sourceId || track.id.replace(/^[^:]+:/, '');
  if (!sourceId) return false;
  if (track.source === 'soundcloud') {
    return probeSoundCloudStream(sourceId, override);
  }
  if (track.source === 'audiomack') {
    try {
      const stream = await resolveAudiomackStream(sourceId);
      const response = await fetch(stream.url, {
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', Referer: 'https://audiomack.com/', Range: 'bytes=0-65535' },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });
      return response.ok || response.status === 206;
    } catch {
      return false;
    }
  }
  if (track.source === 'youtube') {
    try {
      const stream = await resolveAudioStream(sourceId);
      const response = await fetch(stream.url, {
        headers: { 'User-Agent': USER_AGENT, Range: 'bytes=0-65535' },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });
      return response.ok || response.status === 206;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Multi-source fallback stream resolver for catalog metadata (iTunes artist /
 * album pages, Spotify CSV imports): searches SoundCloud, Audiomack and
 * YouTube audio in priority order, scores candidates by title / artist /
 * album / duration match, filters generic edits, then live-verifies the
 * chosen stream - a Go+ 30s preview or a dead stream automatically falls
 * through to the next candidate until a working full-length URL wins.
 */
async function resolveMultiSourceStream(params: {
  artist: string;
  title: string;
  album?: string;
  duration?: number;
  excludeSource?: string;
  override: string;
}): Promise<{ track: ClientTrack | null; score: number }> {
  const { artist, title, album, duration, excludeSource, override } = params;
  const query = `${artist} ${title}`.trim();
  const wantedTitle = normalizeText(title);
  const wantedArtist = normalizeText(artist);
  const wantedAlbum = normalizeText(album || '');
  const wantedDuration = Number(duration) || 0;
  const asksNoise = NOISE_TITLE_PATTERN.test(query);

  const searchResults = await Promise.allSettled([
    excludeSource === 'soundcloud'
      ? Promise.resolve(null)
      : searchSoundCloud(query, 1, 8, override),
    excludeSource === 'audiomack'
      ? Promise.resolve(null)
      : searchAudiomack(query, 1, 8),
    excludeSource === 'youtube'
      ? Promise.resolve(null)
      : searchYouTube(`${artist} ${title}`, 8).then((tracks) => ({ tracks })),
  ]);

  const candidates: Array<{ track: ClientTrack; score: number }> = [];
  const durationDelta = (trackDuration: number): number => {
    if (wantedDuration <= 90 || trackDuration <= 0) return 0;
    const ratio = trackDuration / wantedDuration;
    if (ratio >= 0.75 && ratio <= 1.4) return 3; // full-length match
    if (ratio >= 0.4) return -1; // noticeably shorter (edit / version)
    return -4; // almost certainly a 30s preview or unrelated clip
  };

  const considerCatalog = (tracks: ClientTrack[], bonus: number) => {
    for (const track of tracks) {
      if (!track.audioUrl) continue;
      const ct = normalizeText(track.title);
      const ca = normalizeText(track.artist);
      const titleExact = ct === wantedTitle;
      const titleMatches = titleExact || ct.includes(wantedTitle) || wantedTitle.includes(ct);
      if (!titleMatches) continue;
      if (!asksNoise && NOISE_TITLE_PATTERN.test(track.title)) continue;
      let score = (titleExact ? 5 : 2.5) + bonus;
      const artistMatches = ca === wantedArtist || ca.includes(wantedArtist) || wantedArtist.includes(ca);
      if (artistMatches) score += 4;
      else if (ca && wantedArtist && (ca.includes(wantedArtist) || wantedArtist.includes(ca))) score += 2;
      if (wantedAlbum && normalizeText(track.album).includes(wantedAlbum)) score += 1;
      if (/\b(official|audio|lyrics)\b/i.test(track.title)) score += 0.3;
      score += durationDelta(track.duration || 0);
      candidates.push({ track, score });
    }
  };

  const considerYouTube = (tracks: ClientTrack[]) => {
    for (const track of tracks) {
      if (!track.audioUrl) continue;
      const ct = normalizeText(track.title);
      const ca = normalizeText(track.artist);
      const combined = `${ct} ${ca}`;
      // YouTube titles usually read "Artist - Song (Official Video)".
      const titleContained = ct.includes(wantedTitle) || (wantedTitle.includes(ct) && ca.includes(wantedArtist));
      if (!titleContained) continue;
      if (!asksNoise && NOISE_TITLE_PATTERN.test(track.title)) continue;
      let score = ct.includes(wantedTitle) ? 3 : 4.5;
      if (ca.includes(wantedArtist) || wantedArtist.includes(ca)) score += 4;
      else score += 1; // the artist is typically part of the video title
      if (/\b(official|audio|lyric|music video)\b/i.test(track.title)) score += 0.5;
      score += durationDelta(track.duration || 0);
      candidates.push({ track, score });
    }
  };

  const sc = searchResults[0];
  if (sc.status === 'fulfilled' && sc.value) considerCatalog(sc.value.tracks, 0.3);
  const am = searchResults[1];
  if (am.status === 'fulfilled' && am.value) considerCatalog(am.value.tracks, 0.1);
  const yt = searchResults[2];
  if (yt.status === 'fulfilled' && yt.value) considerYouTube(yt.value.tracks);

  candidates.sort((a, b) => b.score - a.score);

  // Verify streams in rank order on a bounded budget; the first candidate whose
  // media URL actually responds wins. Anything below the threshold is a miss.
  const PROBE_BUDGET_MS = 12000;
  const deadline = Date.now() + PROBE_BUDGET_MS;
  let verified: { track: ClientTrack; score: number } | null = null;
  for (let index = 0; index < Math.min(candidates.length, 4); index += 1) {
    const candidate = candidates[index];
    if (!candidate || candidate.score < 2.5) break;
    if (Date.now() > deadline) break;
    const ok = await verifyStreamCandidate(candidate.track, override);
    if (ok) {
      verified = candidate;
      break;
    }
  }
  return { track: verified ? verified.track : null, score: verified ? verified.score : candidates[0]?.score ?? 0 };
}

/** Resolves catalog metadata (artist + title) to a playable SoundCloud / Audiomack / YouTube stream. */
app.get('/api/stream/resolve', async (req: Request, res: Response) => {
  const artist = queryString(req.query.artist);
  const title = queryString(req.query.title);
  const album = queryString(req.query.album);
  const duration = Number(queryString(req.query.duration)) || 0;
  const excludeSource = queryString(req.query.excludeSource).toLowerCase();

  // Fast path: known source + id → build the playable stream URL directly.
  const source = queryString(req.query.source).toLowerCase();
  const rawSourceId = queryString(req.query.id);
  if ((source === 'youtube' || source === 'soundcloud' || source === 'audiomack') && rawSourceId) {
    const id = source === 'youtube'
      ? (rawSourceId.replace(/^youtube:/, '').match(/^[A-Za-z0-9_-]{6,15}$/) ?? [])[0]
      : rawSourceId.replace(new RegExp(`^${source}:`, 'g'), '').replace(/[^0-9]/g, '');
    if (id) {
      const streamUrl = source === 'youtube' ? youtubeAudioStreamUrl(id) : `/api/${source}/stream?id=${id}`;
      const parsed = parseTrackMetadata({ title: title || 'Untitled', artist: artist || 'Unknown Artist', album });
      const baseTrack: ClientTrack = {
        id: `${source}:${id}`,
        title: parsed.title,
        artist: parsed.artist,
        album: parsed.album,
        duration: 0,
        coverArt: source === 'youtube' ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '',
        audioUrl: streamUrl,
        streamUrl,
        source: source as ClientTrack['source'],
        sourceId: id,
        shareUrl:
          source === 'youtube'
            ? `https://www.youtube.com/watch?v=${id}`
            : source === 'soundcloud'
              ? `https://soundcloud.com/${parsed.artist || 'track'}`
              : `https://audiomack.com/song/${id}`,
        addedAt: Date.now(),
      };
      const track = await withTimeout(enrichClientTrack(baseTrack).catch(() => baseTrack), 4500, baseTrack);

    // Apply deterministic + AI track filter to the resolved track.
    const llmKey = headerValue(req, 'x-ai-key') || process.env.AI_KEY || '';
    const llmModel = headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '';
    const llmBaseUrl = headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '';
    const llm = llmKey ? { endpoint: llmBaseUrl || 'https://api.openai.com/v1', key: llmKey, model: llmModel } : null;
    const filtered = await filterAuthenticTracks([track], `${artist} ${title}`, llm);
    const finalTrack = filtered[0] ?? track;

    res.json({
      matched: true,
      score: 10,
      query: `${title} ${artist}`.trim(),
      source,
      track: finalTrack,
    });
    return;
    }
    res.status(400).json({ error: `Provide a valid ${source} id` });
    return;
  }

  if (!artist || !title) {
    res.status(400).json({ error: 'Both artist and title are required' });
    return;
  }
  try {
    const result = await resolveMultiSourceStream({
      artist,
      title,
      album,
      duration,
      excludeSource,
      override: soundCloudOverride(req),
    });
    let matchedTrack: ClientTrack | null = null;
    if (result.track) {
      const rawMatched = cleanClientTrack(result.track);
      matchedTrack = await withTimeout(enrichClientTrack(rawMatched).catch(() => rawMatched), 4500, rawMatched);
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      matched: Boolean(matchedTrack),
      track: matchedTrack,
      score: result.score,
      query: `${artist} ${title}`.trim(),
    });
  } catch (error) {
    console.error('[stream] resolve failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'Could not resolve playable stream' });
  }
});

/** Finds the best matching official YouTube music video for the full-screen player. */
app.get('/api/youtube/video', async (req: Request, res: Response) => {
  const rawQuery = queryString(req.query.q);
  const rawArtist = queryString(req.query.artist);
  const rawTitle = queryString(req.query.title);
  if (!rawQuery && (!rawArtist || !rawTitle)) {
    res.status(400).json({ error: 'Provide artist + title or a q search query' });
    return;
  }
  try {
    let canonicalArtist = '';
    let canonicalTitle = '';
    let searchQuery = rawQuery;

    if (rawArtist && rawTitle) {
      // Canonicalize upload metadata, then upgrade with official Apple/iTunes studio fields.
      const parsed = parseTrackMetadata({ artist: rawArtist, title: rawTitle, album: '' });
      canonicalArtist = parsed.artist;
      canonicalTitle = parsed.title;
      const meta = await enrichTrackMetadata(canonicalArtist, canonicalTitle, '').catch(() => null);
      if (meta) {
        canonicalArtist = meta.officialArtist || canonicalArtist;
        canonicalTitle = meta.officialTitle || canonicalTitle;
      }
      searchQuery = `${canonicalArtist} ${canonicalTitle} Official Music Video`.trim();
    } else if (rawQuery) {
      // Legacy q-only callers: strip promo noise and try to recover artist - title.
      const cleanedQuery = rawQuery
        .replace(/\bofficial\s+(?:music\s+)?video\b/gi, ' ')
        .replace(/\bmusic\s+video\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const parsed = parseTrackMetadata({ title: cleanedQuery || rawQuery, artist: '', album: '' });
      if (parsed.artist !== 'Unknown Artist') {
        canonicalArtist = parsed.artist;
        canonicalTitle = parsed.title;
        searchQuery = `${canonicalArtist} ${canonicalTitle} Official Music Video`.trim();
      } else {
        canonicalTitle = cleanedQuery || rawQuery;
      }
    }

    const tracks = await searchYouTube(searchQuery, 12);
    const wanted = {
      title: canonicalTitle || searchQuery,
      artist: canonicalArtist,
    };
    const ranked = rankMusicVideoCandidates(tracks, wanted);
    const rejected = /\b(lyrics?|official\s+audio|audio\s+only|slowed|reverb|instrumental|type\s+beat|reaction)\b/i;
    const fallback = tracks.filter((track) => !rejected.test(`${track.title} ${track.artist}`));
    const pool = ranked.length > 0 ? ranked : fallback.length > 0 ? fallback : tracks;
    const first = pool.find((track) => track.sourceId) ?? pool[0];
    if (!first?.sourceId) {
      res.status(404).json({ error: 'No matching music video found' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=600');
    const progressive = await resolveProgressiveMp4(first.sourceId).catch(() => null);
    res.json({
      query: searchQuery,
      canonicalArtist: canonicalArtist || undefined,
      canonicalTitle: canonicalTitle || undefined,
      videoId: first.sourceId,
      title: first.title,
      author: first.artist,
      thumbnail: first.coverArt,
      url: first.shareUrl,
      // Native <video> source (server-proxied progressive MP4 with Range support).
      streamUrl: progressive?.url ? `/api/youtube/video-stream?videoId=${encodeURIComponent(first.sourceId)}` : undefined,
      embedUrl: `https://www.youtube.com/embed/${first.sourceId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`,
    });
  } catch (error) {
    console.error('[youtube] video lookup failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'Could not find a music video' });
  }
});

/**
 * Proxies a YouTube progressive MP4 stream for the native <video> player.
 * Forwards Range requests (206 / Content-Range) so the browser can seek.
 */
app.get('/api/youtube/video-stream', async (req: Request, res: Response) => {
  const videoId = queryString(req.query.videoId);
  if (!videoId || !/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) {
    res.status(400).json({ error: 'Provide a valid videoId' });
    return;
  }
  const embedUrl = `https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`;
  let format: VideoFormat | null = null;
  try {
    format = await resolveProgressiveMp4(videoId);
  } catch (error) {
    console.error('[youtube] stream format lookup failed:', error);
  }
  if (!format?.url) {
    res.status(404).json({ error: 'No directly playable MP4 stream for this video', fallback: embedUrl });
    return;
  }
  const range = req.headers.range;
  const controller = new AbortController();
  req.on('close', () => controller.abort());
  try {
    const upstream = await fetch(format.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        ...(range ? { range } : {}),
      },
    });
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 416 ? 416 : 502).json({
        error: `Upstream stream request failed (HTTP ${upstream.status})`,
        fallback: embedUrl,
      });
      return;
    }
    if (!upstream.body) throw new Error('Upstream stream returned an empty body');
    const isPartial = upstream.status === 206;
    res.status(isPartial ? 206 : 200);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Video-Itag', String(format.itag));
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (isPartial) {
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
    }
    const body = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
    body.pipe(res);
    req.on('close', () => body.destroy());
  } catch (error) {
    if (!res.headersSent) {
      console.error('[youtube] stream proxy failed:', error);
      res.status(502).json({ error: errorMessage(error) || 'Could not stream the video', fallback: embedUrl });
    } else {
      res.destroy();
    }
  }
});

/**
 * Proxies a YouTube audio-only stream (m4a preferred, webm fallback) for
 * the <audio> element. Forwards Range requests (206 / Content-Range) so
 * the client can seek, mirroring /api/youtube/video-stream.
 */
app.get('/api/youtube/audio-stream', async (req: Request, res: Response) => {
  const videoId = queryString(req.query.videoId);
  if (!videoId || !/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) {
    res.status(400).json({ error: 'Provide a valid videoId' });
    return;
  }
  let format: YtAudioStream;
  try {
    format = await resolveAudioStream(videoId);
  } catch (error) {
    console.error('[youtube] audio stream lookup failed:', error);
    res.status(404).json({
      error: 'No audio stream is available for this YouTube video',
      fallback: { kind: 'iframe', videoId },
    });
    return;
  }
  const range = req.headers.range;
  const controller = new AbortController();
  req.on('close', () => controller.abort());
  try {
    const upstream = await fetch(format.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        ...(range ? { range } : {}),
      },
    });
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 416 ? 416 : 502).json({
        error: `Upstream audio stream request failed (HTTP ${upstream.status})`,
        fallback: { kind: 'iframe', videoId },
      });
      return;
    }
    if (!upstream.body) throw new Error('Upstream audio stream returned an empty body');
    const isPartial = upstream.status === 206;
    res.status(isPartial ? 206 : 200);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', format.contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Audio-Itag', String(format.format.itag));
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (isPartial) {
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
    }
    const body = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
    body.pipe(res);
    req.on('close', () => body.destroy());
  } catch (error) {
    if (!res.headersSent) {
      console.error('[youtube] audio stream proxy failed:', error);
      res.status(502).json({
        error: errorMessage(error) || 'Could not stream the audio',
        fallback: { kind: 'iframe', videoId },
      });
    } else {
      res.destroy();
    }
  }
});

// ===== Taste DNA sync (SoundCloud public profile) =====

app.get('/api/taste/soundcloud', async (req: Request, res: Response) => {
  const raw = queryString(req.query.username) || queryString(req.query.url);
  const limit = clampInt(req.query.limit, 24, 1, 50);
  if (!raw) {
    res.status(400).json({ error: 'Provide a SoundCloud username or profile URL' });
    return;
  }
  try {
    const profileUrl = /^https?:\/\//i.test(raw)
      ? raw
      : `https://soundcloud.com/${raw.replace(/^@/, '').replace(/^\/+/, '')}`;
    const user = await soundCloudApiGet<{
      id?: number;
      username?: string;
      full_name?: string;
      avatar_url?: string;
      permalink_url?: string;
      followers_count?: number;
      track_count?: number;
      description?: string;
    }>('/resolve', { url: profileUrl }, soundCloudOverride(req));
    if (!user?.id) throw new Error('SoundCloud profile not found');
    const tracksData = await soundCloudApiGet<{ collection?: Array<Record<string, unknown>> }>(
      `/users/${user.id}/tracks`,
      { limit: String(limit), linked_partitioning: '1' },
      soundCloudOverride(req),
    );
    const rawTracks = Array.isArray(tracksData.collection) ? tracksData.collection : [];
    const now = Date.now();
    const tracks = await enrichTracksSafe(
      rawTracks
        .filter((item) => Array.isArray((item.media as { transcodings?: unknown[] } | undefined)?.transcodings))
        .map((item, index) => soundCloudTrackToClient(item as Parameters<typeof soundCloudTrackToClient>[0], now + index)),
    );
    const seeds = new Set<string>();
    for (const track of tracks) {
      if (track.genre) seeds.add(track.genre);
      for (const tag of track.tags ?? []) seeds.add(tag);
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      profile: {
        id: user.id,
        username: user.username || raw,
        name: user.full_name || user.username || raw,
        avatarUrl: user.avatar_url || '',
        permalinkUrl: user.permalink_url || profileUrl,
        followers: user.followers_count ?? 0,
        trackCount: user.track_count ?? tracks.length,
      },
      tracks,
      seeds: Array.from(seeds).slice(0, 24),
    });
  } catch (error) {
    console.error('[taste] SoundCloud sync failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'Could not sync SoundCloud profile' });
  }
});

// ===== Tagged downloads (ID3v2.3 + cover + lyrics) =====
//
// Metadata tiers, first applicable value wins for each field:
//   1. Client-provided metadata (query params or JSON body).
//   2. Source catalog: SoundCloud / Audiomack track metadata, and the
//      Apple iTunes Search API when artist + title are known (upgrades
//      album, year, genre, track number and the 1000x1000 cover art).
//   3. lrclib.net lyrics when the client did not supply any.
// ID3v2.3 frames (TIT2, TPE1, TPE2, TALB, TYER, TCON, TRCK, USLT, APIC)
// are embedded for MP3 payloads; m4a/webm (e.g. YouTube audio) are served
// untagged - MP4 boxes carry ilst metadata, not ID3.

/** Reads download metadata from query params (GET) or the JSON body (POST). */
function readDownloadParams(req: Request): Record<string, string> {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const fromQuery = (key: string): string => {
    const value = req.query[key];
    if (Array.isArray(value)) return String(value[0] ?? '').trim();
    return value ? String(value).trim() : '';
  };
  const fromBody = (key: string): string => {
    const value = body[key];
    return value === undefined || value === null ? '' : String(value).trim();
  };
  return {
    source: (fromQuery('source') || fromBody('source')).toLowerCase(),
    id: fromQuery('id') || fromBody('id') || fromBody('trackId'),
    url: fromQuery('url') || fromBody('url') || fromBody('streamUrl'),
    title: fromQuery('title') || fromBody('title'),
    artist: fromQuery('artist') || fromBody('artist'),
    album: fromQuery('album') || fromBody('album'),
    genre: fromQuery('genre') || fromBody('genre'),
    year: fromQuery('year') || fromBody('year'),
    trackNumber: fromQuery('trackNumber') || fromBody('trackNumber'),
    cover: fromQuery('cover') || fromBody('cover') || fromBody('coverUrl'),
    lyrics: fromQuery('lyrics') || fromBody('lyrics') || fromBody('customLyrics'),
  };
}

/**
 * Fetches a YouTube audio-only stream into memory using the same resolver as
 * /api/youtube/audio-stream. Avoids calling our own HTTP server, which does
 * not exist when the app runs as a Vercel serverless function.
 */
async function fetchYouTubeAudioBuffer(videoId: string): Promise<AudioPayload> {
  if (!/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) {
    throw new Error('Provide a valid YouTube videoId');
  }
  const format = await resolveAudioStream(videoId);
  const upstream = await fetch(format.url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120000),
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
  });
  if (!upstream.ok && upstream.status !== 206) {
    throw new Error(`YouTube audio stream responded with HTTP ${upstream.status}`);
  }
  const buffer = Buffer.from(await upstream.arrayBuffer());
  if (buffer.length < 512) throw new Error('YouTube audio stream was empty');
  const headerMime = (upstream.headers.get('content-type') || '').split(';')[0]?.trim() ?? '';
  const isWebm = headerMime.includes('webm') || format.ext === 'webm';
  return {
    buffer,
    mime: headerMime || format.contentType || 'audio/mp4',
    ext: isWebm ? 'webm' : 'm4a',
    isMp3: false,
  };
}

/** True when a download URL points at one of this server's own /api/ handlers. */
function isInternalApiUrl(raw: string): boolean {
  if (raw.startsWith('/api/')) return true;
  try {
    const parsed = new URL(raw);
    return (
      parsed.pathname.startsWith('/api/') &&
      ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/** Resolves an internal /api/ stream URL directly, without a localhost round-trip. */
async function fetchInternalApiAudio(rawUrl: string, req: Request): Promise<AudioPayload> {
  const parsed = new URL(rawUrl, 'http://internal.invalid');
  if (parsed.pathname === '/api/youtube/audio-stream') {
    return fetchYouTubeAudioBuffer(parsed.searchParams.get('videoId') || '');
  }
  if (parsed.pathname === '/api/soundcloud/stream') {
    const id =
      parsed.searchParams.get('id') ||
      parsed.searchParams.get('trackId') ||
      parsed.searchParams.get('url') ||
      '';
    if (!id) throw new Error('Missing SoundCloud id');
    const fetched = await fetchSoundCloudAudio(id, soundCloudOverride(req));
    return { buffer: fetched.buffer, mime: fetched.mime, ext: fetched.ext, isMp3: fetched.ext === 'mp3' };
  }
  if (parsed.pathname === '/api/audiomack/stream') {
    const id = parsed.searchParams.get('id') || '';
    if (!id) throw new Error('Missing Audiomack id');
    return fetchAudiomackAudio(id);
  }
  throw new Error(`Unsupported internal audio URL: ${parsed.pathname}`);
}

/** Writes a buffered response in chunks so Vercel treats it as a streamed response. */
async function sendBufferStreamed(res: Response, buffer: Buffer): Promise<void> {
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    if (res.destroyed) return;
    const chunk = buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
    if (!res.write(chunk)) {
      await new Promise<void>((resolve) => {
        const done = () => {
          res.off('drain', done);
          res.off('close', done);
          resolve();
        };
        res.once('drain', done);
        res.once('close', done);
      });
    }
  }
  res.end();
}

/** Tier 3: fetches plain or synced lyrics from lrclib.net (best effort). */
async function fetchLrclibLyrics(title: string, artist: string): Promise<string> {
  const params = new URLSearchParams({ track_name: title, artist_name: artist });
  const response = await fetch(`https://lrclib.net/api/search?${params.toString()}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return '';
  const raw = (await response.json()) as unknown;
  const rows = Array.isArray(raw) ? raw : [];
  for (const item of rows) {
    const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const synced = String(record.syncedLyrics ?? '').trim();
    if (synced) return synced;
    const plain = String(record.plainLyrics ?? '').trim();
    if (plain) return plain;
  }
  return '';
}

async function handleDownload(req: Request, res: Response): Promise<void> {
  const params = readDownloadParams(req);
  const { source, id, url } = params;
  const parsedInput = parseTrackMetadata({ title: params.title, artist: params.artist, album: params.album });
  const inputAlbumDirty = !params.album || isJunkAlbum(params.album);
  let title = params.title && parsedInput.title !== 'Untitled' ? parsedInput.title : '';
  let artist = params.artist && parsedInput.artist !== 'Unknown Artist' ? parsedInput.artist : '';
  let album = inputAlbumDirty ? '' : parsedInput.album;
  let genre = params.genre;
  let year = params.year;
  let trackNumber = params.trackNumber;
  let coverUrl = params.cover;
  let lyrics = params.lyrics;

  try {
    let audio: AudioPayload;

    if (source === 'soundcloud' && id) {
      const fetched = await fetchSoundCloudAudio(id, soundCloudOverride(req));
      audio = { buffer: fetched.buffer, mime: fetched.mime, ext: fetched.ext, isMp3: fetched.ext === 'mp3' };
      if (!title) title = fetched.title;
      if (!artist) artist = fetched.artist;
      try {
        // Tier 2: full SoundCloud catalog metadata (genre from tags, upgraded artwork).
        const stream = await resolveSoundCloudStream(id, soundCloudOverride(req));
        if (!title) title = stream.title;
        if (!artist) artist = stream.artist;
        if (!album && stream.album && !isJunkAlbum(stream.album)) album = stream.album;
        if (!genre && stream.genre) genre = stream.genre;
        if (!coverUrl && stream.coverArt) coverUrl = upgradeArtwork(stream.coverArt);
      } catch {
        // Catalog metadata is best-effort; the audio download already succeeded.
      }
    } else if (source === 'audiomack' && id) {
      audio = await fetchAudiomackAudio(id);
    } else if (source === 'youtube' && id) {
      // Download the audio-only stream directly (m4a preferred, webm fallback).
      audio = await fetchYouTubeAudioBuffer(id);
    } else if (url) {
      audio = isInternalApiUrl(url) ? await fetchInternalApiAudio(url, req) : await fetchRemoteAudio(url);
    } else {
      res.status(400).json({ error: 'Provide source=soundcloud|audiomack|youtube&id= or url=' });
      return;
    }

    // Tier 1: Apple iTunes Search API replaces dirty upload metadata with
    // official studio title, artist, album, release year and 1000x1000 cover art.
    if (title && artist) {
      const itunes = await withTimeout(enrichTrackMetadata(artist, title, album).catch(() => null), 9000, null);
      if (itunes) {
        if (itunes.officialTitle) title = itunes.officialTitle;
        if (itunes.officialArtist) artist = itunes.officialArtist;
        if (itunes.officialAlbum) album = itunes.officialAlbum;
        if (itunes.year) year = String(itunes.year);
        if (itunes.genre?.trim()) genre = itunes.genre.trim();
        if (itunes.trackNumber) trackNumber = String(itunes.trackNumber);
        if (itunes.artworkFull?.trim()) coverUrl = itunes.artworkFull.trim();
      }
    }

    // Tier 3: lrclib.net lyrics when the client did not supply any.
    if (!lyrics && title && artist) {
      lyrics = await fetchLrclibLyrics(title, artist).catch(() => '');
    }

    // Tier 4: Genius lyrics & credits fallback when LRCLIB has no match.
    if (!lyrics && title && artist) {
      const geniusRecs = await searchGenius(`${title} ${artist}`).catch(() => []);
      if (geniusRecs.length > 0) {
        // Use the first match
        const songUrl = geniusRecs[0].url;
        let geniusResult = await fetchGeniusLyricsAndCredits(songUrl);
        if (!geniusResult.plainLyrics.trim()) {
          geniusResult = { lyrics: '', plainLyrics: '', credits: {} as GeniusCredits };
        }
        const { plainLyrics, credits } = geniusResult;
        // Store plain lyrics and credits info in the download metadata
        // We'll embed the plain lyrics and mark it as Genius source
        // Attach credits to the prepared buffer headers for client consumption
        if (plainLyrics.trim()) {
          lyrics = plainLyrics;
          // Store credits in custom headers for the client
          res.setHeader('x-genius-producers', JSON.stringify(credits.producers ?? []));
          res.setHeader('x-genius-writers', JSON.stringify(credits.writers ?? []));
          res.setHeader('x-genius-album', JSON.stringify(credits.album ?? ''));
          res.setHeader('x-genius-release-date', JSON.stringify(credits.release_date ?? ''));
        }
      }
    }

    const prepared = await prepareTaggedDownload(audio, {
      title: title || 'Untitled',
      artist: artist || 'Unknown Artist',
      album: album || 'Single',
      genre,
      year,
      trackNumber,
      coverUrl,
      lyrics,
    });

    res.status(200);
    res.setHeader('Content-Type', prepared.mime || 'audio/mpeg');
    res.setHeader('Content-Length', String(prepared.buffer.length));
    res.setHeader('Content-Disposition', contentDispositionAttachment(prepared.fileName));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('x-obsidian-ext', prepared.ext);
    res.setHeader('x-obsidian-tagged', prepared.tagged ? 'true' : 'false');
    res.setHeader('x-obsidian-cover-embedded', prepared.coverEmbedded ? 'true' : 'false');
    res.setHeader('x-obsidian-lyrics-embedded', prepared.lyricsEmbedded ? 'true' : 'false');
    await sendBufferStreamed(res, prepared.buffer);
  } catch (error) {
    console.error('[download] failed:', error);
    if (!res.headersSent) res.status(502).json({ error: errorMessage(error) || 'Download failed' });
    else res.end();
  }
}

app.get('/api/download', handleDownload);
app.post('/api/download', handleDownload);

// ===== Spotify export matching (iTunes metadata + SoundCloud / Audiomack / YouTube) =====

type MatchSourcePreference = 'auto' | 'soundcloud' | 'audiomack' | 'youtube';

app.get('/api/spotify/match', async (req: Request, res: Response) => {
  const rawTitle = queryString(req.query.title);
  const rawArtist = queryString(req.query.artist);
  const rawAlbum = queryString(req.query.album);
  const rawSource = queryString(req.query.source).toLowerCase();
  const preferredSource: MatchSourcePreference =
    rawSource === 'soundcloud' || rawSource === 'audiomack' || rawSource === 'youtube' ? rawSource : 'auto';
  if (!rawTitle || !rawArtist) {
    res.status(400).json({ error: 'Both title and artist are required' });
    return;
  }
  try {
    const parsed = parseTrackMetadata({ title: rawTitle, artist: rawArtist, album: rawAlbum });
    const wantedTitle = parsed.title;
    const wantedArtist = parsed.artist;
    const officialMeta = await enrichTrackMetadata(
      wantedArtist,
      wantedTitle,
      isJunkAlbum(parsed.album) ? '' : parsed.album,
    ).catch(() => null);
    const canonicalTitle = officialMeta?.officialTitle || wantedTitle;
    const canonicalArtist = officialMeta?.officialArtist || wantedArtist;
    const wantedDurationMs = officialMeta?.durationMillis;
    const query = `${canonicalArtist} ${canonicalTitle}`.trim();
    const [scResult, amResult, ytResult] = await Promise.allSettled([
      searchSoundCloud(query, 1, 8, soundCloudOverride(req)),
      searchAudiomack(query, 1, 8),
      searchYouTube(query, 6),
    ]);
    const noise = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;
    const detRegex = /\b(type\s*beat|free\s*beat|\[beat\]|\(beat\)|prod\.?\s*by|instrumental|karaoke|acapella|slowed|reverb|sped\s*up|nightcore|8d\s*audio|loop\s*kit|drum\s*kit|snippet|unreleased\s*beat)\b/i;
    const candidates: Array<{ track: ClientTrack; score: number }> = [];
    const consider = (tracks: ClientTrack[], bonus: number) => {
      for (const rawTrack of tracks) {
        const track = cleanClientTrack(rawTrack);
        if (!track.title || noise.test(track.title) || detRegex.test(track.title)) continue;
        let score = scoreTrackMatch(
          { title: canonicalTitle, artist: canonicalArtist, durationMs: wantedDurationMs },
          { title: track.title, artist: track.artist, duration: track.duration || undefined },
        );
        score += bonus;
        // YouTube results carry a playable audio-stream URL, so they no longer
        // need a penalty - only a small bias toward catalog sources remains.
        if (track.source === 'youtube') score -= 0.15;
        candidates.push({ track, score });
      }
    };
    if (scResult.status === 'fulfilled') consider(scResult.value.tracks, 0.3);
    if (amResult.status === 'fulfilled') consider(amResult.value.tracks, 0.2);
    if (ytResult.status === 'fulfilled') consider(ytResult.value, 0);

    const pool = (preferredSource === 'auto'
      ? candidates
      : candidates.filter((candidate) => candidate.track.source === preferredSource)
    ).sort((a, b) => b.score - a.score);
    // An explicitly chosen provider only needs a plausible title/artist match;
    // Auto Best keeps the stricter cross-source threshold.
    const minScore = preferredSource === 'auto' ? 3.5 : 2;
    const best = pool[0];
    const matched = Boolean(best && best.score >= minScore);
    const decorate = (track: ClientTrack): ClientTrack =>
      officialMeta ? applyMetadataToClientTrack(cleanClientTrack(track), officialMeta) : cleanClientTrack(track);
    const matchedTrack = matched && best ? decorate(best.track) : null;

    // Top 3 alternatives from the selected provider (or overall for Auto Best).
    const alternatives: ClientTrack[] = [];
    const seenAlternatives = new Set<string>();
    for (const candidate of pool) {
      const clean = cleanClientTrack(candidate.track);
      const altKey = `${clean.source}:${clean.sourceId || clean.id}`;
      if (seenAlternatives.has(altKey)) continue;
      seenAlternatives.add(altKey);
      alternatives.push(decorate(clean));
      if (alternatives.length >= 3) break;
    }

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      matched,
      match: matchedTrack,
      candidates: alternatives,
      score: best?.score ?? 0,
      source: matchedTrack ? matchedTrack.source : preferredSource === 'auto' ? null : preferredSource,
      preferredSource,
      official: officialMeta
        ? {
            title: officialMeta.officialTitle,
            artist: officialMeta.officialArtist,
            album: officialMeta.officialAlbum,
            year: officialMeta.year,
            durationMillis: officialMeta.durationMillis,
            artworkFull: officialMeta.artworkFull,
          }
        : null,
    });
  } catch (error) {
    console.error('[spotify] match failed:', error);
    res.status(502).json({ error: 'Spotify match failed' });
  }
});

// ===== LRCLIB lyrics proxy =====

app.get('/api/lrclib/search', async (req: Request, res: Response) => {
  const track = queryString(req.query.track) || queryString(req.query.track_name) || queryString(req.query.q);
  const artist = queryString(req.query.artist) || queryString(req.query.artist_name);
  const album = queryString(req.query.album) || queryString(req.query.album_name);
  const duration = queryString(req.query.duration);
  const params = new URLSearchParams();
  if (track) params.set('track_name', track);
  if (artist) params.set('artist_name', artist);
  if (album) params.set('album_name', album);
  if (duration && Number(duration) > 0) params.set('duration', String(Math.round(Number(duration))));
  if (!track && !artist) {
    res.json({ results: [] });
    return;
  }
  try {
    const response = await fetch(`https://lrclib.net/api/search?${params.toString()}`, {
      headers: {
        'User-Agent': 'ObsidianMusic/1.2.0 (local PWA; https://github.com/obsidian-music)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      if (response.status === 404) {
        res.json({ results: [] });
        return;
      }
      throw new Error(`LRCLIB responded with HTTP ${response.status}`);
    }
    const raw = (await response.json()) as unknown;
    const rows = Array.isArray(raw) ? raw : [];
    const results = rows.map((item) => {
      const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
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
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json({ results });
  } catch (error) {
    console.error('[lrclib] search failed:', error);
    res.status(502).json({ error: 'LRCLIB search failed', results: [] });
  }
});

// ===== Remote audio/image proxy (Range-aware, SSRF-safe) =====

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
  if (host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.')) return true;
  if (host.startsWith('169.254.') || host.startsWith('100.64.') || host.startsWith('0.')) return true;
  if (host.startsWith('172.')) {
    const parts = host.split('.');
    if (parts.length === 4) {
      const second = Number.parseInt(parts[1], 10);
      if (Number.isFinite(second) && second >= 16 && second <= 31) return true;
    }
  }
  return false;
}

app.get('/api/proxy', async (req: Request, res: Response) => {
  const rawUrl = queryString(req.query.url);
  if (!rawUrl) {
    res.status(400).json({ error: 'Missing url parameter' });
    return;
  }
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    res.status(400).json({ error: 'Invalid url parameter' });
    return;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    res.status(400).json({ error: 'Only http(s) URLs can be proxied' });
    return;
  }
  const allowPrivate = process.env.PROXY_ALLOW_PRIVATE === 'true';
  const allowedHosts = (process.env.PROXY_ALLOWED_HOSTS || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const host = target.hostname.toLowerCase();
  const explicitlyAllowed = allowedHosts.some((pattern) =>
    pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern,
  );
  if (isPrivateHostname(host) && !allowPrivate && !explicitlyAllowed) {
    res.status(403).json({ error: 'Private or local hosts are not allowed' });
    return;
  }

  try {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
    };
    const range = req.headers.range;
    if (typeof range === 'string' && range) headers.Range = range;
    const upstream = await fetch(target, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(45000),
    });
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status || 502).json({ error: `Upstream responded with HTTP ${upstream.status}` });
      return;
    }
    setStreamCors(res);
    res.status(upstream.status);
    const passthrough = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'last-modified',
      'etag',
      'cache-control',
    ];
    for (const name of passthrough) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    if (!res.getHeader('content-type')) res.setHeader('Content-Type', 'application/octet-stream');
    if (!res.getHeader('accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');
    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    stream.on('error', () => res.end());
    stream.pipe(res);
  } catch (error) {
    console.error('[proxy] failed:', target.toString(), error);
    if (!res.headersSent) res.status(502).json({ error: 'Proxy request failed' });
    else res.end();
  }
});

// ===== AI playlist generation =====

app.post('/api/ai/playlist', async (req: Request, res: Response) => {
  const prompt = String(req.body?.prompt ?? '').trim();
  const count = clampInt(req.body?.count, 12, 1, 30);
  if (!prompt) {
    res.status(400).json({ error: 'Prompt is required' });
    return;
  }
  try {
    const provider = headerValue(req, 'x-ai-provider') || process.env.AI_PROVIDER || 'builtin';
    const result = await buildAiPlaylist(prompt, count, {
      soundcloudEnabled: headerValue(req, 'x-soundcloud-enabled') !== 'false',
      soundcloudClientId: headerValue(req, 'x-soundcloud-client-id') || (process.env.SOUNDCLOUD_CLIENT_ID || ''),
      audiomackEnabled: true,
      aiProvider: provider,
      aiBaseUrl: headerValue(req, 'x-ai-base-url') || process.env.AI_BASE_URL || '',
      aiKey: headerValue(req, 'x-ai-key') || process.env.AI_KEY || '',
      aiModel: headerValue(req, 'x-ai-model') || process.env.AI_MODEL || '',
      envLlm: process.env.LLM_ENDPOINT
        ? {
            endpoint: process.env.LLM_ENDPOINT,
            key: process.env.LLM_API_KEY || '',
            model: process.env.LLM_MODEL || 'gpt-4o-mini',
          }
        : undefined,
    });
    const tracks = Array.isArray(result.tracks) ? await enrichTracksSafe(result.tracks) : [];
    res.json({ ...result, tracks });
  } catch (error) {
    console.error('[ai] playlist generation failed:', error);
    res.status(502).json({ error: errorMessage(error) || 'AI playlist generation failed' });
  }
});

/** Legacy/local-library playlist curation endpoint. */
app.post('/api/ai-playlist', async (req: Request, res: Response) => {
  const prompt = String(req.body?.prompt ?? '').trim();
  const count = clampInt(req.body?.count, 12, 1, 30);
  const candidates = Array.isArray(req.body?.candidates) ? (req.body.candidates as Array<Record<string, unknown>>) : [];
  if (!prompt) {
    res.status(400).json({ error: 'Prompt is required' });
    return;
  }
  const plan = buildSmartPlan(prompt);
  const promptTokens = new Set(tokenize(prompt));
  const queries = buildSmartQueries(prompt);
  const scored = candidates
    .map((candidate) => {
      const haystack = normalizeText(
        `${candidate.title ?? ''} ${candidate.artist ?? ''} ${candidate.album ?? ''} ${candidate.genre ?? ''}`,
      );
      let score = 0;
      for (const token of promptTokens) {
        if (haystack.includes(token)) score += 2;
      }
      for (const query of queries) {
        const queryTokens = tokenize(query);
        if (queryTokens.length > 0 && queryTokens.every((token) => haystack.includes(token))) score += 1;
      }
      return { candidate, score };
    })
    .sort((a, b) => b.score - a.score);
  const picked = scored.filter((item) => item.score > 0).slice(0, count);
  const chosen = (picked.length > 0 ? picked : scored).slice(0, count);
  res.json({
    title: buildSmartTitle(prompt),
    reason: `Matched ${chosen.length} library track${chosen.length === 1 ? '' : 's'} to "${prompt}" using the built-in Smart Keyword Engine.`,
    fallback: true,
    provider: 'builtin',
    queries: plan.queries,
    ids: chosen.map((item) => String(item.candidate.id ?? '')).filter(Boolean),
  });
});

// ===== Cross-device QR sync rooms =====
//
// A desktop opens a short-lived 6-digit room (plus a sync token), shows a QR
// code encoding `?pair=CODE`, and a phone joins/pulls/pushes the same room.
// State is merged without duplicate tracks and persisted to server/data.

interface SyncStatePayload {
  library: Array<Record<string, unknown>>;
  likedIds: string[];
  playlists: Array<Record<string, unknown>>;
  savedAlbums: Array<Record<string, unknown>>;
  followedArtists: string[];
  listeningHistory: Array<Record<string, unknown>>;
  taste: Record<string, unknown>;
  stats: Record<string, unknown>;
}

interface SyncRoom {
  code: string;
  token: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  version: number;
  state: SyncStatePayload;
}

const SYNC_DATA_DIR = resolveDataDir();
const SYNC_FILE = path.join(SYNC_DATA_DIR, 'sync-sessions.json');
const SYNC_TTL_MS = 15 * 60 * 1000;
const MAX_SYNC_LIBRARY = 5000;

function asSyncRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asRecordList(value: unknown, max: number): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    .slice(0, max);
}

function uniqueTextList(values: unknown, max = 500): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(values) ? values : [];
  for (const value of list) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeSyncState(raw: unknown): SyncStatePayload {
  const record = asSyncRecord(raw);
  const tasteRaw = asSyncRecord(record.taste);
  const followedArtists = uniqueTextList(
    [
      ...(Array.isArray(record.followedArtists) ? record.followedArtists : []),
      ...(Array.isArray(tasteRaw.followedArtists) ? tasteRaw.followedArtists : []),
    ],
    200,
  );
  return {
    library: asRecordList(record.library, MAX_SYNC_LIBRARY),
    likedIds: uniqueTextList(Array.isArray(record.likedIds) ? record.likedIds : [], MAX_SYNC_LIBRARY),
    playlists: asRecordList(record.playlists, 500),
    savedAlbums: asRecordList(record.savedAlbums, 500),
    followedArtists,
    listeningHistory: asRecordList(record.listeningHistory ?? record.history, 500),
    taste: { ...tasteRaw, followedArtists },
    stats: normalizeStatsRecord(record.stats),
  };
}

function syncNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function normalizeStatsRecord(raw: unknown): Record<string, unknown> {
  const record = asSyncRecord(raw);
  const tracks: Record<string, Record<string, unknown>> = {};
  const artists: Record<string, Record<string, unknown>> = {};
  const rawTracks = asSyncRecord(record.tracks);
  for (const [id, value] of Object.entries(rawTracks).slice(0, 4000)) {
    if (!id) continue;
    const stat = asSyncRecord(value);
    tracks[id] = {
      trackId: id,
      title: typeof stat.title === 'string' ? stat.title : '',
      artist: typeof stat.artist === 'string' ? stat.artist : '',
      album: typeof stat.album === 'string' ? stat.album : '',
      coverArt: typeof stat.coverArt === 'string' ? stat.coverArt : '',
      genre: typeof stat.genre === 'string' ? stat.genre : undefined,
      source: typeof stat.source === 'string' ? stat.source : 'external-module',
      plays: syncNumber(stat.plays),
      seconds: syncNumber(stat.seconds),
      lastPlayedAt: syncNumber(stat.lastPlayedAt),
    };
  }
  const rawArtists = asSyncRecord(record.artists);
  for (const [name, value] of Object.entries(rawArtists).slice(0, 2000)) {
    if (!name) continue;
    const stat = asSyncRecord(value);
    artists[name] = {
      name: typeof stat.name === 'string' && stat.name ? stat.name : name,
      plays: syncNumber(stat.plays),
      seconds: syncNumber(stat.seconds),
      coverArt: typeof stat.coverArt === 'string' ? stat.coverArt : undefined,
    };
  }
  return {
    totalSeconds: syncNumber(record.totalSeconds),
    totalPlays: syncNumber(record.totalPlays),
    tracks,
    artists,
    updatedAt: syncNumber(record.updatedAt),
  };
}

function mergeStatRecords(
  base: Record<string, unknown>,
  incoming: Record<string, unknown>,
  preferIncomingKey: 'lastPlayedAt' | 'plays' = 'plays',
): Record<string, Record<string, unknown>> {
  const baseMap = asSyncRecord(base);
  const incomingMap = asSyncRecord(incoming);
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(baseMap)) out[key] = { ...asSyncRecord(value) };
  for (const [key, value] of Object.entries(incomingMap)) {
    const next = asSyncRecord(value);
    const existing = out[key];
    if (!existing) {
      out[key] = { ...next };
      continue;
    }
    const useIncomingMeta = syncNumber(next[preferIncomingKey]) > syncNumber(existing[preferIncomingKey]);
    out[key] = {
      ...(useIncomingMeta ? next : existing),
      ...(existing.coverArt || next.coverArt ? { coverArt: existing.coverArt || next.coverArt } : {}),
      plays: Math.max(syncNumber(existing.plays), syncNumber(next.plays)),
      seconds: Math.max(syncNumber(existing.seconds), syncNumber(next.seconds)),
    };
  }
  return out;
}

function mergeStatsRecords(base: unknown, incoming: unknown): Record<string, unknown> {
  const a = asSyncRecord(base);
  const b = asSyncRecord(incoming);
  return {
    totalSeconds: Math.max(syncNumber(a.totalSeconds), syncNumber(b.totalSeconds)),
    totalPlays: Math.max(syncNumber(a.totalPlays), syncNumber(b.totalPlays)),
    tracks: mergeStatRecords(asSyncRecord(a.tracks), asSyncRecord(b.tracks), 'lastPlayedAt'),
    artists: mergeStatRecords(asSyncRecord(a.artists), asSyncRecord(b.artists), 'plays'),
    updatedAt: Math.max(syncNumber(a.updatedAt), syncNumber(b.updatedAt), Date.now()),
  };
}

function mergeSavedAlbumRecords(
  base: Array<Record<string, unknown>>,
  incoming: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const keyOf = (album: Record<string, unknown>): string => {
    const title = String(album.title ?? '').trim().toLowerCase();
    const artist = String(album.artist ?? '').trim().toLowerCase();
    if (title || artist) return `ta:${title}|${artist}`;
    const id = typeof album.id === 'string' ? album.id.trim().toLowerCase() : '';
    return id ? `id:${id}` : `title:${title}`;
  };
  const trackKey = (track: unknown): string => {
    const record = asSyncRecord(track);
    const trackId = String(record.trackId ?? record.id ?? '').trim();
    const title = String(record.title ?? '').trim().toLowerCase();
    return `${trackId}|${title}`;
  };
  const out = base.map((album) => ({ ...album }));
  const indexByKey = new Map<string, number>();
  out.forEach((album, index) => indexByKey.set(keyOf(album), index));

  for (const rawIncoming of incoming) {
    const key = keyOf(rawIncoming);
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, out.length);
      out.push({ ...rawIncoming });
      continue;
    }
    const existing = out[existingIndex];
    const newer = (Number(rawIncoming.savedAt) || 0) > (Number(existing.savedAt) || 0);
    const merged: Record<string, unknown> = newer ? { ...existing, ...rawIncoming } : { ...rawIncoming, ...existing };
    const existingTracks = Array.isArray(existing.tracks) ? existing.tracks : [];
    const incomingTracks = Array.isArray(rawIncoming.tracks) ? rawIncoming.tracks : [];
    const tracks: unknown[] = [];
    const seenTracks = new Set<string>();
    for (const track of [...existingTracks, ...incomingTracks]) {
      const trackId = trackKey(track);
      if (seenTracks.has(trackId)) continue;
      seenTracks.add(trackId);
      tracks.push(track);
      if (tracks.length >= 200) break;
    }
    merged.tracks = tracks;
    merged.trackCount =
      Math.max(Number(existing.trackCount) || 0, Number(rawIncoming.trackCount) || 0) || tracks.length;
    merged.savedAt = Math.max(Number(existing.savedAt) || 0, Number(rawIncoming.savedAt) || 0) || Date.now();
    out[existingIndex] = merged;
  }
  return out.slice(0, 500);
}

function mergePlaylistRecords(base: Array<Record<string, unknown>>, incoming: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const keyOf = (playlist: Record<string, unknown>): string => {
    const id = typeof playlist.id === 'string' ? playlist.id.trim() : '';
    if (id) return `id:${id}`;
    return `title:${String(playlist.title ?? '').trim().toLowerCase()}`;
  };
  const out = base.map((playlist) => ({ ...playlist }));
  const indexByKey = new Map<string, number>();
  out.forEach((playlist, index) => indexByKey.set(keyOf(playlist), index));

  for (const rawIncoming of incoming) {
    const key = keyOf(rawIncoming);
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, out.length);
      out.push({ ...rawIncoming });
      continue;
    }
    const existing = out[existingIndex];
    const merged: Record<string, unknown> = { ...existing };
    const baseTrackIds = Array.isArray(existing.trackIds) ? existing.trackIds : [];
    const nextTrackIds = Array.isArray(rawIncoming.trackIds) ? rawIncoming.trackIds : [];
    merged.trackIds = uniqueTextList([...baseTrackIds, ...nextTrackIds], 3000);
    if (!merged.description && rawIncoming.description) merged.description = rawIncoming.description;
    if (!merged.coverArt && rawIncoming.coverArt) merged.coverArt = rawIncoming.coverArt;
    if (!merged.title && rawIncoming.title) merged.title = rawIncoming.title;
    if (!merged.source && rawIncoming.source) merged.source = rawIncoming.source;
    const baseEntries = Array.isArray(existing.entries) ? existing.entries : [];
    const nextEntries = Array.isArray(rawIncoming.entries) ? rawIncoming.entries : [];
    if (nextEntries.length > baseEntries.length) {
      merged.entries = nextEntries;
      if (Array.isArray(rawIncoming.matchedIds)) merged.matchedIds = rawIncoming.matchedIds;
    }
    merged.updatedAt = Math.max(Number(existing.updatedAt) || 0, Number(rawIncoming.updatedAt) || 0) || Date.now();
    out[existingIndex] = merged;
  }
  return out;
}

function mergeHistoryRecords(base: Array<Record<string, unknown>>, incoming: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const keyOf = (entry: Record<string, unknown>): string => {
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (id) return `id:${id}`;
    return `meta:${String(entry.title ?? '').trim().toLowerCase()}|${String(entry.artist ?? '').trim().toLowerCase()}`;
  };
  const byKey = new Map<string, Record<string, unknown>>();
  for (const entry of [...base, ...incoming]) {
    const key = keyOf(entry);
    const previous = byKey.get(key);
    if (!previous || (Number(entry.playedAt) || 0) >= (Number(previous.playedAt) || 0)) {
      byKey.set(key, { ...entry });
    }
  }
  return Array.from(byKey.values())
    .sort((a, b) => (Number(b.playedAt) || 0) - (Number(a.playedAt) || 0))
    .slice(0, 200);
}

function mergeTasteRecords(base: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (key === 'seeds' || key === 'followedArtists') {
      const baseList = Array.isArray(out[key]) ? (out[key] as unknown[]) : [];
      const nextList = Array.isArray(value) ? value : [];
      out[key] = uniqueTextList([...baseList, ...nextList], 200);
    } else if (key === 'spotifyEntries' || key === 'lastfmEntries') {
      const merged: unknown[] = [];
      const seen = new Set<string>();
      for (const list of [out[key], value]) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          const record = asSyncRecord(entry);
          const title = String(record.title ?? '').trim();
          const artist = String(record.artist ?? '').trim();
          if (!title || !artist) continue;
          const entryKey = `${title.toLowerCase()}|${artist.toLowerCase()}`;
          if (seen.has(entryKey)) continue;
          seen.add(entryKey);
          merged.push(entry);
        }
      }
      out[key] = merged.slice(0, 3000);
    } else if (key === 'lastSyncedAt') {
      const nextTime = Number(value) || 0;
      const prevTime = Number(out[key]) || 0;
      out[key] = prevTime || nextTime ? Math.max(prevTime, nextTime) : null;
    } else if (out[key] === undefined || out[key] === null || out[key] === '' || out[key] === 0) {
      out[key] = value;
    }
  }
  return out;
}

function mergeSyncStates(base: SyncStatePayload, incoming: SyncStatePayload): SyncStatePayload {
  const library = [...base.library];
  const seenTracks = new Set(library.map((track) => String(track.id ?? '')).filter(Boolean));
  for (const track of incoming.library) {
    const id = typeof track.id === 'string' ? track.id : '';
    if (!id || seenTracks.has(id)) continue;
    seenTracks.add(id);
    library.push(track);
    if (library.length >= MAX_SYNC_LIBRARY) break;
  }
  const followedArtists = uniqueTextList([...base.followedArtists, ...incoming.followedArtists], 200);
  const taste = mergeTasteRecords(base.taste, { ...incoming.taste, followedArtists });
  return {
    library,
    likedIds: uniqueTextList([...base.likedIds, ...incoming.likedIds], MAX_SYNC_LIBRARY),
    playlists: mergePlaylistRecords(base.playlists, incoming.playlists),
    savedAlbums: mergeSavedAlbumRecords(base.savedAlbums, incoming.savedAlbums),
    followedArtists,
    listeningHistory: mergeHistoryRecords(base.listeningHistory, incoming.listeningHistory),
    taste,
    stats: mergeStatsRecords(base.stats, incoming.stats),
  };
}

function readSyncStore(): Record<string, SyncRoom> {
  try {
    if (!fs.existsSync(SYNC_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(SYNC_FILE, 'utf8')) as unknown;
    const raw = asSyncRecord(parsed);
    const now = Date.now();
    const store: Record<string, SyncRoom> = {};
    for (const [code, value] of Object.entries(raw)) {
      if (!/^\d{6}$/.test(code)) continue;
      const record = asSyncRecord(value);
      const expiresAt = Number(record.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt < now) continue;
      store[code] = {
        code,
        token: String(record.token ?? ''),
        createdAt: Number(record.createdAt) || now,
        updatedAt: Number(record.updatedAt) || now,
        expiresAt,
        version: Number(record.version) || 1,
        state: normalizeSyncState(record.state),
      };
    }
    return store;
  } catch (error) {
    console.error('[sync] could not read sessions:', error);
    return {};
  }
}

function writeSyncStore(store: Record<string, SyncRoom>): void {
  try {
    fs.mkdirSync(SYNC_DATA_DIR, { recursive: true });
    fs.writeFileSync(SYNC_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch (error) {
    console.error('[sync] could not persist sessions:', error);
  }
}

app.post('/api/sync/session', (req: Request, res: Response) => {
  const store = readSyncStore();
  let code = '';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const candidate = String(crypto.randomInt(100000, 1000000));
    if (!store[candidate]) {
      code = candidate;
      break;
    }
  }
  if (!code) {
    res.status(503).json({ error: 'Could not allocate a sync code. Please try again.' });
    return;
  }
  const now = Date.now();
  const state = normalizeSyncState(req.body?.state);
  const room: SyncRoom = {
    code,
    token: crypto.randomBytes(18).toString('hex'),
    createdAt: now,
    updatedAt: now,
    expiresAt: now + SYNC_TTL_MS,
    version: 1,
    state,
  };
  store[code] = room;
  writeSyncStore(store);
  res.status(201).json({
    code,
    token: room.token,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    expiresAt: room.expiresAt,
    version: room.version,
    state: room.state,
  });
});

app.post('/api/sync/push', (req: Request, res: Response) => {
  const code = String(req.body?.code ?? '').trim();
  const token = String(req.body?.token ?? '').trim();
  const store = readSyncStore();
  const room = store[code];
  if (!room) {
    res.status(404).json({ error: 'Sync code not found or expired. Create a new pairing code.' });
    return;
  }
  if (token && room.token && token !== room.token) {
    res.status(403).json({ error: 'Invalid sync token for this pairing code.' });
    return;
  }
  const now = Date.now();
  room.state = mergeSyncStates(room.state, normalizeSyncState(req.body?.state));
  room.version += 1;
  room.updatedAt = now;
  room.expiresAt = Math.max(room.expiresAt, now + SYNC_TTL_MS);
  store[code] = room;
  writeSyncStore(store);
  res.json({
    code,
    state: room.state,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    expiresAt: room.expiresAt,
    version: room.version,
  });
});

app.get('/api/sync/pull/:code', (req: Request, res: Response) => {
  const code = String(req.params.code ?? '').trim();
  const token = queryString(req.query.token);
  const store = readSyncStore();
  const room = store[code];
  if (!room) {
    res.status(404).json({ error: 'Sync code not found or expired. Create a new pairing code.' });
    return;
  }
  if (token && room.token && token !== room.token) {
    res.status(403).json({ error: 'Invalid sync token for this pairing code.' });
    return;
  }
  const now = Date.now();
  room.expiresAt = Math.max(room.expiresAt, now + SYNC_TTL_MS);
  store[code] = room;
  writeSyncStore(store);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    code,
    state: room.state,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    expiresAt: room.expiresAt,
    version: room.version,
  });
});

// ===== 404 catch-all (MUST be last API route) =====

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found' });
});

// ===== Static client hosting =====

// In the Electron layout the client dist is bundled next to the server.
// The OBSIDIAN_STATIC_DIR env var overrides the default location.
const staticCandidates = [
  process.env.OBSIDIAN_STATIC_DIR || '',
  path.resolve(__dirname, '..', 'client', 'dist'),
  path.resolve(__dirname, '..', '..', 'client', 'dist'),
].filter(Boolean);
const obsidianStaticDir =
  staticCandidates.find((candidate) => {
    try {
      return fs.existsSync(path.join(candidate, 'index.html'));
    } catch {
      return false;
    }
  }) || staticCandidates[0];

if (obsidianStaticDir && fs.existsSync(obsidianStaticDir)) {
  const indexHtml = path.join(obsidianStaticDir, 'index.html');
  app.use(express.static(obsidianStaticDir, { index: false }));
  // SPA fallback for client-side routes (Express 5 rejects app.get('*')).
  app.use((req: Request, res: Response, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      next();
      return;
    }
    if (!fs.existsSync(indexHtml)) {
      next();
      return;
    }
    res.sendFile(indexHtml);
  });
}

// Start server (skipped when imported by the Vercel serverless entry point).
function startServer() {
  const instance = app.listen(PORT, HOST, () => {
    console.log(`Obsidian Music API v${VERSION} listening on http://localhost:${PORT}`);
    console.log(`  Health check: http://localhost:${PORT}/api/health`);
    console.log(`  SoundCloud  : /api/soundcloud/search, /api/soundcloud/trending, /api/soundcloud/stream`);
    console.log(`  Audiomack   : /api/audiomack/search, /api/audiomack/trending, /api/audiomack/stream`);
    console.log(`  YouTube     : /api/youtube/search`);
    console.log(`  Playlists   : /api/playlists/search, /api/playlists/tracks`);
    console.log(`  Metadata    : /api/metadata/enrich (iTunes)`);
    console.log(`  Downloads   : /api/download (tagged ID3v2.3)`);
    console.log(`  Lyrics      : /api/lrclib/search`);
    console.log(`  AI Playlist : /api/ai/playlist (POST)`);
  });

  instance.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the other process or set PORT in server/.env.`);
      process.exit(1);
    }
    throw error;
  });

  return instance;
}

const isEntryPoint =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);
const server = isEntryPoint && !isServerlessRuntime ? startServer() : undefined;

process.on('unhandledRejection', (reason, promise) => {
  console.error('[server] Unhandled rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[server] Uncaught exception:', error);
});

export { app, server, startServer };
export default app;
