'use client';

import { useRouter } from 'next/navigation';
import { useDashboardAndHistorySync } from '@/lib/dashboard-sync';

export function HistorySyncBridge() {
  const router = useRouter();
  useDashboardAndHistorySync(() => {
    router.refresh();
  });
  return null;
}
