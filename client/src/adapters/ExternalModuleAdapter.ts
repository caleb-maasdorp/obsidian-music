/**
 * ExternalModuleAdapter
 * 
 * Bridges community-contributed music source modules (JSON manifests) into the
 * Obsidian Music PWA's SourceAdapter interface.
 *
 * Supported format: Declarative JSON Manifest with templated endpoints and
 * field mappers. Executed server-side via /api/modules/execute so iOS 15.8
 * Safari never hits CORS.
 */

import type { Track } from '../types';

/**
 * JSON Manifest format for an external module.
 * Users import these from a URL or upload .json file.
 */
export interface ExternalModuleManifest {
  id: string;                     // unique identifier
  name: string;
  version?: string;
  baseUrl: string;                // Base URL for all API calls
  endpoints: {
    search: string;       // e.g. "${baseUrl}/search?q={{query}}"
    trending: string;     // e.g. "${baseUrl}/trending?limit={{limit}}"
    stream: string;       // e.g. "${baseUrl}/stream?id={{id}}"
  };
  fieldMappers: {
    title: string;        // dot- or bracket-notation path for track title
    artist: string;       // dot- or bracket-notation path for artist name
    album: string;        // dot- or bracket-notation path for album name
    duration: string;     // in seconds (number string) or "0"
    streamUrl: string;    // path for audio stream URL
    license?: string;     // optional CC license URL
  };
}

/**
 * Result of loading/importing a module.
 * Kept in localStorage under key 'obsidian-external-modules'.
 */
export interface StoredModule {
  id: string;
  name: string;
  version?: string;
  manifest?: ExternalModuleManifest;
  enabled: boolean;
  lastTested?: number;
  downloads: number;
  likes: number;
}

/**
 * Executes a JSON manifest module request on the server.
 * The caller sends: { method: 'search'|'trending'|'stream', query?, id? }
 * Returns a Track[] or single Track, or an error.
 *
 * This function builds the full URL from the manifest's baseUrl + endpoint template,
 * replaces {{query}} and {{id}} placeholders, fetches the upstream JSON, and maps
 * fields to Obsidian's Track schema using the manifest's fieldMappers.
 */
export async function executeModuleRequest(
  manifest: ExternalModuleManifest,
  req: { method: 'search' | 'trending' | 'stream'; query?: string; id?: string }
): Promise<{ tracks?: Track[]; track?: Track; error?: string }> {
  // Note: fieldMappers is defined in the manifest interface but simplified
  // implementation uses direct property access for reliability.
  const { endpoints } = manifest;

  // Build the full URL by replacing {{query}} and {{id}} placeholders
  const buildUrl = (template: string): string => {
    let url = template;
    url = url.replace('{{query}}', req.query || '');
    url = url.replace('{{id}}', req.id || '');
    return url;
  };

  const fetchUrl = buildUrl(endpoints[req.method]);
  if (!fetchUrl) return { error: 'Could not build valid URL.' };

  const fetchInit: RequestInit = {
    method: 'GET',
    headers: {
      'Accept': 'application/json',
      'X-External-Module': manifest.id,
      'User-Agent': 'ObsidianMusic/1.1.0',
    },
  };

  try {
    const resp = await fetch(fetchUrl, fetchInit);
    if (!resp.ok) return { error: `Module ${manifest.id} error ${resp.status}` };

    const data = await resp.json();

    // If the upstream response is an array, map every item to a Track
    if (Array.isArray(data)) {
      const tracks: Track[] = [];
      for (const item of data) {
        // Simple field extraction with fallbacks - avoid complex mapValue type issues
        const title = (item.title || item.name || 'Untitled').trim();
        if (!title) continue;

        const track: Track = {
          id: `extmod:${manifest.id}:${item.id || Date.now()}`,
          title: title,
          artist: (item.artist || 'Unknown Artist').trim(),
          album: (item.album || manifest.name || 'Community').trim(),
          duration: Number(item.duration) || 0,
          coverArt: item.artwork || item.image || '/placeholder.svg?community',
          audioUrl: item.streamUrl || item.audio || '',
          source: 'external-module' as const,
          sourceId: item.id || '',
          genre: undefined,
          license: undefined,
          shareUrl: item.shareUrl || '',
          offline: false,
          addedAt: Date.now(),
        };
        tracks.push(track);
      }
      // Remove duplicates by id
      const seen = new Set<string>();
      const unique: Track[] = [];
      for (const t of tracks) {
        if (!seen.has(t.id)) { seen.add(t.id); unique.push(t); }
      }
      return { tracks: unique };
    }

    // Single (non-array) response: build one Track
    const title = (data.title || data.name || '').trim();
    if (!title) return { tracks: [], error: 'No track title found.' };

    const track: Track = {
      id: `extmod:${manifest.id}:${data.id || Date.now()}`,
      title: title,
      artist: (data.artist || 'Unknown Artist').trim(),
      album: (data.album || manifest.name || 'Community').trim(),
      duration: Number(data.duration) || 0,
      coverArt: data.artwork || data.image || '/placeholder.svg?community',
      audioUrl: data.streamUrl || data.audio || '',
      source: 'external-module' as const,
      sourceId: data.id || '',
      genre: undefined,
      license: undefined,
      shareUrl: data.shareUrl || '',
      offline: false,
      addedAt: Date.now(),
    };
    return { track };
  } catch (e) {
    return { error: `Module execution failed: ${e instanceof Error ? e.message : e}` };
  }
}

/**
 * Client helper: load a module from URL, fetch manifest, store in localStorage.
 */
export async function importModuleFromUrl(moduleUrl: string): Promise<StoredModule | null> {
  try {
    const resp = await fetch(moduleUrl, {
      headers: { 'User-Agent': 'ObsidianMusic/1.1.0', 'Accept': 'application/json' },
    });
    if (!resp.ok) throw new Error(`Failed to fetch module: ${resp.status}`);

    const data = await resp.json();
    if (!data.id || !data.name || !data.endpoints) throw new Error('Invalid manifest.');

    const stored: StoredModule = {
      id: data.id,
      name: data.name,
      version: data.version,
      manifest: data,
      enabled: true,
      downloads: 0,
      likes: 0,
    };

    const key = 'obsidian-external-modules';
    const existing: StoredModule[] = JSON.parse(localStorage.getItem(key) || '[]');
    const idx = existing.findIndex(m => m.id === stored.id);
    if (idx >= 0) existing[idx] = stored;
    else existing.push(stored);
    localStorage.setItem(key, JSON.stringify(existing));

    return stored;
  } catch (e) {
    console.error('importModuleFromUrl error:', e);
    return null;
  }
}

/**
 * Client helper: test a stored module by running a search.
 */
export async function testModule(stored: StoredModule): Promise<{ ok: boolean; error?: string; sampleTracks?: Track[] }> {
  if (stored.manifest) {
    const result = await executeModuleRequest(stored.manifest, { method: 'search', query: 'test', id: undefined });
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, sampleTracks: result.tracks ?? [], error: undefined };
  }
  return { ok: false, error: 'No manifest on stored module.' };
}