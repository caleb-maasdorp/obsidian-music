/**
 * Zustand store for Obsidian Music.
 *
 * Persisted to IndexedDB (via idbStorage) so the library, playlists, likes,
 * theme, EQ settings, queue and Subsonic connection survive reloads and work offline.
 * Audio blobs live in the separate `audio` object store (see utils/idb.ts).
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type {
  ApiSettings,
  BandSettings,
  CatalogAlbum,
  CatalogTrack,
  LibraryFilter,
  ListeningStats,
  Playlist,
  RepeatMode,
  SavedAlbum,
  SpotifyEntry,
  SubsonicConfig,
  ThemeId,
  ToastMessage,
  Track,
  ViewId,
} from '../types';
import { resolveApiUrl } from '../api/base';
import {
  loadListeningStats,
  mergeListeningStats,
  normalizeListeningStats,
  persistListeningStats,
} from '../utils/stats';
import { DEFAULT_API_SETTINGS, loadApiSettings, saveApiSettings } from '../utils/apiSettings';
import { clamp, uid } from '../utils/format';
import { idbStorage } from '../utils/idb';
import { enrichTrackMetadataClient, hasDirtyMetadata, sanitizeTrack } from '../utils/metadata';
import { PLACEHOLDER_COVER } from '../utils/placeholder';
import { albumIdentity, albumsMatch } from '../utils/savedAlbums';

export interface PlayerState {
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  tempo: number;
  shuffle: boolean;
  repeat: RepeatMode;
  eqBands: BandSettings;
  eqEnabled: boolean;
  showFullScreen: boolean;
  showQueue: boolean;
  showLyrics: boolean;
  showEqualizer: boolean;
  /** Incremented whenever the engine must (re)load the current track from the start. */
  playNonce: number;
  /** Incremented whenever the engine must apply `currentTime` as a seek. */
  seekNonce: number;
  /** Studio Polish: Web Audio compressor + warm low-end filter enhancer. */
  studioPolish: boolean;
  /** Center-channel vocal reducer (Apple Music "Sing") for karaoke. */
  vocalReducer: boolean;
  /** A-B section loop points in seconds (transient). */
  abLoopStart: number | null;
  abLoopEnd: number | null;
  /** When previewing a drop, pause automatically at this track time (transient). */
  previewStopAt: number | null;
}

export type ProfilePageRef =
  | { type: 'artist'; id?: number; name: string }
  | { type: 'album'; id?: number; title: string; artist: string };

export interface NewPlaylistInput {
  title: string;
  description?: string;
  trackIds: string[];
  source: Playlist['source'];
  coverArt?: string;
  entries?: SpotifyEntry[];
  matchedIds?: Array<string | null>;
}

export interface AlbumSavePayload {
  album: CatalogAlbum;
  tracks: CatalogTrack[];
}

export interface AppState {
  // Library
  library: Track[];
  likedIds: string[];
  playlists: Playlist[];
  savedAlbums: SavedAlbum[];
  libraryFilter: LibraryFilter;
  /** Listening / replay statistics, mirrored to localStorage and QR sync. */
  stats: ListeningStats;
  // Player
  player: PlayerState;
  // Settings
  theme: ThemeId;
  subsonic: SubsonicConfig;
  apiSettings: ApiSettings;
  sidebarCollapsed: boolean;
  // UI (transient)
  mobileSidebarOpen: boolean;
  syncModalOpen: boolean;
  activeView: ViewId;
  profilePage: ProfilePageRef | null;
  toast: ToastMessage | null;
  // Transient undo state for toast (set when track is dismissed with hideArtist=false)
  pendingUndoTrack: Track | null;
  // Negative feedback / taste learning
  dismissedTrackIds: string[];
  dismissedArtists: string[];
  dismissedKeywords: string[];
  // Library actions
  addTracks: (tracks: Track[]) => void;
  updateTrack: (id: string, patch: Partial<Track>) => void;
  removeTrack: (id: string) => void;
  toggleLike: (id: string) => void;
  toggleSaveAlbum: (payload: AlbumSavePayload) => boolean;
  isAlbumSaved: (albumIdOrTitle: string | number) => boolean;
  setLibraryFilter: (filter: LibraryFilter) => void;
  recordPlay: (track: Track) => void;
  addListeningTime: (track: Track, seconds: number) => void;
  mergeStats: (stats: ListeningStats) => void;
  createPlaylist: (input: NewPlaylistInput) => string;
  updatePlaylist: (id: string, patch: Partial<Playlist>) => void;
  deletePlaylist: (id: string) => void;
  // Playback actions
  playTrack: (track: Track, contextQueue?: Track[]) => void;
  previewDrop: (track: Track, contextQueue?: Track[]) => void;
  playQueue: (tracks: Track[], startIndex?: number) => void;
  playPlaylist: (playlistId: string) => void;
  togglePlay: () => void;
  setPlaying: (playing: boolean) => void;
  next: (auto?: boolean) => void;
  previous: () => void;
  seekTo: (time: number) => void;
  setCurrentTime: (time: number) => void;
  setDuration: (duration: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  setTempo: (tempo: number) => void;
  toggleShuffle: () => void;
  setRepeat: (repeat: RepeatMode) => void;
  cycleRepeat: () => void;
  jumpToQueueIndex: (index: number) => void;
  removeFromQueue: (index: number) => void;
  addToQueue: (tracks: Track | Track[]) => void;
  playNext: (tracks: Track | Track[]) => void;
  moveQueueItem: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  // Equalizer
  setEQBand: (band: keyof BandSettings, value: number) => void;
  setEQEnabled: (enabled: boolean) => void;
  resetEQ: () => void;
  // UI + settings
  setActiveView: (view: ViewId) => void;
  setTheme: (theme: ThemeId) => void;
  toggleSidebar: () => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setSyncModalOpen: (open: boolean) => void;
  setSubsonic: (config: SubsonicConfig) => void;
  setApiSettings: (settings: ApiSettings) => void;
  setShowFullScreen: (show: boolean) => void;
  setShowQueue: (show: boolean) => void;
  setShowLyrics: (show: boolean) => void;
  setShowEqualizer: (show: boolean) => void;
  setStudioPolish: (enabled: boolean) => void;
  setVocalReducer: (enabled: boolean) => void;
  setABLoop: (start: number | null, end: number | null) => void;
  openArtistPage: (artist: { id?: number; name: string }) => void;
  openAlbumPage: (album: { id?: number; title: string; artist: string }) => void;
  closeProfilePage: () => void;
  contextMenu: { track: Track; x: number; y: number } | null;
  // Library actions
  openTrackContextMenu: (track: Track, x: number, y: number) => void;
  closeTrackContextMenu: () => void;
  notify: (message: string, kind?: ToastMessage['kind']) => void;
  dismissToast: () => void;
  dismissSearchResult: (track: Track, hideArtist: boolean) => void;
  undoDismiss: (track: Track) => void;
}

export const EQ_BANDS: Array<{ key: Exclude<keyof BandSettings, 'preamp'>; label: string; freq: number }> = [
  { key: 'sixtyHz', label: '60 Hz', freq: 60 },
  { key: 'twoThirtyHz', label: '230 Hz', freq: 230 },
  { key: 'nineTenHz', label: '910 Hz', freq: 910 },
  { key: 'threeSixKHz', label: '3.6 kHz', freq: 3600 },
  { key: 'fourteenKHz', label: '14 kHz', freq: 14000 },
];

export const EQ_PRESETS: Array<{ id: string; label: string; bands: BandSettings }> = [
  { id: 'flat', label: 'Flat', bands: { sixtyHz: 0, twoThirtyHz: 0, nineTenHz: 0, threeSixKHz: 0, fourteenKHz: 0, preamp: 0 } },
  { id: 'bass', label: 'Bass Boost', bands: { sixtyHz: 7, twoThirtyHz: 5, nineTenHz: 1, threeSixKHz: 0, fourteenKHz: 1, preamp: -1 } },
  { id: 'vocal', label: 'Vocal', bands: { sixtyHz: -2, twoThirtyHz: 0, nineTenHz: 4, threeSixKHz: 3, fourteenKHz: 1, preamp: 1 } },
  { id: 'rock', label: 'Rock', bands: { sixtyHz: 4, twoThirtyHz: 2, nineTenHz: -1, threeSixKHz: 3, fourteenKHz: 4, preamp: 0 } },
  { id: 'electronic', label: 'Electronic', bands: { sixtyHz: 6, twoThirtyHz: 3, nineTenHz: 0, threeSixKHz: 2, fourteenKHz: 5, preamp: 0 } },
  { id: 'acoustic', label: 'Acoustic', bands: { sixtyHz: 3, twoThirtyHz: 1, nineTenHz: 2, threeSixKHz: 3, fourteenKHz: 3, preamp: 0 } },
];

export const DEFAULT_EQ: BandSettings = { ...EQ_PRESETS[0].bands };

const initialPlayer: PlayerState = {
  currentTrack: null,
  queue: [],
  queueIndex: -1,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 0.9,
  muted: false,
  tempo: 1,
  shuffle: false,
  repeat: 'off',
  eqBands: { ...DEFAULT_EQ },
  eqEnabled: false,
  showFullScreen: false,
  showQueue: false,
  showLyrics: false,
  showEqualizer: false,
  playNonce: 0,
  seekNonce: 0,
  studioPolish: false,
  vocalReducer: false,
  abLoopStart: null,
  abLoopEnd: null,
  previewStopAt: null,
};

const initialSubsonic: SubsonicConfig = { url: '', username: '', password: '' };

const SAVED_ALBUMS_STORAGE_KEY = 'obsidian-saved-albums';

function loadSavedAlbumsFromLocalStorage(): SavedAlbum[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_ALBUMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is SavedAlbum => {
        if (!item || typeof item !== 'object') return false;
        const record = item as Partial<SavedAlbum>;
        return typeof record.id === 'string' && typeof record.title === 'string' && typeof record.artist === 'string';
      })
      .map((item) => ({
        ...item,
        artwork: item.artwork || '',
        trackCount: Number(item.trackCount) || (Array.isArray(item.tracks) ? item.tracks.length : 0),
        tracks: Array.isArray(item.tracks) ? item.tracks : [],
        savedAt: Number(item.savedAt) || Date.now(),
      }));
  } catch {
    return [];
  }
}

function persistSavedAlbumsToLocalStorage(savedAlbums: SavedAlbum[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SAVED_ALBUMS_STORAGE_KEY, JSON.stringify(savedAlbums));
  } catch {
    // Ignore quota / private-mode storage errors; IndexedDB persist still applies.
  }
}

function directCatalogTrackToTrack(catalogTrack: CatalogTrack, album: CatalogAlbum): Track | null {
  const source =
    catalogTrack.source === 'soundcloud' ||
    catalogTrack.source === 'audiomack' ||
    catalogTrack.source === 'youtube'
      ? catalogTrack.source
      : null;
  if (!source || !catalogTrack.audioUrl) return null;
  const sourceId = catalogTrack.sourceId || String(catalogTrack.trackId);
  return sanitizeTrack({
    id: `${source}:${sourceId}`,
    title: catalogTrack.title || 'Untitled',
    artist: catalogTrack.artist || album.artist || 'Unknown Artist',
    album: album.title || catalogTrack.album || 'Single',
    duration:
      catalogTrack.trackTimeMillis && catalogTrack.trackTimeMillis > 0
        ? Math.round(catalogTrack.trackTimeMillis / 1000)
        : 0,
    trackNumber: catalogTrack.trackNumber,
    discNumber: catalogTrack.discNumber,
    year: catalogTrack.year ?? album.year,
    genre: catalogTrack.genre || album.genre || undefined,
    coverArt: catalogTrack.artworkFull || catalogTrack.artworkUrl100 || album.coverArt || PLACEHOLDER_COVER,
    audioUrl: resolveApiUrl(catalogTrack.audioUrl),
    source,
    sourceId,
    shareUrl: catalogTrack.shareUrl || album.shareUrl,
    addedAt: Date.now(),
  });
}

function artistStatsKey(name: string): string {
  return (name || 'Unknown Artist').trim().toLowerCase() || 'unknown artist';
}

function trackStatFromTrack(track: Track, previous?: ListeningStats['tracks'][string]): ListeningStats['tracks'][string] {
  return {
    trackId: track.id,
    title: track.title || previous?.title || 'Untitled',
    artist: track.artist || previous?.artist || 'Unknown Artist',
    album: track.album || previous?.album || '',
    coverArt: track.coverArt || previous?.coverArt || '',
    genre: track.genre || previous?.genre,
    source: track.source,
    plays: previous?.plays ?? 0,
    seconds: previous?.seconds ?? 0,
    lastPlayedAt: previous?.lastPlayedAt ?? 0,
  };
}

function incrementStatsPlay(stats: ListeningStats, track: Track): ListeningStats {
  const now = Date.now();
  const current = stats.tracks[track.id];
  const nextTrack = { ...trackStatFromTrack(track, current), plays: (current?.plays ?? 0) + 1, lastPlayedAt: now };
  const key = artistStatsKey(track.artist);
  const currentArtist = stats.artists[key];
  return {
    ...stats,
    totalPlays: stats.totalPlays + 1,
    tracks: { ...stats.tracks, [track.id]: nextTrack },
    artists: {
      ...stats.artists,
      [key]: {
        name: track.artist || currentArtist?.name || 'Unknown Artist',
        plays: (currentArtist?.plays ?? 0) + 1,
        seconds: currentArtist?.seconds ?? 0,
        coverArt: track.coverArt || currentArtist?.coverArt,
      },
    },
    updatedAt: now,
  };
}

function addStatsListeningTime(stats: ListeningStats, track: Track, seconds: number): ListeningStats {
  const now = Date.now();
  const current = stats.tracks[track.id];
  const nextTrack: ListeningStats['tracks'][string] = {
    ...trackStatFromTrack(track, current),
    seconds: (current?.seconds ?? 0) + seconds,
    lastPlayedAt: current?.lastPlayedAt || now,
  };
  const key = artistStatsKey(track.artist);
  const currentArtist = stats.artists[key];
  return {
    ...stats,
    totalSeconds: stats.totalSeconds + seconds,
    tracks: { ...stats.tracks, [track.id]: nextTrack },
    artists: {
      ...stats.artists,
      [key]: {
        name: track.artist || currentArtist?.name || 'Unknown Artist',
        plays: currentArtist?.plays ?? 0,
        seconds: (currentArtist?.seconds ?? 0) + seconds,
        coverArt: track.coverArt || currentArtist?.coverArt,
      },
    },
    updatedAt: now,
  };
}

let toastCounter = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

// Tracks loaded from persisted storage with placeholder / upload-noise metadata.
// They are cleaned synchronously in `merge` and enriched via iTunes right after
// hydration so saved Library and Playlists resolve real studio metadata.
const dirtyLoadedIds = new Set<string>();
const metadataAttempted = new Set<string>();
let metadataCleanupPromise: Promise<void> | null = null;

function resolveDirtyStoredTracks(): Promise<void> {
  if (metadataCleanupPromise) return metadataCleanupPromise;
  metadataCleanupPromise = (async () => {
    const ids = Array.from(dirtyLoadedIds);
    dirtyLoadedIds.clear();
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const targets = useStore
      .getState()
      .library.filter(
        (track) => idSet.has(track.id) && !metadataAttempted.has(track.id) && track.source !== 'local-device',
      );
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (cursor < targets.length) {
        const track = targets[cursor];
        cursor += 1;
        metadataAttempted.add(track.id);
        const enriched = await enrichTrackMetadataClient(track).catch(() => null);
        if (!enriched) continue;
        useStore.getState().updateTrack(track.id, {
          title: enriched.title,
          artist: enriched.artist,
          album: enriched.album,
          year: enriched.year,
          coverArt: enriched.coverArt,
          genre: enriched.genre,
          duration: enriched.duration || track.duration,
        });
      }
    });
    await Promise.all(workers);
  })();
  return metadataCleanupPromise;
}

type PersistedState = Pick<
  AppState,
  | 'library'
  | 'likedIds'
  | 'playlists'
  | 'savedAlbums'
  | 'stats'
  | 'theme'
  | 'subsonic'
  | 'apiSettings'
  | 'sidebarCollapsed'
  | 'player'
  | 'dismissedTrackIds'
  | 'dismissedArtists'
  | 'dismissedKeywords'
  | 'pendingUndoTrack'
>;

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      library: [],
      likedIds: [],
      playlists: [],
      savedAlbums: loadSavedAlbumsFromLocalStorage(),
      libraryFilter: 'all',
      stats: loadListeningStats(),
      player: { ...initialPlayer },
      theme: 'obsidian',
      subsonic: { ...initialSubsonic },
      apiSettings: loadApiSettings(),
      sidebarCollapsed: false,
      mobileSidebarOpen: false,
      syncModalOpen: false,
      activeView: 'home',
      profilePage: null,
      toast: null,
      contextMenu: null,
      pendingUndoTrack: null,
      // Negative feedback / taste learning
      dismissedTrackIds: [],
      dismissedArtists: [],
      dismissedKeywords: [],

      // ===== Library actions =====

      addTracks: (tracks) => {
        if (tracks.length === 0) return;
        set((state) => {
          const existing = new Set(state.library.map((track) => track.id));
          const fresh = tracks.filter((track) => !existing.has(track.id));
          if (fresh.length === 0) return state;
          return { library: [...state.library, ...fresh] };
        });
      },

      updateTrack: (id, patch) => {
        set((state) => {
          const patchIfMatch = (track: Track): Track => (track.id === id ? { ...track, ...patch } : track);
          return {
            library: state.library.map(patchIfMatch),
            player: {
              ...state.player,
              currentTrack: state.player.currentTrack ? patchIfMatch(state.player.currentTrack) : null,
              queue: state.player.queue.map(patchIfMatch),
            },
          };
        });
      },

      removeTrack: (id) => {
        set((state) => {
          const wasCurrent = state.player.currentTrack?.id === id;
          const remainingQueue = state.player.queue.filter((track) => track.id !== id);
          let { queueIndex, currentTrack, isPlaying, currentTime, playNonce } = state.player;

          if (wasCurrent) {
            if (remainingQueue.length === 0) {
              currentTrack = null;
              queueIndex = -1;
              isPlaying = false;
            } else {
              queueIndex = clamp(queueIndex, 0, remainingQueue.length - 1);
              currentTrack = remainingQueue[queueIndex];
              playNonce += 1;
              isPlaying = true;
            }
            currentTime = 0;
          } else if (currentTrack) {
            const currentId = currentTrack.id;
            const index = remainingQueue.findIndex((track) => track.id === currentId);
            if (index >= 0) queueIndex = index;
          }

          return {
            library: state.library.filter((track) => track.id !== id),
            likedIds: state.likedIds.filter((likedId) => likedId !== id),
            playlists: state.playlists.map((playlist) => ({
              ...playlist,
              trackIds: playlist.trackIds.filter((trackId) => trackId !== id),
            })),
            player: {
              ...state.player,
              queue: remainingQueue,
              queueIndex,
              currentTrack,
              isPlaying,
              currentTime,
              playNonce,
              abLoopStart: wasCurrent ? null : state.player.abLoopStart,
              abLoopEnd: wasCurrent ? null : state.player.abLoopEnd,
              previewStopAt: null,
            },
          };
        });
      },

      toggleLike: (id) => {
        set((state) => ({
          likedIds: state.likedIds.includes(id)
            ? state.likedIds.filter((likedId) => likedId !== id)
            : [...state.likedIds, id],
        }));
      },

      toggleSaveAlbum: ({ album, tracks }) => {
        const state = get();
        const existingIndex = state.savedAlbums.findIndex((item) => albumsMatch(item, album));
        if (existingIndex >= 0) {
          const next = state.savedAlbums.filter((_, index) => index !== existingIndex);
          set({ savedAlbums: next });
          persistSavedAlbumsToLocalStorage(next);
          return false;
        }

        const safeTracks = Array.isArray(tracks) ? tracks : [];
        const saved: SavedAlbum = {
          id: albumIdentity(album),
          title: album.title || 'Unknown Album',
          artist: album.artist || 'Unknown Artist',
          artwork: album.coverArt || safeTracks.find((track) => track.artworkFull || track.artworkUrl100)?.artworkFull || '',
          year: album.year,
          genre: album.genre,
          trackCount: safeTracks.length || album.trackCount || 0,
          tracks: safeTracks,
          savedAt: Date.now(),
        };
        const directTracks = safeTracks
          .map((track) => directCatalogTrackToTrack(track, album))
          .filter((track): track is Track => Boolean(track));
        const next = [saved, ...state.savedAlbums];
        set((current) => {
          const existingIds = new Set(current.library.map((track) => track.id));
          const freshTracks = directTracks.filter((track) => !existingIds.has(track.id));
          return freshTracks.length > 0
            ? { savedAlbums: next, library: [...current.library, ...freshTracks] }
            : { savedAlbums: next };
        });
        persistSavedAlbumsToLocalStorage(next);
        return true;
      },

      isAlbumSaved: (albumIdOrTitle) => {
        const needle = String(albumIdOrTitle ?? '').trim().toLowerCase();
        if (!needle) return false;
        return get().savedAlbums.some((album) => {
          const title = album.title.trim().toLowerCase();
          const artist = album.artist.trim().toLowerCase();
          return (
            album.id.trim().toLowerCase() === needle ||
            title === needle ||
            `${title}|${artist}` === needle
          );
        });
      },

      setLibraryFilter: (filter) => {
        set({ libraryFilter: filter });
      },

      recordPlay: (track) => {
        if (!track || !track.id) return;
        set((state) => {
          const stats = incrementStatsPlay(state.stats, track);
          persistListeningStats(stats);
          return { stats };
        });
      },

      addListeningTime: (track, seconds) => {
        if (!track || !track.id || !Number.isFinite(seconds) || seconds <= 0) return;
        set((state) => {
          const stats = addStatsListeningTime(state.stats, track, seconds);
          persistListeningStats(stats);
          return { stats };
        });
      },

      mergeStats: (incoming) => {
        set((state) => {
          const stats = mergeListeningStats(state.stats, incoming);
          persistListeningStats(stats);
          return { stats };
        });
      },

      createPlaylist: (input) => {
        const id = uid();
        const now = Date.now();
        const playlist: Playlist = {
          id,
          title: input.title,
          description: input.description ?? '',
          trackIds: input.trackIds,
          coverArt: input.coverArt,
          createdAt: now,
          updatedAt: now,
          source: input.source,
          entries: input.entries,
          matchedIds: input.matchedIds,
        };
        set((state) => ({ playlists: [playlist, ...state.playlists] }));
        return id;
      },

      updatePlaylist: (id, patch) => {
        set((state) => ({
          playlists: state.playlists.map((playlist) =>
            playlist.id === id ? { ...playlist, ...patch, updatedAt: Date.now() } : playlist,
          ),
        }));
      },

      deletePlaylist: (id) => {
        set((state) => ({ playlists: state.playlists.filter((playlist) => playlist.id !== id) }));
      },

      // ===== Playback actions =====

      playTrack: (track, contextQueue) => {
        set((state) => {
          let queue: Track[];
          if (contextQueue && contextQueue.length > 0) {
            queue = contextQueue.some((item) => item.id === track.id)
              ? [...contextQueue]
              : [...contextQueue, track];
          } else if (state.player.queue.some((item) => item.id === track.id)) {
            queue = [...state.player.queue];
          } else {
            queue = [...state.player.queue, track];
          }
          let index = queue.findIndex((item) => item.id === track.id);
          if (index === -1) {
            queue.push(track);
            index = queue.length - 1;
          }
          return {
            player: {
              ...state.player,
              queue,
              queueIndex: index,
              currentTrack: queue[index],
              currentTime: 0,
              duration: queue[index].duration || 0,
              isPlaying: true,
              playNonce: state.player.playNonce + 1,
              abLoopStart: null,
              abLoopEnd: null,
              previewStopAt: null,
            },
          };
        });
      },

      previewDrop: (track, contextQueue) => {
        set((state) => {
          let queue: Track[];
          if (contextQueue && contextQueue.length > 0) {
            queue = contextQueue.some((item) => item.id === track.id)
              ? [...contextQueue]
              : [...contextQueue, track];
          } else if (state.player.queue.some((item) => item.id === track.id)) {
            queue = [...state.player.queue];
          } else {
            queue = [...state.player.queue, track];
          }
          let index = queue.findIndex((item) => item.id === track.id);
          if (index === -1) {
            queue.push(track);
            index = queue.length - 1;
          }
          const duration = track.duration || state.player.duration || 0;
          const target = duration > 0 ? Math.min(Math.max(duration * 0.3, 0), Math.max(0, duration - 5)) : 0;
          return {
            player: {
              ...state.player,
              queue,
              queueIndex: index,
              currentTrack: queue[index],
              currentTime: target,
              duration,
              isPlaying: true,
              playNonce: state.player.playNonce + 1,
              abLoopStart: null,
              abLoopEnd: null,
              previewStopAt: target + 15,
            },
          };
        });
      },

      playQueue: (tracks, startIndex = 0) => {
        const queue = tracks.filter(Boolean);
        if (queue.length === 0) return;
        const index = clamp(startIndex, 0, queue.length - 1);
        set((state) => ({
          player: {
            ...state.player,
            queue,
            queueIndex: index,
            currentTrack: queue[index],
            currentTime: 0,
            duration: queue[index].duration || 0,
            isPlaying: true,
            playNonce: state.player.playNonce + 1,
            abLoopStart: null,
            abLoopEnd: null,
            previewStopAt: null,
          },
        }));
      },

      playPlaylist: (playlistId) => {
        const state = get();
        const playlist = state.playlists.find((item) => item.id === playlistId);
        if (!playlist) return;
        const byId = new Map(state.library.map((track) => [track.id, track] as const));
        const tracks = playlist.trackIds
          .map((id) => byId.get(id) ?? state.player.queue.find((track) => track.id === id))
          .filter((track): track is Track => Boolean(track));
        if (tracks.length === 0) {
          state.notify('This playlist has no playable tracks yet.', 'info');
          return;
        }
        state.playQueue(tracks, 0);
      },

      togglePlay: () => {
        const { currentTrack, isPlaying, queue } = get().player;
        if (!currentTrack) {
          if (queue.length > 0) get().jumpToQueueIndex(clamp(get().player.queueIndex, 0, queue.length - 1));
          return;
        }
        set((state) => ({
          player: {
            ...state.player,
            isPlaying: !isPlaying,
            previewStopAt: isPlaying ? null : state.player.previewStopAt,
          },
        }));
      },

      setPlaying: (playing) => {
        if (get().player.isPlaying === playing) return;
        set((state) => ({
          player: {
            ...state.player,
            isPlaying: playing,
            previewStopAt: playing ? state.player.previewStopAt : null,
          },
        }));
      },

      next: (auto = false) => {
        const { queue, queueIndex, repeat, shuffle } = get().player;
        if (queue.length === 0) return;

        if (auto && repeat === 'one') {
          set((state) => ({
            player: {
              ...state.player,
              currentTime: 0,
              isPlaying: true,
              playNonce: state.player.playNonce + 1,
              previewStopAt: null,
            },
          }));
          return;
        }

        let nextIndex: number;
        if (shuffle && queue.length > 1) {
          do {
            nextIndex = Math.floor(Math.random() * queue.length);
          } while (nextIndex === queueIndex);
        } else {
          nextIndex = queueIndex + 1;
          if (nextIndex >= queue.length) {
            if (auto && repeat === 'off') {
              set((state) => ({ player: { ...state.player, isPlaying: false, currentTime: 0 } }));
              return;
            }
            nextIndex = 0;
          }
        }

        const track = queue[nextIndex];
        set((state) => ({
          player: {
            ...state.player,
            queueIndex: nextIndex,
            currentTrack: track,
            currentTime: 0,
            duration: track.duration || 0,
            isPlaying: true,
            playNonce: state.player.playNonce + 1,
            abLoopStart: null,
            abLoopEnd: null,
            previewStopAt: null,
          },
        }));
      },

      previous: () => {
        const { currentTime, queue, queueIndex, shuffle, repeat } = get().player;
        if (queue.length === 0) return;

        if (currentTime > 3) {
          get().seekTo(0);
          return;
        }

        let prevIndex: number;
        if (shuffle && queue.length > 1) {
          do {
            prevIndex = Math.floor(Math.random() * queue.length);
          } while (prevIndex === queueIndex);
        } else {
          prevIndex = queueIndex - 1;
          if (prevIndex < 0) prevIndex = repeat === 'all' ? queue.length - 1 : 0;
        }

        const track = queue[prevIndex];
        set((state) => ({
          player: {
            ...state.player,
            queueIndex: prevIndex,
            currentTrack: track,
            currentTime: 0,
            duration: track.duration || 0,
            isPlaying: true,
            playNonce: state.player.playNonce + 1,
            abLoopStart: null,
            abLoopEnd: null,
            previewStopAt: null,
          },
        }));
      },

      seekTo: (time) => {
        set((state) => {
          const max = state.player.duration > 0 ? state.player.duration : Math.max(0, time);
          return {
            player: {
              ...state.player,
              currentTime: clamp(time, 0, max),
              seekNonce: state.player.seekNonce + 1,
              previewStopAt: null,
            },
          };
        });
      },

      setCurrentTime: (time) => {
        set((state) => ({ player: { ...state.player, currentTime: time } }));
      },

      setDuration: (duration) => {
        if (!Number.isFinite(duration) || duration <= 0) return;
        if (Math.abs(duration - get().player.duration) < 0.5) return;
        set((state) => ({ player: { ...state.player, duration } }));
      },

      setVolume: (volume) => {
        set((state) => ({ player: { ...state.player, volume: clamp(volume, 0, 1), muted: false } }));
      },

      toggleMute: () => {
        set((state) => ({ player: { ...state.player, muted: !state.player.muted } }));
      },

      setTempo: (tempo) => {
        set((state) => ({ player: { ...state.player, tempo: clamp(tempo, 0.75, 1.5) } }));
      },

      toggleShuffle: () => {
        set((state) => ({ player: { ...state.player, shuffle: !state.player.shuffle } }));
      },

      setRepeat: (repeat) => {
        set((state) => ({ player: { ...state.player, repeat } }));
      },

      cycleRepeat: () => {
        const order: RepeatMode[] = ['off', 'all', 'one'];
        const current = get().player.repeat;
        const next = order[(order.indexOf(current) + 1) % order.length];
        set((state) => ({ player: { ...state.player, repeat: next } }));
      },

      jumpToQueueIndex: (index) => {
        const { queue } = get().player;
        if (index < 0 || index >= queue.length) return;
        const track = queue[index];
        set((state) => ({
          player: {
            ...state.player,
            queueIndex: index,
            currentTrack: track,
            currentTime: 0,
            duration: track.duration || 0,
            isPlaying: true,
            playNonce: state.player.playNonce + 1,
            abLoopStart: null,
            abLoopEnd: null,
            previewStopAt: null,
          },
        }));
      },

      removeFromQueue: (index) => {
        set((state) => {
          const { queue, queueIndex, currentTrack } = state.player;
          if (index < 0 || index >= queue.length) return state;
          if (index === queueIndex) return state; // currently playing row is protected
          if (currentTrack && queue[index].id === currentTrack.id) return state;
          const nextQueue = queue.filter((_, itemIndex) => itemIndex !== index);
          const nextIndex = index < queueIndex ? queueIndex - 1 : queueIndex;
          return { player: { ...state.player, queue: nextQueue, queueIndex: nextIndex } };
        });
      },

      addToQueue: (tracks: Track | Track[]) => {
        const trackList = (Array.isArray(tracks) ? tracks : [tracks]).filter(Boolean);
        if (trackList.length === 0) return;
        set((state) => {
          const existingIds = new Set(state.player.queue.map((t) => t.id));
          const toAdd = trackList.filter((t) => !existingIds.has(t.id));
          if (toAdd.length === 0) return state;
          const newQueue = [...state.player.queue, ...toAdd];
          // Appending never interrupts the active track.
          return { player: { ...state.player, queue: newQueue } };
        });
        get().notify('Added to queue', 'info');
      },

      playNext: (tracks: Track | Track[]) => {
        const trackList = (Array.isArray(tracks) ? tracks : [tracks]).filter(Boolean);
        if (trackList.length === 0) return;
        set((state) => {
          const { queue, queueIndex, currentTrack } = state.player;

          // Nothing playing: start the requested tracks immediately.
          if (!currentTrack) {
            const existingIds = new Set(queue.map((t) => t.id));
            const fresh = trackList.filter((t) => !existingIds.has(t.id));
            const nextQueue = [...queue, ...fresh];
            const startIndex = queue.length;
            return {
              player: {
                ...state.player,
                queue: nextQueue,
                queueIndex: startIndex,
                currentTrack: trackList[0],
                currentTime: 0,
                duration: trackList[0].duration || 0,
                isPlaying: true,
                playNonce: state.player.playNonce + 1,
                abLoopStart: null,
                abLoopEnd: null,
                previewStopAt: null,
              },
            };
          }

          // Keep the active track untouched; de-duplicate any requested tracks
          // that already sit later in the queue, then insert right after it.
          const requestedIds = new Set(trackList.map((t) => t.id));
          const kept: Track[] = [];
          let activeIndex = 0;
          for (let index = 0; index < queue.length; index += 1) {
            const item = queue[index];
            if (index === queueIndex) {
              activeIndex = kept.length;
              kept.push(item);
              continue;
            }
            if (requestedIds.has(item.id)) continue;
            kept.push(item);
          }
          const insertIndex = activeIndex + 1;
          const newQueue = [...kept.slice(0, insertIndex), ...trackList, ...kept.slice(insertIndex)];
          return {
            player: {
              ...state.player,
              queue: newQueue,
              queueIndex: activeIndex,
            },
          };
        });
        get().notify('Playing next', 'info');
      },

      moveQueueItem: (fromIndex: number, toIndex: number) => {
        set((state) => {
          const { queue, queueIndex } = state.player;
          if (fromIndex < 0 || fromIndex >= queue.length) return state;
          const nextQueue = [...queue]; // copy to avoid mutation
          const [moved] = nextQueue.splice(fromIndex, 1);
          nextQueue.splice(toIndex, 0, moved);
          // Adjust queueIndex if it was affected
          let newIndex = queueIndex;
          if (queueIndex === fromIndex) newIndex = toIndex;
          else if (queueIndex > fromIndex && queueIndex <= toIndex) newIndex = queueIndex - 1;
          else if (queueIndex < fromIndex && queueIndex >= toIndex) newIndex = queueIndex + 1;
          return { player: { ...state.player, queue: nextQueue, queueIndex: newIndex } };
        });
      },

      clearQueue: () => {
        set((state) => ({
          player: {
            ...state.player,
            queue: [],
            queueIndex: -1,
            currentTrack: null,
            currentTime: 0,
            isPlaying: false,
            playNonce: state.player.playNonce + 1,
            abLoopStart: null,
            abLoopEnd: null,
            previewStopAt: null,
          },
        }));
      },

      // ===== Equalizer =====

      setEQBand: (band, value) => {
        set((state) => ({
          player: {
            ...state.player,
            eqBands: { ...state.player.eqBands, [band]: clamp(value, -10, 10) },
          },
        }));
      },

      setEQEnabled: (enabled) => {
        set((state) => ({ player: { ...state.player, eqEnabled: enabled } }));
      },

      resetEQ: () => {
        set((state) => ({ player: { ...state.player, eqBands: { ...DEFAULT_EQ } } }));
      },

      // ===== UI + settings =====

      setActiveView: (view) => {
        set({ activeView: view, mobileSidebarOpen: false, profilePage: null });
      },

      setTheme: (theme) => {
        set({ theme });
      },

      toggleSidebar: () => {
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
      },

      setMobileSidebarOpen: (open) => {
        set({ mobileSidebarOpen: open });
      },

      setSyncModalOpen: (open) => {
        set({ syncModalOpen: open });
      },

      setSubsonic: (config) => {
        set({ subsonic: config });
      },

      setApiSettings: (settings) => {
        saveApiSettings(settings);
        set({ apiSettings: settings });
      },

      setShowFullScreen: (show) => {
        set((state) => ({ player: { ...state.player, showFullScreen: show } }));
      },

      setShowQueue: (show) => {
        set((state) => ({
          player: { ...state.player, showQueue: show, showLyrics: show ? false : state.player.showLyrics },
        }));
      },

      setShowLyrics: (show) => {
        set((state) => ({
          player: { ...state.player, showLyrics: show, showQueue: show ? false : state.player.showQueue },
        }));
      },

      setShowEqualizer: (show) => {
        set((state) => ({ player: { ...state.player, showEqualizer: show } }));
      },

      setStudioPolish: (enabled) => {
        set((state) => ({ player: { ...state.player, studioPolish: enabled } }));
      },

      setVocalReducer: (enabled) => {
        set((state) => ({ player: { ...state.player, vocalReducer: enabled } }));
      },

      setABLoop: (start, end) => {
        set((state) => ({
          player: {
            ...state.player,
            abLoopStart: start != null && Number.isFinite(start) ? Math.max(0, start) : null,
            abLoopEnd: end != null && Number.isFinite(end) ? Math.max(0, end) : null,
          },
        }));
      },

      openArtistPage: (artist) => {
        const name = artist.name.trim();
        if (!name) return;
        set({
          profilePage: { type: 'artist', id: artist.id, name },
          mobileSidebarOpen: false,
        });
      },

      openAlbumPage: (album) => {
        const title = album.title.trim();
        const artist = album.artist.trim();
        if (!title) return;
        set({
          profilePage: { type: 'album', id: album.id, title, artist },
          mobileSidebarOpen: false,
        });
      },

      closeProfilePage: () => {
        set({ profilePage: null });
      },

      notify: (message, kind = 'info') => {
        toastCounter += 1;
        const id = toastCounter;
        if (toastTimer) clearTimeout(toastTimer);
        set({ toast: { id, message, kind } });
        toastTimer = setTimeout(
          () => {
            if (get().toast?.id === id) set({ toast: null });
          },
          kind === 'error' ? 5500 : 3400,
        );
      },

      dismissToast: () => {
        if (toastTimer) clearTimeout(toastTimer);
        set({ toast: null });
      },

      // Negative feedback / taste learning
      dismissSearchResult: (track: Track, hideArtist = false) => {
        set((state) => {
          // Add track ID to dismissed list
          const dismissedTrackIds = new Set(state.dismissedTrackIds);
          dismissedTrackIds.add(track.id);

          // Normalize artist and title for keyword tracking
          const normalizedArtist = (track.artist || '').trim().toLowerCase();
          const normalizedTitle = (track.title || '').trim().toLowerCase();

          // Add to dismissed keywords (minimum 2 chars)
          const newDismissedKeywords = new Set(state.dismissedKeywords);
          if (normalizedArtist.length >= 2) newDismissedKeywords.add(normalizedArtist);
          if (normalizedTitle.length >= 2) newDismissedKeywords.add(normalizedTitle);

          // Determine new dismissed artists set
          // Artist is blacklisted after 2+ dismissals (track dismissals by same artist)
          let newDismissedArtists = new Set(state.dismissedArtists);
          if (hideArtist) {
            newDismissedArtists.add(normalizedArtist);
          }

          return {
            dismissedTrackIds: Array.from(dismissedTrackIds),
            dismissedArtists: Array.from(newDismissedArtists),
            dismissedKeywords: Array.from(newDismissedKeywords),
          };
        });
        // Set pending undo track for toast (only when not hiding artist immediately)
        if (!hideArtist) {
          set({ pendingUndoTrack: track });
        }
        // Notify the caller that a dismissal occurred (for undo toast)
        get().notify(`"${track.title}" hidden from search.`, 'info');
      },

      resetDismissedResults: () => {
        set({ dismissedTrackIds: [], dismissedArtists: [], dismissedKeywords: [] });
      },

      undoDismiss: (track: Track) => {
        set({ pendingUndoTrack: null });
        const normalizedArtist = (track.artist || '').trim().toLowerCase();
        set((state) => ({
          dismissedArtists: Array.from(new Set([...state.dismissedArtists, normalizedArtist])),
        }));
        get().notify(`All tracks by ${track.artist} hidden from search.`, 'success');
      },

      openTrackContextMenu: (track, x, y) => {
        set({ contextMenu: { track, x, y } });
      },

      closeTrackContextMenu: () => {
        set({ contextMenu: null });
      },
    }),
    {
      name: 'obsidian-music-v1',
      version: 1,
      storage: createJSONStorage(() => idbStorage),
      partialize: (state): PersistedState => ({
        library: state.library,
        likedIds: state.likedIds,
        playlists: state.playlists,
        savedAlbums: state.savedAlbums,
        stats: state.stats,
        theme: state.theme,
        subsonic: state.subsonic,
        apiSettings: state.apiSettings,
        sidebarCollapsed: state.sidebarCollapsed,
        player: {
          ...state.player,
          // Never restore transient playback/overlay state.
          isPlaying: false,
          currentTime: 0,
          showFullScreen: false,
          showQueue: false,
          showLyrics: false,
          showEqualizer: false,
          abLoopStart: null,
          abLoopEnd: null,
          previewStopAt: null,
          vocalReducer: false,
        },
        dismissedTrackIds: state.dismissedTrackIds,
        dismissedArtists: state.dismissedArtists,
        dismissedKeywords: state.dismissedKeywords,
        pendingUndoTrack: state.pendingUndoTrack,
      }),
      merge: (persistedState, currentState) => {
        const saved = (persistedState ?? {}) as Partial<PersistedState>;
        const savedPlayer = saved.player;
        const rawLibrary = Array.isArray(saved.library) ? saved.library : currentState.library;
        const cleanTrack = (track: Track): Track => {
          if (track && hasDirtyMetadata(track)) dirtyLoadedIds.add(track.id);
          return track ? sanitizeTrack(track) : track;
        };
        const savedQueue = Array.isArray(savedPlayer?.queue)
          ? (savedPlayer.queue as Track[]).map(cleanTrack)
          : [];
        const savedCurrentTrack = savedPlayer?.currentTrack
          ? cleanTrack(savedPlayer.currentTrack as Track)
          : null;
        const persistedSavedAlbums = Array.isArray(saved.savedAlbums) ? saved.savedAlbums : [];
        const localSavedAlbums = loadSavedAlbumsFromLocalStorage();
        const savedAlbums = persistedSavedAlbums.length > 0 ? persistedSavedAlbums : localSavedAlbums;
        const persistedStats = normalizeListeningStats(saved.stats);
        const localStats = loadListeningStats();
        const stats =
          persistedStats.updatedAt > 0 || Object.keys(persistedStats.tracks).length > 0
            ? mergeListeningStats(localStats, persistedStats)
            : localStats;
        return {
          ...currentState,
          library: rawLibrary.map(cleanTrack),
          likedIds: Array.isArray(saved.likedIds) ? saved.likedIds : currentState.likedIds,
          playlists: Array.isArray(saved.playlists) ? saved.playlists : currentState.playlists,
          savedAlbums,
          stats,
          theme: saved.theme ?? currentState.theme,
          sidebarCollapsed: saved.sidebarCollapsed ?? currentState.sidebarCollapsed,
          subsonic: { ...initialSubsonic, ...(saved.subsonic ?? {}) },
          apiSettings: {
            ...DEFAULT_API_SETTINGS,
            ...loadApiSettings(),
            ...(saved.apiSettings ?? {}),
          },
          player: {
            ...currentState.player,
            ...(savedPlayer ?? {}),
            isPlaying: false,
            currentTime: 0,
            showFullScreen: false,
            showQueue: false,
            showLyrics: false,
            showEqualizer: false,
            studioPolish: Boolean(savedPlayer?.studioPolish),
            vocalReducer: false,
            abLoopStart: null,
            abLoopEnd: null,
            previewStopAt: null,
            eqBands: { ...DEFAULT_EQ, ...(savedPlayer?.eqBands ?? {}) },
            eqEnabled: Boolean(savedPlayer?.eqEnabled),
            queue: savedQueue,
            queueIndex: typeof savedPlayer?.queueIndex === 'number' ? savedPlayer.queueIndex : -1,
            currentTrack: savedCurrentTrack,
            playNonce: 0,
            seekNonce: 0,
          },
        };
      },
    },
  ),
);

// Run the load-time iTunes cleanup for persisted dirty tracks once hydration finishes.
if (useStore.persist.hasHydrated()) {
  void resolveDirtyStoredTracks();
} else {
  useStore.persist.onFinishHydration(() => {
    void resolveDirtyStoredTracks();
  });
}
