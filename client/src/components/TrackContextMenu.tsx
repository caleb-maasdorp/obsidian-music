import { useStore } from '../store';
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Track } from '../types';

interface TrackContextMenuProps {
  track: Track;
  x: number;
  y: number;
}

/**
 * Spotify-style floating context menu that appears on right-click.
 * Positions itself smartly to avoid clipping off-screen.
 * Renders as a bottom sheet on mobile (< 640px).
 */
export function TrackContextMenu({ track, x, y }: TrackContextMenuProps) {
  const { openArtistPage, openAlbumPage } = useStore((state) => state);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const docRef = useRef(document);

  useEffect(() => {
    docRef.current = document;
    setIsMenuOpen(true);

    // Close on Escape
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsMenuOpen(false);
      }
    };
    docRef.current.addEventListener('keydown', onKeyDown);

    // Close on outside click
    const handleOutsideClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsMenuOpen(false);
      }
    };
    docRef.current.addEventListener('click', handleOutsideClick);

    // Cleanup
    return () => {
      docRef.current?.removeEventListener('keydown', onKeyDown);
      docRef.current?.removeEventListener('click', handleOutsideClick);
    };
  }, [track]);

  if (!isMenuOpen || !menuRef.current) return null;

  // Smart positioning: never clip off bottom or right edge of screen
  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;
  const menuWidth = 280;
  const menuHeight = 420;

  let left = x;
  let top = y;

  // Adjust if menu would go past right edge
  if (left + menuWidth > screenWidth) {
    left = screenWidth - menuWidth;
  }
  // Ensure not negative
  if (left < 0) left = 0;

  // Adjust if menu would go past bottom edge
  if (top + menuHeight > screenHeight) {
    top = screenHeight - menuHeight;
  }
  if (top < 0) top = 0;

  return (
    <div
      ref={menuRef}
      className="fixed z-50 bg-zinc-950/95 backdrop-blur-xl border border-white/10 rounded-xl shadow-2xl p-3 w-64 text-xs text-zinc-200 max-h-[80vh] overflow-y-auto animate-fade-in"
      style={{ left: `${left}px`, top: `${top}px` }}
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1 border-b border-white/5 mb-2">
        <span className="font-medium truncate">{track.title}</span>
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="hover:text-zinc-400 transition-colors"
          aria-label="Close context menu"
        >
          <X size={14} />
        </button>
      </div>

      {/* 1. Add to playlist ► */}
      <div className="mb-2">
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900/50 transition-colors text-zinc-300 cursor-pointer text-zinc-400"
          aria-label="Add to playlist"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-4 h-4"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12h14M12 5l7 7-7 7" />
          </svg>
          <span>Add to playlist ▼</span>
        </button>

        {/* Flyout submenu: Add to playlist */}
        {window.innerWidth >= 640 ? (
          <div
            className="mt-1 max-h-80 overflow-y-auto scroll-area rounded-xl border border-white/5 bg-black/20 p-1.5 text-sm"
            style={{ maxHeight: 200 }}
          >
            <p className="px-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Your playlists
            </p>
            <div>
              <div className="px-1 pb-1 border-b border-white/5">
                <input
                  type="text"
                  placeholder="Search playlists..."
                  className="w-full bg-zinc-900/50 border rounded px-2 py-1 text-zinc-300 placeholder-zinc-500 focus:outline-none focus:border-zinc-400"
                />
              </div>
              <div className="h-48 overflow-y-auto">
                <p className="p-2 text-zinc-600 text-center opacity-50">No playlists found</p>
              </div>
              <button
                type="button"
                className="w-full px-2 py-1.5 text-left text-xs font-medium text-zinc-400 hover:bg-zinc-900/50 transition-colors mt-1"
                aria-label="New playlist"
              >
                + New playlist
              </button>
            </div>
          </div>
        ) : (
          // Mobile: full-width bottom sheet style
          <div
            className="mt-1 w-full rounded-xl border border-white/5 bg-black/20 p-2 text-sm"
          >
            <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Add to playlist</p>
            <input
              type="text"
              placeholder="Search playlists..."
              className="w-full bg-zinc-900/50 border rounded px-2 py-1 text-zinc-300 placeholder-zinc-500 focus:outline-none focus:border-zinc-400 mt-1"
            />
            <div className="h-48 overflow-y-auto">
              <p className="p-2 text-zinc-600 text-center opacity-50">No playlists found</p>
            </div>
            <button
              type="button"
              className="w-full px-2 py-1.5 text-left text-xs font-medium text-zinc-400 hover:bg-zinc-900/50 transition-colors mt-1"
              aria-label="New playlist"
            >
              + New playlist
            </button>
          </div>
        )}
      </div>

      {/* 2. Add to queue & Play Next (Q) */}
      <div className="mb-2">
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900/50 transition-colors text-zinc-300 cursor-pointer text-zinc-400"
          aria-label="Add to queue"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-4 h-4"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M8 7l8 8-8 8" />
          </svg>
          <span>Add to queue <kbd className="font-mono text-zinc-400 px-1 py-0.5 rounded bg-zinc-800">Q</kbd></span>
        </button>
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900/50 transition-colors text-zinc-300 cursor-pointer text-zinc-400 mt-1"
          aria-label="Play Next"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-4 h-4"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 5v14M8 12l4 4 4-4" />
          </svg>
          <span>Play Next</span>
        </button>
      </div>

      {/* 3. Save for Offline & Download Tagged MP3 */}
      <div className="mb-2">
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900/50 transition-colors text-zinc-300 cursor-pointer text-zinc-400"
          aria-label="Save for Offline"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-4 h-4"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2 3l6 18" />
            <path d="M9 3v9m9-9v9" />
          </svg>
          <span>Save for Offline</span>
        </button>
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900/50 transition-colors text-zinc-300 cursor-pointer text-zinc-400 mt-1"
          aria-label="Download MP3"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-4 h-4"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
            <path d="M7 11l8 4L7 15" />
          </svg>
          <span>Download Tagged MP3</span>
        </button>
      </div>

      {/* Divider */}
      <div className="h-px bg-white/5 mb-2"></div>

      {/* 5. Go to artist (Alt+A) */}
      <div className="mb-2 cursor-pointer select-none" onClick={() => {
        setIsMenuOpen(false);
        openArtistPage({ name: track.artist });
      }}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="w-4 h-4 mr-1"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
          <path d="M22 4L12 14.01l-3-3L12 4l-3 3 3 3" />
          <path d="y=14" />
        </svg>
        <span>Go to artist <kbd className="font-mono text-zinc-400 px-1 py-0.5 rounded bg-zinc-800">Alt+A</kbd></span>
      </div>

      {/* 6. Go to album (A) */}
      <div className="mb-2 cursor-pointer select-none" onClick={() => {
        setIsMenuOpen(false);
        openAlbumPage({ title: track.album, artist: track.artist });
      }}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="w-4 h-4 mr-1"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="2" y="6" width="20" height="12" rx="2" ry="2" />
          <path d="M2 12l20-8 2 8L2 20" />
        </svg>
        <span>Go to album <kbd className="font-mono text-zinc-400 px-1 py-0.5 rounded bg-zinc-800">A</kbd></span>
      </div>

      {/* 7. View credits */}
      <div className="mb-2 cursor-pointer select-none">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="w-4 h-4 mr-1"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="9" cy="21" r="1" />
          <circle cx="20" cy="21" r="1" />
          <path d="M1 1h4l1 6L5 21l1 2h4l1-6L9 3l1 6h4L5 21l1-2H5l1-6L1 1z" />
        </svg>
        <span>View credits</span>
      </div>

      {/* Divider */}
      <div className="h-px bg-white/5 mb-2"></div>

      {/* 8. Share ► */}
      <div className="mb-2">
        <button
          type="button"
          onClick={() => setIsMenuOpen(false)}
          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900/50 transition-colors text-zinc-300 cursor-pointer text-zinc-400"
          aria-label="Share"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-4 h-4"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="9" cy="21" r="1" />
            <circle cx="20" cy="21" r="1" />
            <path d="M1 1h4l1 6L5 21l1 2h4l1-6L9 3l1 6h4l1-6L23 3l1 6h4l1-6L13 1h4l1-6L9 3l1 6h4L5 21l1-2H5l1-6L1 1z" />
          </svg>
          <span>Share ▼</span>
        </button>

        {/* Flyout submenu: Share */}
        <div className="mt-1 max-h-80 overflow-y-auto scroll-area rounded-xl border border-white/5 bg-black/20 p-1.5 text-sm">
          <p className="px-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Share
          </p>
          <div className="space-y-1">
            <button
              type="button"
              className="w-full px-2 py-1.5 text-left text-xs font-medium text-zinc-400 hover:bg-zinc-900/50 transition-colors"
              aria-label="Share Story Card"
            >
              Share Story Card
            </button>
            <button
              type="button"
              className="w-full px-2 py-1.5 text-left text-xs font-medium text-zinc-400 hover:bg-zinc-900/50 transition-colors"
              aria-label="Share Lyric Quote"
            >
              Share Lyric Quote
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}