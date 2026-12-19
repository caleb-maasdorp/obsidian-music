import { CloudDownload, Radio } from 'lucide-react';
import { searchSoundCloud } from '../api/soundcloud.adapter';
import { RemoteSearchView } from '../components/RemoteSearchView';

const SUGGESTIONS = ['ambient', 'jazz', 'electronic', 'piano', 'lo-fi', 'rock', 'classical', 'funk'];

export function JamendoView() {
  return (
    <RemoteSearchView
      title="Jamendo"
      subtitle="Stream and download Creative Commons music from independent artists. Every track is free to listen to under its published license - add tracks to your library to build playlists."
      icon={<Radio size={20} />}
      searchPlaceholder="Search Jamendo: artist, mood, genre..."
      suggestions={SUGGESTIONS}
      onSearch={(query, page) => searchSoundCloud(query, page, 24)}
      banner={
        <div className="mb-4 flex items-start gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
          <CloudDownload size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
          <p>
            Search Creative Commons tracks through the official Jamendo API when a free client ID is
            saved in Settings &rarr; Modules &amp; APIs - or browse the built-in real Jamendo catalog
            right away with no key at all. Use the download button on any result to save a tagged MP3
            with cover art, or the cloud button to keep it offline in this browser.
          </p>
        </div>
      }
    />
  );
}
