import type { Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import type {
  AssetIntelligence,
  MeshSnapshot,
  WaterfallEvent,
  WebhookDelivery,
  WsMessage,
} from '../../shared/types';

export interface SseClient {
  id: string;
  res: Response;
  minScore: number;
  mintRevokedOnly: boolean;
  freezeRevokedOnly: boolean;
  tenantId: string;
}

export class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private sseClients = new Map<string, SseClient>();
  private getInitialSnapshot: () => Promise<MeshSnapshot>;

  constructor(getInitialSnapshot: () => Promise<MeshSnapshot>) {
    this.getInitialSnapshot = getInitialSnapshot;
  }

  attach(server: Server, verifyOperatorToken?: (token: string | undefined) => boolean): void {
    this.wss = new WebSocketServer({
      server,
      path: '/ws/mesh',
      handleProtocols: (protocols) => {
        if (protocols.has('solmesh-op')) return 'solmesh-op';
        return false;
      },
      verifyClient: verifyOperatorToken
        ? (info, cb) => {
            const rawProto = String(info.req.headers['sec-websocket-protocol'] || '');
            const parts = rawProto.split(',').map((p) => p.trim());
            const token = parts.find((p) => p.startsWith('op_'));
            if (!verifyOperatorToken(token)) {
              return cb(false, 401, 'Operator authentication required');
            }
            return cb(true);
          }
        : undefined,
    });
    this.wss.on('connection', async (socket) => {
      try {
        const snap = await this.getInitialSnapshot();
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'snapshot', data: snap } satisfies WsMessage));
        }
      } catch {
        // Keep socket alive even if initial snapshot fails
      }
      socket.on('error', () => {
        // Prevent uncaught socket error crash
      });
    });
  }

  broadcast(msg: WsMessage): void {
    if (!this.wss) return;
    const raw = JSON.stringify(msg);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  }

  broadcastSnapshot(snapshot: MeshSnapshot): void {
    this.broadcast({ type: 'snapshot', data: snapshot });
  }

  broadcastWaterfall(ev: WaterfallEvent): void {
    this.broadcast({ type: 'waterfall', data: ev });
  }

  broadcastWebhookDelivery(d: WebhookDelivery): void {
    this.broadcast({ type: 'webhook_delivery', data: d });
  }

  broadcastPumpStatus(status: MeshSnapshot['pumpStreamStatus'], eventsReceived: number): void {
    this.broadcast({ type: 'pump_status', data: { status, eventsReceived } });
  }

  broadcastAsset(asset: AssetIntelligence): void {
    this.broadcast({ type: 'asset', data: asset });
    // Fan out to matching SSE customer stream clients
    const payload = `event: asset_intelligence\ndata: ${JSON.stringify({
      chain_id: asset.chain_id,
      asset_id: asset.asset_id,
      symbol: asset.symbol,
      composite_score: asset.composite_score,
      mint_authority_revoked: asset.mint_authority_revoked,
      freeze_authority_revoked: asset.freeze_authority_revoked,
      top10_holder_pct: asset.top10_holder_pct,
      bonding_curve_pct: asset.bonding_curve_pct,
      deployer_risk_tier: asset.deployer_risk_tier,
      risk_flags: asset.score_breakdown.riskFlags,
      slot_indexed: asset.slot_indexed,
      updated_at_ms: asset.updated_at_ms,
    })}\n\n`;

    for (const client of this.sseClients.values()) {
      if (asset.composite_score < client.minScore) continue;
      if (client.mintRevokedOnly && !asset.mint_authority_revoked) continue;
      if (client.freezeRevokedOnly && !asset.freeze_authority_revoked) continue;
      try {
        client.res.write(payload);
      } catch {
        this.sseClients.delete(client.id);
      }
    }
  }

  addSseClient(client: SseClient): void {
    this.sseClients.set(client.id, client);
  }

  removeSseClient(id: string): void {
    this.sseClients.delete(id);
  }

  getSseClientCount(): number {
    return this.sseClients.size;
  }

  close(): void {
    for (const c of this.sseClients.values()) {
      try {
        c.res.end();
      } catch {
        // Ignore
      }
    }
    this.sseClients.clear();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }
}
