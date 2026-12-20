import { useCallback, useState } from 'react';
import {
  Check,
  CircleAlert,
  CloudDownload,
  Disc3,
  KeyRound,
  Loader2,
  MonitorPlay,
  Music2,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
} from 'lucide-react';
import { getHealth } from '../api/ai';
import { getErrorMessage } from '../api/base';
import { useStore } from '../store';
import type { AiProvider, ApiSettings, HealthResponse } from '../types';
import { DEFAULT_API_SETTINGS } from '../utils/apiSettings';
import { cx } from '../utils/format';
import { SectionCard } from './common';

const AI_PROVIDERS: Array<{ id: AiProvider; label: string; description: string }> = [
  {
    id: 'builtin',
    label: 'Free Built-in Mood Engine',
    description: 'Smart Keyword & Mood Expansion - real SoundCloud and Audiomack tracks, zero API keys.',
  },
  {
    id: 'groq',
    label: 'Groq',
    description: 'OpenAI-compatible Groq chat completions (fast, free tier available).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'OpenAI-compatible OpenRouter chat completions with many models.',
  },
  {
    id: 'custom',
    label: 'Custom / Ollama',
    description: 'Any OpenAI-compatible base URL, including a local Ollama / LM Studio server.',
  },
];

function statusTone(ok: boolean): string {
  return ok ? 'text-emerald-300' : 'text-amber-300';
}

function StatusDot({ ok }: { ok: boolean }) {
  return <span className={cx('h-2 w-2 flex-shrink-0 rounded-full', ok ? 'bg-emerald-400' : 'bg-amber-400')} />;
}

export function ApiSettingsCard() {
  const saved = useStore((state) => state.apiSettings);
  const setApiSettings = useStore((state) => state.setApiSettings);
  const notify = useStore((state) => state.notify);

  const [draft, setDraft] = useState<ApiSettings>(saved);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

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

  const patch = (partial: Partial<ApiSettings>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  };

  const handleSave = () => {
    const next: ApiSettings = {
      soundcloudEnabled: draft.soundcloudEnabled,
      soundcloudClientId: draft.soundcloudClientId.trim(),
      aiProvider: draft.aiProvider,
      aiBaseUrl: draft.aiBaseUrl.trim(),
      aiKey: draft.aiKey.trim(),
      aiModel: draft.aiModel.trim(),
    };
    if (next.aiProvider === 'groq' && !next.aiKey) {
      notify('Groq needs an API key. Add one, or switch back to the Free Built-in Mood Engine.', 'info');
    }
    if (next.aiProvider === 'openrouter' && !next.aiKey) {
      notify('OpenRouter needs an API key. Add one, or switch back to the Free Built-in Mood Engine.', 'info');
    }
    if (next.aiProvider === 'custom' && !next.aiBaseUrl) {
      notify('Custom provider needs a Base URL (for example http://localhost:11434/v1).', 'info');
    }
    setDraft(next);
    setApiSettings(next);
    notify('Module & API settings saved in this browser.', 'success');
    void refreshHealth();
  };

  const handleReset = () => {
    setDraft(DEFAULT_API_SETTINGS);
    setApiSettings(DEFAULT_API_SETTINGS);
    notify('Module settings reset to zero-config defaults.', 'info');
    void refreshHealth();
  };

  const soundcloudActive = draft.soundcloudEnabled;
  const providerInfo = AI_PROVIDERS.find((item) => item.id === draft.aiProvider) ?? AI_PROVIDERS[0];
  const aiReady =
    draft.aiProvider === 'builtin'
      ? true
      : draft.aiProvider === 'custom'
        ? Boolean(draft.aiBaseUrl.trim())
        : Boolean(draft.aiKey.trim());
  const aiStatusText =
    draft.aiProvider === 'builtin'
      ? 'Smart Keyword & Mood Engine (built-in, no key)'
      : aiReady
        ? `${providerInfo.label} + built-in fallback`
        : `${providerInfo.label} - add credentials (built-in fallback still active)`;

  return (
    <SectionCard className="xl:col-span-2">
      <div className="mb-1 flex items-start gap-3">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <KeyRound size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">Modules &amp; APIs</h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
            Optional keys and module switches are stored in this browser and sent to your local
            Obsidian API server with each request. Everything works out of the box with zero keys and
            no{' '}
            <code className="rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-[11px]">.env</code>{' '}
            editing.
          </p>
        </div>
        <button
          type="button"
          className="icon-btn icon-btn-sm flex-shrink-0"
          aria-label="Refresh module diagnostics"
          title="Refresh module diagnostics"
          onClick={() => void refreshHealth()}
        >
          <RefreshCw size={15} className={cx(healthLoading && 'animate-spin')} />
        </button>
      </div>

      {/* Live module status */}
      <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
            <CloudDownload size={13} /> SoundCloud
          </p>
          <p className={cx('mt-1 flex items-start gap-1.5 text-xs font-semibold leading-snug', statusTone(soundcloudActive))}>
            <StatusDot ok={soundcloudActive} />
            {soundcloudActive ? 'Underground & indie public streams' : 'Disabled'}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
            <Music2 size={13} /> Audiomack
          </p>
          <p className={cx('mt-1 flex items-start gap-1.5 text-xs font-semibold leading-snug', statusTone(true))}>
            <StatusDot ok />
            Public signed streams (no key)
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
            <MonitorPlay size={13} /> YouTube
          </p>
          <p className={cx('mt-1 flex items-start gap-1.5 text-xs font-semibold leading-snug', statusTone(true))}>
            <StatusDot ok />
            Search + official video embed
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
            <Sparkles size={13} /> AI Playlists
          </p>
          <p className={cx('mt-1 flex items-start gap-1.5 text-xs font-semibold leading-snug', statusTone(aiReady))}>
            <StatusDot ok={aiReady} />
            {aiStatusText}
          </p>
        </div>
      </div>

      {healthError ? (
        <p className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
          <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> API server unreachable: {healthError}
        </p>
      ) : health ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--text-faint)]">
          <span className="inline-flex items-center gap-1 text-emerald-300">
            <Check size={12} /> API server v{health.version} online
          </span>
          {health.modes ? (
            <span>
              &middot; SoundCloud: {health.modes.soundcloud ?? 'ready'} &middot; Audiomack:{' '}
              {health.modes.audiomack ?? 'ready'} &middot; YouTube: {health.modes.youtube ?? 'ready'}{' '}
              &middot; Metadata: {health.modes.metadata ?? 'itunes'} &middot; Lyrics:{' '}
              {health.modes.lyrics ?? 'lrclib'}
            </span>
          ) : null}
        </p>
      ) : null}

      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        {/* SoundCloud */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
          <div className="flex items-center gap-2">
            <CloudDownload size={16} className="text-[var(--accent)]" />
            <h3 className="text-sm font-bold">SoundCloud Underground</h3>
            <button
              type="button"
              role="switch"
              aria-checked={draft.soundcloudEnabled}
              aria-label="Enable SoundCloud Underground module"
              onClick={() => patch({ soundcloudEnabled: !draft.soundcloudEnabled })}
              className={cx(
                'relative ml-auto inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full border transition-colors',
                draft.soundcloudEnabled
                  ? 'border-[var(--accent)] bg-[var(--accent)]'
                  : 'border-[var(--border-strong)] bg-[var(--surface-3)]',
              )}
            >
              <span
                className={cx(
                  'inline-block h-4 w-4 rounded-full bg-white shadow transition-transform',
                  draft.soundcloudEnabled ? 'translate-x-[22px]' : 'translate-x-[3px]',
                )}
              />
            </button>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
            Enabled by default. Streams public underground, indie and alternative tracks from
            SoundCloud&apos;s web player with no API key needed. No DRM or paywall bypassing.
          </p>
          <label className="label mt-3" htmlFor="api-soundcloud-client-id">
            SoundCloud Client ID (optional override)
          </label>
          <input
            id="api-soundcloud-client-id"
            className="input"
            value={draft.soundcloudClientId}
            onChange={(event) => patch({ soundcloudClientId: event.target.value })}
            placeholder="Leave empty - a public web client is discovered automatically"
            autoComplete="off"
            spellCheck={false}
          />
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">
            If a manually entered ID is rejected, the server automatically falls back to a freshly
            discovered public web client.
          </p>
        </div>

        {/* Zero-config catalogs */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
          <div className="flex items-center gap-2">
            <Disc3 size={16} className="text-[var(--accent)]" />
            <h3 className="text-sm font-bold">Audiomack, YouTube &amp; Metadata</h3>
            <span className="chip chip-static ml-auto">Zero-config</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
            Audiomack streams are signed automatically by the server. YouTube search and official
            music videos work keylessly, and Apple iTunes provides album art, artists and album
            metadata for enrichment and recommendations.
          </p>
          <ul className="mt-3 flex flex-col gap-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
            <li className="flex items-start gap-1.5">
              <Check size={13} className="mt-0.5 flex-shrink-0 text-emerald-300" />
              Spotify CSV / JSON recovery matches across SoundCloud, Audiomack and YouTube.
            </li>
            <li className="flex items-start gap-1.5">
              <Check size={13} className="mt-0.5 flex-shrink-0 text-emerald-300" />
              Lyrics come from LRCLIB with manual search and custom LRC support.
            </li>
            <li className="flex items-start gap-1.5">
              <Check size={13} className="mt-0.5 flex-shrink-0 text-emerald-300" />
              Tagged MP3 downloads embed metadata, cover art and lyrics.
            </li>
          </ul>
        </div>

        {/* AI provider */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-4 lg:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles size={16} className="text-[var(--accent)]" />
            <h3 className="text-sm font-bold">AI Playlist Provider</h3>
            <span className="chip chip-static ml-auto">Free Built-in Mood Engine by default</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
            The built-in Smart Keyword &amp; Mood Expansion Engine turns any prompt into 15 curated
            queries and resolves real playable tracks across SoundCloud and Audiomack with no API key.
            Add an OpenAI-compatible provider below to enrich titles, descriptions and queries - if
            it ever fails, the built-in engine takes over automatically.
          </p>

          <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {AI_PROVIDERS.map((item) => {
              const active = draft.aiProvider === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => patch({ aiProvider: item.id })}
                  aria-pressed={active}
                  className={cx(
                    'rounded-xl border p-3 text-left transition-colors',
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]',
                  )}
                >
                  <span className="flex items-center gap-2 text-[13px] font-bold">
                    {item.label}
                    {active ? <Check size={14} strokeWidth={3} className="ml-auto text-[var(--accent)]" /> : null}
                  </span>
                  <span className="mt-1 block text-[11px] leading-relaxed text-[var(--text-muted)]">
                    {item.description}
                  </span>
                </button>
              );
            })}
          </div>

          {draft.aiProvider === 'builtin' ? (
            <p className="mt-3 rounded-xl border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-xs leading-relaxed text-emerald-100">
              <span className="font-semibold">Zero-config mode:</span> enter prompts like{' '}
              <span className="font-semibold">&ldquo;underground late night phonk&rdquo;</span> or{' '}
              <span className="font-semibold">&ldquo;chill indie focus&rdquo;</span> in Playlists &rarr; AI
              playlist. No keys are needed.
            </p>
          ) : (
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {draft.aiProvider === 'custom' ? (
                <div className="md:col-span-3">
                  <label className="label" htmlFor="api-ai-base-url">
                    Base URL
                  </label>
                  <input
                    id="api-ai-base-url"
                    className="input"
                    value={draft.aiBaseUrl}
                    onChange={(event) => patch({ aiBaseUrl: event.target.value })}
                    placeholder="http://localhost:11434/v1  or  https://api.example.com/v1"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              ) : null}
              {draft.aiProvider !== 'custom' ? (
                <div className="md:col-span-2">
                  <label className="label" htmlFor="api-ai-key">
                    API Key
                  </label>
                  <input
                    id="api-ai-key"
                    className="input"
                    type="password"
                    value={draft.aiKey}
                    onChange={(event) => patch({ aiKey: event.target.value })}
                    placeholder={draft.aiProvider === 'groq' ? 'gsk_...' : 'sk-or-...'}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              ) : (
                <div className="md:col-span-2">
                  <label className="label" htmlFor="api-ai-custom-key">
                    API Key (optional for local servers)
                  </label>
                  <input
                    id="api-ai-custom-key"
                    className="input"
                    type="password"
                    value={draft.aiKey}
                    onChange={(event) => patch({ aiKey: event.target.value })}
                    placeholder="Leave empty for Ollama / LM Studio"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              )}
              <div>
                <label className="label" htmlFor="api-ai-model">
                  Model
                </label>
                <input
                  id="api-ai-model"
                  className="input"
                  value={draft.aiModel}
                  onChange={(event) => patch({ aiModel: event.target.value })}
                  placeholder={
                    draft.aiProvider === 'groq'
                      ? 'llama-3.3-70b-versatile'
                      : draft.aiProvider === 'openrouter'
                        ? 'openrouter/auto'
                        : 'llama3.2'
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={handleSave}>
          <Save size={15} /> Save module settings
        </button>
        <button type="button" className="btn btn-ghost" onClick={handleReset}>
          <RotateCcw size={15} /> Reset to zero-config defaults
        </button>
        {healthLoading ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <Loader2 size={13} className="animate-spin" /> Checking API server...
          </span>
        ) : null}
        <span className="ml-auto text-[11px] text-[var(--text-faint)]">
          Saved only in this browser (localStorage) - never written to server/.env.
        </span>
      </div>
    </SectionCard>
  );
}
