import { useEffect, useState } from 'react';
import {
  Loader2,
  MonitorPlay,
  Play,
} from 'lucide-react';
import { loadTaste, mergeTaste, type TasteProfile } from '../utils/taste';

const FILTERS = ['All', 'Music', 'Playlists', 'Artists'];

export function HomeView() {
  const [tasteProfile, setTasteProfile] = useState<TasteProfile | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [filter, setFilter] = useState('All');

  useEffect(() => {
    setTasteProfile(loadTaste());
  }, []);

  const handleSyncTaste = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsSyncing(true);
    try {
      await mergeTaste(tasteProfile!, { lastSyncedAt: Date.now() });
    } catch (err) {
      console.error('Failed to sync taste', err);
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      {/* Compact Header Bar */}
      <div className="border-b border-gray-700 bg-gray-950/90 backdrop-blur-lg sticky top-0 z-50">
        <div className="max-w-[1440px] mx-auto px-6 py-3 flex items-center gap-4">
          <button
            type="button"
            className="p-1 rounded-md bg-gray-800 hover:bg-gray-700"
          >
            <MonitorPlay className="w-4 h-4" />
          </button>

          <div className="flex-1 flex items-center gap-2">
            <span className="text-sm text-gray-300 font-medium">Release Bell</span>
          </div>

          <div className="hidden md:block flex items-center gap-2">
            <span className="text-sm text-gray-300">Filter:</span>
            <div className="flex gap-1">
              {FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={filter === f
                    ? 'bg-white/10 text-white rounded-md px-3 py-1.5 text-sm font-medium'
                    : 'text-gray-400 hover:bg-white/5 rounded-md px-3 py-1.5 text-sm hover'}
                  onClick={(e) => { e.stopPropagation(); setFilter(f); }}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={handleSyncTaste}
          >
            {isSyncing ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                Syncing...
              </>
            ) : (
              'Sync Taste'
            )}
          </button>
        </div>
      </div>

      {/* Quick-Access Grid */}
      <div className="max-w-[1440px] mx-auto px-6 pt-4">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {/* Liked Songs card */}
          <button
            type="button"
            className="h-14 rounded-md bg-white/[0.06] hover:bg-white/[0.12] flex items-center gap-3 overflow-hidden group cursor-pointer"
          >
            <div className="w-8 h-8 rounded-md bg-purple-500/20 flex items-center justify-center">
              <svg className="w-4 h-4 text-purple-400" viewBox="0 0 24 24">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.75 2.09l-1.19 2.38c.36.74.74 1.31 1.26 1.72.29.23.58.44.8.68l1.5 1.86c.57-.16 1.07-.25 1.65-.25s1.08.09 1.65.25l1.5-1.86c.22-.14.51-.35.82-.68.53-.41.91-1.01 1.26-1.72l-1.19-2.38c1.34.99 3.01 1.94 4.75 2.09l1.45 1.32c.03.1.06.2.09.3l1.54 1.46c-.67 1.33-1.69 2.53-2.98 3.37l.66.56c-1.08 2.23-2.6 4.16-4.49 5.99l-1.45 1.32c-.03.1-.06.2-.09.3l-1.54 1.46c.66 1.33 1.36 2.45 2.09 3.31.38.43.81.79 1.26 1.06l-.64.56.62 1.31c-.76 1.58-1.77 2.94-3.06 4.05l-.61.47-.6-.48c-.83.06-1.61.15-2.38.18l-.72-1.28-.74-1.28c-.43.07-.86.1-1.3.1l-.72.25c-1.03-1.46-2.5-2.66-4.37-3.37l.57-.15.55-.15c-.03-.1-.05-.2-.07-.3l-1.58-1.53.57-1.53c1.1-1.29 2.06-2.73 2.88-4.17l.42-.66c-.67-1.16-1.36-2.35-1.98-3.37l-1.65-1.53c-.14-.14-.27-.29-.41-.44L12 21.35z" />
              </svg>
            </div>
            <span className="text-sm text-gray-300">Liked Songs</span>
          </button>

          {/* Saved Playlists card */}
          <button
            type="button"
            className="h-14 rounded-md bg-white/[0.06] hover:bg-white/[0.12] flex items-center gap-3 overflow-hidden group cursor-pointer"
          >
            <div className="w-8 h-8 rounded-md bg-emerald-500/20 flex items-center justify-center">
              <svg className="w-4 h-4 text-emerald-400" viewBox="0 0 24 24">
                <path d="M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v7h5v4h11v-4h5zM9 6h6v2H9V6zm5 5.75h-1.5v2h1.525c.69 0 1.168-.39 1.425-1.033.375-.825.525-1.7.525-2.75 0-1.155-.475-2.19-1.425-2.9-.6-.45-1.325-.75-2.25-.75-1.1 0-1.84.3-2.475.875T11 10.75H8.375c-.675 0-1.2.3-1.62.875-.375.325-.525.7-.525 1.25v1.5z" />
              </svg>
            </div>
            <span className="text-sm text-gray-300">Saved Playlists</span>
          </button>

          {/* Top Artists card */}
          <button
            type="button"
            className="h-14 rounded-md bg-white/[0.06] hover:bg-white/[0.12] flex items-center gap-3 overflow-hidden group cursor-pointer"
          >
            <div className="w-8 h-8 rounded-md bg-amber-500/20 flex items-center justify-center">
              <svg className="w-4 h-4 text-amber-400" viewBox="0 0 24 24">
                <path d="M12 2L15 6h-2v14h2a2 2 0 0 0 2-2V6zM3 6V4h2v2H3zm10.5 5.25l3.72 1.96c.36.19.52.46.52.75 0 .29-.16.55-.52.75l-3.72 1.96c-.26.14-.53.23-.81.23-.28 0-.54-.1-.75-.29l-.67-.36a2.177 2.177 0 0 0-.18-.73h-.08l-.66.36c-.19.09-.4.15-.62.15-.28 0-.54-.1-.75-.3l-.68-.36c-.32-.15-.59-.32-.75-.55l3.73-1.96c.36-.19.52-.46.52-.75 0-.29-.17-.55-.52-.75l-3.72-1.96c-.26-.14-.53-.23-.81-.23a5.78 5.78 0 0 0-3.5 2.33zm11.5-5.25l-3.72 1.96c-.36.19-.52.46-.52.75 0 .29.16.55.52.75l3.72 1.96c.26.14.53.23.81.23.28 0 .54-.1.75-.3l.67-.36a2.177 2.177 0 0 0 .18-.73h.08l.66.36c.19.09.4.15.62.15.28 0 .54-.1.75.3l.68.36c.32.15.59.32.75.55l-3.72 1.96c-.36.19-.52.46-.52.75 0 .29-.16.55-.52.75l-3.72-1.96c-.26-.14-.53-.23-.81-.23a5.78 5.78 0 0 0-3.5-2.33z" />
              </svg>
            </div>
            <span className="text-sm text-gray-300">Top Artists</span>
          </button>

          {/* Recently Played Albums card */}
          <button
            type="button"
            className="h-14 rounded-md bg-white/[0.06] hover:bg-white/[0.12] flex items-center gap-3 overflow-hidden group cursor-pointer"
          >
            <div className="w-8 h-8 rounded-md bg-rose-500/20 flex items-center justify-center">
              <svg className="w-4 h-4 text-rose-400" viewBox="0 0 24 24">
                <path d="M12 2L15 6h-2v14h2a2 2 0 0 0 2-2V6zm3 14h-2v-2h4v2zm3-6h-4v2h2v-2zm-7.16-1.63l.74.66.02.05.08.07 2.26 2.08.17.05.05.04.25.21.39.2.1.07.05.03.03.03.04.21.13.07.07.06.1.1c.35-.28.52-.66.52-1.09 0-.43-.16-.81-.48-1.13l-.66-.66a1.73 1.73 0 0 0-.83-.37l-.74-.74a1.73 1.73 0 0 0-.37-.83l-.66-.66a1.73 1.73 0 0 0-.37-.87l-.66-.66c-.27-.27-.37-.55-.37-.87 0-.32.1-.62.37-.87l.66-.66a1.73 1.73 0 0 0-.37-.83l-.74-.74a1.73 1.73 0 0 0-.83-.36l-.66.66c-.31.28-.47.66-.48 1.09l.01.06-.76.7c-.34.33-.52.72-.52 1.15 0 .43.16.81.48 1.13l.66.66a1.73 1.73 0 0 0 .37.83l.74.74a1.73 1.73 0 0 0 .37.36l.66-.66c.31-.28.47-.66.48-1.09l.01-.06-.76.7c-.34.33-.52.72-.52 1.15 0 .43.16.81.48-1.13l.66-.66a1.73 1.73 0 0 0-.37-.83l-.74-.74a1.73 1.73 0 0 0-.83.36l-.66.66c.31.28.47.66.48 1.09l.01.06.76.7c.34.33.52.72.52 1.15zM12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z" />
              </svg>
            </div>
            <span className="text-sm text-gray-300">Recently Played</span>
          </button>
        </div>
      </div>

      {/* Horizontal Scroll Rows - Favorite Artists & More Like */}
      <div className="max-w-[1440px] mx-auto px-6 pt-6">
        {/* Row 1: Favorite Artists + More Like sections */}
        <div className="space-y-6">
          {/* Favorite Artists section */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm text-gray-400">Favorite Artists</span>
              <span className="text-xs text-gray-500">See all</span>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-none">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">The Weeknd</div>
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">Drake</div>
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">Billie Eilish</div>
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">Taylor Swift</div>
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">Bad Bunny</div>
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">Ariana Grande</div>
                <div className="w-8 h-8 rounded-full bg-gray-700 flex items-center justify-center text-xs font-medium">Post Malone</div>
              </div>
            </div>
          </div>

          {/* More Like section */}
          <div className="border-t border-gray-700 pt-6">
            <span className="text-sm text-gray-400">More like The Weeknd</span>
            <div className="grid grid-cols-2 gap-4 mt-3">
              <div className="relative group-hover:after:absolute group-hover:after:-bottom-2 group-hover:after:right-2 group-hover:after:w-6 group-hover:after:h-6 group-hover:after:bg-emerald-500 group-hover:after:rounded-full group-hover:after:content-[''] transition-all duration-150">
                <div className="bg-gray-800 rounded-lg p-3">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-md bg-gray-700 flex items-center justify-center text-sm font-medium">B2</div>
                    <div>
                      <div className="text-sm font-medium">Dawn FM</div>
                      <div className="text-xs text-gray-400">Album</div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="relative group-hover:after:absolute group-hover:after:-bottom-2 group-hover:after:right-2 group-hover:after:w-6 group-hover:after:h-6 group-hover:after:bg-emerald-500 group-hover:after:rounded-full group-hover:after:content-[''] transition-all duration-150">
                <div className="bg-gray-800 rounded-lg p-3">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-md bg-gray-700 flex items-center justify-center text-sm font-medium">H</div>
                    <div>
                      <div className="text-sm font-medium">Hurry Up Tomorrow</div>
                      <div className="text-xs text-gray-400">Album</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Row 2: Recommended for today & Underground Drops */}
        <div className="flex items-center gap-6">
          {/* Recommended for today */}
          <div className="w-40 sm:w-44 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] p-3 relative overflow-hidden">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-md bg-gray-700 flex items-center justify-center flex-shrink-0">
                <svg className="w-5 h-5 text-gray-400" viewBox="0 0 24 24">
                  <path d="M8 5v8h4V5H8zm8-2V3h-2v2h2zM3 11v5h5v-2H3zm5.16-4.75l-.57.46A1.5 1.5 0 0 1 12 6l-.57.46a1.5 1.5 0 0 1-1.35.33l-.55-.4a1.5 1.5 0 0 1-.33-1.35l.4-.55a1.5 1.5 0 0 1.33-.33l.56.57zM7 17h2v2H7zm4-9v2h2V7h-2zm4 14l2.05-2H22v2h-2z" />
                </svg>
              </div>
              <div className="flex-1">
                <div className="text-sm font-medium">Recommended for today</div>
                <div className="text-xs text-gray-400">Based on your recent listening</div>
              </div>
            </div>
            <button
              className="absolute bottom-2 right-2 rounded-full bg-emerald-500 p-1.5 hover:bg-emerald-600 transition-colors"
            >
              <Play className="w-3.5 h-3.5 text-white" />
            </button>
          </div>

          {/* Underground Drops */}
          <div className="w-40 sm:w-44 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] p-3 relative overflow-hidden">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-md bg-gray-700 flex items-center justify-center flex-shrink-0">
                <svg className="w-5 h-5 text-gray-400" viewBox="0 0 24 24">
                  <path d="M8 5v8h4V5H8zm8-2V3h-2v2h2zM3 11v5h5v-2H3zm5.16-4.75l-.57.46A1.5 1.5 0 0 1 12 6l-.57.46a1.5 1.5 0 0 1-1.35.33l-.55-.4a1.5 1.5 0 0 1-.33-1.35l.4-.55a1.5 1.5 0 0 1.33-.33l.56.57zM7 17h2v2H7zm4-9v2h2V7h-2zm4 14l2.05-2H22v2h-2z" />
                </svg>
              </div>
              <div className="flex-1">
                <div className="text-sm font-medium">Underground Drops</div>
                <div className="text-xs text-gray-400">Fresh tracks this week</div>
              </div>
            </div>
            <button
              className="absolute bottom-2 right-2 rounded-full bg-emerald-500 p-1.5 hover:bg-emerald-600 transition-colors"
            >
              <Play className="w-3.5 h-3.5 text-white" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}