import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { Cloud, CloudUpload, Database, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ApiTenant, AssetIntelligence, MeshSnapshot } from '../../shared/types';
import type { AssetOverrideRecord } from '../../shared/auditTypes';
import { auth, db, googleProvider } from '../firebase';
import { adminFetch } from '../utils/adminAuth';
import { handleFirestoreError, OperationType } from '../utils/firestoreErrors';

interface Props {
  snapshot: MeshSnapshot | null;
}

interface CloudCounts {
  tenants: number;
  assets: number;
  overrides: number;
  hasRouterConfig: boolean;
}

const VALID_TIERS = new Set(['FREE', 'STARTER', 'FOUNDING_BETA', 'PRO', 'SCALE', 'ENTERPRISE']);
const VALID_RISKS = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN']);
const VALID_FLAGS = new Set(['VERIFIED', 'PINNED', 'WATCHLIST', 'FLAGGED_RISK', 'BLOCKED']);

export const FirestoreSyncPanel: React.FC<Props> = ({ snapshot }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [counts, setCounts] = useState<CloudCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const refreshCounts = async (uid: string) => {
    try {
      const [tenSnap, assetSnap, ovSnap, cfgSnap] = await Promise.all([
        getDocs(query(collection(db, 'solmesh_tenants'), where('ownerUid', '==', uid), limit(50))),
        getDocs(query(collection(db, 'solmesh_assets'), where('ownerUid', '==', uid), limit(50))),
        getDocs(query(collection(db, 'solmesh_overrides'), where('ownerUid', '==', uid), limit(50))),
        getDoc(doc(db, 'solmesh_router_config', 'default')),
      ]);
      setCounts({
        tenants: tenSnap.size,
        assets: assetSnap.size,
        overrides: ovSnap.size,
        hasRouterConfig: cfgSnap.exists(),
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.LIST, 'solmesh_*');
      } catch (wrapped) {
        setErrorMsg(
          wrapped instanceof Error && wrapped.message.includes('insufficient permissions')
            ? 'Signed-in Google account is not authorized as operator admin.'
            : 'Unable to read cloud backup counts.'
        );
      }
    }
  };

  useEffect(() => {
    if (!authReady || !user) {
      setCounts(null);
      return;
    }
    void refreshCounts(user.uid);
  }, [authReady, user]);

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
    }
  };

  const handleSyncToFirestore = async () => {
    if (!user || !snapshot) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const [tenRes, assetRes, ovRes] = await Promise.all([
        adminFetch('/api/admin/tenants'),
        adminFetch('/api/admin/assets'),
        adminFetch('/api/admin/audit/overrides'),
      ]);
      const tenJson = await tenRes.json();
      const assetJson = await assetRes.json();
      const ovJson = await ovRes.json();

      // 1. Router config
      const cfgRef = doc(db, 'solmesh_router_config', 'default');
      const cfgExisting = await getDoc(cfgRef);
      const rc = snapshot.routingConfig;
      const cfgPayload = {
        policy: rc.policy,
        maxSlotDrift: Math.min(100, Math.max(1, Number(rc.maxSlotDrift))),
        hedgeDelayMs: Math.min(2000, Math.max(40, Number(rc.hedgeDelayMs))),
        requestTimeoutMs: Math.min(15000, Math.max(500, Number(rc.requestTimeoutMs))),
        maxRetries: Math.min(5, Math.max(0, Number(rc.maxRetries))),
        slotPollIntervalMs: Math.min(30000, Math.max(2000, Number(rc.slotPollIntervalMs))),
        reconcileIntervalMin: Math.min(1440, Math.max(1, Number(rc.reconcileIntervalMin))),
        pumpDiscoveryEnabled: Boolean(rc.pumpDiscoveryEnabled),
        discoveryConcurrency: Math.min(16, Math.max(1, Number(rc.discoveryConcurrency))),
        updatedAt: serverTimestamp(),
      };
      if (cfgExisting.exists()) {
        await updateDoc(cfgRef, cfgPayload);
      } else {
        await setDoc(cfgRef, { ...cfgPayload, ownerUid: user.uid, createdAt: serverTimestamp() });
      }

      // 2. Non-secret tenants (bounded batch <= 25)
      const tenants: ApiTenant[] = (tenJson.tenants || []).slice(0, 25);
      for (const t of tenants) {
        const ref = doc(db, 'solmesh_tenants', t.id);
        const ex = await getDoc(ref);
        const safeTier = VALID_TIERS.has(t.tier) ? t.tier : 'STARTER';
        const payload = {
          name: String(t.name || 'Tenant').slice(0, 120),
          tier: safeTier,
          creditsRemaining: Math.max(0, Number(t.credits_remaining || 0)),
          creditsUsedMonth: Math.max(0, Number(t.credits_used_month || 0)),
          monthlyPriceUsd: Math.max(0, Number(t.monthly_price_usd || 0)),
          updatedAt: serverTimestamp(),
        };
        if (ex.exists()) {
          await updateDoc(ref, payload);
        } else {
          await setDoc(ref, {
            ...payload,
            tenantId: t.id,
            ownerUid: user.uid,
            createdAt: serverTimestamp(),
          });
        }
      }

      // 3. Top scored Option-A asset intelligence summaries (bounded <= 25)
      const assets: AssetIntelligence[] = (assetJson.data || []).slice(0, 25);
      for (const a of assets) {
        const ref = doc(db, 'solmesh_assets', a.asset_id);
        const ex = await getDoc(ref);
        const safeRisk = VALID_RISKS.has(a.deployer_risk_tier) ? a.deployer_risk_tier : 'UNKNOWN';
        const payload = {
          symbol: String(a.symbol || 'SPL').slice(0, 32),
          compositeScore: Math.min(100, Math.max(0, Number(a.composite_score || 0))),
          mintAuthorityRevoked: Boolean(a.mint_authority_revoked),
          freezeAuthorityRevoked: Boolean(a.freeze_authority_revoked),
          top10HolderPct: Math.min(100, Math.max(0, Number(a.top10_holder_pct || 0))),
          deployerRiskTier: safeRisk,
          slotIndexed: Math.max(0, Number(a.slot_indexed || 0)),
          updatedAt: serverTimestamp(),
        };
        if (ex.exists()) {
          await updateDoc(ref, payload);
        } else {
          await setDoc(ref, {
            ...payload,
            assetId: a.asset_id,
            ownerUid: user.uid,
            createdAt: serverTimestamp(),
          });
        }
      }

      // 4. Audit overrides (bounded <= 25)
      const overrides: AssetOverrideRecord[] = (ovJson.data || []).slice(0, 25);
      for (const o of overrides) {
        const ref = doc(db, 'solmesh_overrides', o.assetId);
        const ex = await getDoc(ref);
        const safeFlag = VALID_FLAGS.has(o.flag) ? o.flag : 'WATCHLIST';
        const payload = {
          flag: safeFlag,
          note: String(o.note || '').slice(0, 500),
          updatedAt: serverTimestamp(),
        };
        if (ex.exists()) {
          await updateDoc(ref, payload);
        } else {
          await setDoc(ref, {
            ...payload,
            assetId: o.assetId,
            ownerUid: user.uid,
            createdAt: serverTimestamp(),
          });
        }
      }

      await refreshCounts(user.uid);
      setStatusMsg(
        `Synced router config, ${tenants.length} tenant(s), ${assets.length} asset(s), and ${overrides.length} override(s) to Cloud Firestore.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, 'solmesh_*');
      } catch (wrapped) {
        setErrorMsg(
          wrapped instanceof Error && wrapped.message.includes('insufficient permissions')
            ? 'Write denied — confirm you are signed in with the verified operator Google account.'
            : 'Cloud sync failed. Check console for structured diagnostics.'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl bg-white border-2 border-[#BCE3FA] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#0284C7]" />
            <h3 className="font-display text-sm font-bold text-[#3A2449]">
              Cloud Persistence Backup (Firebase Firestore)
            </h3>
            <span className="px-2 py-0.5 rounded-md bg-[#F0F9FF] border border-[#7DD3FC] text-[10px] font-bold text-[#0369A1]">
              ACTIVE
            </span>
          </div>
          <p className="text-xs text-[#6B527A]">
            Saves non-secret tenant metadata, router policy, scored asset summaries, and overrides to Firestore Enterprise. Raw API keys and RPC secrets stay strictly server-side.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!user ? (
            <button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] text-white text-xs font-bold cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Sign in with Google to Sync
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSyncToFirestore()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#EC4899] hover:bg-[#DB2777] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                {busy ? 'Syncing…' : 'Sync Snapshot to Cloud'}
              </button>
              <button
                type="button"
                onClick={() => void refreshCounts(user.uid)}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-[#F0F9FF] border border-[#BCE3FA] text-[#0369A1] text-xs font-bold cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void signOut(auth)}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-[#6B527A] text-xs font-bold cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {user && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] p-3">
            <div className="text-[10px] font-bold uppercase text-[#6B527A]">Synced Tenants</div>
            <div className="font-mono text-lg font-bold text-[#3A2449]">{counts?.tenants ?? '—'}</div>
          </div>
          <div className="rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] p-3">
            <div className="text-[10px] font-bold uppercase text-[#6B527A]">Synced Assets</div>
            <div className="font-mono text-lg font-bold text-[#0284C7]">{counts?.assets ?? '—'}</div>
          </div>
          <div className="rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] p-3">
            <div className="text-[10px] font-bold uppercase text-[#6B527A]">Overrides</div>
            <div className="font-mono text-lg font-bold text-[#DB2777]">{counts?.overrides ?? '—'}</div>
          </div>
          <div className="rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] p-3">
            <div className="text-[10px] font-bold uppercase text-[#6B527A]">Router Policy</div>
            <div className="font-mono text-sm font-bold text-emerald-600 mt-1">
              {counts?.hasRouterConfig ? 'Backed Up' : 'Pending'}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#7C5D8C]">
        <Database className="w-3.5 h-3.5 text-[#0EA5E9]" />
        <span>
          Primary backend SQL database: <strong className="text-[#3A2449]">{snapshot?.persistenceMode || 'SQLITE_LOCAL'}</strong>{' '}
          {snapshot?.persistenceMode === 'POSTGRESQL'
            ? '(external PostgreSQL active via DATABASE_URL).'
            : '(always-on embedded SQLite WAL at ./data/solmesh.db). To switch to an external PostgreSQL server (Supabase/Neon/Cloud SQL), set DATABASE_URL in server secrets and restart.'}
        </span>
      </div>

      {statusMsg && (
        <div className="rounded-xl bg-[#DCFCE7] border border-[#86EFAC] px-3.5 py-2 text-xs font-semibold text-[#15803D]">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl bg-[#FFE4EF] border border-[#FDA4C4] px-3.5 py-2 text-xs font-semibold text-[#BE123C]">
          {errorMsg}
        </div>
      )}
    </section>
  );
};
