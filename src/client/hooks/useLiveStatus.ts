import { useEffect, useState } from 'react';
import type { LiveSystemStatus } from '../../shared/types.js';
import { getStatus } from '../api/client.js';

const RECONNECT_MS = 3000;

/**
 * Subscribes to the `/api/events` SSE stream with automatic reconnect and
 * seeds the first snapshot from `GET /api/status`. Returns `null` until the
 * first frame arrives (or forever, when no backend is reachable).
 */
export function useLiveStatus(): LiveSystemStatus | null {
  const [status, setStatus] = useState<LiveSystemStatus | null>(null);

  useEffect(() => {
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = (): void => {
      if (typeof EventSource === 'undefined') return;
      source = new EventSource('/api/events');
      source.onmessage = (event: MessageEvent) => {
        try {
          setStatus(JSON.parse(event.data as string) as LiveSystemStatus);
        } catch {
          // Ignore malformed frames; the next snapshot re-syncs the strip.
        }
      };
      source.onerror = () => {
        source?.close();
        source = null;
        if (!disposed) reconnectTimer = setTimeout(connect, RECONNECT_MS);
      };
    };

    void getStatus().then(
      (snapshot) => {
        if (!disposed) setStatus(snapshot);
      },
      () => undefined,
    );
    connect();

    return () => {
      disposed = true;
      source?.close();
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    };
  }, []);

  return status;
}
