import { Server, Settings } from 'lucide-react';
import { searchSubsonic } from '../api/subsonic.adapter';
import { RemoteSearchView } from '../components/RemoteSearchView';
import { useStore } from '../store';

export function SubsonicView() {
  const subsonic = useStore((state) => state.subsonic);
  const setActiveView = useStore((state) => state.setActiveView);

  const configured = Boolean(subsonic.url.trim() && subsonic.username.trim() && subsonic.password);

  return (
    <RemoteSearchView
      title="Subsonic / Navidrome"
      subtitle="Connect your own self-hosted music server and stream your personal collection. The Obsidian API server handles token authentication; playback uses the server's native Range streaming."
      icon={<Server size={20} />}
      searchPlaceholder="Search your Subsonic server: song, artist, album..."
      allowEmptyQuery
      disabled={!configured}
      onSearch={(query) => searchSubsonic(subsonic, query, 24).then((tracks) => ({
        tracks,
        total: tracks.length,
        page: 1,
        totalPages: 1,
      }))}
      banner={
        configured ? (
          <div className="mb-4 flex items-start gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
            <Server size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
            <p>
              Connected to <span className="font-semibold text-[var(--text)]">{subsonic.url}</span> as{' '}
              <span className="font-semibold text-[var(--text)]">{subsonic.username}</span>. Leave the search
              empty to list your newest songs.
            </p>
          </div>
        ) : (
          <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3 text-amber-100">
              <Server size={18} className="mt-0.5 flex-shrink-0" />
              <div>
                <p className="font-semibold">No Subsonic server connected</p>
                <p className="mt-0.5 text-xs leading-relaxed text-amber-100/80">
                  Works with Subsonic, Navidrome, Airsonic and Gonic. Enter your server URL and credentials in
                  Settings to search and stream your own library.
                </p>
              </div>
            </div>
            <button type="button" className="btn flex-shrink-0" onClick={() => setActiveView('settings')}>
              <Settings size={15} /> Open Settings
            </button>
          </div>
        )
      }
    />
  );
}
