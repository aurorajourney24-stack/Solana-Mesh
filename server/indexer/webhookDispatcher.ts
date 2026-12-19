import crypto from 'node:crypto';
import type { AssetIntelligence, WebhookDelivery } from '../../shared/types';
import {
  hmacSha256Hex,
  sanitizeErrorMessage,
  validateExternalHttpUrl,
} from '../security/crypto';
import { decryptRecordWithMasterKey } from '../security/vault';
import type { StorageRepository, StoredWebhookSubscription } from '../storage/repository';

export class WebhookDispatcher {
  private repo: StorageRepository;
  private recentDispatchKeys = new Set<string>();
  private onDelivery?: (delivery: WebhookDelivery) => void;

  constructor(repo: StorageRepository, onDelivery?: (delivery: WebhookDelivery) => void) {
    this.repo = repo;
    this.onDelivery = onDelivery;
  }

  matchesFilter(sub: StoredWebhookSubscription, asset: AssetIntelligence): boolean {
    if (!sub.is_active) return false;
    if (sub.chain_id && sub.chain_id !== 'all' && sub.chain_id !== asset.chain_id) return false;
    if (
      sub.asset_watchlist.length > 0 &&
      !sub.asset_watchlist.includes(asset.asset_id)
    ) {
      return false;
    }
    if (asset.composite_score < sub.min_composite_score) return false;
    if (sub.require_mint_revoked && !asset.mint_authority_revoked) return false;
    if (sub.require_freeze_revoked && !asset.freeze_authority_revoked) return false;
    if (asset.top10_holder_pct > sub.max_top10_pct) return false;
    return true;
  }

  async dispatchAssetEvent(
    eventType: string,
    asset: AssetIntelligence
  ): Promise<WebhookDelivery[]> {
    const subs = await this.repo.listWebhookSubscriptions();
    const matched = subs.filter((s) => this.matchesFilter(s, asset));
    const results: WebhookDelivery[] = [];

    for (const sub of matched) {
      const dedupKey = `${sub.id}:${asset.asset_id}:${asset.slot_indexed}:${eventType}`;
      if (this.recentDispatchKeys.has(dedupKey)) continue;
      this.recentDispatchKeys.add(dedupKey);
      if (this.recentDispatchKeys.size > 5000) {
        const first = this.recentDispatchKeys.values().next().value;
        if (first) this.recentDispatchKeys.delete(first);
      }
      const delivery = await this.sendSingleWebhook(sub, eventType, asset);
      results.push(delivery);
    }
    return results;
  }

  async sendSingleWebhook(
    sub: StoredWebhookSubscription,
    eventType: string,
    asset: Partial<AssetIntelligence> & { asset_id: string }
  ): Promise<WebhookDelivery> {
    const check = validateExternalHttpUrl(sub.target_url);
    const body = JSON.stringify({
      event: eventType,
      chain_id: sub.chain_id || 'solana',
      timestamp_ms: Date.now(),
      data: asset,
    });

    let secret = '';
    try {
      secret = decryptRecordWithMasterKey(sub.signing_secret_encrypted);
    } catch {
      secret = '';
    }
    const sigHex = hmacSha256Hex(secret || 'unavailable', body);
    const sigHeader = `sha256=${sigHex}`;

    if (!check.ok) {
      const blockedDelivery: WebhookDelivery = {
        id: `whd_${crypto.randomUUID().slice(0, 10)}`,
        subscription_id: sub.id,
        target_url: sub.target_url,
        event_type: eventType,
        asset_id: asset.asset_id,
        status_code: null,
        success: false,
        attempts: 1,
        latency_ms: 0,
        signature_header: sigHeader,
        response_snippet: check.error,
        timestamp_ms: Date.now(),
      };
      await this.repo.insertWebhookDelivery(blockedDelivery);
      this.onDelivery?.(blockedDelivery);
      return blockedDelivery;
    }

    let attempts = 0;
    let statusCode: number | null = null;
    let success = false;
    let snippet = '';
    const started = Date.now();

    while (attempts < 2 && !success) {
      attempts += 1;
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 5000);
      try {
        const res = await fetch(check.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-SolMesh-Event': eventType,
            'X-SolMesh-Signature': sigHeader,
            'User-Agent': 'SOL-MESH-Webhook/1.0',
          },
          body,
          signal: ac.signal,
        });
        statusCode = res.status;
        success = res.ok;
        snippet = (await res.text().catch(() => '')).slice(0, 160);
      } catch (err) {
        snippet = sanitizeErrorMessage(err);
      } finally {
        clearTimeout(t);
      }
      if (!success && attempts < 2) {
        await new Promise((r) => setTimeout(r, 300));
      }
    }

    const delivery: WebhookDelivery = {
      id: `whd_${crypto.randomUUID().slice(0, 10)}`,
      subscription_id: sub.id,
      target_url: sub.target_url,
      event_type: eventType,
      asset_id: asset.asset_id,
      status_code: statusCode,
      success,
      attempts,
      latency_ms: Date.now() - started,
      signature_header: sigHeader,
      response_snippet: snippet || (success ? 'OK' : 'Delivery failed'),
      timestamp_ms: Date.now(),
    };

    await this.repo.insertWebhookDelivery(delivery);
    this.onDelivery?.(delivery);
    return delivery;
  }
}
