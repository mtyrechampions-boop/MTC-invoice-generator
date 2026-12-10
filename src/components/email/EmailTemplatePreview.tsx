'use client';

import * as React from 'react';
import { Monitor, Tablet, Smartphone } from 'lucide-react';
import { Alert } from '@/components/ui';

/**
 * The invoice e-mail, as it will arrive, at three widths.
 *
 * THE HTML IS THE REAL TEMPLATE
 * =============================
 *
 * It is rendered on the server by the same `renderInvoiceEmail` that produces
 * what customers receive, from the same fictional sample figures the test
 * e-mail uses, and handed here as a string. There is no second "preview"
 * design: a preview that is drawn by different code tells you how the preview
 * looks, which is of no use to anybody.
 *
 * It is shown in an iframe, and the iframe is sandboxed. The document is
 * e-mail HTML -- tables, inline styles, an image from our own origin -- and it
 * is rendered rather than parsed, so it must not be able to run a script or
 * navigate the dashboard. `sandbox` with no allow-* tokens denies scripts,
 * forms, popups and top-level navigation, which leaves exactly the capability a
 * preview needs: layout.
 *
 * WIDTHS, NOT DEVICES
 *
 * The three buttons set the width of the frame, because width is the only thing
 * that changes how this template lays out. The heights are generous so the whole
 * message is visible without a nested scrollbar at desktop and tablet.
 */

const DEVICES = [
  { id: 'desktop', label: 'Desktop', width: 760, icon: Monitor, note: '760px — a desktop mail client' },
  { id: 'tablet', label: 'Tablet', width: 600, icon: Tablet, note: '600px — a tablet in portrait' },
  { id: 'mobile', label: 'Mobile', width: 375, icon: Smartphone, note: '375px — a phone' },
] as const;

type DeviceId = (typeof DEVICES)[number]['id'];

export function EmailTemplatePreview({
  html,
  subject,
  text,
  figureSummary,
}: {
  html: string;
  subject: string;
  text: string;
  figureSummary: string;
}) {
  const [device, setDevice] = React.useState<DeviceId>('desktop');
  const [showText, setShowText] = React.useState(false);
  const current = DEVICES.find((d) => d.id === device) ?? DEVICES[0];

  return (
    <div className="space-y-4 px-5 py-4">
      <Alert tone="info">
        <p className="font-semibold">This is the template customers receive.</p>
        <p className="mt-1">
          It is rendered by the same code that sends real invoices, using fictional sample details
          ({figureSummary}). A browser can only approximate an email client, so Gmail, Outlook and
          Apple Mail may differ in small ways — send a test email to check a specific client.
        </p>
      </Alert>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Preview width"
          className="inline-flex rounded-md border border-border bg-surface p-0.5"
        >
          {DEVICES.map((d) => {
            const Icon = d.icon;
            const active = d.id === device;
            return (
              <button
                key={d.id}
                type="button"
                aria-pressed={active}
                onClick={() => setDevice(d.id)}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-hover hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {d.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setShowText((v) => !v)}
          className="rounded-md px-2 py-1 text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {showText ? 'Show the HTML version' : 'Show the plain-text version'}
        </button>
      </div>

      <div className="rounded-md border border-border bg-muted/40 p-3">
        <p className="mb-2 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">Subject:</span> {subject}
          <span className="mx-2" aria-hidden="true">
            ·
          </span>
          {current.note}
        </p>

        {showText ? (
          <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap rounded border border-border bg-card p-4 text-xs leading-relaxed text-foreground">
            {text}
          </pre>
        ) : (
          /*
            The frame is capped at the container width so the preview itself
            never causes the page to scroll sideways: at 375px it is narrower
            than the panel, and at 760px on a phone it is the panel that wins.
          */
          <div className="overflow-x-auto">
            <iframe
              title={`Invoice email preview at ${current.width} pixels`}
              srcDoc={html}
              sandbox=""
              className="block rounded border border-border bg-white"
              style={{
                width: `${current.width}px`,
                maxWidth: '100%',
                height: device === 'mobile' ? '620px' : '700px',
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
