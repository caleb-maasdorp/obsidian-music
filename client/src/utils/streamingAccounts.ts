/**
 * Spotify + Last.fm account connections and listening-data readers.
 *
 * Everything here runs entirely in the browser / on-device shell:
 * - Spotify uses OAuth 2.0 Authorization Code + PKCE (no client secret needed).
 * - Last.fm uses its API key + shared secret desktop auth flow.
 * - Credentials and tokens live only in localStorage on this device.
 *
 * The OAuth providers' APIs both allow browser CORS requests, so this works in
 * the PWA, the Electron shell, and the standalone iOS build (no server needed).
 */

import type { SpotifyEntry } from '../types';
import { md5 } from './md5';

const STORAGE_KEY = 'obsidian-streaming-accounts-v1';
const SPOTIFY_PENDING_KEY = 'obsidian-spotify-oauth-pending';
const LASTFM_PENDING_KEY = 'obsidian-lastfm-oauth-pending';
const PENDING_TTL_MS = 20 * 60 * 1000;

export type StreamingProvider = 'spotify' | 'lastfm';

export type SyncPhase = 'idle' | 'fetching' | 'matching' | 'saving' | 'error';

export interface ProviderProgress {
  phase: SyncPhase;
  done: number;
  total: number;
  current: string;
  error?: string;
}

export interface SpotifyConnection {
  accountName: string;
  accountId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
  product?: string;
  connectedAt: number;
  lastSyncedAt: number | null;
  lastSyncSummary: string;
  playlistId?: string;
  unmatchedAt?: Record<string, number>;
}

export interface LastFmConnection {
  accountName: string;
  sessionKey: string;
  connectedAt: number;
  lastSyncedAt: number | null;
  lastSyncSummary: string;
  playlistId?: string;
  unmatchedAt?: Record<string, number>;
}

export interface StreamingAccountsState {
  spotify: SpotifyConnection | null;
  lastfm: LastFmConnection | null;
  spotifyClientId: string;
  spotifyRedirectUri: string;
  lastfmApiKey: string;
  lastfmApiSecret: string;
  lastfmCallbackUrl: string;
  autoSync: boolean;
  intervalHours: number;
  maxNewMatchesPerSync: number;
}

export const DEFAULT_STREAMING_ACCOUNTS: StreamingAccountsState = {
  spotify: null,
  lastfm: null,
  spotifyClientId: '',
  spotifyRedirectUri: '',
  lastfmApiKey: '',
  lastfmApiSecret: '',
  lastfmCallbackUrl: '',
  autoSync: true,
  intervalHours: 6,
  maxNewMatchesPerSync: 30,
};

const SPOTIFY_SCOPES = [
  'user-library-read',
  'user-read-recently-played',
  'user-top-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-read-private',
].join(' ');

const listeners = new Set<() => void>();

const IDLE_PROGRESS: ProviderProgress = { phase: 'idle', done: 0, total: 0, current: '' };
const progressByProvider: Record<StreamingProvider, ProviderProgress> = {
  spotify: { ...IDLE_PROGRESS },
  lastfm: { ...IDLE_PROGRESS },
};

export function subscribeStreamingAccounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitStreamingAccountsChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A broken listener must not break sync.
    }
  }
}

export function getSyncProgress(provider: StreamingProvider): ProviderProgress {
  return progressByProvider[provider];
}

export function setSyncProgress(provider: StreamingProvider, patch: Partial<ProviderProgress>): void {
  progressByProvider[provider] = { ...progressByProvider[provider], ...patch };
  emitStreamingAccountsChanged();
}

export function resetSyncProgress(provider: StreamingProvider): void {
  progressByProvider[provider] = { ...IDLE_PROGRESS };
  emitStreamingAccountsChanged();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseUnmatchedAt(value: unknown): Record<string, number> | undefined {
  const record = asRecord(value);
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(record)) {
    const time = Number(raw);
    if (key && Number.isFinite(time) && time > 0) out[key] = time;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function loadStreamingAccounts(): StreamingAccountsState {
  if (typeof window === 'undefined') return { ...DEFAULT_STREAMING_ACCOUNTS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STREAMING_ACCOUNTS };
    const parsed = asRecord(JSON.parse(raw) as unknown);
    const spotifyRaw = asRecord(parsed.spotify);
    const lastfmRaw = asRecord(parsed.lastfm);

    const spotify: SpotifyConnection | null =
      spotifyRaw.accountId || spotifyRaw.accessToken
        ? {
            accountName: asString(spotifyRaw.accountName) || 'Spotify account',
            accountId: asString(spotifyRaw.accountId),
            accessToken: asString(spotifyRaw.accessToken),
            refreshToken: asString(spotifyRaw.refreshToken),
            expiresAt: Number(spotifyRaw.expiresAt) || 0,
            scope: asString(spotifyRaw.scope),
            product: asString(spotifyRaw.product) || undefined,
            connectedAt: Number(spotifyRaw.connectedAt) || Date.now(),
            lastSyncedAt: typeof spotifyRaw.lastSyncedAt === 'number' ? spotifyRaw.lastSyncedAt : null,
            lastSyncSummary: asString(spotifyRaw.lastSyncSummary),
            playlistId: asString(spotifyRaw.playlistId) || undefined,
            unmatchedAt: parseUnmatchedAt(spotifyRaw.unmatchedAt),
          }
        : null;

    const lastfm: LastFmConnection | null =
      lastfmRaw.accountName || lastfmRaw.sessionKey
        ? {
            accountName: asString(lastfmRaw.accountName),
            sessionKey: asString(lastfmRaw.sessionKey),
            connectedAt: Number(lastfmRaw.connectedAt) || Date.now(),
            lastSyncedAt: typeof lastfmRaw.lastSyncedAt === 'number' ? lastfmRaw.lastSyncedAt : null,
            lastSyncSummary: asString(lastfmRaw.lastSyncSummary),
            playlistId: asString(lastfmRaw.playlistId) || undefined,
            unmatchedAt: parseUnmatchedAt(lastfmRaw.unmatchedAt),
          }
        : null;

    return {
      spotify,
      lastfm,
      spotifyClientId: asString(parsed.spotifyClientId).trim(),
      spotifyRedirectUri: asString(parsed.spotifyRedirectUri).trim(),
      lastfmApiKey: asString(parsed.lastfmApiKey).trim(),
      lastfmApiSecret: asString(parsed.lastfmApiSecret).trim(),
      lastfmCallbackUrl: asString(parsed.lastfmCallbackUrl).trim(),
      autoSync: parsed.autoSync !== false,
      intervalHours: clampNumber(parsed.intervalHours, 6, 1, 72),
      maxNewMatchesPerSync: clampNumber(parsed.maxNewMatchesPerSync, 30, 5, 100),
    };
  } catch {
    return { ...DEFAULT_STREAMING_ACCOUNTS };
  }
}

export function saveStreamingAccounts(state: StreamingAccountsState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage can be unavailable in private modes; current session still works.
  }
}

export function updateStreamingSettings(patch: Partial<StreamingAccountsState>): StreamingAccountsState {
  const next: StreamingAccountsState = { ...loadStreamingAccounts(), ...patch };
  next.intervalHours = clampNumber(next.intervalHours, 6, 1, 72);
  next.maxNewMatchesPerSync = clampNumber(next.maxNewMatchesPerSync, 30, 5, 100);
  saveStreamingAccounts(next);
  emitStreamingAccountsChanged();
  return next;
}

export function disconnectProvider(provider: StreamingProvider): void {
  const state = loadStreamingAccounts();
  if (provider === 'spotify') {
    state.spotify = null;
    removeSessionItem(SPOTIFY_PENDING_KEY);
  } else {
    state.lastfm = null;
    removeSessionItem(LASTFM_PENDING_KEY);
  }
  saveStreamingAccounts(state);
  resetSyncProgress(provider);
}

/** Exact redirect URL to register with Spotify / Last.fm for this install. */
export function defaultRedirectUri(): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (url.pathname.endsWith('/index.html')) {
    url.pathname = url.pathname.slice(0, -'index.html'.length);
  }
  return url.toString();
}

function sessionGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function sessionSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Ignore storage failures; connect will report a helpful error below.
  }
}

function removeSessionItem(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Something went wrong while talking to the music service.';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function randomUrlSafeString(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256UrlSafe(input: string): Promise<string> {
  if (!crypto?.subtle) {
    throw new Error('Spotify sign-in needs a secure browser context (HTTPS or localhost).');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function cleanAuthParams(url: URL, keys: string[]): void {
  let changed = false;
  for (const key of keys) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (!changed) return;
  const search = url.searchParams.toString();
  window.history.replaceState({}, '', `${url.pathname}${search ? `?${search}` : ''}${url.hash}`);
}

// ===== Spotify OAuth (PKCE) =====

interface SpotifyTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface SpotifyPendingAuth {
  verifier: string;
  state: string;
  redirectUri: string;
  clientId: string;
  createdAt: number;
}

export async function beginSpotifyConnect(clientIdInput: string, redirectUriInput?: string): Promise<void> {
  if (typeof window === 'undefined') return;
  const clientId = clientIdInput.trim();
  if (!clientId) throw new Error('Enter your Spotify Client ID first.');
  const redirectUri = redirectUriInput?.trim() || defaultRedirectUri();
  try {
    new URL(redirectUri);
  } catch {
    throw new Error('The Spotify redirect URI is not a valid URL.');
  }

  const state = randomUrlSafeString(24);
  const verifier = randomUrlSafeString(64);
  const challenge = await sha256UrlSafe(verifier);

  updateStreamingSettings({ spotifyClientId: clientId, spotifyRedirectUri: redirectUri });
  const pending: SpotifyPendingAuth = { verifier, state, redirectUri, clientId, createdAt: Date.now() };
  sessionSet(SPOTIFY_PENDING_KEY, JSON.stringify(pending));

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SPOTIFY_SCOPES,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });
  window.location.assign(`https://accounts.spotify.com/authorize?${params.toString()}`);
}

async function requestSpotifyToken(body: URLSearchParams): Promise<SpotifyTokenResponse> {
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
  });
  let data: SpotifyTokenResponse = {};
  try {
    data = (await response.json()) as SpotifyTokenResponse;
  } catch {
    data = {};
  }
  if (!response.ok || !data.access_token) {
    const detail = data.error_description || data.error || `HTTP ${response.status}`;
    throw new Error(`Spotify authorization failed: ${detail}`);
  }
  return data;
}

async function ensureSpotifyAccessToken(forceRefresh = false): Promise<string> {
  const accounts = loadStreamingAccounts();
  const conn = accounts.spotify;
  if (!conn) throw new Error('Spotify is not connected.');
  if (!forceRefresh && conn.accessToken && conn.expiresAt - 60_000 > Date.now()) {
    return conn.accessToken;
  }
  if (!conn.refreshToken) {
    throw new Error('Spotify session expired. Disconnect and reconnect Spotify in Settings.');
  }
  if (!accounts.spotifyClientId) {
    throw new Error('Spotify Client ID is missing. Reconnect Spotify in Settings.');
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: conn.refreshToken,
    client_id: accounts.spotifyClientId,
  });
  let token: SpotifyTokenResponse;
  try {
    token = await requestSpotifyToken(body);
  } catch (error) {
    const message = errorMessage(error);
    if (/invalid|expired|revoked|grant/i.test(message)) {
      throw new Error('Spotify session expired or access was revoked. Disconnect and reconnect Spotify in Settings.');
    }
    throw error;
  }
  const latest = loadStreamingAccounts();
  if (latest.spotify && latest.spotify.accountId === conn.accountId) {
    latest.spotify = {
      ...latest.spotify,
      accessToken: token.access_token ?? '',
      refreshToken: token.refresh_token || latest.spotify.refreshToken,
      expiresAt: Date.now() + (Number(token.expires_in) || 3600) * 1000,
      scope: token.scope || latest.spotify.scope,
    };
    saveStreamingAccounts(latest);
  }
  return token.access_token ?? '';
}

async function spotifyGet<T>(path: string): Promise<T> {
  let token = await ensureSpotifyAccessToken();
  const request = () =>
    fetch(`https://api.spotify.com/v1${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });

  let response = await request();
  if (response.status === 401) {
    token = await ensureSpotifyAccessToken(true);
    response = await request();
  }
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get('Retry-After') || '0');
    if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 10) {
      await delay(retryAfter * 1000);
      response = await request();
    }
  }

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
    const record = asRecord(payload);
    const errorRecord = asRecord(record.error);
    const detail =
      asString(errorRecord.message) ||
      asString(record.error_description) ||
      asString(record.error) ||
      `HTTP ${response.status}`;
    if (response.status === 429) {
      throw new Error(`Spotify rate limit reached (${detail}). Try again in a few minutes.`);
    }
    throw new Error(`Spotify request failed: ${detail}`);
  }
  return payload as T;
}

interface SpotifyTrackObject {
  name?: string;
  is_local?: boolean;
  artists?: Array<{ name?: string }>;
  album?: { name?: string };
}

interface SpotifyPaging<T> {
  items?: T[];
  next?: string | null;
}

function entryFromSpotifyTrack(raw: SpotifyTrackObject | null | undefined): SpotifyEntry | null {
  if (!raw || raw.is_local) return null;
  const title = asString(raw.name).trim();
  const artist = (raw.artists ?? [])
    .map((item) => asString(item?.name).trim())
    .filter(Boolean)
    .join(', ');
  if (!title || !artist) return null;
  const album = asString(raw.album?.name).trim();
  return { title, artist, album: album || undefined };
}

function appendUniqueEntries(target: SpotifyEntry[], seen: Set<string>, items: Array<SpotifyEntry | null>): void {
  for (const item of items) {
    if (!item) continue;
    const key = `${item.title.toLowerCase()}|${item.artist.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(item);
  }
}

export async function fetchSpotifyEntries(): Promise<SpotifyEntry[]> {
  const accounts = loadStreamingAccounts();
  if (!accounts.spotify) throw new Error('Spotify is not connected.');
  const entries: SpotifyEntry[] = [];
  const seen = new Set<string>();

  // Recently played first so new listening shows up at the top of the sync queue.
  try {
    const recent = await spotifyGet<SpotifyPaging<{ track?: SpotifyTrackObject | null }>>(
      '/me/player/recently-played?limit=50',
    );
    appendUniqueEntries(
      entries,
      seen,
      (recent.items ?? []).map((item) => entryFromSpotifyTrack(item.track)),
    );
  } catch {
    // Recently played can be unavailable for some accounts; keep going with liked/top/playlists.
  }

  // Liked / saved songs (up to 300).
  let offset = 0;
  while (offset < 300) {
    const page = await spotifyGet<SpotifyPaging<{ track?: SpotifyTrackObject | null }>>(
      `/me/tracks?limit=50&offset=${offset}`,
    );
    const items = page.items ?? [];
    appendUniqueEntries(
      entries,
      seen,
      items.map((item) => entryFromSpotifyTrack(item.track)),
    );
    if (items.length < 50 || !page.next) break;
    offset += 50;
  }

  // Top tracks.
  try {
    const top = await spotifyGet<SpotifyPaging<SpotifyTrackObject>>('/me/top/tracks?limit=50&time_range=medium_term');
    appendUniqueEntries(entries, seen, (top.items ?? []).map((item) => entryFromSpotifyTrack(item)));
  } catch {
    // Optional data source.
  }

  // Playlists (first 20 playlists, first 50 tracks each).
  try {
    const playlists = await spotifyGet<
      SpotifyPaging<{ id?: string; name?: string; tracks?: { total?: number } }>
    >('/me/playlists?limit=20');
    for (const playlist of (playlists.items ?? []).slice(0, 12)) {
      if (!playlist.id) continue;
      const tracks = await spotifyGet<SpotifyPaging<{ track?: SpotifyTrackObject | null }>>(
        `/playlists/${encodeURIComponent(playlist.id)}/tracks?limit=50`,
      );
      appendUniqueEntries(
        entries,
        seen,
        (tracks.items ?? []).map((item) => entryFromSpotifyTrack(item.track)),
      );
      if (entries.length >= 600) break;
    }
  } catch {
    // Playlist reading requires extra scopes; liked/top/recent still work.
  }

  return entries.slice(0, 600);
}

// ===== Last.fm auth + listening data =====

interface LastFmCredentials {
  apiKey: string;
  apiSecret?: string;
}

interface LastFmCallOptions extends LastFmCredentials {
  signed?: boolean;
}

interface LastFmPendingAuth {
  token: string;
  apiKey: string;
  apiSecret: string;
  callbackUrl: string;
  createdAt: number;
}

export async function lastFmCall<T>(
  method: string,
  params: Record<string, string>,
  options: LastFmCallOptions,
): Promise<T> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new Error('Last.fm API key is missing.');
  const all: Record<string, string> = {
    method,
    api_key: apiKey,
    format: 'json',
    ...params,
  };
  if (options.signed) {
    const secret = (options.apiSecret ?? '').trim();
    if (!secret) throw new Error('Last.fm shared secret is required for account authorization.');
    const signatureBase = Object.keys(all)
      .filter((key) => key !== 'format' && key !== 'cb' && key !== 'callback')
      .sort()
      .map((key) => `${key}${all[key]}`)
      .join('');
    all.api_sig = md5(`${signatureBase}${secret}`);
  }
  const url = `https://ws.audioscrobbler.com/2.0/?${new URLSearchParams(all).toString()}`;
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Last.fm returned an unreadable response (HTTP ${response.status}).`);
  }
  const record = asRecord(data);
  if (!response.ok || record.error) {
    const message = asString(record.message) || asString(record.error) || `HTTP ${response.status}`;
    throw new Error(`Last.fm: ${message}`);
  }
  return data as T;
}

export async function beginLastFmConnect(
  apiKeyInput: string,
  apiSecretInput: string,
  callbackUrlInput?: string,
): Promise<void> {
  if (typeof window === 'undefined') return;
  const apiKey = apiKeyInput.trim();
  const apiSecret = apiSecretInput.trim();
  if (!apiKey) throw new Error('Enter your Last.fm API key first.');
  if (!apiSecret) throw new Error('Enter your Last.fm shared secret first.');
  const callbackUrl = callbackUrlInput?.trim() || defaultRedirectUri();

  const result = await lastFmCall<{ token?: string }>(
    'auth.getToken',
    {},
    { apiKey, apiSecret, signed: true },
  );
  const token = asString(result.token).trim();
  if (!token) throw new Error('Last.fm did not return an authorization token.');

  updateStreamingSettings({
    lastfmApiKey: apiKey,
    lastfmApiSecret: apiSecret,
    lastfmCallbackUrl: callbackUrl,
  });
  const pending: LastFmPendingAuth = { token, apiKey, apiSecret, callbackUrl, createdAt: Date.now() };
  sessionSet(LASTFM_PENDING_KEY, JSON.stringify(pending));

  const params = new URLSearchParams({ api_key: apiKey, token, cb: callbackUrl });
  window.location.assign(`https://www.last.fm/api/auth/?${params.toString()}`);
}

function singleOrArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return [value];
  return [];
}

function lastFmEntryFrom(raw: unknown): SpotifyEntry | null {
  const record = asRecord(raw);
  const title = asString(record.name).trim();
  const artistRaw = record.artist;
  let artist = '';
  if (typeof artistRaw === 'string') {
    artist = artistRaw.trim();
  } else {
    const artistRecord = asRecord(artistRaw);
    artist = asString(artistRecord.name).trim() || asString(artistRecord['#text']).trim();
  }
  if (!title || !artist) return null;
  const albumRaw = record.album;
  const albumRecord = asRecord(albumRaw);
  const album =
    typeof albumRaw === 'string'
      ? albumRaw.trim()
      : asString(albumRecord['#text']).trim() || asString(albumRecord.name).trim();
  return { title, artist, album: album || undefined };
}

export function parseLastFmEntries(payload: unknown, outerKey: string): SpotifyEntry[] {
  const outer = asRecord(asRecord(payload)[outerKey]);
  return singleOrArray(outer.track)
    .map((item) => lastFmEntryFrom(item))
    .filter((item): item is SpotifyEntry => Boolean(item));
}

export async function fetchLastFmEntries(): Promise<SpotifyEntry[]> {
  const accounts = loadStreamingAccounts();
  const conn = accounts.lastfm;
  if (!conn) throw new Error('Last.fm is not connected.');
  const apiKey = accounts.lastfmApiKey;
  if (!apiKey) throw new Error('Last.fm API key is missing. Reconnect Last.fm in Settings.');
  const user = conn.accountName;

  const entries: SpotifyEntry[] = [];
  const seen = new Set<string>();
  const add = (items: SpotifyEntry[]) => appendUniqueEntries(entries, seen, items);

  const recent = await lastFmCall<unknown>(
    'user.getRecentTracks',
    { user, limit: '100' },
    { apiKey },
  );
  add(parseLastFmEntries(recent, 'recenttracks'));

  const loved = await lastFmCall<unknown>(
    'user.getLovedTracks',
    { user, limit: '100' },
    { apiKey },
  );
  add(parseLastFmEntries(loved, 'lovedtracks'));

  const top = await lastFmCall<unknown>(
    'user.getTopTracks',
    { user, limit: '100', period: '3month' },
    { apiKey },
  );
  add(parseLastFmEntries(top, 'toptracks'));

  return entries.slice(0, 600);
}

// ===== OAuth callback handling =====

export interface AuthCallbackResult {
  ok: boolean;
  provider?: StreamingProvider;
  accountName?: string;
  message: string;
}

function readPending<T extends { createdAt: number }>(key: string): T | null {
  const raw = sessionGet(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as T;
    if (!parsed || typeof parsed !== 'object') return null;
    if (Date.now() - (Number(parsed.createdAt) || 0) > PENDING_TTL_MS) {
      removeSessionItem(key);
      return null;
    }
    return parsed;
  } catch {
    removeSessionItem(key);
    return null;
  }
}

async function handleSpotifyCallback(url: URL, pending: SpotifyPendingAuth): Promise<AuthCallbackResult> {
  removeSessionItem(SPOTIFY_PENDING_KEY);
  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    const description = url.searchParams.get('error_description') || oauthError;
    return { ok: false, provider: 'spotify', message: `Spotify authorization was cancelled or failed: ${description}` };
  }
  const code = url.searchParams.get('code') || '';
  const returnedState = url.searchParams.get('state') || '';
  if (!code) {
    return { ok: false, provider: 'spotify', message: 'Spotify did not return an authorization code.' };
  }
  if (returnedState !== pending.state) {
    return { ok: false, provider: 'spotify', message: 'Spotify sign-in state did not match. Please try connecting again.' };
  }
  try {
    const token = await requestSpotifyToken(
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: pending.redirectUri,
        client_id: pending.clientId,
        code_verifier: pending.verifier,
      }),
    );
    const profile = await (async () => {
      const response = await fetch('https://api.spotify.com/v1/me', {
        headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
      });
      const data = asRecord((await response.json().catch(() => ({}))) as unknown);
      if (!response.ok) {
        throw new Error(asString(asRecord(data.error).message) || `Spotify profile lookup failed (HTTP ${response.status}).`);
      }
      return data;
    })();
    const accountId = asString(profile.id);
    const accountName = asString(profile.display_name) || asString(profile.email) || accountId || 'Spotify account';
    const state = loadStreamingAccounts();
    state.spotify = {
      accountName,
      accountId,
      accessToken: token.access_token ?? '',
      refreshToken: token.refresh_token ?? '',
      expiresAt: Date.now() + (Number(token.expires_in) || 3600) * 1000,
      scope: token.scope ?? '',
      product: asString(profile.product) || undefined,
      connectedAt: Date.now(),
      lastSyncedAt: null,
      lastSyncSummary: '',
    };
    saveStreamingAccounts(state);
    return {
      ok: true,
      provider: 'spotify',
      accountName,
      message: `Connected Spotify as ${accountName}. Your library will sync automatically.`,
    };
  } catch (error) {
    return { ok: false, provider: 'spotify', message: errorMessage(error) };
  }
}

async function handleLastFmCallback(url: URL, pending: LastFmPendingAuth): Promise<AuthCallbackResult> {
  removeSessionItem(LASTFM_PENDING_KEY);
  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    return { ok: false, provider: 'lastfm', message: `Last.fm authorization was cancelled or failed: ${oauthError}` };
  }
  const token = url.searchParams.get('token') || pending.token;
  try {
    const session = await lastFmCall<{ session?: { name?: string; key?: string } }>(
      'auth.getSession',
      { token },
      { apiKey: pending.apiKey, apiSecret: pending.apiSecret, signed: true },
    );
    const info = asRecord(session.session);
    const accountName = asString(info.name).trim();
    const sessionKey = asString(info.key).trim();
    if (!accountName || !sessionKey) {
      throw new Error('Last.fm did not return an account session. Please try connecting again.');
    }
    const state = loadStreamingAccounts();
    state.lastfm = {
      accountName,
      sessionKey,
      connectedAt: Date.now(),
      lastSyncedAt: null,
      lastSyncSummary: '',
    };
    state.lastfmApiKey = pending.apiKey;
    state.lastfmApiSecret = pending.apiSecret;
    state.lastfmCallbackUrl = pending.callbackUrl;
    saveStreamingAccounts(state);
    return {
      ok: true,
      provider: 'lastfm',
      accountName,
      message: `Connected Last.fm as ${accountName}. Your library will sync automatically.`,
    };
  } catch (error) {
    return { ok: false, provider: 'lastfm', message: errorMessage(error) };
  }
}

/**
 * Finishes an OAuth redirect if the current URL is a Spotify or Last.fm
 * callback. Safe to call on every app start; returns null when there is no
 * pending callback to handle.
 */
export async function completePendingAuth(): Promise<AuthCallbackResult | null> {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const spotifyPending = readPending<SpotifyPendingAuth>(SPOTIFY_PENDING_KEY);
  const lastfmPending = readPending<LastFmPendingAuth>(LASTFM_PENDING_KEY);

  let result: AuthCallbackResult | null = null;
  if (spotifyPending && (url.searchParams.has('code') || url.searchParams.has('error'))) {
    result = await handleSpotifyCallback(url, spotifyPending);
    cleanAuthParams(url, ['code', 'state', 'error', 'error_description']);
  } else if (
    lastfmPending &&
    (url.searchParams.has('token') || url.searchParams.has('error')) &&
    !url.searchParams.has('pair')
  ) {
    result = await handleLastFmCallback(url, lastfmPending);
    cleanAuthParams(url, ['token', 'error']);
  } else if (lastfmPending && sessionGet(LASTFM_PENDING_KEY)) {
    // User returned without a token/error (e.g. pressed back); keep pending for retry only if fresh,
    // but clear stale abandoned attempts older than 20 minutes.
    if (Date.now() - lastfmPending.createdAt > PENDING_TTL_MS) {
      removeSessionItem(LASTFM_PENDING_KEY);
    }
  }

  if (result) emitStreamingAccountsChanged();
  return result;
}
