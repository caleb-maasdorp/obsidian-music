import { Check, CircleAlert, Info, X } from 'lucide-react';
import { useStore } from '../store';
import { cx } from '../utils/format';

export function Toast() {
  const toast = useStore((state) => state.toast);
  const dismiss = useStore((state) => state.dismissToast);
  const pendingUndoTrack = useStore((state) => state.pendingUndoTrack);
  const undoDismiss = useStore((state) => state.undoDismiss);

  if (!toast) return null;

  const Icon = toast.kind === 'success' ? Check : toast.kind === 'error' ? CircleAlert : Info;

  return (
    <div
      className="toast flex items-start gap-2.5 px-4 py-3 text-[13px] font-medium leading-snug"
      role="status"
      aria-live="polite"
    >
      <span
        className={cx(
          'mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full',
          toast.kind === 'success'
            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
            : toast.kind === 'error'
              ? 'bg-red-400/15 text-red-300'
              : 'bg-[var(--surface-3)] text-[var(--text-muted)]',
        )}
      >
        <Icon size={13} strokeWidth={2.6} />
      </span>
      <span className="min-w-0 flex-1 break-words">{toast.message}</span>
      {pendingUndoTrack && (
        <button
          type="button"
          onClick={() => undoDismiss(pendingUndoTrack)}
          aria-label="Hide all by artist"
          className="-mr-1 mt-0.5 flex-shrink-0 rounded-lg p-0.5 text-[var(--text-faint)] transition-colors hover:text-[var(--text)]"
        >
          <X size={15} />
          <span className="ml-1 text-[10px]">Hide all</span>
        </button>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss notification"
        className="-mr-1 mt-0.5 flex-shrink-0 rounded-lg p-0.5 text-[var(--text-faint)] transition-colors hover:text-[var(--text)]"
      >
        <X size={15} />
      </button>
    </div>
  );
}
