'use client';

import * as React from 'react';
import { InvoiceDocument } from '@/features/invoice/InvoiceDocument';
import { PAGE } from '@/features/invoice/template-geometry';
import type { InvoiceRenderModel } from '@/features/invoice/types';

/**
 * Renders the invoice at its true A4 size and scales it to fit the available
 * width.
 *
 * Scaling happens with a CSS transform on a wrapper, never by changing the
 * document's own measurements: the template must stay at exactly 595 x 842.5 pt
 * so that what is on screen is what the PDF will contain.
 */
export function InvoicePreview({
  model,
  maxScale = 1,
  className,
}: {
  model: InvoiceRenderModel;
  maxScale?: number;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(0.6);
  const [height, setHeight] = React.useState(0);

  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      const available = el.clientWidth;
      // 1 pt = 96/72 CSS px.
      const pageWidthPx = PAGE.width * (96 / 72);
      const next = Math.min(maxScale, available / pageWidthPx);
      setScale(next > 0 ? next : 0.1);

      const doc = el.querySelector('.mtc-invoice-document') as HTMLElement | null;
      if (doc) setHeight(doc.offsetHeight * (next > 0 ? next : 0.1));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [maxScale, model]);

  return (
    /**
     * min-w-0 and the hidden overflow matter more than they look: the document
     * inside is a fixed 595pt wide and is only shrunk by a CSS transform, which
     * does not change its layout size. Without clamping here, the true width
     * leaks out and stretches whatever column the preview sits in -- which is
     * exactly what happened at every width below 1280px.
     */
    <div ref={containerRef} className={`w-full min-w-0 max-w-full overflow-hidden ${className ?? ''}`}>
      <div style={{ height: height || undefined, overflow: 'hidden', width: '100%' }}>
        <div className="invoice-scaler" style={{ transform: `scale(${scale})` }}>
          <InvoiceDocument model={model} />
        </div>
      </div>
    </div>
  );
}
