'use client';

import * as React from 'react';
import { Sun, Moon, MonitorSmartphone, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTheme } from './ThemeProvider';
import type { Theme } from '@/lib/theme';

const OPTIONS: { key: Theme; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'light', label: 'Light', icon: Sun },
  { key: 'dark', label: 'Dark', icon: Moon },
  { key: 'system', label: 'System', icon: MonitorSmartphone },
];

/**
 * The theme control, in two shapes.
 *
 * `variant="switch"` is a single button that flips light and dark -- one click,
 * which is what somebody wants nine times out of ten. `variant="menu"` offers
 * the third option, following the system, which a single button cannot express.
 *
 * Both render a fixed-size placeholder until the provider reports `ready`. The
 * server does not know which theme the browser will choose, so rendering a sun
 * or a moon during SSR would be a hydration mismatch; an empty box of the right
 * size keeps the layout still and settles on the first client paint.
 */
export function ThemeToggle({
  variant = 'switch',
  className,
  tone = 'surface',
}: {
  variant?: 'switch' | 'menu';
  className?: string;
  /** 'sidebar' inverts it for use on the dark navy chrome. */
  tone?: 'surface' | 'sidebar';
}) {
  const { theme, resolved, setTheme, toggle, ready } = useTheme();
  const [open, setOpen] = React.useState(false);
  const wrapper = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const base =
    tone === 'sidebar'
      ? 'text-sidebar-foreground/80 hover:bg-sidebar-hover hover:text-white'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground';

  if (variant === 'switch') {
    return (
      <button
        type="button"
        onClick={toggle}
        /* Named for what it does next, not for what it is: a screen reader
           user needs the action, and the current theme is in aria-pressed. */
        aria-label={resolved === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'}
        aria-pressed={ready ? resolved === 'dark' : undefined}
        title={resolved === 'dark' ? 'Light theme' : 'Dark theme'}
        className={cn(
          'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors',
          base,
          className,
        )}
      >
        {ready ? (
          resolved === 'dark' ? (
            <Sun className="h-[18px] w-[18px]" aria-hidden />
          ) : (
            <Moon className="h-[18px] w-[18px]" aria-hidden />
          )
        ) : (
          <span className="h-[18px] w-[18px]" aria-hidden />
        )}
      </button>
    );
  }

  const Current = OPTIONS.find((o) => o.key === theme)?.icon ?? MonitorSmartphone;

  return (
    <div ref={wrapper} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn(
          'inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors',
          base,
        )}
      >
        {ready ? <Current className="h-[18px] w-[18px]" aria-hidden /> : <span className="h-[18px] w-[18px]" />}
        <span className="hidden sm:inline">Theme</span>
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Theme"
          className="absolute right-0 z-40 mt-1 w-40 animate-fade-in overflow-hidden rounded-lg border border-border bg-surface p-1 shadow-raised"
        >
          {OPTIONS.map((option) => {
            const Icon = option.icon;
            const active = option.key === theme;
            return (
              <button
                key={option.key}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  setTheme(option.key);
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors',
                  active
                    ? 'bg-hover font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="flex-1 text-left">{option.label}</span>
                {active ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
