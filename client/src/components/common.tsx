import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Music } from 'lucide-react';
import type { SourceAdapterType } from '../types';
import { cx, sourceLabel } from '../utils/format';

/** Cover image with graceful fallback to a dark gradient + Lucide icon. */
export function Cover({
  src,
  alt,
  className,
  rounded = 'rounded-xl',
}: {
  src?: string;
  alt: string;
  className?: string;
  rounded?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);

  const hasSource = !!src && !failed;
  return (
    <div
      className={cx(
        'flex-shrink-0',
        rounded,
        className,
        hasSource ? 'bg-black/30 object-cover' : 'flex items-center justify-center bg-black/50',
      )}
    >
      {hasSource ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          draggable={false}
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center rounded-[inherit]"
          style={{ background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)' }}
        >
          <Music
            size={24}
            className="h-6 w-6 text-white/60"
            style={{ width: '1.25rem', height: '1.25rem' }}
          />
        </div>
      )}
    </div>
  );
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: string;
  active?: boolean;
  small?: boolean;
  children: ReactNode;
}

export function IconButton({ label, active, small, children, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cx(
        'icon-btn hover:bg-white/[0.06] transition-colors duration-150',
        small && 'icon-btn-sm',
        active && 'active',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Animated three-bar indicator shown on the playing track. */
export function EqBars() {
  return (
    <span className="eq-bars" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

export function SourceBadge({ source, className }: { source: SourceAdapterType; className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-full border border-[color:var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]',
        className,
      )}
    >
      {sourceLabel(source)}
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  icon,
  actions,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-3">
          {icon ? (
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              {icon}
            </span>
          ) : null}
          <h1 className="truncate text-2xl font-bold tracking-tight sm:text-[28px]">{title}</h1>
        </div>
        {subtitle ? (
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-muted)]">{subtitle}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function SectionCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={cx('card p-5 sm:p-6', className)}>{children}</section>;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-[var(--accent-soft)] text-[var(--accent)]">
        {icon}
      </span>
      <h2 className="mt-1 text-lg font-bold tracking-tight">{title}</h2>
      <p className="max-w-md text-sm leading-relaxed text-[var(--text-muted)]">{description}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
