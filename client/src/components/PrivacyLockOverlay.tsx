import { useEffect, useRef, useState } from 'react';
import { Delete, Lock, ShieldCheck } from 'lucide-react';
import { getPrivacyLockLength, verifyPasscode, type PasscodeLength } from '../utils/privacyLock';
import { cx } from '../utils/format';

/**
 * Full-screen passcode lock shown on startup and whenever the app returns
 * from the background while the privacy lock is enabled.
 */
export function PrivacyLockOverlay({ onUnlock }: { onUnlock: () => void }) {
  const [length, setLength] = useState<PasscodeLength>(() => getPrivacyLockLength());
  const [pin, setPin] = useState('');
  const [error, setError] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setLength(getPrivacyLockLength());
    const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, []);

  const tryUnlock = (candidate: string) => {
    if (verifyPasscode(candidate)) {
      setPin('');
      setError(false);
      onUnlock();
      return;
    }
    setError(true);
    setAttempts((value) => value + 1);
    setPin('');
    if (navigator.vibrate) navigator.vibrate(80);
    window.setTimeout(() => inputRef.current?.focus(), 40);
  };

  const handleChange = (value: string) => {
    const digits = value.replace(/\D+/g, '').slice(0, length);
    setError(false);
    setPin(digits);
    if (digits.length === length) {
      window.setTimeout(() => tryUnlock(digits), 90);
    }
  };

  const handleKey = (key: string) => {
    inputRef.current?.focus();
    if (key === 'backspace') {
      setError(false);
      setPin((value) => value.slice(0, -1));
      return;
    }
    if (!/^\d$/.test(key)) return;
    setError(false);
    setPin((value) => {
      const next = `${value}${key}`.slice(0, length);
      if (next.length === length) window.setTimeout(() => tryUnlock(next), 90);
      return next;
    });
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-[#09090b] px-6 text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Obsidian Music is locked"
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{
          background:
            'radial-gradient(circle at 50% 18%, rgba(16,185,129,0.18), transparent 46%), radial-gradient(circle at 50% 100%, rgba(16,185,129,0.08), transparent 55%)',
        }}
      />

      <div className="relative flex w-full max-w-sm flex-col items-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-3xl border border-white/10 bg-white/[0.04] text-emerald-400 shadow-2xl">
          <Lock size={28} />
        </span>
        <h1 className="mt-5 text-xl font-bold tracking-tight">Obsidian Music</h1>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-zinc-400">
          <ShieldCheck size={13} className="text-emerald-400" /> Enter your {length}-digit passcode to unlock
        </p>

        <input
          ref={inputRef}
          value={pin}
          onChange={(event) => handleChange(event.target.value)}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label="Passcode"
          className="pointer-events-none absolute h-px w-px opacity-0"
        />

        <div className="mt-7 flex items-center gap-3" aria-hidden="true">
          {Array.from({ length }, (_, index) => (
            <span
              key={index}
              className={cx(
                'h-3.5 w-3.5 rounded-full border transition-all duration-150',
                error
                  ? 'border-red-400/70 bg-red-400/20'
                  : index < pin.length
                    ? 'scale-110 border-emerald-400 bg-emerald-400'
                    : 'border-white/25 bg-transparent',
              )}
            />
          ))}
        </div>
        <p
          className={cx(
            'mt-3 h-4 text-xs font-medium',
            error ? 'text-red-300' : 'text-transparent',
          )}
          role="status"
          aria-live="polite"
        >
          {error ? `Incorrect passcode${attempts > 1 ? ` (${attempts} tries)` : ''}. Try again.` : '.'}
        </p>

        <div className="mt-5 grid w-full max-w-[260px] grid-cols-3 gap-3">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => handleKey(key)}
              className="h-16 rounded-2xl border border-white/10 bg-white/[0.04] text-xl font-semibold transition-colors active:bg-white/[0.12] hover:bg-white/[0.08]"
            >
              {key}
            </button>
          ))}
          <span aria-hidden="true" />
          <button
            type="button"
            onClick={() => handleKey('0')}
            className="h-16 rounded-2xl border border-white/10 bg-white/[0.04] text-xl font-semibold transition-colors active:bg-white/[0.12] hover:bg-white/[0.08]"
          >
            0
          </button>
          <button
            type="button"
            aria-label="Delete digit"
            onClick={() => handleKey('backspace')}
            className="flex h-16 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.02] text-zinc-300 transition-colors active:bg-white/[0.12] hover:bg-white/[0.06]"
          >
            <Delete size={20} />
          </button>
        </div>

        <p className="mt-6 text-center text-[11px] leading-relaxed text-zinc-500">
          Your passcode is stored only on this device as a salted hash.
        </p>
      </div>
    </div>
  );
}
