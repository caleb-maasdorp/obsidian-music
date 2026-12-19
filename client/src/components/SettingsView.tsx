import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  CircleAlert,
  Cloud,
  Database,
  Disc3,
  Eraser,
  HardDrive,
  Info,
  Loader2,
  Palette,
  RefreshCw,
  Server,
  Settings,
  SlidersHorizontal,
  Trash2,
  Wifi,
} from 'lucide-react';
import { getHealth } from '../api/ai';
import { getErrorMessage } from '../api/base';
import { isSubsonicConfigured, pingSubsonic } from '../api/subsonic.adapter';
import { useStore } from '../store';
import type { HealthResponse, ThemeId } from '../types';
import { formatBytes, cx } from '../utils/format';
import { clearAudioStore, getAudioStats } from '../utils/idb';
import { ApiSettingsCard } from './ApiSettingsCard';
import { SectionCard } from './common';

const THEMES: Array<{ id: ThemeId; name: string; description: string; swatches: string[] }> = [
  {
    id: 'obsidian',
    name: 'Obsidian Glass',
    description: 'Deep charcoal glass with an emerald glow.',
    swatches: ['#0a0a0c', '#18181d', '#10b981'],
  },
  {
    id: 'emerald',
    name: 'Spotify Emerald',
    description: 'Dark forest greens and bright mint highlights.',
    swatches: ['#03110c', '#071c15', '#34d399'],
  },
  {
    id: 'vinyl',
    name: 'Midnight Vinyl',
    description: 'Warm espresso and amber record-store light.',
    swatches: ['#0e0b08', '#211a13', '#f59e0b'],
  },
];

export function SettingsView() {
  const theme = useStore((state) => state.theme);
  const setTheme = useStore((state) => state.setTheme);
  const subsonic = useStore((state) => state.subsonic);
  const setSubsonic = useStore((state) => state.setSubsonic);
  const library = useStore((state) => state.library);
  const playlists = useStore((state) => state.playlists);
  const player = useStore((state) => state.player);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const notify = useStore((state) => state.notify);

  const [url, setUrl] = useState(subsonic.url);
  const [username, setUsername] = useState(subsonic.username);
  const [password, setPassword] = useState(subsonic.password);
  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

  const [stats, setStats] = useState<{ count: number; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      setHealth(await getHealth());
    } catch (error) {
      setHealth(null);
      setHealthError(getErrorMessage(error));
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const refreshStats = useCallback(async () => {
    setStats(await getAudioStats());
  }, []);

  useEffect(() => {
    void refreshHealth();
    void refreshStats();
  }, [refreshHealth, refreshStats]);

  // Keep form in sync if another part of the app updates the config.
  useEffect(() => {
    setUrl(subsonic.url);
    setUsername(subsonic.username);
    setPassword(subsonic.password);
  }, [subsonic.url, subsonic.username, subsonic.password]);

  const config = { url: url.trim(), username: username.trim(), password };

  const handleTestSubsonic = async () => {
    setPingResult(null);
    if (!isSubsonicConfigured(config)) {
      setPingResult({ ok: false, message: 'Fill in the server URL, username and password first.' });
      return;
    }
    setPinging(true);
    try {
      const result = await pingSubsonic(config);
      setPingResult({
        ok: true,
        message: `Connected to ${result.type || 'Subsonic'} ${result.serverVersion || ''} (API ${result.apiVersion || 'n/a'}).`,
      });
    } catch (error) {
      setPingResult({ ok: false, message: getErrorMessage(error) });
    } finally {
      setPinging(false);
    }
  };

  const handleSaveSubsonic = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
      notify('The Subsonic URL must start with http:// or https://', 'error');
      return;
    }
    setSubsonic(config);
    notify(url.trim() ? 'Subsonic connection saved.' : 'Subsonic connection cleared.', 'success');
  };

  const handleClearAudio = async () => {
    if (!window.confirm('Remove all downloaded/imported audio stored in this browser? Library entries remain, but local files would need to be re-imported.')) {
      return;
    }
    setBusy(true);
    try {
      await clearAudioStore();
      await refreshStats();
      notify('Offline audio cache cleared.', 'success');
    } finally {
      setBusy(false);
    }
  };

  const handleResetApp = async () => {
    if (!window.confirm('Reset Obsidian Music? This deletes your library, playlists, likes, settings and cached audio from this browser.')) {
      return;
    }
    setBusy(true);
    try {
      await clearAudioStore();
      window.localStorage.clear();
      const dbs = await indexedDB.databases?.();
      if (Array.isArray(dbs)) {
        for (const info of dbs) {
          if (info.name) indexedDB.deleteDatabase(info.name);
        }
      }
      window.location.reload();
    } catch (error) {
      notify(getErrorMessage(error), 'error');
      setBusy(false);
    }
  };

  const offlineCount = library.filter((track) => track.source === 'local-device' || track.offline).length;

  return (
    <div>
      <div className="mb-6 flex items-center gap-3">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <Settings size={20} />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Settings</h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Modules &amp; APIs, themes, equalizer, streaming server and offline storage.
          </p>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        {/* ===== Modules & APIs ===== */}
        <ApiSettingsCard />

        {/* ===== Appearance ===== */}
        <SectionCard>
          <div className="mb-4 flex items-center gap-2.5">
            <Palette size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Appearance</h2>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            {THEMES.map((item) => {
              const active = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTheme(item.id)}
                  aria-pressed={active}
                  className={cx(
                    'relative rounded-2xl border p-3 text-left transition-colors',
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--border-strong)]',
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    {item.swatches.map((color) => (
                      <span
                        key={color}
                        className="h-6 w-6 rounded-full border border-white/15"
                        style={{ backgroundColor: color }}
                      />
                    ))}
                    {active ? (
                      <Check size={15} strokeWidth={3} className="ml-auto text-[var(--accent)]" />
                    ) : null}
                  </span>
                  <span className="mt-2.5 block text-[13px] font-bold">{item.name}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
                    {item.description}
                  </span>
                </button>
              );
            })}
          </div>
        </SectionCard>

        {/* ===== Equalizer shortcut ===== */}
        <SectionCard>
          <div className="mb-3 flex items-center gap-2.5">
            <SlidersHorizontal size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Equalizer</h2>
          </div>
          <p className="text-sm leading-relaxed text-[var(--text-muted)]">
            Shape your sound with a 5-band Web Audio equalizer (60 Hz, 230 Hz, 910 Hz, 3.6 kHz, 14 kHz) plus
            preamp, presets and adjustable playback speed (0.75x - 1.5x).
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span
              className={cx(
                'chip chip-static',
                player.eqEnabled ? 'border-[var(--accent)] text-[var(--accent)]' : '',
              )}
            >
              {player.eqEnabled ? 'Equalizer on' : 'Equalizer off'}
            </span>
            <span className="chip chip-static">Speed {player.tempo.toFixed(2)}x</span>
            <button
              type="button"
              className="btn btn-primary ml-auto"
              onClick={() => setShowEqualizer(true)}
            >
              <SlidersHorizontal size={15} /> Open equalizer
            </button>
          </div>
        </SectionCard>

        {/* ===== Subsonic ===== */}
        <SectionCard className="xl:col-span-2">
          <div className="mb-1 flex items-center gap-2.5">
            <Server size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Subsonic / Navidrome server</h2>
          </div>
          <p className="mb-4 text-sm leading-relaxed text-[var(--text-muted)]">
            Stream your own music server. Credentials are used by the local Obsidian API server to compute
            Subsonic token authentication and are saved only in this browser&apos;s IndexedDB.
          </p>
          <form onSubmit={handleSaveSubsonic} className="flex flex-col gap-3">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="md:col-span-3">
                <label className="label" htmlFor="subsonic-url">
                  Server URL
                </label>
                <input
                  id="subsonic-url"
                  className="input"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://music.example.com  or  http://192.168.1.20:4533"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div>
                <label className="label" htmlFor="subsonic-user">
                  Username
                </label>
                <input
                  id="subsonic-user"
                  className="input"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="your username"
                  autoComplete="username"
                  spellCheck={false}
                />
              </div>
              <div className="md:col-span-2">
                <label className="label" htmlFor="subsonic-pass">
                  Password
                </label>
                <input
                  id="subsonic-pass"
                  className="input"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="your password"
                  autoComplete="current-password"
                />
              </div>
            </div>

            {pingResult ? (
              <p
                className={cx(
                  'flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs leading-relaxed',
                  pingResult.ok
                    ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-100'
                    : 'border-red-400/25 bg-red-400/10 text-red-200',
                )}
              >
                {pingResult.ok ? (
                  <Check size={14} className="mt-0.5 flex-shrink-0" />
                ) : (
                  <CircleAlert size={14} className="mt-0.5 flex-shrink-0" />
                )}
                {pingResult.message}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn" onClick={() => void handleTestSubsonic()} disabled={pinging}>
                {pinging ? <Loader2 size={15} className="animate-spin" /> : <Wifi size={15} />}
                Test connection
              </button>
              <button type="submit" className="btn btn-primary">
                Save connection
              </button>
              {subsonic.url || url || username || password ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setUrl('');
                    setUsername('');
                    setPassword('');
                    setPingResult(null);
                    setSubsonic({ url: '', username: '', password: '' });
                    notify('Subsonic connection cleared.', 'info');
                  }}
                >
                  Clear
                </button>
              ) : null}
            </div>
          </form>
        </SectionCard>

        {/* ===== Server status ===== */}
        <SectionCard>
          <div className="mb-4 flex items-center gap-2.5">
            <Cloud size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Obsidian API server</h2>
            <button
              type="button"
              className="icon-btn icon-btn-sm ml-auto"
              aria-label="Refresh server status"
              title="Refresh server status"
              onClick={() => void refreshHealth()}
            >
              <RefreshCw size={15} className={cx(healthLoading && 'animate-spin')} />
            </button>
          </div>

          {healthError ? (
            <p className="flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2.5 text-xs text-red-200">
              <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> {healthError}
            </p>
          ) : health ? (
            <div className="flex flex-col gap-2 text-sm">
              <div className="flex items-center justify-between rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
                <span className="text-[var(--text-muted)]">Status</span>
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" /> {health.status}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
                <span className="text-[var(--text-muted)]">Version</span>
                <span className="font-semibold">{health.version}</span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
                <span className="text-[var(--text-muted)]">Jamendo module</span>
                <span className="text-right text-xs font-semibold text-emerald-300">
                  {health.services.jamendo ? 'Official API + built-in catalog' : 'Built-in real catalog (no key needed)'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
                <span className="text-[var(--text-muted)]">SoundCloud Underground</span>
                <span className="text-right text-xs font-semibold text-emerald-300">
                  {health.services.soundcloud ? 'Public web catalog ready' : 'Available'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
                <span className="text-[var(--text-muted)]">AI playlist engine</span>
                <span className="text-right text-xs font-semibold text-emerald-300">
                  {health.services.ai
                    ? 'LLM configured + built-in fallback'
                    : 'Built-in Smart Keyword & Mood Engine'}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-faint)]">
                All modules work with zero configuration. Add optional keys or switch modules in{' '}
                <span className="font-semibold text-[var(--text-muted)]">Modules &amp; APIs</span> above -
                no <code className="rounded bg-[var(--surface-3)] px-1.5 py-0.5">server/.env</code> editing
                needed.
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
              <Loader2 size={15} className="animate-spin text-[var(--accent)]" /> Checking server...
            </div>
          )}
        </SectionCard>

        {/* ===== Storage ===== */}
        <SectionCard>
          <div className="mb-4 flex items-center gap-2.5">
            <HardDrive size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Offline storage</h2>
            <button
              type="button"
              className="icon-btn icon-btn-sm ml-auto"
              aria-label="Refresh storage usage"
              title="Refresh storage usage"
              onClick={() => void refreshStats()}
            >
              <RefreshCw size={15} />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-[var(--surface-2)] p-3">
              <p className="tabular-nums text-xl font-bold">{library.length}</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">Library tracks</p>
            </div>
            <div className="rounded-xl bg-[var(--surface-2)] p-3">
              <p className="tabular-nums text-xl font-bold">{offlineCount}</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">Playable offline</p>
            </div>
            <div className="rounded-xl bg-[var(--surface-2)] p-3">
              <p className="tabular-nums text-xl font-bold">{stats ? formatBytes(stats.bytes) : '...'}</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Audio in {stats?.count ?? 0} file{stats?.count === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">
            {playlists.length} playlist{playlists.length === 1 ? '' : 's'} saved. Local files and offline-cached
            catalog tracks are stored as audio blobs in IndexedDB and played through object URLs, so they work
            with no connection.
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy || (stats?.count ?? 0) === 0}
              onClick={() => void handleClearAudio()}
            >
              <Eraser size={14} /> Clear offline audio
            </button>
            <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void handleResetApp()}>
              <Trash2 size={14} /> Reset all app data
            </button>
          </div>
        </SectionCard>

        {/* ===== About ===== */}
        <SectionCard className="xl:col-span-2">
          <div className="mb-3 flex items-center gap-2.5">
            <Info size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">About Obsidian Music</h2>
          </div>
          <div className="grid gap-4 text-xs leading-relaxed text-[var(--text-muted)] md:grid-cols-2">
            <div className="flex gap-2.5">
              <Database size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
              <p>
                <span className="font-semibold text-[var(--text)]">Dual offline:</span> library metadata and
                playlists live in IndexedDB, and audio is stored either as IndexedDB blobs or as standard
                tagged files (ID3v2.3 with title, artist, album, year, genre, cover art and lyrics) you
                download to any device.
              </p>
            </div>
            <div className="flex gap-2.5">
              <Disc3 size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
              <p>
                <span className="font-semibold text-[var(--text)]">Legal sources only:</span> local files,
                Jamendo Creative Commons, SoundCloud Underground public streams, Internet Archive, your
                own Subsonic/Navidrome server, LRCLIB lyrics and user-supplied Spotify export matching.
                Tagged downloads embed ID3v2.3 metadata and cover art via the API server. No DRM or
                paywall bypassing.
              </p>
            </div>
            <div className="flex gap-2.5">
              <Cloud size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
              <p>
                <span className="font-semibold text-[var(--text)]">Installable PWA:</span> served over HTTPS
                (or localhost), use Share &rarr; Add to Home Screen on iOS 15.8 Safari or the install button
                in desktop Chrome/Edge. The app shell is cached by a service worker.
              </p>
            </div>
            <div className="flex gap-2.5">
              <Check size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
              <p>
                <span className="font-semibold text-[var(--text)]">Privacy:</span> no analytics, accounts or
                tracking. Your library, credentials and listening data never leave this browser except as
                direct requests to the catalogs you choose.
              </p>
            </div>
          </div>
        </SectionCard>
      </div>
    </div>
  );
}
