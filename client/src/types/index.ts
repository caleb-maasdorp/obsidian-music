/**
 * Shared type definitions for the Obsidian Music PWA.
 */

/** Providers that can originate a track. */
export type SourceAdapterType =
  | 'local-device'
  | 'soundcloud'
  | 'audiomack'
  | 'youtube'
  | 'internet-archive'
  | 'subsonic'
  | 'navidrome'
  | 'external-module'
  | 'external-js';

/** Top-level app views. */
export type ViewId =
  | 'home'
  | 'library'
  | 'ai'
  | 'search'
  | 'jamendo'
  | 'soundcloud'
  | 'internet-archive'
  | 'subsonic'
  | 'playlists'
  | 'settings';

/** Optional AI provider selected in Settings -> Modules & APIs. */
export type AiProvider = 'builtin' | 'groq' | 'openrouter' | 'custom';

/**
 * Browser-local API module settings. Stored in localStorage and sent to the
 * local API server as X-* headers on every request (no server/.env editing).
 */
export interface ApiSettings {
  jamendoClientId: string;
  soundcloudEnabled: boolean;
  soundcloudClientId: string;
  aiProvider: AiProvider;
  aiBaseUrl: string;
  aiKey: string;
  aiModel: string;
}

/** Visual themes. */
export type ThemeId = 'obsidian' | 'emerald' | 'vinyl';

/** Repeat modes for the playback queue. */
export type RepeatMode = 'off' | 'all' | 'one';

export interface LyricsLine {
  /** Start time in seconds from the beginning of the track. */
  time: number;
  text: string;
}

export interface LyricsData {
  type: 'lrc' | 'plain';
  /** Raw LRC text (for synced lyrics) or plain lyrics text. */
  text: string;
  /** Parsed, time-sorted lines. Present when `type === 'lrc'`. */
  lines?: LyricsLine[];
  lastUpdated: number;
  source?: 'lrclib' | 'embedded' | 'manual';
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** Duration in seconds. May be 0 when unknown. */
  duration: number;
  trackNumber?: number;
  discNumber?: number;
  year?: number;
  genre?: string;
  /** Data URI or remote URL for cover art. */
  coverArt: string;
  /** Remote stream URL (Jamendo CDN, Internet Archive, Subsonic stream endpoint). */
  audioUrl?: string;
  /** Original filename for local files. */
  fileName?: string;
  mimeType?: string;
  source: SourceAdapterType;
  /** Provider-specific identifier. */
  sourceId?: string;
  lyrics?: LyricsData;
  /** True when the audio is stored in IndexedDB for offline playback (local files always are). */
  offline?: boolean;
  bitrate?: number;
  /** Creative Commons license URL, when published by the provider. */
  license?: string;
  shareUrl?: string;
  addedAt: number;
}

/** One row of a recovered Spotify library (Exportify CSV or a generic JSON export). */
export interface SpotifyEntry {
  title: string;
  artist: string;
  album?: string;
}

export interface Playlist {
  id: string;
  title: string;
  description: string;
  /** Ids of playable library tracks, in order. */
  trackIds: string[];
  coverArt?: string;
  createdAt: number;
  updatedAt: number;
  source: 'ai' | 'imported' | 'manual';
  /** Present for imported (Spotify recovery) playlists. */
  entries?: SpotifyEntry[];
  /** Parallel to `entries`: matched library track id, or null when unmatched. */
  matchedIds?: Array<string | null>;
}

export interface SearchResults {
  tracks: Track[];
  total: number;
  page: number;
  totalPages: number;
  source?: string;
}

/** 5-band equalizer + preamp, values in decibels (-10 .. +10). */
export interface BandSettings {
  sixtyHz: number;
  twoThirtyHz: number;
  nineTenHz: number;
  threeSixKHz: number;
  fourteenKHz: number;
  preamp: number;
}

export interface SubsonicConfig {
  url: string;
  username: string;
  password: string;
}

export interface AiCandidate {
  id: string;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  year?: number;
}

export interface HealthResponse {
  status: string;
  timestamp: number;
  version: string;
  services: {
    jamendo: boolean;
    jamendoCatalog?: boolean;
    soundcloud?: boolean;
    soundcloudPublic?: boolean;
    ai: boolean;
    aiBuiltin?: boolean;
    lrclib?: boolean;
  };
  modes?: Record<string, string>;
}

export interface ToastMessage {
  id: number;
  message: string;
  kind: 'info' | 'success' | 'error';
}
