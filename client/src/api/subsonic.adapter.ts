/**
 * Subsonic / Navidrome adapter.
 *
 * Authentication (MD5 salt+token) is performed by the Obsidian API server so the
 * browser does not need an MD5 implementation. The returned Track objects carry
 * fully-qualified stream / cover URLs, which the audio engine plays directly
 * (Navidrome and Subsonic servers expose CORS-enabled REST endpoints).
 */

import type { SubsonicConfig, Track } from '../types';
import { apiJson } from './base';

export interface SubsonicPingResult {
  ok: boolean;
  type: string;
  serverVersion: string;
  apiVersion: string;
}

export function isSubsonicConfigured(config: SubsonicConfig): boolean {
  return Boolean(config.url.trim() && config.username.trim() && config.password);
}

function configParams(config: SubsonicConfig): URLSearchParams {
  return new URLSearchParams({
    url: config.url.trim(),
    username: config.username.trim(),
    password: config.password,
  });
}

export async function pingSubsonic(config: SubsonicConfig): Promise<SubsonicPingResult> {
  return apiJson<SubsonicPingResult>(`/api/subsonic/ping?${configParams(config).toString()}`, {
    timeoutMs: 15000,
  });
}

export async function searchSubsonic(config: SubsonicConfig, query: string, limit = 24): Promise<Track[]> {
  const params = configParams(config);
  params.set('q', query);
  params.set('limit', String(limit));
  const data = await apiJson<{ tracks: Track[] }>(`/api/subsonic/search?${params.toString()}`, {
    timeoutMs: 20000,
  });
  return (data.tracks ?? []).map((track) => ({ ...track, addedAt: track.addedAt || Date.now() }));
}
