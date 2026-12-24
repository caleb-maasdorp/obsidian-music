/**
 * Standalone runtime core: platform detection, health probing, and a
 * CORS-free HTTPS request helper for the on-device resolvers.
 *
 * Transport selection:
 *   - Capacitor native (iOS): CapacitorHttp (native URLSession, no CORS).
 *   - Electron renderer: window.electronAPI.netFetch (main-process fetch).
 *   - Plain web: window.fetch (server proxy mode, kept as a fallback).
 *
 * This module intentionally has no imports from the rest of the app so both
 * `base.ts` and the resolvers can depend on it without circular imports.
 */

import { Capacitor, CapacitorHttp } from '@capacitor/core';

export interface ElectronNetResult {
  ok: boolean;
  status: number;
  headers?: Record<string, string>;
  text?: string;
  dataBase64?: string;
}

interface ElectronBridge {
  netFetch?: (
    url: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      responseType?: 'text' | 'base64';
    },
  ) => Promise<ElectronNetResult>;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridge;
  }
}

// ---------- detection ----------

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(/\/+$/, '');

let probePromise: Promise<boolean> | null = null;
let serverReachable: boolean | null = null;

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

/**
 * Returns true when the on-device resolver path should be used:
 *   - the app is running inside a Capacitor native shell (iOS), or
 *   - the `/api/health` endpoint of the API server is unreachable.
 */
export function isStandaloneMode(): boolean {
  return isNativePlatform() || serverReachable === false;
}

export function markServerUnreachable(): void {
  if (!isNativePlatform()) serverReachable = false;
}

export function markServerReachable(): void {
  if (!isNativePlatform()) serverReachable = true;
}

/** Probes `/api/health` once (non-native platforms only). Never throws. */
export function probeStandaloneMode(): Promise<boolean> {
  if (isNativePlatform()) return Promise.resolve(true);
  if (probePromise) return probePromise;
  probePromise = (async () => {
    if (!isBrowser()) {
      serverReachable = false;
      return true;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(`${API_BASE}/api/health`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      serverReachable = response.ok;
    } catch {
      serverReachable = false;
    } finally {
      window.clearTimeout(timer);
    }
    return serverReachable === false;
  })();
  return probePromise;
}

/** Ensures the initial health probe has completed before routing an API call. */
export async function ensureStandaloneProbe(): Promise<boolean> {
  if (isStandaloneMode()) return true;
  return probeStandaloneMode();
}

// ---------- generic helpers ----------

export interface TrackPayload {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  coverArt?: string;
  audioUrl: string;
  streamUrl?: string;
  sourceId?: string;
  source?: string;
  genre?: string;
  license?: string;
  shareUrl?: string;
  year?: number;
  addedAt?: number;
  artistAvatar?: string;
  artworkUrl?: string;
  uploader?: string;
  tags?: string[];
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

export function pickNumber(record: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed =
    typeof value === 'number'
      ? Math.floor(value)
      : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function normalizeText(value: string): string {
  return (value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Sanitize a search query: trim, limit length, strip control chars. */
export function sanitizeSearchQuery(query: string): string {
  if (typeof query !== 'string') return '';
  let value = query.trim();
  if (value.length > 200) value = value.slice(0, 200);
  value = value.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  return value;
}

/** Ensure an external URL uses HTTPS. */
export function ensureHttpsUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return url;
  }
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

// ---------- binary/base64 ----------

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
    let part = '';
    for (let index = 0; index < slice.length; index += 1) {
      part += String.fromCharCode(slice[index]);
    }
    binary += part;
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

// ---------- HTTPS fetch ----------

export interface StandaloneInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  responseType?: 'text' | 'json' | 'arraybuffer';
}

export interface StandaloneResult {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  text: string;
  buffer?: ArrayBuffer;
}

function normalizeHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value == null) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

async function nativeRequest(url: string, init: StandaloneInit): Promise<StandaloneResult> {
  const wantsBuffer = init.responseType === 'arraybuffer';
  const timeout = init.timeoutMs ?? 15000;
  const response = await CapacitorHttp.request({
    url,
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
    data: init.body,
    responseType: wantsBuffer ? 'arraybuffer' : 'text',
    connectTimeout: timeout,
    readTimeout: timeout,
  });
  const status = Number(response.status) || 0;
  const headers = normalizeHeaders(response.headers);
  let text = '';
  let buffer: ArrayBuffer | undefined;
  if (wantsBuffer) {
    const rawData = response.data;
    if (typeof rawData === 'string') {
      buffer = base64ToArrayBuffer(rawData);
      text = rawData;
    } else if (rawData && typeof rawData === 'object') {
      text = JSON.stringify(rawData);
    }
  } else if (typeof response.data === 'string') {
    text = response.data;
  } else if (response.data != null) {
    text = JSON.stringify(response.data);
  }
  return { ok: status >= 200 && status < 300, status, headers, text, buffer };
}

async function electronRequest(url: string, init: StandaloneInit): Promise<StandaloneResult | null> {
  const bridge = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!bridge?.netFetch) return null;
  const wantsBuffer = init.responseType === 'arraybuffer';
  const result = await bridge.netFetch(url, {
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
    body: init.body,
    responseType: wantsBuffer ? 'base64' : 'text',
  });
  const status = Number(result.status) || 0;
  const headers = normalizeHeaders(result.headers);
  let buffer: ArrayBuffer | undefined;
  if (wantsBuffer && result.dataBase64) buffer = base64ToArrayBuffer(result.dataBase64);
  return {
    ok: Boolean(result.ok),
    status,
    headers,
    text: result.text ?? '',
    buffer,
  };
}

async function webRequest(url: string, init: StandaloneInit): Promise<StandaloneResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15000);
  try {
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: init.headers,
      body: init.body,
      signal: controller.signal,
    });
    const headers = normalizeHeaders(Object.fromEntries(response.headers.entries()));
    if (init.responseType === 'arraybuffer') {
      const buffer = await response.arrayBuffer();
      return { ok: response.ok, status: response.status, headers, text: '', buffer };
    }
    const text = await response.text();
    return { ok: response.ok, status: response.status, headers, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Performs an HTTPS GET/POST without CORS restrictions when running in a
 * native shell or Electron. Rejects non-HTTPS URLs.
 */
export async function standaloneRequest(url: string, init: StandaloneInit = {}): Promise<StandaloneResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS requests are allowed');
  }
  if (isNativePlatform()) return nativeRequest(parsed.toString(), init);
  const electronResult = await electronRequest(parsed.toString(), init);
  if (electronResult) return electronResult;
  return webRequest(parsed.toString(), init);
}

export async function standaloneText(url: string, init: StandaloneInit = {}): Promise<string> {
  const result = await standaloneRequest(url, { ...init, responseType: 'text' });
  if (!result.ok) {
    const error = new Error(`HTTP ${result.status}`) as Error & { status?: number };
    error.status = result.status;
    throw error;
  }
  return result.text;
}

export async function standaloneJson<T>(url: string, init: StandaloneInit = {}): Promise<T> {
  const result = await standaloneRequest(url, { ...init, responseType: 'text' });
  if (!result.ok) {
    const error = new Error(`HTTP ${result.status}`) as Error & { status?: number };
    error.status = result.status;
    throw error;
  }
  const text = (result.text || '').trim();
  if (!text) return null as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('Upstream returned an unreadable response');
  }
}

export async function standaloneBuffer(url: string, init: StandaloneInit = {}): Promise<ArrayBuffer> {
  const result = await standaloneRequest(url, { ...init, responseType: 'arraybuffer' });
  if (!result.ok) {
    const error = new Error(`HTTP ${result.status}`) as Error & { status?: number };
    error.status = result.status;
    throw error;
  }
  return result.buffer ?? new ArrayBuffer(0);
}

/** Low-level raw request (used by the standalone API dispatcher). */
export { API_BASE as STANDALONE_API_BASE };
