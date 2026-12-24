import { useState } from 'react';
import { Check, Lock, ShieldCheck } from 'lucide-react';
import { SectionCard } from './common';
import { useStore } from '../store';
import {
  changePrivacyLock,
  disablePrivacyLock,
  enablePrivacyLock,
  getPrivacyLockLength,
  isPrivacyLockEnabled,
  lockAppNow,
  type PasscodeLength,
} from '../utils/privacyLock';
import { cx } from '../utils/format';

const PIN_INPUT_CLASS =
  'w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-center text-lg font-bold tracking-[0.4em] text-[var(--text)] outline-none transition-colors focus:border-[var(--accent)]';

function PinInput({
  value,
  onChange,
  placeholder,
  maxLength = 6,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  ariaLabel: string;
}) {
  return (
    <input
      type="password"
      inputMode="numeric"
      pattern="[0-9]*"
      autoComplete="off"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      maxLength={maxLength}
      onChange={(event) => onChange(event.target.value.replace(/\D+/g, '').slice(0, maxLength))}
      className={PIN_INPUT_CLASS}
    />
  );
}

/** Settings card for the optional local App Passcode / Privacy Lock. */
export function PrivacyLockCard() {
  const notify = useStore((state) => state.notify);
  const [enabled, setEnabled] = useState(() => isPrivacyLockEnabled());
  const [length, setLength] = useState<PasscodeLength>(() => getPrivacyLockLength());
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [changeCurrentPin, setChangeCurrentPin] = useState('');
  const [changeNewPin, setChangeNewPin] = useState('');
  const [changeConfirmPin, setChangeConfirmPin] = useState('');
  const [error, setError] = useState('');

  const resetForms = () => {
    setNewPin('');
    setConfirmPin('');
    setCurrentPin('');
    setChangeCurrentPin('');
    setChangeNewPin('');
    setChangeConfirmPin('');
    setError('');
  };

  const refresh = () => {
    setEnabled(isPrivacyLockEnabled());
    setLength(getPrivacyLockLength());
  };

  const handleEnable = () => {
    setError('');
    if (newPin.length !== length) {
      setError(`Passcode must be exactly ${length} digits.`);
      return;
    }
    if (newPin !== confirmPin) {
      setError('Passcodes do not match.');
      return;
    }
    const result = enablePrivacyLock(newPin);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    refresh();
    resetForms();
    notify('Privacy lock enabled. Your passcode will be required on next launch.', 'success');
  };

  const handleChange = () => {
    setError('');
    if (changeNewPin.length < 4 || changeNewPin.length > 6) {
      setError('New passcode must be 4 to 6 digits.');
      return;
    }
    if (changeNewPin !== changeConfirmPin) {
      setError('New passcodes do not match.');
      return;
    }
    const result = changePrivacyLock(changeCurrentPin, changeNewPin);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    refresh();
    resetForms();
    notify('Passcode changed.', 'success');
  };

  const handleDisable = () => {
    setError('');
    const result = disablePrivacyLock(currentPin);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    refresh();
    resetForms();
    notify('Privacy lock disabled.', 'success');
  };

  const handleLockNow = () => {
    lockAppNow();
  };

  return (
    <SectionCard>
      <div className="mb-3 flex items-center gap-2.5">
        <Lock size={18} className="text-[var(--accent)]" />
        <h2 className="text-base font-bold">Passcode &amp; Privacy Lock</h2>
        <span
          className={cx(
            'chip chip-static ml-auto',
            enabled ? 'border-[var(--accent)] text-[var(--accent)]' : '',
          )}
        >
          {enabled ? `On · ${length} digits` : 'Off'}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-[var(--text-muted)]">
        Lock the app with a 4–6 digit passcode. Access requires the passcode on startup or when
        switching back from the background. The passcode is stored locally as a salted hash and is
        never sent anywhere.
      </p>

      {error ? (
        <p className="mt-3 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2.5 text-xs text-red-200">
          {error}
        </p>
      ) : null}

      {!enabled ? (
        <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--text-muted)]">Passcode length</span>
            {([4, 5, 6] as PasscodeLength[]).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => {
                  setLength(option);
                  setNewPin('');
                  setConfirmPin('');
                  setError('');
                }}
                aria-pressed={length === option}
                className={cx(
                  'rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors',
                  length === option
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:border-[var(--border-strong)]',
                )}
              >
                {option}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <PinInput
              value={newPin}
              onChange={(value) => {
                setNewPin(value);
                setError('');
              }}
              placeholder="New passcode"
              maxLength={length}
              ariaLabel="New passcode"
            />
            <PinInput
              value={confirmPin}
              onChange={(value) => {
                setConfirmPin(value);
                setError('');
              }}
              placeholder="Confirm passcode"
              maxLength={length}
              ariaLabel="Confirm passcode"
            />
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm mt-3 w-full justify-center"
            onClick={handleEnable}
          >
            <ShieldCheck size={14} /> Enable passcode
          </button>
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">
            There is no passcode recovery. If you forget it, you must clear Obsidian Music&apos;s app
            data or reinstall the app, which also removes your library and cached audio on this
            device.
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-sm" onClick={handleLockNow}>
              <Lock size={14} /> Lock now
            </button>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
            <h3 className="flex items-center gap-2 text-sm font-bold">
              <ShieldCheck size={15} className="text-[var(--accent)]" /> Change passcode
            </h3>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
              <PinInput
                value={changeCurrentPin}
                onChange={(value) => {
                  setChangeCurrentPin(value);
                  setError('');
                }}
                placeholder="Current"
                ariaLabel="Current passcode"
              />
              <PinInput
                value={changeNewPin}
                onChange={(value) => {
                  setChangeNewPin(value);
                  setError('');
                }}
                placeholder="New (4–6 digits)"
                ariaLabel="New passcode"
              />
              <PinInput
                value={changeConfirmPin}
                onChange={(value) => {
                  setChangeConfirmPin(value);
                  setError('');
                }}
                placeholder="Confirm new"
                ariaLabel="Confirm new passcode"
              />
            </div>
            <button type="button" className="btn btn-sm mt-3" onClick={handleChange}>
              <Check size={14} /> Update passcode
            </button>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
            <h3 className="text-sm font-bold">Disable privacy lock</h3>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <PinInput
                value={currentPin}
                onChange={(value) => {
                  setCurrentPin(value);
                  setError('');
                }}
                placeholder="Current passcode"
                ariaLabel="Current passcode to disable"
              />
              <button type="button" className="btn btn-danger btn-sm flex-shrink-0" onClick={handleDisable}>
                Disable
              </button>
            </div>
          </div>
        </div>
      )}
    </SectionCard>
  );
}
