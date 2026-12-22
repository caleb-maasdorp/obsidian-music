/**
 * Keyless YouTube search (scrapes the public results page's ytInitialData).
 * Used for SearchView's YouTube tab, Spotify recovery matching and locating
 * official music videos for the full-screen player.
 */

import { USER_AGENT, normalizeText, type ClientTrack } from './common.ts';
import { parseTrackMetadata } from './metadata.ts';

const YT_ORIGIN = 'https://www.youtube.com';

/** Hard-rejected music video formats (never the official music video). */
const VIDEO_REJECT_PATTERN =
  /\b(lyrics?|lyric\s+video|official\s+audio|audio\s+only|slowed|reverb|sped\s+up|nightcore|instrumental|type\s+beat|free\s+beat|beat\s+remake|reaction|review|tutorial|how\s+to|karaoke|8d\s+audio|bass\s+boosted|mashup|loop\s+cover|cover\s+by|ai\s+cover|fan\s+made)\b/i;

/** Phrases that strongly indicate an official music video. */
const OFFICIAL_VIDEO_PATTERN = /\bofficial\s+(?:music\s+)?video\b|\bofficial\s+visuali[sz]er\b/i;
const OFFICIAL_CHANNEL_PATTERN = /\bvevo\b|\bofficial\b/i;
const AUTO_GENERATED_PATTERN = /\s[-–—]\s*topic\s*$|\bauto[- ]?generated\s+by\s+youtube\b/i;

export interface MusicVideoCandidate {
  title: string;
  artist: string;
  duration?: number;
}

/**
 * Scores a YouTube candidate as an official music video for the wanted track.
 * Returns null when the candidate should be rejected (lyrics, audio-only,
 * slowed/reverb edits, instrumentals, type beats, reactions, etc.).
 */
export function scoreMusicVideoCandidate(
  candidate: MusicVideoCandidate,
  wanted: { title: string; artist: string },
): number | null {
  const title = (candidate.title ?? '').trim();
  const channel = (candidate.artist ?? '').trim();
  if (!title) return null;
  const titleLower = title.toLowerCase();
  const channelLower = channel.toLowerCase();
  const combined = `${titleLower} ${channelLower}`;

  // Reject non-music-video formats immediately.
  if (VIDEO_REJECT_PATTERN.test(combined)) return null;

  const wantedTitle = normalizeText(wanted.title);
  const wantedArtist = normalizeText(wanted.artist);
  const normTitle = normalizeText(title);
  const normChannel = normalizeText(channel);

  // Require the wanted song title to appear somewhere in the video title.
  if (wantedTitle) {
    const titleTokens = wantedTitle.split(/[^a-z0-9]+/).filter((token) => token.length > 1);
    const titleMatches =
      normTitle.includes(wantedTitle) ||
      (titleTokens.length > 0 && titleTokens.every((token) => normTitle.includes(token)));
    if (!titleMatches) return null;
  }

  let score = 0;
  // Song title match strength.
  if (wantedTitle) {
    if (normTitle === wantedTitle) score += 14;
    else if (normTitle.includes(wantedTitle)) score += 10;
    else score += 5;
  }

  // Artist must be present in either the video title or channel name.
  if (wantedArtist) {
    const artistTokens = wantedArtist.split(/[^a-z0-9]+/).filter((token) => token.length > 1);
    const artistInTitle = normTitle.includes(wantedArtist);
    const artistInChannel = normChannel.includes(wantedArtist);
    const tokenHit =
      artistTokens.length > 0 &&
      artistTokens.filter((token) => combined.includes(token)).length >= Math.ceil(artistTokens.length / 2);
    if (artistInChannel) score += 9;
    else if (artistInTitle) score += 7;
    else if (tokenHit) score += 3;
    else return null;
  }

  // Official music video signals.
  if (OFFICIAL_VIDEO_PATTERN.test(title)) score += 8;
  else if (/\bmusic\s+video\b/i.test(title)) score += 4;
  else if (/\bofficial\b/i.test(title)) score += 3;
  if (/\bvevo\b/i.test(channel)) score += 6;
  else if (/\bofficial\b/i.test(channel)) score += 4;
  else if (OFFICIAL_CHANNEL_PATTERN.test(combined)) score += 1;

  // Penalize auto-generated "Artist - Topic" uploads (audio only).
  if (AUTO_GENERATED_PATTERN.test(channel) || /\btopic\b/i.test(channel)) score -= 12;

  // Mildly prefer full-length videos over clips/shorts.
  if (candidate.duration && candidate.duration > 0) {
    if (candidate.duration >= 90 && candidate.duration <= 480) score += 1;
    else if (candidate.duration < 45) score -= 2;
  }
  return score;
}

/** Filters out rejected candidates and sorts the rest by music-video score. */
export function rankMusicVideoCandidates(
  tracks: ClientTrack[],
  wanted: { title: string; artist: string },
): ClientTrack[] {
  return tracks
    .map((track) => ({ track, score: scoreMusicVideoCandidate(track, wanted) }))
    .filter((entry): entry is { track: ClientTrack; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
}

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
  const markers = ['var ytInitialData = ', 'ytInitialData = '];
  for (const marker of markers) {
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

function parseDurationLabel(label: string): number {
  const parts = label
    .trim()
    .split(':')
    .map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function runsText(value: unknown): string {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  if (typeof record.simpleText === 'string') return record.simpleText;
  const runs = record.runs;
  if (!Array.isArray(runs)) return '';
  return runs
    .map((run) => {
      const item = run && typeof run === 'object' ? (run as Record<string, unknown>) : {};
      return typeof item.text === 'string' ? item.text : '';
    })
    .join('');
}

interface RawVideoRenderer {
  videoId?: string;
  title?: unknown;
  ownerText?: unknown;
  longBylineText?: unknown;
  lengthText?: { simpleText?: string };
  thumbnail?: { thumbnails?: Array<{ url?: string }> };
}

function collectVideoRenderers(root: unknown, limit: number): RawVideoRenderer[] {
  const found: RawVideoRenderer[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0 && found.length < limit) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let index = node.length - 1; index >= 0; index -= 1) stack.push(node[index]);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (record.videoRenderer && typeof record.videoRenderer === 'object') {
      found.push(record.videoRenderer as RawVideoRenderer);
      if (found.length >= limit) break;
    }
    const keys = Object.keys(record);
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      stack.push(record[keys[index]]);
    }
  }
  return found;
}

/** Server-side audio stream proxy URL for a YouTube video (m4a/webm, Range-aware). */
export function youtubeAudioStreamUrl(videoId: string): string {
  return `/api/youtube/audio-stream?videoId=${encodeURIComponent(String(videoId))}`;
}

/** Parses a public YouTube playlist via its RSS feed (no API key required). */
export async function fetchYouTubePlaylist(playlistId: string, limit = 24): Promise<ClientTrack[]> {
  const id = playlistId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!id) return [];
  const response = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(id)}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/atom+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`YouTube playlist feed responded with HTTP ${response.status}`);
  const xml = await response.text();
  const now = Date.now();
  const entries = xml.split('<entry>').slice(1);
  const tracks: ClientTrack[] = [];
  for (const entry of entries) {
    if (tracks.length >= Math.max(1, Math.min(50, limit))) break;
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
      coverArt: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      audioUrl: youtubeAudioStreamUrl(videoId),
      streamUrl: youtubeAudioStreamUrl(videoId),
      source: 'youtube',
      sourceId: videoId,
      shareUrl: `${YT_ORIGIN}/watch?v=${videoId}`,
      addedAt: now + tracks.length,
    });
  }
  return tracks;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

/** Searches YouTube via the Data API v3 when a key is supplied; throws on failure. */
async function searchYouTubeDataApi(query: string, limit: number, apiKey: string): Promise<ClientTrack[]> {
  const response = await fetch(
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10` +
      `&maxResults=${encodeURIComponent(String(limit))}&q=${encodeURIComponent(query)}&key=${encodeURIComponent(apiKey)}`,
    { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) throw new Error(`YouTube Data API responded with HTTP ${response.status}`);
  const data = (await response.json()) as {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: { title?: string; channelTitle?: string; thumbnails?: Record<string, { url?: string }> };
    }>;
  };
  const now = Date.now();
  const tracks: ClientTrack[] = [];
  for (const item of data.items ?? []) {
    const videoId = item.id?.videoId;
    const rawTitle = item.snippet?.title?.trim() ?? '';
    if (!videoId || !rawTitle) continue;
    const rawArtist = (item.snippet?.channelTitle ?? '').trim();
    const parsed = parseTrackMetadata({ title: rawTitle, artist: rawArtist, album: '' });
    const thumbnails = item.snippet?.thumbnails ?? {};
    const coverArt =
      thumbnails.medium?.url ||
      thumbnails.high?.url ||
      thumbnails.default?.url ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    tracks.push({
      id: `youtube:${videoId}`,
      title: parsed.title,
      artist: parsed.artist,
      album: parsed.album,
      duration: 0,
      coverArt,
      audioUrl: youtubeAudioStreamUrl(videoId),
      streamUrl: youtubeAudioStreamUrl(videoId),
      source: 'youtube',
      sourceId: videoId,
      shareUrl: `${YT_ORIGIN}/watch?v=${videoId}`,
      addedAt: now + tracks.length,
    });
  }
  return tracks;
}

/** Searches YouTube videos. Uses the Data API when `apiKey` is set, otherwise scrapes keylessly. */
export async function searchYouTube(query: string, limit = 12, apiKey = ''): Promise<ClientTrack[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit) || 12));
  if (apiKey.trim()) {
    try {
      const tracks = await searchYouTubeDataApi(q, safeLimit, apiKey.trim());
      if (tracks.length > 0) return tracks;
    } catch {
      // Data API key missing/invalid or quota exhausted - fall back to keyless scraping.
    }
  }
  const response = await fetch(`${YT_ORIGIN}/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D`, {
    headers: {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'en-US,en;q=0.9',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`YouTube search responded with HTTP ${response.status}`);
  const html = await response.text();
  const data = parseInitialData(html);
  if (!data) throw new Error('Could not read YouTube search results');
  const renderers = collectVideoRenderers(data, safeLimit * 2);
  const now = Date.now();
  const tracks: ClientTrack[] = [];
  const seen = new Set<string>();
  for (const renderer of renderers) {
    const videoId = renderer.videoId;
    if (!videoId || seen.has(videoId)) continue;
    const rawTitle = runsText(renderer.title).trim();
    if (!rawTitle) continue;
    const rawArtist = (runsText(renderer.ownerText) || runsText(renderer.longBylineText) || '').trim();
    const parsed = parseTrackMetadata({ title: rawTitle, artist: rawArtist, album: '' });
    const thumbnails = renderer.thumbnail?.thumbnails ?? [];
    const coverArt = thumbnails[thumbnails.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const duration = parseDurationLabel(renderer.lengthText?.simpleText || '');
    seen.add(videoId);
    tracks.push({
      id: `youtube:${videoId}`,
      title: parsed.title,
      artist: parsed.artist,
      album: parsed.album,
      duration,
      coverArt,
      audioUrl: youtubeAudioStreamUrl(videoId),
      streamUrl: youtubeAudioStreamUrl(videoId),
      source: 'youtube',
      sourceId: videoId,
      shareUrl: `${YT_ORIGIN}/watch?v=${videoId}`,
      addedAt: now + tracks.length,
    });
    if (tracks.length >= safeLimit) break;
  }
  return tracks;
}
