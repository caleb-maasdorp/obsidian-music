import { CloudDownload, Radio, Settings, Users } from 'lucide-react';
import { searchSoundCloud } from '../api/soundcloud.adapter';
import { useStore } from '../store';
import { RemoteSearchView } from '../components/RemoteSearchView';
import { PageHeader, SectionCard } from '../components/common';

const SUGGESTIONS = [
  'SA Underground',
  'Yeat type beat',
  'Nine Vicious',
  'Oway YSL',
  'Rage Rap',
  'Underground Pluggnb',
  'Amapiano Underground',
  'underground hip hop',
  'underground indie',
  'indie rock',
  'lo-fi beats',
  'underground rap',
  'indie pop',
  'dark wave',
  'phonk',
  'underground electronic',
  'alternative r&b',
];

export function SoundCloudView() {
  const soundcloudEnabled = useStore((state) => state.apiSettings.soundcloudEnabled);
  const setActiveView = useStore((state) => state.setActiveView);

  if (!soundcloudEnabled) {
    return (
      <div>
        <PageHeader
          title="SoundCloud Underground"
          subtitle="Underground, indie and alternative tracks streamed through the public SoundCloud web catalog - no API key required."
          icon={<CloudDownload size={20} />}
        />
        <SectionCard>
          <div className="flex flex-col items-start gap-3 py-2 text-sm text-[var(--text-muted)]">
            <p>
              SoundCloud Underground is turned off. Enable it in Settings &rarr; Modules &amp; APIs to
              search and stream underground and indie picks again.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => setActiveView('settings')}>
              <Settings size={15} /> Open Settings
            </button>
          </div>
        </SectionCard>
      </div>
    );
  }

  return (
    <RemoteSearchView
      title="SoundCloud Underground"
      subtitle="Search underground hip hop, indie rock, lo-fi, phonk and more. Tracks stream from the public SoundCloud web catalog with no API key needed; add them to your library or save tagged downloads."
      icon={<Users size={20} />}
      searchPlaceholder="Search SoundCloud: underground hip hop, indie rock, lo-fi..."
      suggestions={SUGGESTIONS}
      initialQuery=""
      onSearch={(query, page) => searchSoundCloud(query, page, 24)}
      banner={
        <div className="mb-4 flex items-start gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
          <Radio size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
          <p>
            Results come from SoundCloud&apos;s public web catalog. Progressive MP3 streams play
            immediately; HLS-only tracks are automatically stitched into a seekable audio stream by the
            local API server. Every track here is publicly streamable by its uploader - no DRM or paywall
            bypassing. Add a SoundCloud Client ID in Settings if you want to use your own key.
          </p>
        </div>
      }
    />
  );
}
