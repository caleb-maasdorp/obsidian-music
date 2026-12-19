import { Archive } from 'lucide-react';
import { searchInternetArchive } from '../api/internet-archive.adapter';
import { RemoteSearchView } from '../components/RemoteSearchView';

const SUGGESTIONS = ['Grateful Dead', 'old time radio', 'jazz quartet', 'public domain', 'blues', 'classical'];

export function InternetArchiveView() {
  return (
    <RemoteSearchView
      title="Internet Archive"
      subtitle="Explore public-domain and Creative Commons audio from the Internet Archive: live concerts, vintage radio, field recordings and more. Audio streams through the Obsidian proxy with full seeking support."
      icon={<Archive size={20} />}
      searchPlaceholder="Search the Internet Archive audio collection..."
      suggestions={SUGGESTIONS}
      onSearch={(query, page) => searchInternetArchive(query, page, 10)}
      banner={
        <div className="mb-4 flex items-start gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
          <Archive size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
          <p>
            Results show one playable MP3/audio file per archive item, sorted by popularity. Archive items can
            be long recordings - check the duration before downloading, and keep the license link if you
            share something publicly.
          </p>
        </div>
      }
    />
  );
}
