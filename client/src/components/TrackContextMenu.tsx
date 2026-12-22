import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Disc3,
  Download,
  HardDriveDownload,
  ListPlus,
  ListStart,
  Music2,
  Plus,
  Share2,
  UserRound,
  X,
} from 'lucide-react';
import { useDownloadTrack, useOfflineCacheTrack } from '../hooks/useTrackActions';
import { useStore } from '../store';

/**
 * Spotify-style floating context menu that appears on right-click.
 * Positions itself to avoid clipping off-screen and renders as a bottom sheet on mobile.
 */
export function TrackContextMenu(): ReactNode | null {
  const contextMenu = useStore((state) => state.contextMenu);
  const closeTrackContextMenu = useStore((state) => state.closeTrackContextMenu);
  const playlists = useStore((state) => state.playlists);
  const updatePlaylist = useStore((state) => state.updatePlaylist);
  const createPlaylist = useStore((state) => state.createPlaylist);
  const addToQueue = useStore((state) => state.addToQueue);
  const playNext = useStore((state) => state.playNext);
  const addTracks = useStore((state) => state.addTracks);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const notify = useStore((state) => state.notify);
  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  const menuRef = useRef<HTMLDivElement>(null);
  const [playlistQuery, setPlaylistQuery] = useState('');
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [showNewPlaylist, setShowNewPlaylist] = useState(false);

  const open = Boolean(contextMenu);
  const track = contextMenu?.track;

  // Reset local UI state whenever a new menu opens.
  useEffect(() => {
    if (!open) return;
    setPlaylistQuery('');
    setShowNewPlaylist(false);
    setNewPlaylistName('');
  }, [open, track?.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeTrackContextMenu();
    };
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        closeTrackContextMenu();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, closeTrackContextMenu]);

  const position = useMemo(() => {
    if (!contextMenu) return { left: 0, top: 0 };
    const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const height = typeof window !== 'undefined' ? window.innerHeight : 800;
    const isMobile = width < 640;
    if (isMobile) return { left: 0, top: 0 };
    const menuWidth = 288;
    const menuHeight = Math.min(560, height - 16);
    const left = Math.max(8, Math.min(contextMenu.x, width - menuWidth - 8));
    const top = Math.max(8, Math.min(contextMenu.y, height - menuHeight - 8));
    return { left, top };
  }, [contextMenu]);

  if (!contextMenu || !track) return null;

  const isMobile =
    typeof window !== 'undefined' ? window.innerWidth < 640 : false;
  const filteredPlaylists = playlists.filter((playlist) =>
    playlist.title.toLowerCase().includes(playlistQuery.trim().toLowerCase()),
  );

  const addToPlaylist = (playlistId: string, title: string) => {
    const target = playlists.find((playlist) => playlist.id === playlistId);
    if (!target) return;
    if (target.trackIds.includes(track.id)) {
      notify(`"${track.title}" is already in ${title}.`, 'info');
      closeTrackContextMenu();
      return;
    }
    updatePlaylist(playlistId, { trackIds: [...target.trackIds, track.id] });
    addTracks([track]);
    notify(`Added "${track.title}" to ${title}.`, 'success');
    closeTrackContextMenu();
  };

  const handleCreatePlaylist = () => {
    const title = newPlaylistName.trim();
    if (!title) return;
    addTracks([track]);
    createPlaylist({
      title,
      trackIds: [track.id],
      coverArt: track.coverArt,
      source: 'manual',
    });
    notify(`Created playlist ${title} with "${track.title}".`, 'success');
    closeTrackContextMenu();
  };

  const downloadBusy = downloadBusyId === track.id;
  const cacheBusy = cacheBusyId === track.id;

  return (
    <>
      {isMobile ? (
        <div className="fixed inset-0 z-[60] bg-black/60" onClick={closeTrackContextMenu} />
      ) : null}
      <div
        ref={menuRef}
        role="menu"
        className={
          isMobile
            ? 'fixed inset-x-2 bottom-2 z-[65] max-h-[80vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#121216]/98 p-2 text-xs text-zinc-200 shadow-2xl backdrop-blur-xl'
            : 'fixed z-[65] w-72 max-h-[80vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#121216]/98 p-2 text-xs text-zinc-200 shadow-2xl backdrop-blur-xl'
        }
        style={isMobile ? undefined : { left: position.left, top: position.top }}
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div className="mb-1.5 flex items-center gap-2 border-b border-white/5 px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{track.title}</span>
          <button
            type="button"
            onClick={closeTrackContextMenu}
            className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Close context menu"
          >
            <X size={14} />
          </button>
        </div>

        <MenuItem
          icon={<ListPlus size={15} />}
          label="Add to queue"
          shortcut="Q"
          onClick={() => {
            addTracks([track]);
            addToQueue(track);
            notify(`Added "${track.title}" to queue.`, 'success');
            closeTrackContextMenu();
          }}
        />
        <MenuItem
          icon={<ListStart size={15} />}
          label="Play next"
          onClick={() => {
            addTracks([track]);
            playNext(track);
            notify(`"${track.title}" will play next.`, 'success');
            closeTrackContextMenu();
          }}
        />

        <div className="my-1.5 h-px bg-white/5" />

        {/* Add to playlist */}
        <div className="mb-1">
          <p className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Add to playlist
          </p>
          <input
            type="text"
            value={playlistQuery}
            onChange={(event) => setPlaylistQuery(event.target.value)}
            placeholder="Search playlists..."
            className="mb-1 w-full rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-white/25 focus:outline-none"
          />
          <div className="max-h-32 overflow-y-auto">
            {filteredPlaylists.length === 0 ? (
              <p className="px-2 py-2 text-center text-[11px] text-zinc-500">No playlists found</p>
            ) : (
              filteredPlaylists.map((playlist) => (
                <button
                  key={playlist.id}
                  type="button"
                  onClick={() => addToPlaylist(playlist.id, playlist.title)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/[0.07]"
                >
                  <Music2 size={13} className="shrink-0 text-zinc-400" />
                  <span className="min-w-0 flex-1 truncate">{playlist.title}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
                    {playlist.trackIds.length}
                  </span>
                </button>
              ))
            )}
          </div>
          {showNewPlaylist ? (
            <div className="mt-1 flex gap-1">
              <input
                autoFocus
                type="text"
                value={newPlaylistName}
                onChange={(event) => setNewPlaylistName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleCreatePlaylist();
                }}
                placeholder="Playlist name"
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-white/25 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCreatePlaylist}
                className="rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-black transition-opacity hover:opacity-90"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowNewPlaylist(true)}
              className="mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-zinc-300 transition-colors hover:bg-white/[0.07]"
            >
              <Plus size={13} /> New playlist
            </button>
          )}
        </div>

        <div className="my-1.5 h-px bg-white/5" />

        <MenuItem
          icon={<HardDriveDownload size={15} />}
          label={cacheBusy ? 'Saving for offline...' : 'Save for offline'}
          disabled={cacheBusy}
          onClick={() => {
            void cache(track).finally(closeTrackContextMenu);
          }}
        />
        <MenuItem
          icon={<Download size={15} />}
          label={downloadBusy ? 'Downloading MP3...' : 'Download tagged MP3'}
          disabled={downloadBusy}
          onClick={() => {
            void download(track).finally(closeTrackContextMenu);
          }}
        />

        <div className="my-1.5 h-px bg-white/5" />

        <MenuItem
          icon={<UserRound size={15} />}
          label="Go to artist"
          onClick={() => {
            closeTrackContextMenu();
            openArtistPage({ name: track.artist });
          }}
        />
        <MenuItem
          icon={<Disc3 size={15} />}
          label="Go to album"
          onClick={() => {
            closeTrackContextMenu();
            openAlbumPage({ title: track.album || 'Single', artist: track.artist });
          }}
        />

        <div className="my-1.5 h-px bg-white/5" />

        <MenuItem
          icon={<Share2 size={15} />}
          label="Copy link"
          onClick={() => {
            const link = track.shareUrl || track.audioUrl || '';
            if (link && navigator.clipboard) {
              void navigator.clipboard.writeText(link).then(
                () => notify('Link copied to clipboard.', 'success'),
                () => notify('Could not copy link.', 'error'),
              );
            } else {
              notify('No share link available for this track.', 'info');
            }
            closeTrackContextMenu();
          }}
        />
      </div>
    </>
  );
}

function MenuItem({
  icon,
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[12px] text-zinc-300 transition-colors hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="shrink-0 text-zinc-400">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {shortcut ? (
        <kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
          {shortcut}
        </kbd>
      ) : null}
    </button>
  );
}
