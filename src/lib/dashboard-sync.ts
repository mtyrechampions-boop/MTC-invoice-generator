'use client';

import * as React from 'react';

const CHANNEL_NAME = 'mtc-dashboard-sync';
const STORAGE_KEY = 'mtc-dashboard-sync-at';

export type SyncReason = 'historical-import' | 'historical-update' | 'historical-delete';

/**
 * Notify any open Dashboard or Invoice History view that historical archive
 * data changed so it refreshes immediately without a full page reload.
 */
export function notifyDashboardAndHistoryChanged(reason: SyncReason): void {
  if (typeof window === 'undefined') return;
  const payload = JSON.stringify({ reason, at: Date.now() });
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Ignore storage/channel sandbox restrictions cleanly.
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, payload);
  } catch {
    // Ignore private mode quota errors.
  }
}

export function useDashboardAndHistorySync(onSync: () => void): void {
  const cbRef = React.useRef(onSync);
  cbRef.current = onSync;

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    let ch: BroadcastChannel | null = null;
    try {
      if ('BroadcastChannel' in window) {
        ch = new BroadcastChannel(CHANNEL_NAME);
        ch.onmessage = () => cbRef.current();
      }
    } catch {
      ch = null;
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) cbRef.current();
    };
    window.addEventListener('storage', onStorage);

    return () => {
      window.removeEventListener('storage', onStorage);
      if (ch) ch.close();
    };
  }, []);
}
