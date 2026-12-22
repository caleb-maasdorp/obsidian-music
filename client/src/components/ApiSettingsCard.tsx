import { useState } from 'react';
import { Check, Globe, KeyRound, Loader2, RotateCcw, Save, Sparkles } from 'lucide-react';
import { useStore } from '../store';
import type { AiProvider, ApiSettings } from '../types';
import { DEFAULT_API_SETTINGS } from '../utils/apiSettings';
import { cx } from '../utils/format';
import { SectionCard } from './common';

interface ProviderPreset {
  id: AiProvider;
  label: string;
  baseUrl: string;
  model: string;
  keyHint: string;
  note?: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'builtin',
    label: 'Built-in Free',
    baseUrl: '',
    model: '',
    keyHint: '',
    note: 'Smart Keyword & Mood Engine - real SoundCloud and Audiomack tracks, zero keys.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyHint: 'sk-...',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.0-flash',
    keyHint: 'AIza...',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: '',
    model: 'llama-3.3-70b-versatile',
    keyHint: 'gsk_...',
    note: 'Fast OpenAI-compatible completions; free tier available.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: '',
    model: 'openrouter/auto',
    keyHint: 'sk-or-...',
    note: 'One key for many models.',
  },
  {
    id: 'custom',
    label: 'Custom',
    baseUrl: '',
    model: '',
    keyHint: '',
    note: 'Any OpenAI-compatible base URL (Ollama, LM Studio, ...).',
  },
];

export function ApiSettingsCard() {
  const saved = useStore((state) => state.apiSettings);
  const setApiSettings = useStore((state) => state.setApiSettings);
  const notify = useStore((state) => state.notify);

  const [draft, setDraft] = useState<ApiSettings>(saved);
  const [saving, setSaving] = useState(false);

  const patch = (partial: Partial<ApiSettings>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  };

  const pickProvider = (preset: ProviderPreset) => {
    patch({
      aiProvider: preset.id,
      // Pre-fill the preset's defaults; keep anything the user already typed.
      aiBaseUrl:
        draft.aiBaseUrl.trim() === '' ||
        PROVIDER_PRESETS.some((item) => item.id !== preset.id && item.baseUrl === draft.aiBaseUrl.trim())
          ? preset.baseUrl
          : draft.aiBaseUrl,
      aiModel:
        preset.id === 'custom'
          ? draft.aiModel
          : draft.aiModel.trim() === ''
            ? preset.model
            : draft.aiModel,
    });
  };

  const handleSave = () => {
    const next: ApiSettings = {
      soundcloudEnabled: draft.soundcloudEnabled,
      soundcloudClientId: draft.soundcloudClientId.trim(),
      aiProvider: draft.aiProvider,
      aiBaseUrl: draft.aiBaseUrl.trim(),
      aiKey: draft.aiKey.trim(),
      aiModel: draft.aiModel.trim(),
      youtubeApiKey: draft.youtubeApiKey.trim(),
    };
    const preset = PROVIDER_PRESETS.find((item) => item.id === next.aiProvider);
    if (preset && preset.id !== 'builtin' && preset.id !== 'custom' && !next.aiKey) {
      notify(`${preset.label} needs an API key. Add one, or switch to Built-in Free.`, 'info');
      return;
    }
    if (next.aiProvider === 'custom' && !next.aiBaseUrl) {
      notify('Custom provider needs a Base URL (for example http://localhost:11434/v1).', 'info');
      return;
    }
    setSaving(true);
    setDraft(next);
    setApiSettings(next);
    notify('AI & API key settings saved in this browser.', 'success');
    window.setTimeout(() => setSaving(false), 300);
  };

  const handleReset = () => {
    setDraft(DEFAULT_API_SETTINGS);
    setApiSettings(DEFAULT_API_SETTINGS);
    notify('AI & API settings reset to zero-config defaults.', 'info');
  };

  const activePreset = PROVIDER_PRESETS.find((item) => item.id === draft.aiProvider) ?? PROVIDER_PRESETS[0];
  const needsKey = activePreset.id !== 'builtin';
  const showBaseUrl = activePreset.id === 'openai' || activePreset.id === 'gemini' || activePreset.id === 'custom';

  return (
    <SectionCard>
      <div className="mb-3 flex items-center gap-2.5">
        <KeyRound size={18} className="text-[var(--accent)]" />
        <h2 className="text-base font-bold">AI &amp; API Keys</h2>
      </div>
      <p className="text-sm leading-relaxed text-[var(--text-muted)]">
        Bring your own keys for smarter playlist generation. Everything is stored only in this browser and
        sent to your local API server - no <code className="rounded bg-[var(--surface-3)] px-1.5 py-0.5">.env</code>{' '}
        editing.
      </p>

      {/* Provider preset pills */}
      <div className="mt-4">
        <p className="label">AI Provider</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {PROVIDER_PRESETS.map((preset) => {
            const active = draft.aiProvider === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => pickProvider(preset)}
                className={cx(
                  'inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11.5px] font-semibold transition-colors',
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[var(--border-strong)]',
                )}
              >
                {active ? <Check size={11} strokeWidth={3} /> : null}
                {preset.label}
              </button>
            );
          })}
        </div>
        {activePreset.note ? (
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">{activePreset.note}</p>
        ) : null}
      </div>

      <div className="mt-4 flex flex-col gap-3.5">
        {needsKey ? (
          <div>
            <label className="label" htmlFor="ai-api-key">
              AI API Key
            </label>
            <input
              id="ai-api-key"
              className="input"
              type="password"
              value={draft.aiKey}
              onChange={(event) => patch({ aiKey: event.target.value })}
              placeholder={activePreset.keyHint || 'Paste your provider API key'}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        ) : null}

        {showBaseUrl ? (
          <div>
            <label className="label" htmlFor="ai-base-url">
              Base URL
            </label>
            <input
              id="ai-base-url"
              className="input"
              value={draft.aiBaseUrl}
              onChange={(event) => patch({ aiBaseUrl: event.target.value })}
              placeholder="https://api.openai.com/v1  or  http://localhost:11434/v1"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        ) : activePreset.id === 'groq' || activePreset.id === 'openrouter' ? (
          <p className="text-[11px] text-[var(--text-faint)]">
            {activePreset.label} uses its official endpoint automatically - no base URL needed.
          </p>
        ) : null}

        {needsKey ? (
          <div>
            <label className="label" htmlFor="ai-model">
              Model Name
            </label>
            <input
              id="ai-model"
              className="input"
              value={draft.aiModel}
              onChange={(event) => patch({ aiModel: event.target.value })}
              placeholder={activePreset.model || 'gpt-4o-mini'}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="mt-1.5 text-[11px] text-[var(--text-faint)]">
              Any OpenAI-compatible model id from your provider.
            </p>
          </div>
        ) : null}

        <div>
          <label className="label" htmlFor="youtube-api-key">
            <span className="inline-flex items-center gap-1.5">
              <Globe size={13} /> YouTube Data API Key (optional)
            </span>
          </label>
          <input
            id="youtube-api-key"
            className="input"
            type="password"
            value={draft.youtubeApiKey}
            onChange={(event) => patch({ youtubeApiKey: event.target.value })}
            placeholder="AIza... - empty keeps keyless YouTube search"
            autoComplete="off"
            spellCheck={false}
          />
          <p className="mt-1.5 text-[11px] text-[var(--text-faint)]">
            With a key, YouTube search uses the official Data API; without one it falls back to keyless
            scraping automatically.
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save keys
        </button>
        <button type="button" className="btn btn-ghost" onClick={handleReset}>
          <RotateCcw size={14} /> Reset
        </button>
        <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
          <Sparkles size={12} /> Applied to /api/ai/playlist immediately
        </span>
      </div>
    </SectionCard>
  );
}
