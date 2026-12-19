import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AssetIntelligence,
  MeshSnapshot,
  WaterfallEvent,
  WebhookDelivery,
  WsMessage,
} from '../../shared/types';
import { getOperatorToken, adminFetch } from '../utils/adminAuth';

export interface MeshSocketState {
  snapshot: MeshSnapshot | null;
  waterfall: WaterfallEvent[];
  latestAsset: AssetIntelligence | null;
  latestDelivery: WebhookDelivery | null;
  connected: boolean;
  error: string | null;
  refreshSnapshot: () => Promise<void>;
}

export function useMeshSocket(enabled = true): MeshSocketState {
  const [snapshot, setSnapshot] = useState<MeshSnapshot | null>(null);
  const [waterfall, setWaterfall] = useState<WaterfallEvent[]>([]);
  const [latestAsset, setLatestAsset] = useState<AssetIntelligence | null>(null);
  const [latestDelivery, setLatestDelivery] = useState<WebhookDelivery | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const refreshSnapshot = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/snapshot');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MeshSnapshot;
      if (!mountedRef.current) return;
      setSnapshot(data);
      setWaterfall(data.waterfall || []);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to reach mesh server');
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    mountedRef.current = true;
    void refreshSnapshot();

    const connect = () => {
      if (!mountedRef.current) return;
      const token = getOperatorToken();
      if (!token) {
        setConnected(false);
        return;
      }
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws/mesh`;
      try {
        const ws = new WebSocket(url, ['solmesh-op', token]);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!mountedRef.current) return;
          setConnected(true);
          setError(null);
        };

        ws.onmessage = (event) => {
          if (!mountedRef.current) return;
          try {
            const msg = JSON.parse(String(event.data)) as WsMessage;
            if (msg.type === 'snapshot') {
              setSnapshot(msg.data);
              setWaterfall((prev) => (prev.length === 0 ? msg.data.waterfall : prev));
            } else if (msg.type === 'waterfall') {
              setWaterfall((prev) => {
                if (prev.some((e) => e.id === msg.data.id)) return prev;
                return [msg.data, ...prev].slice(0, 80);
              });
            } else if (msg.type === 'asset') {
              setLatestAsset(msg.data);
            } else if (msg.type === 'webhook_delivery') {
              setLatestDelivery(msg.data);
            } else if (msg.type === 'pump_status') {
              setSnapshot((prev) =>
                prev
                  ? {
                      ...prev,
                      pumpStreamStatus: msg.data.status,
                      pumpEventsReceived: msg.data.eventsReceived,
                    }
                  : prev
              );
            }
          } catch {
            // Ignore malformed WS frame
          }
        };

        ws.onclose = () => {
          wsRef.current = null;
          if (!mountedRef.current) return;
          setConnected(false);
          reconnectTimerRef.current = window.setTimeout(connect, 3000);
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch {
        setConnected(false);
      }
    };

    connect();

    return () => {
      mountedRef.current = false;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [enabled, refreshSnapshot]);

  return {
    snapshot,
    waterfall,
    latestAsset,
    latestDelivery,
    connected,
    error,
    refreshSnapshot,
  };
}
