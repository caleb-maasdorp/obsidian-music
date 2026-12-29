import { useEffect, useState } from 'react';
import {
  Check,
  CircleAlert,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  Music2,
  RefreshCw,
  Unplug,
} from 'lucide-react';
import { getErrorMessage } from '../api/base';
import { useStore } from '../store';
import { cx } from '../utils/format';
import { syncAllConnected, syncProvider } from '../utils/librarySync';
import {
  beginLastFmConnect,
  beginSpotifyConnect,
  defaultRedirectUri,
  disconnectProvider,
  getSyncProgress,
  loadStreamingAccounts,
  subscribeStreamingAccounts,
  updateStreamingSettings,
  type ProviderProgress,
  type StreamingAccountsState,
  type StreamingProvider,
} from '../utils/streamingAccounts';
import { SectionCard } from './common';

const PHASE_LABEL: Record<ProviderProgress['phase'], string> = {
  idle: '',
  fetching: 'Fetching listening data...',
  matching: 'Matching playable tracks...',
  saving: 'Updating library...',
  error: 'Sync failed',
};

function formatWhen(timestamp: number | null): string {
  if (!timestamp) return 'Not synced yet';
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isActivePhase(progress: ProviderProgress): boolean {
  return progress.phase === 'fetching' || progress.phase === 'matching' || progress.phase === 'saving';
}

export function StreamingConnectionsCard() {
  const notify = useStore((state) => state.notify);

  const [accounts, setAccounts] = useState<StreamingAccountsState>(() => loadStreamingAccounts());
  const [, setProgressTick] = useState(0);
  const [busyProvider, setBusyProvider] = useState<StreamingProvider | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [connecting, setConnecting] = useState<StreamingProvider | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [spotifyClientId, setSpotifyClientId] = useState(() => loadStreamingAccounts().spotifyClientId);
  const [spotifyRedirectUri, setSpotifyRedirectUri] = useState(() => loadStreamingAccounts().spotifyRedirectUri);
  const [lastfmApiKey, setLastfmApiKey] = useState(() => loadStreamingAccounts().lastfmApiKey);
  const [lastfmApiSecret, setLastfmApiSecret] = useState(() => loadStreamingAccounts().lastfmApiSecret);
  const [lastfmCallbackUrl, setLastfmCallbackUrl] = useState(() => loadStreamingAccounts().lastfmCallbackUrl);

  useEffect(() => {
    return subscribeStreamingAccounts(() => {
      setAccounts(loadStreamingAccounts());
      setProgressTick((value) => value + 1);
    });
  }, []);

  const spotifyProgress = getSyncProgress('spotify');
  const lastfmProgress = getSyncProgress('lastfm');
  const activeRedirectUri = spotifyRedirectUri.trim() || defaultRedirectUri();
  const activeCallbackUrl = lastfmCallbackUrl.trim() || defaultRedirectUri();

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`${label} copied to clipboard.`, 'success');
    } catch {
      notify(`Could not copy automatically — select and copy the ${label.toLowerCase()} field.`, 'info');
    }
  };

  const handleConnectSpotify = async () => {
    setError(null);
    setConnecting('spotify');
    try {
      await beginSpotifyConnect(spotifyClientId, activeRedirectUri);
    } catch (err) {
      setError(getErrorMessage(err));
      setConnecting(null);
    }
  };

  const handleConnectLastFm = async () => {
    setError(null);
    setConnecting('lastfm');
    try {
      await beginLastFmConnect(lastfmApiKey, lastfmApiSecret, activeCallbackUrl);
    } catch (err) {
      setError(getErrorMessage(err));
      setConnecting(null);
    }
  };

  const handleSync = async (provider?: StreamingProvider) => {
    setError(null);
    if (provider) setBusyProvider(provider);
    else setSyncingAll(true);
    try {
      if (provider) await syncProvider(provider, { manual: true });
      else await syncAllConnected({ manual: true });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      if (provider) setBusyProvider(null);
      else setSyncingAll(false);
    }
  };

  const handleDisconnect = (provider: StreamingProvider) => {
    const label = provider === 'spotify' ? 'Spotify' : 'Last.fm';
    if (!window.confirm(`Disconnect ${label}? Your synced library tracks and playlist will stay in your library.`)) {
      return;
    }
    disconnectProvider(provider);
    setAccounts(loadStreamingAccounts());
    notify(`${label} disconnected.`, 'info');
  };

  const handleSettingChange = (patch: Partial<StreamingAccountsState>) => {
    const next = updateStreamingSettings(patch);
    setAccounts(next);
  };

  const renderProgress = (progress: ProviderProgress) => {
    if (progress.phase === 'idle') return null;
    const active = isActivePhase(progress);
    const pct = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
    return (
      <div className="mt-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-[11px]">
        <div className="flex items-center gap-1.5 font-semibold">
          {active ? <Loader2 size={12} className="animate-spin" /> : null}
          {progress.phase === 'error' ? <CircleAlert size={12} className="text-red-300" /> : null}
          <span>{PHASE_LABEL[progress.phase]}</span>
          {progress.total > 0 ? (
            <span className="ml-auto tabular-nums text-[var(--text-faint)]">
              {progress.done}/{progress.total}
            </span>
          ) : null}
        </div>
        {active && progress.current ? (
          <p className="mt-1 truncate text-[var(--text-muted)]" title={progress.current}>
            {progress.current}
          </p>
        ) : null}
        {active && progress.total > 0 ? (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${pct}%` }} />
          </div>
        ) : null}
        {progress.phase === 'error' && progress.error ? (
          <p className="mt-1 text-red-200">{progress.error}</p>
        ) : null}
      </div>
    );
  };

  const renderSpotify = () => {
    const conn = accounts.spotify;
    const active = isActivePhase(spotifyProgress);
    const busy = busyProvider === 'spotify' || active;
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
            <Music2 size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold">Spotify</h3>
              <span
                className={cx(
                  'chip chip-static',
                  conn ? 'border-[var(--accent)] text-[var(--accent)]' : 'text-[var(--text-faint)]',
                )}
              >
                {conn ? <Check size={11} /> : null}
                {conn ? 'Connected' : 'Not connected'}
              </span>
            </div>
            {conn ? (
              <>
                <p className="mt-1 truncate text-xs font-semibold" title={conn.accountName}>
                  {conn.accountName}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  Last synced: {formatWhen(conn.lastSyncedAt)}
                  {conn.lastSyncSummary ? ` · ${conn.lastSyncSummary}` : ''}
                </p>
                {renderProgress(spotifyProgress)}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || syncingAll}
                    onClick={() => void handleSync('spotify')}
                  >
                    {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                    Sync now
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy || syncingAll}
                    onClick={() => handleDisconnect('spotify')}
                  >
                    <Unplug size={13} /> Disconnect
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Connects with OAuth (no password is ever entered here). Pulls Liked Songs, Recently Played, Top
                  Tracks and Playlists. Create an app in the{' '}
                  <a
                    href="https://developer.spotify.com/dashboard"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--accent)] underline"
                  >
                    Spotify Developer Dashboard
                  </a>{' '}
                  and add the Redirect URI below to it.
                </p>
                <div className="mt-3 flex flex-col gap-2.5">
                  <div>
                    <label className="label" htmlFor="spotify-client-id">
                      Client ID
                    </label>
                    <input
                      id="spotify-client-id"
                      className="input text-xs"
                      value={spotifyClientId}
                      onChange={(event) => setSpotifyClientId(event.target.value)}
                      placeholder="Paste your Spotify app Client ID"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={connecting === 'spotify'}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="spotify-redirect-uri">
                      Redirect URI (must match Spotify dashboard exactly)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        id="spotify-redirect-uri"
                        className="input min-w-0 flex-1 text-[11px]"
                        value={activeRedirectUri}
                        onChange={(event) => setSpotifyRedirectUri(event.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={connecting === 'spotify'}
                      />
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        aria-label="Copy Spotify redirect URI"
                        title="Copy redirect URI"
                        onClick={() => void copyText(activeRedirectUri, 'Spotify redirect URI')}
                      >
                        <Copy size={13} />
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={connecting === 'spotify' || !spotifyClientId.trim()}
                    onClick={() => void handleConnectSpotify()}
                  >
                    {connecting === 'spotify' ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Link2 size={13} />
                    )}
                    Connect Spotify
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderLastFm = () => {
    const conn = accounts.lastfm;
    const active = isActivePhase(lastfmProgress);
    const busy = busyProvider === 'lastfm' || active;
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-red-500/15 text-red-300">
            <KeyRound size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold">Last.fm</h3>
              <span
                className={cx(
                  'chip chip-static',
                  conn ? 'border-[var(--accent)] text-[var(--accent)]' : 'text-[var(--text-faint)]',
                )}
              >
                {conn ? <Check size={11} /> : null}
                {conn ? 'Connected' : 'Not connected'}
              </span>
            </div>
            {conn ? (
              <>
                <p className="mt-1 truncate text-xs font-semibold" title={conn.accountName}>
                  {conn.accountName}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  Last synced: {formatWhen(conn.lastSyncedAt)}
                  {conn.lastSyncSummary ? ` · ${conn.lastSyncSummary}` : ''}
                </p>
                {renderProgress(lastfmProgress)}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || syncingAll}
                    onClick={() => void handleSync('lastfm')}
                  >
                    {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                    Sync now
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy || syncingAll}
                    onClick={() => handleDisconnect('lastfm')}
                  >
                    <Unplug size={13} /> Disconnect
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Connects to your Last.fm scrobbles, Loved Tracks and Top Tracks. Create an API account at{' '}
                  <a
                    href="https://www.last.fm/api/account/create"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--accent)] underline"
                  >
                    last.fm/api/account/create
                  </a>{' '}
                  and paste the API key and shared secret below.
                </p>
                <div className="mt-3 flex flex-col gap-2.5">
                  <div>
                    <label className="label" htmlFor="lastfm-api-key">
                      API Key
                    </label>
                    <input
                      id="lastfm-api-key"
                      className="input text-xs"
                      value={lastfmApiKey}
                      onChange={(event) => setLastfmApiKey(event.target.value)}
                      placeholder="Last.fm API key"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={connecting === 'lastfm'}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="lastfm-api-secret">
                      Shared Secret
                    </label>
                    <input
                      id="lastfm-api-secret"
                      className="input text-xs"
                      type="password"
                      value={lastfmApiSecret}
                      onChange={(event) => setLastfmApiSecret(event.target.value)}
                      placeholder="Last.fm shared secret"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={connecting === 'lastfm'}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="lastfm-callback-url">
                      Callback URL
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        id="lastfm-callback-url"
                        className="input min-w-0 flex-1 text-[11px]"
                        value={activeCallbackUrl}
                        onChange={(event) => setLastfmCallbackUrl(event.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={connecting === 'lastfm'}
                      />
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        aria-label="Copy Last.fm callback URL"
                        title="Copy callback URL"
                        onClick={() => void copyText(activeCallbackUrl, 'Last.fm callback URL')}
                      >
                        <Copy size={13} />
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={
                      connecting === 'lastfm' ||
                      !lastfmApiKey.trim() ||
                      !lastfmApiSecret.trim()
                    }
                    onClick={() => void handleConnectLastFm()}
                  >
                    {connecting === 'lastfm' ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Link2 size={13} />
                    )}
                    Connect Last.fm
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  const hasConnections = Boolean(accounts.spotify || accounts.lastfm);

  return (
    <SectionCard className="lg:col-span-2">
      <div className="mb-3 flex items-center gap-2.5">
        <Link2 size={18} className="text-[var(--accent)]" />
        <h2 className="text-base font-bold">Streaming Accounts</h2>
        {hasConnections ? (
          <button
            type="button"
            className="btn btn-sm ml-auto"
            disabled={syncingAll || isActivePhase(spotifyProgress) || isActivePhase(lastfmProgress)}
            onClick={() => void handleSync()}
          >
            {syncingAll ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            Sync all now
          </button>
        ) : null}
      </div>
      <p className="text-sm leading-relaxed text-[var(--text-muted)]">
        Connect Spotify or Last.fm so Obsidian Music automatically keeps your library up to date with what you
        listen to elsewhere. Matching tracks are added from legal public catalog sources (SoundCloud, Audiomack,
        YouTube) and collected in a synced playlist.
      </p>

      {error ? (
        <p className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
          <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> {error}
        </p>
      ) : null}

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {renderSpotify()}
        {renderLastFm()}
      </div>

      <div className="mt-4 rounded-xl border border-[var(--border)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold">Automatic sync</p>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              Checks connected accounts in the background and only matches tracks that are new to your library.
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--accent)]"
              checked={accounts.autoSync}
              onChange={(event) => handleSettingChange({ autoSync: event.target.checked })}
            />
            {accounts.autoSync ? 'Enabled' : 'Off'}
          </label>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="streaming-sync-interval">
              Sync every
            </label>
            <select
              id="streaming-sync-interval"
              className="input text-xs"
              value={accounts.intervalHours}
              disabled={!accounts.autoSync}
              onChange={(event) => handleSettingChange({ intervalHours: Number(event.target.value) })}
            >
              <option value={1}>1 hour</option>
              <option value={3}>3 hours</option>
              <option value={6}>6 hours</option>
              <option value={12}>12 hours</option>
              <option value={24}>24 hours</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="streaming-sync-batch">
              New tracks to match per sync
            </label>
            <select
              id="streaming-sync-batch"
              className="input text-xs"
              value={accounts.maxNewMatchesPerSync}
              onChange={(event) => handleSettingChange({ maxNewMatchesPerSync: Number(event.target.value) })}
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={30}>30</option>
              <option value={50}>50</option>
              <option value={75}>75</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-faint)]">
        Account tokens, API keys and sync settings are stored only on this device (localStorage) and sent directly
        to Spotify / Last.fm. Spotify and Last.fm are only read for your listening data — audio always plays from
        SoundCloud, Audiomack, YouTube or your local files.
      </p>
    </SectionCard>
  );
}
