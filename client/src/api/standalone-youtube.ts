/**
 * On-device YouTube resolver.
 *
 * Search and stream resolution use YouTube's public InnerTube endpoints with
 * the Android VR client (which returns direct, un-ciphered stream URLs) over
 * the CORS-free standalone transport. A keyless HTML search fallback and RSS
 * playlist parser are included for resilience.
 */

import { parseTrackMetadata } from '../utils/metadata';
import {
  asRecord,
  clampInt,
  decodeXmlEntities,
  pickString,
  standaloneJson,
  standaloneRequest,
  standaloneText,
  type TrackPayload,
} from './standalone-core';

const YT_ORIGIN = 'https://www.youtube.com';
const YT_IMAGE = 'https://i.ytimg.com/vi';

interface InnerTubeClient {
  name: string;
  id: number;
  version: string;
  userAgent: string;
  context: Record<string, unknown>;
}

function vrClient(version: string, uaVersion = version): InnerTubeClient {
  return {
    name: 'ANDROID_VR',
    id: 28,
    version,
    userAgent: `com.google.android.apps.youtube.vr.oculus/${uaVersion} (Linux; U; Android 12; en_US; Quest 3 Build/SQ3A.220605.009.A1) gzip`,
    context: {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: version,
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        osName: 'Android',
        osVersion: '12',
        hl: 'en',
        gl: 'US',
      },
    },
  };
}

const PLAYER_CLIENTS: InnerTubeClient[] = [vrClient('1.60.19'), vrClient('1.62.27', '1.60.19')];

function innerTubeHeaders(client: InnerTubeClient): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'User-Agent': client.userAgent,
    'X-Youtube-Client-Name': String(client.id),
    'X-Youtube-Client-Version': client.version,
    Accept: 'application/json',
    Origin: YT_ORIGIN,
  };
}

const BROWSER_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1';

function parseDurationLabel(label: string): number {
  const parts = label.trim().split(':').map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function runsText(value: unknown): string {
  const record = asRecord(value);
  if (typeof record.simpleText === 'string') return record.simpleText;
  const runs = record.runs;
  if (!Array.isArray(runs)) return '';
  return runs
    .map((run) => {
      const item = asRecord(run);
      return typeof item.text === 'string' ? item.text : '';
    })
    .join('');
}

function validVideoId(value: string): string {
  const match = /^[A-Za-z0-9_-]{6,15}$/.exec(value);
  return match ? match[0] : '';
}

function videoToPayload(
  videoId: string,
  rawTitle: string,
  rawArtist: string,
  duration: number,
  coverArt: string,
  addedAt: number,
): TrackPayload {
  const parsed = parseTrackMetadata({ title: rawTitle, artist: rawArtist, album: '' });
  return {
    id: `youtube:${videoId}`,
    title: parsed.title,
    artist: parsed.artist,
    album: parsed.album,
    duration,
    coverArt: coverArt || `${YT_IMAGE}/${videoId}/hqdefault.jpg`,
    audioUrl: `/api/youtube/audio-stream?videoId=${videoId}`,
    streamUrl: `/api/youtube/audio-stream?videoId=${videoId}`,
    source: 'youtube',
    sourceId: videoId,
    shareUrl: `${YT_ORIGIN}/watch?v=${videoId}`,
    addedAt,
  };
}

// ===== InnerTube search =====

interface CompactVideoRenderer {
  videoId?: string;
  title?: unknown;
  longBylineText?: unknown;
  ownerText?: unknown;
  lengthText?: { simpleText?: string; runs?: unknown };
  thumbnail?: { thumbnails?: Array<{ url?: string }> };
}

function collectCompactRenderers(root: unknown, limit: number): CompactVideoRenderer[] {
  const found: CompactVideoRenderer[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0 && found.length < limit) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let index = node.length - 1; index >= 0; index -= 1) stack.push(node[index]);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (record.compactVideoRenderer && typeof record.compactVideoRenderer === 'object') {
      found.push(record.compactVideoRenderer as CompactVideoRenderer);
      if (found.length >= limit) break;
    }
    if (record.videoRenderer && typeof record.videoRenderer === 'object') {
      found.push(record.videoRenderer as CompactVideoRenderer);
      if (found.length >= limit) break;
    }
    const keys = Object.keys(record);
    for (let index = keys.length - 1; index >= 0; index -= 1) stack.push(record[keys[index]]);
  }
  return found;
}

async function innerTubeSearch(query: string, limit: number): Promise<TrackPayload[]> {
  const client = PLAYER_CLIENTS[0];
  const response = await standaloneRequest(`${YT_ORIGIN}/youtubei/v1/search?prettyPrint=false`, {
    method: 'POST',
    headers: innerTubeHeaders(client),
    body: JSON.stringify({ context: client.context, query }),
    timeoutMs: 15000,
  });
  if (!response.ok) throw new Error(`YouTube search responded with HTTP ${response.status}`);
  let data: unknown;
  try {
    data = JSON.parse(response.text);
  } catch {
    throw new Error('Could not read YouTube search results');
  }
  const renderers = collectCompactRenderers(data, limit * 2);
  const now = Date.now();
  const tracks: TrackPayload[] = [];
  const seen = new Set<string>();
  for (const renderer of renderers) {
    const videoId = typeof renderer.videoId === 'string' ? renderer.videoId : '';
    if (!videoId || seen.has(videoId)) continue;
    const rawTitle = runsText(renderer.title).trim();
    if (!rawTitle) continue;
    const rawArtist = (runsText(renderer.ownerText) || runsText(renderer.longBylineText) || '').trim();
    const thumbnails = renderer.thumbnail?.thumbnails ?? [];
    const coverArt = thumbnails[thumbnails.length - 1]?.url || `${YT_IMAGE}/${videoId}/hqdefault.jpg`;
    const duration = parseDurationLabel(runsText(renderer.lengthText));
    seen.add(videoId);
    tracks.push(videoToPayload(videoId, rawTitle, rawArtist, duration, coverArt, now + tracks.length));
    if (tracks.length >= limit) break;
  }
  return tracks;
}

// ===== HTML search fallback =====

function extractBalancedJson(text: string, start: number): string {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return '';
}

function parseInitialData(html: string): unknown {
  for (const marker of ['var ytInitialData = ', 'ytInitialData = ']) {
    const markerIndex = html.indexOf(marker);
    if (markerIndex < 0) continue;
    const braceIndex = html.indexOf('{', markerIndex + marker.length);
    if (braceIndex < 0) continue;
    const json = extractBalancedJson(html, braceIndex);
    if (!json) continue;
    try {
      return JSON.parse(json) as unknown;
    } catch {
      // Try the next marker.
    }
  }
  return null;
}

async function htmlSearch(query: string, limit: number): Promise<TrackPayload[]> {
  const response = await standaloneRequest(
    `${YT_ORIGIN}/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%253D%253D`,
    {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml',
      },
      timeoutMs: 15000,
    },
  );
  if (!response.ok) throw new Error(`YouTube search responded with HTTP ${response.status}`);
  const data = parseInitialData(response.text);
  if (!data) throw new Error('Could not read YouTube search results');
  const renderers = collectCompactRenderers(data, limit * 2);
  const now = Date.now();
  const tracks: TrackPayload[] = [];
  const seen = new Set<string>();
  for (const renderer of renderers) {
    const videoId = typeof renderer.videoId === 'string' ? renderer.videoId : '';
    if (!videoId || seen.has(videoId)) continue;
    const rawTitle = runsText(renderer.title).trim();
    if (!rawTitle) continue;
    const rawArtist = (runsText(renderer.ownerText) || runsText(renderer.longBylineText) || '').trim();
    const thumbnails = renderer.thumbnail?.thumbnails ?? [];
    const coverArt = thumbnails[thumbnails.length - 1]?.url || `${YT_IMAGE}/${videoId}/hqdefault.jpg`;
    const duration = parseDurationLabel(runsText(renderer.lengthText));
    seen.add(videoId);
    tracks.push(videoToPayload(videoId, rawTitle, rawArtist, duration, coverArt, now + tracks.length));
    if (tracks.length >= limit) break;
  }
  return tracks;
}

const searchCache = new Map<string, { tracks: TrackPayload[]; at: number }>();
const SEARCH_CACHE_TTL = 2 * 60 * 1000;

export async function searchYouTubeStandaloneRaw(
  query: string,
  page = 1,
  limit = 20,
): Promise<{ tracks: TrackPayload[]; total: number; page: number; limit: number; source: 'youtube' }> {
  const q = query.trim();
  const safePage = clampInt(page, 1, 1, 100);
  const safeLimit = clampInt(limit, 20, 1, 50);
  if (!q || safePage > 1) {
    return { tracks: [], total: 0, page: safePage, limit: safeLimit, source: 'youtube' };
  }
  const cacheKey = q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL) {
    return { tracks: cached.tracks.slice(0, safeLimit), total: cached.tracks.length, page: 1, limit: safeLimit, source: 'youtube' };
  }
  let tracks: TrackPayload[] = [];
  try {
    tracks = await innerTubeSearch(q, safeLimit);
  } catch {
    tracks = [];
  }
  if (tracks.length === 0) {
    try {
      tracks = await htmlSearch(q, safeLimit);
    } catch {
      tracks = [];
    }
  }
  if (searchCache.size > 150) searchCache.clear();
  searchCache.set(cacheKey, { tracks, at: Date.now() });
  return { tracks: tracks.slice(0, safeLimit), total: tracks.length, page: 1, limit: safeLimit, source: 'youtube' };
}

// ===== Player / streams =====

interface AdaptiveFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  contentLength?: string;
  audioQuality?: string;
}

interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  streamingData?: {
    formats?: AdaptiveFormat[];
    adaptiveFormats?: AdaptiveFormat[];
  };
  videoDetails?: { title?: string; lengthSeconds?: string; author?: string };
}

const playerCache = new Map<string, { data: PlayerResponse; at: number }>();
const PLAYER_CACHE_TTL = 2 * 60 * 1000;

async function fetchPlayerResponse(videoId: string): Promise<PlayerResponse> {
  const cached = playerCache.get(videoId);
  if (cached && Date.now() - cached.at < PLAYER_CACHE_TTL) return cached.data;
  let lastError: Error | null = null;
  for (const client of PLAYER_CLIENTS) {
    try {
      const response = await standaloneRequest(`${YT_ORIGIN}/youtubei/v1/player?prettyPrint=false`, {
        method: 'POST',
        headers: innerTubeHeaders(client),
        body: JSON.stringify({ context: client.context, videoId, contentCheckOk: true, racyCheckOk: true }),
        timeoutMs: 15000,
      });
      if (!response.ok) {
        lastError = new Error(`YouTube player responded with HTTP ${response.status}`);
        continue;
      }
      let data: PlayerResponse;
      try {
        data = JSON.parse(response.text) as PlayerResponse;
      } catch {
        lastError = new Error('YouTube player returned an unreadable response');
        continue;
      }
      const status = data.playabilityStatus?.status || '';
      if (status === 'OK' && data.streamingData) {
        playerCache.set(videoId, { data, at: Date.now() });
        if (playerCache.size > 150) playerCache.clear();
        return data;
      }
      lastError = new Error(data.playabilityStatus?.reason || 'This YouTube video is unavailable');
    } catch (error) {
      lastError = error instanceof Error ? error : new Error('YouTube player request failed');
    }
  }
  throw lastError ?? new Error('This YouTube video is unavailable');
}

export interface YouTubeAudioStream {
  url: string;
  mime: string;
  ext: 'm4a' | 'webm';
}

const audioCache = new Map<string, { result: YouTubeAudioStream; at: number }>();

/** Resolves a direct audio-only googlevideo URL (m4a preferred). */
export async function resolveYouTubeAudioStreamStandalone(videoId: string): Promise<YouTubeAudioStream> {
  const id = validVideoId(String(videoId).replace(/^youtube:/, ''));
  if (!id) throw new Error('A valid YouTube video id is required');
  const cached = audioCache.get(id);
  if (cached && Date.now() - cached.at < PLAYER_CACHE_TTL) return cached.result;
  const player = await fetchPlayerResponse(id);
  const adaptive = player.streamingData?.adaptiveFormats ?? [];
  const candidates = adaptive.filter(
    (format): format is AdaptiveFormat & { url: string } =>
      typeof format.url === 'string' && /^audio\//i.test(format.mimeType ?? ''),
  );
  const ranked = [...candidates].sort((a, b) => {
    const aMp4 = /mp4/i.test(a.mimeType ?? '') ? 0 : 1;
    const bMp4 = /mp4/i.test(b.mimeType ?? '') ? 0 : 1;
    if (aMp4 !== bMp4) return aMp4 - bMp4;
    if (a.itag === 140) return -1;
    if (b.itag === 140) return 1;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  });
  const chosen = ranked[0];
  if (!chosen?.url) throw new Error('No audio-only stream is available for this YouTube video');
  const isWebm = /webm/i.test(chosen.mimeType ?? '');
  const result: YouTubeAudioStream = {
    url: chosen.url,
    mime: isWebm ? 'audio/webm' : 'audio/mp4',
    ext: isWebm ? 'webm' : 'm4a',
  };
  audioCache.set(id, { result, at: Date.now() });
  if (audioCache.size > 150) audioCache.clear();
  return result;
}

export interface YouTubeVideoStream {
  url: string;
  mime: string;
  itag: number;
}

/** Resolves a directly playable progressive MP4 (audio + video) URL. */
export async function resolveYouTubeProgressiveMp4Standalone(videoId: string): Promise<YouTubeVideoStream | null> {
  const id = validVideoId(String(videoId).replace(/^youtube:/, ''));
  if (!id) return null;
  const player = await fetchPlayerResponse(id);
  const formats = (player.streamingData?.formats ?? []).filter(
    (format): format is AdaptiveFormat & { url: string } =>
      typeof format.url === 'string' && /^video\/mp4/i.test(format.mimeType ?? ''),
  );
  if (formats.length === 0) return null;
  const classic = formats.find((format) => format.itag === 22 || format.itag === 18);
  const chosen = classic ?? formats.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
  if (!chosen?.url) return null;
  return { url: chosen.url, mime: chosen.mimeType || 'video/mp4', itag: chosen.itag ?? 18 };
}

/** Fetches complete audio bytes for a YouTube video on-device (for downloads). */
export async function fetchYouTubeAudioStandalone(
  videoId: string,
): Promise<{ buffer: ArrayBuffer; mime: string; ext: string }> {
  const stream = await resolveYouTubeAudioStreamStandalone(videoId);
  const result = await standaloneRequest(stream.url, {
    headers: {
      'User-Agent': PLAYER_CLIENTS[0].userAgent,
      Range: 'bytes=0-',
      Accept: '*/*',
    },
    responseType: 'arraybuffer',
    timeoutMs: 180000,
  });
  if (!result.ok || !result.buffer || result.buffer.byteLength < 512) {
    throw new Error('YouTube audio download failed');
  }
  return { buffer: result.buffer, mime: stream.mime, ext: stream.ext };
}

// ===== Playlist parsing (RSS) =====

export async function fetchYouTubePlaylistStandalone(
  rawUrlOrId: string,
  limit = 24,
): Promise<{ playlistId: string; tracks: TrackPayload[]; total: number }> {
  const raw = rawUrlOrId.trim();
  let playlistId = '';
  try {
    const parsed = new URL(raw);
    playlistId = parsed.searchParams.get('list') || parsed.searchParams.get('playlist') || '';
  } catch {
    playlistId = raw;
  }
  playlistId = playlistId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!playlistId) throw new Error('Paste a valid YouTube playlist URL or playlist ID.');
  const xml = await standaloneText(
    `${YT_ORIGIN}/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`,
    {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/atom+xml, application/xml, text/xml' },
      timeoutMs: 15000,
    },
  );
  const safeLimit = clampInt(limit, 24, 1, 50);
  const entries = xml.split('<entry>').slice(1);
  const tracks: TrackPayload[] = [];
  const now = Date.now();
  for (const entry of entries) {
    if (tracks.length >= safeLimit) break;
    const videoId = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(entry)?.[1]?.trim();
    if (!videoId) continue;
    const rawTitle = decodeXmlEntities(/<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] ?? '').trim();
    if (!rawTitle) continue;
    const rawArtist = decodeXmlEntities(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/.exec(entry)?.[1] ?? '').trim();
    const parsed = parseTrackMetadata({ title: rawTitle, artist: rawArtist, album: '' });
    tracks.push({
      id: `youtube:${videoId}`,
      title: parsed.title,
      artist: parsed.artist,
      album: parsed.album,
      duration: 0,
      coverArt: `${YT_IMAGE}/${videoId}/hqdefault.jpg`,
      audioUrl: `/api/youtube/audio-stream?videoId=${videoId}`,
      streamUrl: `/api/youtube/audio-stream?videoId=${videoId}`,
      source: 'youtube',
      sourceId: videoId,
      shareUrl: `${YT_ORIGIN}/watch?v=${videoId}`,
      addedAt: now + tracks.length,
    });
  }
  return { playlistId, tracks, total: tracks.length };
}

// ===== Music video ranking =====

const VIDEO_REJECT_PATTERN =
  /\b(lyrics?|lyric\s+video|official\s+audio|audio\s+only|slowed|reverb|sped\s+up|nightcore|instrumental|type\s+beat|free\s+beat|beat\s+remake|reaction|review|tutorial|how\s+to|karaoke|8d\s+audio|bass\s+boosted|mashup|loop\s+cover|cover\s+by|ai\s+cover|fan\s+made)\b/i;
const OFFICIAL_VIDEO_PATTERN = /\bofficial\s+(?:music\s+)?video\b|\bofficial\s+visuali[sz]er\b/i;
const AUTO_GENERATED_PATTERN = /\s[-–—]\s*topic\s*$|\bauto[- ]?generated\s+by\s+youtube\b/i;

function normalizeLoose(value: string): string {
  return (value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreMusicVideoCandidate(
  candidate: { title: string; artist: string; duration?: number },
  wanted: { title: string; artist: string },
): number | null {
  const title = (candidate.title ?? '').trim();
  const channel = (candidate.artist ?? '').trim();
  if (!title) return null;
  const titleLower = title.toLowerCase();
  const channelLower = channel.toLowerCase();
  const combined = `${titleLower} ${channelLower}`;
  if (VIDEO_REJECT_PATTERN.test(combined)) return null;
  const wantedTitle = normalizeLoose(wanted.title);
  const wantedArtist = normalizeLoose(wanted.artist);
  const normTitle = normalizeLoose(title);
  const normChannel = normalizeLoose(channel);
  if (wantedTitle) {
    const tokens = wantedTitle.split(/[^a-z0-9]+/).filter((token) => token.length > 1);
    const matches =
      normTitle.includes(wantedTitle) || (tokens.length > 0 && tokens.every((token) => normTitle.includes(token)));
    if (!matches) return null;
  }
  let score = 0;
  if (wantedTitle) {
    if (normTitle === wantedTitle) score += 14;
    else if (normTitle.includes(wantedTitle)) score += 10;
    else score += 5;
  }
  if (wantedArtist) {
    const tokens = wantedArtist.split(/[^a-z0-9]+/).filter((token) => token.length > 1);
    const artistInTitle = normTitle.includes(wantedArtist);
    const artistInChannel = normChannel.includes(wantedArtist);
    const tokenHit =
      tokens.length > 0 &&
      tokens.filter((token) => combined.includes(token)).length >= Math.ceil(tokens.length / 2);
    if (artistInChannel) score += 9;
    else if (artistInTitle) score += 7;
    else if (tokenHit) score += 3;
    else return null;
  }
  if (OFFICIAL_VIDEO_PATTERN.test(title)) score += 8;
  else if (/\bmusic\s+video\b/i.test(title)) score += 4;
  else if (/\bofficial\b/i.test(title)) score += 3;
  if (/\bvevo\b/i.test(channel)) score += 6;
  else if (/\bofficial\b/i.test(channel)) score += 4;
  else if (/\bvevo\b|\bofficial\b/i.test(combined)) score += 1;
  if (AUTO_GENERATED_PATTERN.test(channel) || /\btopic\b/i.test(channel)) score -= 12;
  if (candidate.duration && candidate.duration > 0) {
    if (candidate.duration >= 90 && candidate.duration <= 480) score += 1;
    else if (candidate.duration < 45) score -= 2;
  }
  return score;
}

export interface YouTubeVideoResult {
  query: string;
  canonicalArtist?: string;
  canonicalTitle?: string;
  videoId: string;
  title: string;
  author: string;
  thumbnail: string;
  url: string;
  streamUrl?: string;
  embedUrl: string;
}

/** Finds the best matching music video and a direct progressive MP4 URL when available. */
export async function findYouTubeVideoStandalone(
  params: { artist?: string; title?: string; q?: string },
  enrich?: (artist: string, title: string) => Promise<{ officialArtist?: string; officialTitle?: string } | null>,
): Promise<YouTubeVideoResult> {
  const rawArtist = (params.artist ?? '').trim();
  const rawTitle = (params.title ?? '').trim();
  const rawQuery = (params.q ?? '').trim();
  if (!rawQuery && (!rawArtist || !rawTitle)) {
    throw new Error('Provide artist + title or a q search query');
  }
  let canonicalArtist = '';
  let canonicalTitle = '';
  let searchQuery = rawQuery;
  if (rawArtist && rawTitle) {
    const parsed = parseTrackMetadata({ artist: rawArtist, title: rawTitle, album: '' });
    canonicalArtist = parsed.artist;
    canonicalTitle = parsed.title;
    if (enrich) {
      try {
        const meta = await enrich(canonicalArtist, canonicalTitle);
        if (meta?.officialArtist) canonicalArtist = meta.officialArtist;
        if (meta?.officialTitle) canonicalTitle = meta.officialTitle;
      } catch {
        // Keep canonicalized upload fields.
      }
    }
    searchQuery = `${canonicalArtist} ${canonicalTitle} Official Music Video`.trim();
  } else if (rawQuery) {
    const cleaned = rawQuery
      .replace(/\bofficial\s+(?:music\s+)?video\b/gi, ' ')
      .replace(/\bmusic\s+video\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const parsed = parseTrackMetadata({ title: cleaned || rawQuery, artist: '', album: '' });
    if (parsed.artist !== 'Unknown Artist') {
      canonicalArtist = parsed.artist;
      canonicalTitle = parsed.title;
      searchQuery = `${canonicalArtist} ${canonicalTitle} Official Music Video`.trim();
    } else {
      canonicalTitle = cleaned || rawQuery;
    }
  }
  const result = await searchYouTubeStandaloneRaw(searchQuery, 1, 12);
  const tracks = result.tracks;
  const wanted = { title: canonicalTitle || searchQuery, artist: canonicalArtist };
  const ranked = tracks
    .map((track) => ({ track, score: scoreMusicVideoCandidate(track, wanted) }))
    .filter((entry): entry is { track: TrackPayload; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
  const rejected = /\b(lyrics?|official\s+audio|audio\s+only|slowed|reverb|instrumental|type\s+beat|reaction)\b/i;
  const fallback = tracks.filter((track) => !rejected.test(`${track.title} ${track.artist}`));
  const pool = ranked.length > 0 ? ranked : fallback.length > 0 ? fallback : tracks;
  const first = pool.find((track) => track.sourceId) ?? pool[0];
  if (!first?.sourceId) throw new Error('No matching music video found');
  let streamUrl: string | undefined;
  try {
    const progressive = await resolveYouTubeProgressiveMp4Standalone(first.sourceId);
    if (progressive?.url) streamUrl = progressive.url;
  } catch {
    // The embed iframe remains as a fallback.
  }
  return {
    query: searchQuery,
    canonicalArtist: canonicalArtist || undefined,
    canonicalTitle: canonicalTitle || undefined,
    videoId: first.sourceId,
    title: first.title,
    author: first.artist,
    thumbnail: first.coverArt || `${YT_IMAGE}/${first.sourceId}/hqdefault.jpg`,
    url: first.shareUrl || `${YT_ORIGIN}/watch?v=${first.sourceId}`,
    streamUrl,
    embedUrl: `https://www.youtube.com/embed/${first.sourceId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`,
  };
}

/** Resolves a YouTube URL or id to a payload (used by URL-based resolvers). */
export async function resolveYouTubeUrlStandalone(url: string): Promise<TrackPayload> {
  const id =
    /(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,15})/.exec(url)?.[1] ??
    validVideoId(url.trim());
  if (!id) throw new Error('A valid YouTube video URL or id is required');
  let rawTitle = '';
  let rawArtist = '';
  let duration = 0;
  for (const client of PLAYER_CLIENTS) {
    try {
      const response = await standaloneRequest(`${YT_ORIGIN}/youtubei/v1/player?prettyPrint=false`, {
        method: 'POST',
        headers: innerTubeHeaders(client),
        body: JSON.stringify({ context: client.context, videoId: id, contentCheckOk: true, racyCheckOk: true }),
        timeoutMs: 15000,
      });
      if (!response.ok) continue;
      const data = JSON.parse(response.text) as PlayerResponse;
      if (data.videoDetails?.title) {
        rawTitle = data.videoDetails.title;
        rawArtist = data.videoDetails.author ?? '';
        duration = Number(data.videoDetails.lengthSeconds) || 0;
        break;
      }
    } catch {
      // Try the next client.
    }
  }
  if (!rawTitle) {
    try {
      const oembed = await standaloneJson<{ title?: string; author_name?: string }>(
        `${YT_ORIGIN}/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
        { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' }, timeoutMs: 10000 },
      );
      rawTitle = pickString(asRecord(oembed), ['title']) || 'Untitled';
      rawArtist = pickString(asRecord(oembed), ['author_name']);
    } catch {
      rawTitle = 'Untitled';
    }
  }
  return videoToPayload(id, rawTitle, rawArtist, duration, `${YT_IMAGE}/${id}/hqdefault.jpg`, Date.now());
}
