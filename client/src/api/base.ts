/**
 * Tiny fetch wrapper for the Obsidian API server.
 * Normalizes error messages and timeouts across all API calls, and attaches
 * browser-local module settings (Settings -> Modules & APIs) as headers.
 */

import { apiSettingsHeaders } from '../utils/apiSettings';
import {
  ensureStandaloneProbe,
  isStandaloneMode,
  markServerReachable,
  markServerUnreachable,
  standaloneApiJson,
} from './standalone';

export const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(/\/+$/, '');

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  timeoutMs?: number;
}

export async function apiJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  // Decide once whether a local API server is reachable; native shells and
  // server-less installs answer every /api/* request on-device.
  await ensureStandaloneProbe();
  if (isStandaloneMode()) {
    try {
      return await standaloneApiJson<T>(path, options);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const message = error instanceof Error && error.message ? error.message : 'Request failed';
      const status =
        error && typeof error === 'object' && 'status' in error && typeof (error as { status?: unknown }).status === 'number'
          ? (error as { status: number }).status
          : 502;
      throw new ApiError(message, status);
    }
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs ?? 20000);
  const hasBody = options.body !== undefined;

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...apiSettingsHeaders(),
        ...(hasBody
          ? { 'Content-Type': 'application/json', Accept: 'application/json' }
          : { Accept: 'application/json' }),
      },
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      let message = `Request failed with HTTP ${response.status}`;
      if (payload && typeof payload === 'object' && 'error' in payload) {
        const upstream = (payload as { error?: unknown }).error;
        if (typeof upstream === 'string' && upstream.trim()) message = upstream;
      }
      throw new ApiError(message, response.status);
    }

    markServerReachable();
    return payload as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError('The request timed out. Is the Obsidian API server running?', 0);
    }
    // Network failure: remember that the server is unreachable so subsequent
    // requests (and playback/downloads) switch to the on-device resolvers.
    markServerUnreachable();
    const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
    throw new ApiError(`Cannot reach the Obsidian API server${detail}. Start it with "npm run dev" in server/.`, 0);
  } finally {
    window.clearTimeout(timeout);
  }
}

/** Resolves an API path returned by the server (e.g. /api/soundcloud/stream) against API_BASE. */
export function resolveApiUrl(path: string): string {
  if (!path) return path;
  if (isStandaloneMode()) return path;
  if (/^\/api\//.test(path)) return `${API_BASE}${path}`;
  return path;
}

/**
 * Builds a same-origin proxied URL for streaming or fetching a remote resource.
 * Same-server API stream paths (/api/soundcloud/stream, /api/audiomack/stream)
 * are returned as-is so they are never wrapped inside the proxy.
 */
export function proxyUrl(url: string): string {
  if (isStandaloneMode()) return url;
  if (/^\/api\//.test(url)) return resolveApiUrl(url);
  return `${API_BASE}/api/proxy?url=${encodeURIComponent(url)}`;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Something went wrong';
}
