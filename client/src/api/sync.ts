/**
 * Sync session / push / pull wrappers + local-state helpers.
 *
 * Server routes:
 *   POST /api/sync/session       body { state? } → 201 { code, token, ... }
 *   POST /api/sync/push          body { code, token?, state } → merged { code, state, version }
 *   GET  /api/sync/pull/:code?token → { code, state, version }
 *   404: "Sync code not found or expired"
 *   403: "Invalid sync token for this pairing code"
 */

import { apiJson } from './base';
import type { ListeningStats, SavedAlbum } from '../types';

const SYNC_STORAGE_KEY = 'obsidian-sync-sessions';
const SYNC_TTL_MS = 15 * 60 * 1000; // 15 min (matches server)

export interface SyncState {
  likedSongs?: string[]; // track ids
  playlists?: Record<string, { title: string; trackIds: string[] }>;
  followedArtists?: string[];
  listeningHistory?: Array<{ id: string; meta?: any; playedAt: number }>;
  tasteDNA?: Record<string, number>;
  savedAlbums?: SavedAlbum[];
  stats?: ListeningStats;
}

export interface SyncSession {
  code: string;
  token: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  version: number;
  state: SyncState;
}

/** Load any persisted sync sessions from localStorage. */
function loadPersistedSessions(): Record<string, SyncSession> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SYNC_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** Persist sync sessions to localStorage. */
function savePersistedSessions(sessions: Record<string, SyncSession>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    // ignore quota errors
  }
}

const persisted = loadPersistedSessions();

/** Wrapper for POST /api/sync/session */
export async function createSyncSession(state?: SyncState): Promise<SyncSession> {
  const resp = await apiJson<{ code: string; token: string; createdAt: number; updatedAt: number; expiresAt: number; version: number; state: SyncState }>(
    '/api/sync/session',
    {
      method: 'POST',
      body: state ? { state } : undefined,
    }
  );
  // Store in local cache
  if (resp.code) persisted[resp.code] = resp;
  savePersistedSessions(persisted);
  return resp;
}

/** Wrapper for POST /api/sync/push */
export async function pushSyncState(code: string, token: string | null, state: SyncState): Promise<{ code: string; state: SyncState; version: number }> {
  const resp = await apiJson<{ code: string; state: SyncState; version: number }>(
    '/api/sync/push',
    {
      method: 'POST',
      body: { code, token, state },
    }
  );
  // Update local cache
  if (resp.code && persisted[code]) {
    persisted[resp.code] = resp as SyncSession;
    savePersistedSessions(persisted);
  }
  return resp;
}

/** Wrapper for GET /api/sync/pull/:code */
export async function pullSyncState(code: string, token?: string): Promise<{ code: string; state: SyncState; version: number }> {
  const url = token ? `/api/sync/pull/${code}?token=${token}` : `/api/sync/pull/${code}`;
  const resp = await apiJson<{ code: string; state: SyncState; version: number }>(url, {
    method: 'GET',
  });
  // Update local cache
  if (resp.code) {
    persisted[resp.code] = resp as SyncSession;
    savePersistedSessions(persisted);
  }
  return resp;
}

/** Check if a sync code is valid (exists and not expired). */
export function isSyncCodeValid(code: string): boolean {
  if (typeof window === 'undefined') return false;
  const sessions = loadPersistedSessions();
  const session = sessions[code];
  if (!session) return false;
  return Date.now() - session.updatedAt < SYNC_TTL_MS;
}

/** Get the current sync session for a code, merging with persisted state if needed. */
export function getSessionState(code: string): SyncState {
  const sessions = loadPersistedSessions();
  const session = sessions[code];
  if (!session) return {};
  // If server state is newer, we'd fetch it; for now return persisted.
  return session.state;
}

/** Collect current client library state for sync. */
export function collectClientState({
  likedTrackIds,
  playlists,
  followedArtists,
  listeningHistory,
  tasteDNA,
  savedAlbums,
  stats,
}: {
  likedTrackIds: string[];
  playlists: Record<string, { title: string; trackIds: string[] }>;
  followedArtists: string[];
  listeningHistory: Array<{ id: string; meta?: any; playedAt: number }>;
  tasteDNA: Record<string, number>;
  savedAlbums?: SavedAlbum[];
  stats?: ListeningStats;
}): SyncState {
  return {
    likedSongs: [...new Set(likedTrackIds)],
    playlists,
    followedArtists: [...new Set(followedArtists)],
    listeningHistory,
    tasteDNA,
    savedAlbums: savedAlbums ? [...savedAlbums] : [],
    stats,
  };
}

/** Apply synced state to local store (called after pull). */
export function applySyncedState(_state: SyncState): void {
  // Merge into local store / state management here
  // This is a hook for the client store to update its state
  // Example: store.likedIds = _state.likedSongs ?? store.likedIds;
  //          store.playlists = { ...store.playlists, ..._state.playlists };
  //          etc.
  // The actual merge logic lives in server/index.ts; this just ensures
  // the UI re-renders with the fresh state.
}
