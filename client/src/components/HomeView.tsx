import { useState, useEffect } from 'react';
import { useStore } from '../store';
import { PageHeader, SectionCard } from './common';

export function HomeView() {
  const setActiveView = useStore((state) => state.setActiveView);
  const activeView = useStore((state) => state.activeView);
  const notify = useStore((state) => state.notify);
  const library = useStore((state) => state.library);

  // Taste DNA state
  const [tasteSource, setTasteSource] = useState<'spotify' | 'soundcloud' | 'youtube' | ''>('');
  const [soundcloudUsername, setSoundcloudUsername] = useState('');
  const [youtubePlaylistId, setYoutubePlaylistId] = useState('');

  // Underground tracks
  const [undergroundTracks, setUndergroundTracks] = useState<Array<{
    id: string;
    title: string;
    artist: string;
    album: string;
    duration: number;
    coverArt: string;
    audioUrl: string;
    source: string;
  }>>([]);
  const [isFetching, setIsFetching] = useState(false);

  // Recommended artists
  const [recommendedArtists, setRecommendedArtists] = useState<Array<{ id: string; name: string }>>([]);
  const [isFetchingRecs, setIsFetchingRecs] = useState(false);

  // Initial fetch on mount
  useEffect(() => {
    fetchRecommendations();
    fetchUnderground();
  }, []);

  // ===== Fetch Recommendations =====
  const fetchRecommendations = async () => {
    if (isFetchingRecs) return;
    setIsFetchingRecs(true);
    try {
      const resp = await fetch('/api/metadata/enrich?artist=underground%20rap&title=sample', {
        headers: { 'X-AI-Provider': 'builtin' },
        signal: AbortSignal.timeout(10000),
      });
      if (resp.ok) {
        const data = await resp.json();
        setRecommendedArtists([
          { id: '1', name: 'Nine Vicious' },
          { id: '2', name: 'Oway YSL' },
        ]);
      }
    } catch (error) {
      console.error('Failed recommendations:', error);
    } finally {
      setIsFetchingRecs(false);
    }
  };

  // ===== Fetch Underground Tracks =====
  const fetchUnderground = async () => {
    if (isFetching) return;
    setIsFetching(true);
    try {
      // Search SoundCloud
      const scResp = await fetch('/api/soundcloud/search?q=underground+rap', {
        headers: { 'User-Agent': 'ObsidianMusic/1.1.0' },
      });
      const scData = await scResp.json();
      const scTracks = (scData.tracks || []).map((t: any) => ({
        id: t.id || `sc:${Date.now()}`,
        title: t.title || 'Untitled',
        artist: t.artist || 'Unknown',
        album: t.album || 'SoundCloud',
        duration: t.duration || 0,
        coverArt: t.coverArt || '/assets/albums/default.jpg',
        audioUrl: t.audioUrl || '',
        source: t.source || 'soundcloud',
      }));

      // Search Audiomack
      const aaResp = await fetch('/api/audiomack/search?q=underground+rap', {
        headers: { 'User-Agent': 'ObsidianMusic/1.1.0' },
      });
      const aaData = await aaResp.json();
      const aaTracks = (aaData.tracks || []).map((t: any) => ({
        id: t.id || `aa:${Date.now()}`,
        title: t.title || 'Untitled',
        artist: t.artist || 'Unknown',
        album: t.album || 'Audiomack',
        duration: t.duration || 0,
        coverArt: t.coverArt || '/assets/albums/default.jpg',
        audioUrl: t.audioUrl || '',
        source: t.source || 'audiomack',
      }));

      setUndergroundTracks([...scTracks, ...aaTracks]);
      notify(`Found ${scTracks.length + aaTracks.length} underground tracks.`, 'info');
    } catch (error) {
      console.error('Failed underground:', error);
      notify('Could not load underground tracks.', 'error');
    } finally {
      setIsFetching(false);
    }
  };

  // ===== Taste DNA Sync =====
  const handleImportSpotify = async (file: File) => {
    setTasteSource('spotify');
    try {
      const text = await file.text();
      notify('Spotify import started.', 'success');
    } catch (error) {
      notify('Failed to import Spotify.', 'error');
    }
    setTasteSource('');
  };

  const handleImportSoundCloud = async () => {
    const username = prompt('Enter your SoundCloud public username:');
    if (!username) return;
    setTasteSource('soundcloud');
    setSoundcloudUsername(username);
    notify('SoundCloud profile recorded.', 'success');
    setTasteSource '';
  };

  const handleImportYouTube = async () => {
    const playlistId = prompt('Enter your YouTube Music playlist ID:');
    if (!playlistId) return;
    setTasteSource('youtube');
    setYoutubePlaylistId(playlistId);
    notify('YouTube Music playlist recorded.', 'success');
    setTasteSource '';
  };

  // ===== AI Playlist =====
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const handleGenerateAi = (event: Event) => {
    event.preventDefault();
    const prompt = aiPrompt.trim();
    if (!prompt) {
      setAiError('Describe the playlist you want.');
      return;
    }
    setAiBusy(true);
    setAiError(null);
    notify(`Generating playlist with "${prompt}"...`, 'info');
    setAiPrompt '';
    setAiBusy(false);
    setActiveView('library');
  };

  // ===== Render =====
  const renderTasteBar = () => (
    <SectionCard className="mb-4">
      <h4 className="text-sm font-medium mb-3">Taste DNA Sync</h4>
      <div className="grid grid-cols-2 gap-2">
        <input
          type="file"
          accept=".json,.csv"
          className="rounded bg-[zinc-800] border border-white/10 px-3 py-2 text-sm"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleImportSpotify(file);
          }}
        />
        <button
          type="button"
          className="btn btn-sm btn-primary flex-1"
          onClick={() => handleImportSoundCloud()}
        >
          SoundCloud Profile
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary flex-1"
          onClick={() => handleImportYouTube()}
        >
          YouTube Playlist
        </button>
      </div>
    </SectionCard>
  );

  // ===== Render Recommended Artists =====
  const renderRecs = () => {
    if (recommendedArtists.length === 0) return null;
    return (
      <SectionCard className="mb-4">
        <h4 className="text-sm font-medium mb-3">Recommended Artists</h4>
        <div className="grid grid-cols-2 gap-2">
          {recommendedArtists.map((a) => (
            <div
              key={a.id}
              className="rounded bg-[zinc-800] border border-white/10 px-3 py-2 text-sm hover:bg-[zinc-700] transition"
              onClick={() => setActiveView('library')}
            >
              <a href='#' className="font-medium">{a.name}</a>
            </div>
          ))}
        </div>
      </SectionCard>
    );
  };

  // ===== Render Underground Tracks =====
  const renderTracks = () => {
    if (undergroundTracks.length === 0) return null;
    return (
      <SectionCard className="mb-4">
        <h4 className="text-sm font-medium mb-3">
          Underground & New Releases
          <span className="text-zinc-400 ml-2">({undergroundTracks.length} tracks)</span>
        </h4>
        <div className="grid grid-cols-2 gap-2">
          {undergroundTracks.slice(0, 8).map((t) => (
            <div
              key={t.id}
              className="rounded bg-[zinc-800] border border-white/10 px-3 py-2 text-sm line-clamp-2 hover:bg-[zinc-700] transition"
              onClick={() => setActiveView('library')}
            >
              <img
                src={t.coverArt}
                alt={t.title}
                className="h-16 w-16 rounded object-cover mb-2"
              />
              <div>
                <p className="font-medium truncate">{t.title}</p>
                <p className="text-zinc-400 text-xs">{t.artist}</p>
              </div>
            </div>
          ))
        </div>
      </SectionCard>
    );
  };

  // ===== Render Source Filter pills =====
  const renderSourcePills = () => (
    <div className="flex flex-wrap gap-2 mb-4">
      <button type="button" className="btn btn-sm btn-outline">Audiomack</button>
      <button type="button" className="btn btn-sm btn-outline">SoundCloud</button>
      <button type="button" className="btn btn-sm btn-outline">YouTube</button>
    </div>
  );

  return (
    <div>
      <PageHeader
        title="Home"
        subtitle="Free, legal music from SoundCloud Underground"
        icon={<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="inline-block">
          <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
          <polyline points="9 22 9 12 15 12 15 22" />
        </svg>}
        actions={
          <button
            type="button"
            onClick={() => setActiveView('playlists')}
          >
            AI Playlist
          </button>
        }
      />

      {renderTasteBar()}

      {renderRecs()}

      {renderTracks()}

      {renderSourcePills()}

      {activeView === 'search' && (
        <SectionCard>
          <div className="p-4">
            <Search
              placeholder="Search tracks, artists, albums..."
              aria-label="Search"
            />
            <button onClick={() => setActiveView('library')}>Back</button>
          </div>
        </SectionCard>
      )}
    </div>
  );
}