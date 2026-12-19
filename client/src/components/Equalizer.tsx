import type { CSSProperties } from 'react';
import { Gauge, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { EQ_BANDS, EQ_PRESETS, useStore } from '../store';
import type { BandSettings } from '../types';
import { cx } from '../utils/format';

function sliderPercent(value: number): number {
  return ((value + 10) / 20) * 100;
}

function formatDb(value: number): string {
  if (value === 0) return '0 dB';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`;
}

export function Equalizer() {
  const open = useStore((state) => state.player.showEqualizer);
  const eqEnabled = useStore((state) => state.player.eqEnabled);
  const eqBands = useStore((state) => state.player.eqBands);
  const tempo = useStore((state) => state.player.tempo);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const setEQBand = useStore((state) => state.setEQBand);
  const setEQEnabled = useStore((state) => state.setEQEnabled);
  const resetEQ = useStore((state) => state.resetEQ);
  const setTempo = useStore((state) => state.setTempo);

  const activePreset = EQ_PRESETS.find((preset) =>
    (Object.keys(preset.bands) as Array<keyof BandSettings>).every(
      (key) => Math.abs(preset.bands[key] - eqBands[key]) < 0.01,
    ),
  );

  const applyPreset = (bands: BandSettings) => {
    (Object.keys(bands) as Array<keyof BandSettings>).forEach((key) => setEQBand(key, bands[key]));
    if (!eqEnabled) setEQEnabled(true);
  };

  const SliderRow = ({
    label,
    hint,
    value,
    onChange,
  }: {
    label: string;
    hint?: string;
    value: number;
    onChange: (value: number) => void;
  }) => (
    <div className="flex items-center gap-3">
      <div className="w-16 flex-shrink-0">
        <p className="text-[12px] font-bold leading-tight">{label}</p>
        {hint ? <p className="text-[10px] text-[var(--text-faint)]">{hint}</p> : null}
      </div>
      <input
        type="range"
        className="range flex-1"
        min={-10}
        max={10}
        step={0.5}
        value={value}
        disabled={!eqEnabled}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label={`${label} gain`}
        style={{ '--p': `${sliderPercent(value)}%` } as CSSProperties}
      />
      <span className="tabular-nums w-14 flex-shrink-0 text-right text-[11px] font-medium text-[var(--text-muted)]">
        {formatDb(value)}
      </span>
    </div>
  );

  return (
    <section
      className={cx('equalizer-panel', !open && 'closed')}
      aria-label="Equalizer"
      aria-hidden={!open}
    >
      <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4 py-3">
        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <SlidersHorizontal size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold leading-tight">Equalizer</p>
          <p className="text-[10.5px] text-[var(--text-faint)]">5-band Web Audio &middot; preamp</p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={eqEnabled}
          aria-label="Enable equalizer"
          onClick={() => setEQEnabled(!eqEnabled)}
          className={cx(
            'relative h-6 w-11 flex-shrink-0 rounded-full transition-colors duration-200',
            eqEnabled ? 'bg-[var(--accent)]' : 'bg-[var(--surface-3)]',
          )}
        >
          <span
            className={cx(
              'absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200',
              eqEnabled ? 'translate-x-5' : 'translate-x-0',
            )}
          />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn-sm"
          aria-label="Close equalizer"
          onClick={() => setShowEqualizer(false)}
        >
          <X size={17} />
        </button>
      </div>

      <div className="scroll-area max-h-[min(62vh,520px)] px-4 py-3">
        <div className="mb-3 flex flex-wrap gap-1.5">
          {EQ_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={cx('chip', activePreset?.id === preset.id && eqEnabled && 'active')}
              onClick={() => applyPreset(preset.bands)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className={cx('flex flex-col gap-2 transition-opacity', !eqEnabled && 'opacity-50')}>
          {EQ_BANDS.map((band) => (
            <SliderRow
              key={band.key}
              label={band.label}
              value={eqBands[band.key]}
              onChange={(value) => setEQBand(band.key, value)}
            />
          ))}
          <div className="my-1 h-px bg-[var(--border)]" />
          <SliderRow
            label="Preamp"
            hint="headroom"
            value={eqBands.preamp}
            onChange={(value) => setEQBand('preamp', value)}
          />
        </div>

        <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
          <div className="mb-2 flex items-center gap-1.5">
            <Gauge size={14} className="text-[var(--accent)]" />
            <p className="text-[12px] font-bold">Playback speed</p>
            <span className="tabular-nums ml-auto text-[11px] font-semibold text-[var(--accent)]">
              {tempo.toFixed(2)}x
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[0.75, 1, 1.25, 1.5].map((value) => (
              <button
                key={value}
                type="button"
                className={cx('chip', Math.abs(tempo - value) < 0.01 && 'active')}
                onClick={() => setTempo(value)}
              >
                {value}x
              </button>
            ))}
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            Speed changes pitch on most browsers; Safari 15 may ignore speeds other than 1x.
          </p>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            {eqEnabled
              ? 'Audio is routed through the Web Audio graph.'
              : 'Turn on the switch to apply the EQ. Playback stays direct while off.'}
          </p>
          <button type="button" className="btn btn-sm flex-shrink-0" onClick={resetEQ}>
            <RotateCcw size={13} /> Reset
          </button>
        </div>
      </div>
    </section>
  );
}
