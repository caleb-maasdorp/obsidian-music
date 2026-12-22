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
  | 'external-js'
  | 'itunes';

/** Top-level app views. */
export type ViewId = 'home' | 'search' | 'playlists' | 'library' | 'settings';

/** Optional AI provider selected in Settings -> AI & API Keys. */
export type AiProvider = 'builtin' | 'openai' | 'gemini' | 'groq' | 'openrouter' | 'custom';

/**
 * Browser-local API module settings. Stored in localStorage and sent to the
 * local API server as X-* headers on every request (no server/.env editing).
 */
export interface ApiSettings {
  soundcloudEnabled: boolean;
  soundcloudClientId: string;
  aiProvider: AiProvider;
  aiBaseUrl: string;
  aiKey: string;
  aiModel: string;
  /** Optional YouTube Data API key. Empty = keyless scrape (default). */
  youtubeApiKey: string;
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
  source?: 'lrclib' | 'embedded' | 'manual' | 'genius';
  /** Optional Genius credits when source is 'genius'. */
  geniusCredits?: {
    producers?: string[];
    writers?: string[];
    album?: string | null;
    release_date?: string | null;
  };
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
  /** Remote stream URL (SoundCloud / Audiomack stream endpoint or other remote source). */
  audioUrl?: string;
  /** Playable stream URL (mirrors audioUrl for API proxy paths). */
  streamUrl?: string;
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

/** Apple Music / iTunes catalog entities returned by the discover + profile endpoints. */
export interface CatalogArtist {
  id: number;
  name: string;
  genre: string;
  coverArt: string;
  /** Real artist portrait resolved from SoundCloud or a top iTunes album cover. */
  avatarUrl?: string;
  shareUrl?: string;
}

export interface CatalogAlbum {
  id: number;
  title: string;
  artist: string;
  genre?: string;
  year?: number;
  releaseDate?: string;
  copyright?: string;
  trackCount?: number;
  /** 1000x1000 cover art. */
  coverArt: string;
  kind?: 'Single' | 'EP' | 'Album';
  shareUrl?: string;
}

export interface CatalogTrack {
  trackId: number;
  title: string;
  artist: string;
  album: string;
  releaseDate?: string;
  year?: number;
  trackTimeMillis?: number;
  genre?: string;
  trackNumber?: number;
  discNumber?: number;
  artworkUrl100?: string;
  artworkFull?: string;
  previewUrl?: string;
  shareUrl?: string;
  /** Direct stream hints for fallback SoundCloud / Audiomack tracklists. */
  source?: string;
  sourceId?: string;
  audioUrl?: string;
}

export interface ArtistProfile {
  artist: CatalogArtist;
  stats: {
    monthlyListeners: number;
    followers: number;
    albumCount: number;
    trackCount: number;
  };
  topSongs: CatalogTrack[];
  albums: CatalogAlbum[];
  related: CatalogArtist[];
}

export interface AlbumDetails {
  album: CatalogAlbum;
  tracks: CatalogTrack[];
}

/** A catalog album saved to the user's library. */
export interface SavedAlbum {
  id: string;
  title: string;
  artist: string;
  artwork: string;
  year?: number;
  genre?: string;
  trackCount: number;
  tracks: CatalogTrack[];
  savedAt: number;
}

/** Filter selected in the Library view (shared with the sidebar). */
export type LibraryFilter = 'all' | 'albums' | 'liked' | 'offline';

/** Per-track listening statistics used by the Replay dashboard. */
export interface TrackListeningStat {
  trackId: string;
  title: string;
  artist: string;
  album: string;
  coverArt: string;
  genre?: string;
  source: SourceAdapterType;
  plays: number;
  /** Total seconds listened to this track. */
  seconds: number;
  lastPlayedAt: number;
}

/** Per-artist aggregate listening statistics. */
export interface ArtistListeningStat {
  name: string;
  plays: number;
  seconds: number;
  coverArt?: string;
}

/** Aggregate listening stats persisted to localStorage and synced via QR. */
export interface ListeningStats {
  totalSeconds: number;
  totalPlays: number;
  tracks: Record<string, TrackListeningStat>;
  artists: Record<string, ArtistListeningStat>;
  updatedAt: number;
}

/** iTunes enrichment payload used by the full-screen player metadata pill. */
export interface EnrichedMetadata {
  enriched: boolean;
  noMatch?: boolean;
  officialTitle?: string;
  officialArtist?: string;
  officialAlbum?: string;
  releaseDate?: string | null;
  year?: number;
  genre?: string;
  durationMillis?: number;
  trackNumber?: number;
  artworkUrl100?: string;
  artworkFull?: string;
  artistAvatar?: string;
  previewUrl?: string;
  shareUrl?: string;
  source?: string;
  streamUrl?: string;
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
    soundcloud: boolean;
    soundcloudPublic?: boolean;
    audiomack?: boolean;
    youtube?: boolean;
    ai: boolean;
    aiBuiltin?: boolean;
    lrclib?: boolean;
    itunes?: boolean;
  };
  modes?: Record<string, string>;
}

export interface ToastMessage {
  id: number;
  message: string;
  kind: 'info' | 'success' | 'error';
}
