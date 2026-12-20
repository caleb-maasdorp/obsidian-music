/**
 * Keyless YouTube search (scrapes the public results page's ytInitialData).
 * Used for SearchView's YouTube tab, Spotify recovery matching and locating
 * official music videos for the full-screen player.
 */

import { USER_AGENT, type ClientTrack } from './common.ts';

const YT_ORIGIN = 'https://www.youtube.com';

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
    const title = decodeXmlEntities(/<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] ?? '').trim();
    if (!title) continue;
    const artist =
      decodeXmlEntities(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/.exec(entry)?.[1] ?? '').trim() || 'YouTube';
    tracks.push({
      id: `youtube:${videoId}`,
      title,
      artist,
      album: 'YouTube Music',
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

/** Searches YouTube videos without an API key. Returns playable-metadata-only tracks. */
export async function searchYouTube(query: string, limit = 12): Promise<ClientTrack[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = Math.min(30, Math.max(1, Math.floor(limit) || 12));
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
    const title = runsText(renderer.title).trim();
    if (!title) continue;
    const artist = (runsText(renderer.ownerText) || runsText(renderer.longBylineText) || 'YouTube').trim();
    const thumbnails = renderer.thumbnail?.thumbnails ?? [];
    const coverArt = thumbnails[thumbnails.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const duration = parseDurationLabel(renderer.lengthText?.simpleText || '');
    seen.add(videoId);
    tracks.push({
      id: `youtube:${videoId}`,
      title,
      artist,
      album: 'YouTube',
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
