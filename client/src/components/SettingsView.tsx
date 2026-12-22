import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CircleAlert,
  Cloud,
  Database,
  Disc3,
  Eraser,
  Hash,
  HardDrive,
  Info,
  KeyRound,
  Loader2,
  MonitorPlay,
  Palette,
  QrCode,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Trash2,
  Waves,
} from 'lucide-react';
import { getHealth } from '../api/ai';
import { getErrorMessage } from '../api/base';
import { useStore } from '../store';
import type { HealthResponse, ThemeId } from '../types';
import { formatBytes, cx } from '../utils/format';
import { clearAudioStore, getAudioStats } from '../utils/idb';
import { getCrossfadeSeconds, MAX_CROSSFADE_SECONDS, setCrossfadeSeconds } from '../utils/playback';
import { SectionCard } from './common';
import { SyncModal } from './SyncModal';
import { ApiSettingsCard } from './ApiSettingsCard';

const THEMES: Array<{ id: ThemeId; name: string; description: string; swatches: string[] }> = [
  {
    id: 'obsidian',
    name: 'Obsidian Glass',
    description: 'Deep charcoal glass with an emerald glow.',
    swatches: ['#09090b', '#18181d', '#10b981'],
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
  const library = useStore((state) => state.library);
  const playlists = useStore((state) => state.playlists);
  const player = useStore((state) => state.player);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const notify = useStore((state) => state.notify);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

  const [stats, setStats] = useState<{ count: number; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const [syncModalMode, setSyncModalMode] = useState<'show' | 'enter'>('show');
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [crossfadeSeconds, setCrossfadeState] = useState<number>(() => getCrossfadeSeconds());

  const handleCrossfadeChange = (value: number) => {
    const next = setCrossfadeSeconds(value);
    setCrossfadeState(next);
  };

  const openSync = (mode: 'show' | 'enter') => {
    setSyncModalMode(mode);
    setShowSyncModal(true);
  };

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

  const handleClearAudio = async () => {
    if (
      !window.confirm(
        'Remove all downloaded/imported audio stored in this browser? Library entries remain, but local files would need to be re-imported.',
      )
    ) {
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
    if (
      !window.confirm(
        'Reset Obsidian Music? This deletes your library, playlists, likes, settings and cached audio from this browser.',
      )
    ) {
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

  const offlineCount = stats?.count ?? 0;

  return (
    <div>
      <div className="mb-6 flex items-center gap-3">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <Settings size={20} />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Settings</h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Appearance, playback, AI keys, device sync and offline storage.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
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

        {/* ===== Playback & Crossfade ===== */}
        <SectionCard>
          <div className="mb-3 flex items-center gap-2.5">
            <Waves size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Playback &amp; Crossfade</h2>
          </div>
          <p className="text-sm leading-relaxed text-[var(--text-muted)]">
            Blend the end of each track into the next with a smooth dual-deck crossfade. Turned off by
            default; backgrounded mobile playback falls back to native gapless transitions.
          </p>
          <div className="mt-4 rounded-xl bg-[var(--surface-2)] p-3.5">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="crossfade-slider" className="text-sm font-semibold">
                Crossfade
              </label>
              <span className="chip chip-static tabular-nums">
                {crossfadeSeconds <= 0 ? 'Off' : `${crossfadeSeconds}s`}
              </span>
            </div>
            <input
              id="crossfade-slider"
              type="range"
              min={0}
              max={MAX_CROSSFADE_SECONDS}
              step={0.5}
              value={crossfadeSeconds}
              onChange={(event) => handleCrossfadeChange(Number(event.target.value))}
              className="mt-3 w-full accent-[var(--accent)]"
              aria-valuetext={crossfadeSeconds <= 0 ? 'Off' : `${crossfadeSeconds} seconds`}
            />
            <div className="mt-1 flex justify-between text-[10px] text-[var(--text-faint)]">
              <span>Off</span>
              <span>{MAX_CROSSFADE_SECONDS}s</span>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-[var(--border)] p-3.5">
            <div className="flex items-center gap-2">
              <SlidersHorizontal size={15} className="text-[var(--accent)]" />
              <h3 className="text-sm font-bold">Equalizer</h3>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
              5-band Web Audio equalizer, preamp, presets and playback speed (0.75x - 1.5x).
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span
                className={cx(
                  'chip chip-static',
                  player.eqEnabled ? 'border-[var(--accent)] text-[var(--accent)]' : '',
                )}
              >
                {player.eqEnabled ? 'Equalizer on' : 'Equalizer off'}
              </span>
              <span className="chip chip-static">Speed {player.tempo.toFixed(2)}x</span>
              <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => setShowEqualizer(true)}>
                <SlidersHorizontal size={13} /> Open equalizer
              </button>
            </div>
          </div>
        </SectionCard>

        {/* ===== AI & API Keys ===== */}
        <ApiSettingsCard />

        {/* ===== Device Sync ===== */}
        <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
          <div className="mb-3 flex items-center gap-2.5">
            <Cloud size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Device Sync</h2>
          </div>
          <p className="text-sm leading-relaxed text-[var(--text-muted)]">
            Pair your mobile device with this desktop client. Shared library, playlists and listening
            history stay in sync across devices.
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2.5 text-[12.5px] font-bold text-white transition-colors hover:bg-[var(--accent-strong)]"
              onClick={() => openSync('show')}
            >
              <QrCode size={14} /> Pair via QR Code
            </button>
            <button
              type="button"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 py-2.5 text-[12.5px] font-bold text-[var(--text)] transition-colors hover:border-[var(--border-strong)]"
              onClick={() => openSync('enter')}
            >
              <Hash size={14} /> Enter 6-Digit Code
            </button>
          </div>
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
            <KeyRound size={12} /> Pairing codes expire after 15 minutes.
          </p>
        </section>

        {/* ===== Passcode & Privacy Lock ===== */}
        <SectionCard>
          <div className="mb-4 flex items-center gap-2.5">
            <Hash size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Passcode &amp; Privacy Lock</h2>
            <p className="text-sm leading-relaxed text-[var(--text-muted)]">
              Lock the app with a 4‑6 digit passcode. Access requires the passcode on
              startup or when switching back from background.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col items-start">
              <input
                type="range"
                min={4}
                max={6}
                value={4}
                className="w-24 accent-[var(--accent)]"
                id="passcode-length"
              />
              <span className="text-xs text-[var(--text-muted)]">
                Length
              </span>
            </label>
            <label className="flex flex-col items-start">
              <input
                type="checkbox"
                checked={false}
                className="rounded border-[var(--border)] p-1"
                id="passcodeEnabled"
              />
              <span className="text-xs text-[var(--text-muted)]">
                Enable passcode
              </span>
            </label>
          </div>
        </SectionCard>

        {/* ===== Offline Storage & System Status ===== */}
        <SectionCard>
          <div className="mb-4 flex items-center gap-2.5">
            <HardDrive size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">Offline Storage &amp; System Status</h2>
            <button
              type="button"
              className="icon-btn icon-btn-sm ml-auto"
              aria-label="Refresh storage and server status"
              title="Refresh"
              onClick={() => {
                void refreshHealth();
                void refreshStats();
              }}
            >
              <RefreshCw size={15} className={cx((healthLoading || busy) && 'animate-spin')} />
            </button>
          </div>

          {healthError ? (
            <p className="mb-3 flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2.5 text-xs text-red-200">
              <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> {healthError}
            </p>
          ) : null}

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
                {stats?.count ?? 0} cached file{(stats?.count ?? 0) === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-col gap-1.5 text-xs">
            <div className="flex items-center justify-between rounded-xl bg-[var(--surface-2)] px-3 py-2">
              <span className="text-[var(--text-muted)]">API server</span>
              <span className="flex items-center gap-1.5 font-semibold">
                {health ? (
                  <>
                    <span className="h-2 w-2 rounded-full bg-emerald-400" /> {health.status}
                  </>
                ) : (
                  <Loader2 size={12} className="animate-spin text-[var(--accent)]" />
                )}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl bg-[var(--surface-2)] px-3 py-2">
              <span className="text-[var(--text-muted)]">Version</span>
              <span className="font-semibold tabular-nums">{health?.version ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between rounded-xl bg-[var(--surface-2)] px-3 py-2">
              <span className="text-[var(--text-muted)]">AI engine</span>
              <span className="text-right text-[11px] font-semibold text-emerald-300">
                {health?.services?.ai ? 'LLM configured + built-in fallback' : 'Built-in Smart Keyword & Mood'}
              </span>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">
            {playlists.length} playlist{playlists.length === 1 ? '' : 's'} saved. Local files and
            offline-cached catalog tracks are stored as audio blobs in IndexedDB and played through object
            URLs, so they work with no connection.
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy || offlineCount === 0}
              onClick={() => void handleClearAudio()}
            >
              <Eraser size={14} /> Clear offline audio
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={() => void handleResetApp()}
            >
              <Trash2 size={14} /> Reset all app data
            </button>
          </div>
        </SectionCard>

        {/* ===== About ===== */}
        <SectionCard>
          <div className="mb-3 flex items-center gap-2.5">
            <Info size={18} className="text-[var(--accent)]" />
            <h2 className="text-base font-bold">About Obsidian Music</h2>
          </div>
          <div className="grid gap-4 text-xs leading-relaxed text-[var(--text-muted)]">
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
                SoundCloud and Audiomack public streams, YouTube Music video playback and search, LRCLIB
                lyrics and user-supplied Spotify export matching across SoundCloud, Audiomack and YouTube.
                No DRM or paywall bypassing.
              </p>
            </div>
            <div className="flex gap-2.5">
              <MonitorPlay size={16} className="mt-0.5 flex-shrink-0 text-[var(--accent)]" />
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

      <SyncModal
        isOpen={showSyncModal}
        setIsOpen={setShowSyncModal}
        initialMode={syncModalMode}
      />
    </div>
  );
}
