import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Lock, ShieldCheck, Sparkles } from 'lucide-react';

interface Props {
  onAuthenticated: (token: string) => void;
  onBackToDocs: () => void;
}

export const OperatorAuthGate: React.FC<Props> = ({ onAuthenticated, onBackToDocs }) => {
  const [loading, setLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [source, setSource] = useState<'ENV' | 'CLAIMED' | 'UNSET'>('UNSET');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/public/auth/status')
      .then((r) => r.json())
      .then((d) => {
        if (!active) return;
        setSetupRequired(Boolean(d.setupRequired));
        setSource(d.source || 'UNSET');
      })
      .catch(() => {
        if (active) setError('Unable to reach authentication status endpoint.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setupRequired && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (setupRequired && password.length < 10) {
      setError('Choose a password with at least 10 characters.');
      return;
    }
    setBusy(true);
    try {
      const endpoint = setupRequired ? '/api/public/auth/setup' : '/api/public/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok || !json.token) {
        setError(json.message || 'Sign-in failed.');
        return;
      }
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(json.token);
    } catch {
      setError('Network error while authenticating.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-6 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <img
              src="/src/assets/images/solmesh_kawaii_mascot_1797696118802.jpg"
              alt="SOL-MESH mascot"
              className="w-10 h-10 rounded-2xl object-cover border-2 border-[#F9C6DC]"
            />
            <div>
              <div className="flex items-center gap-1">
                <span className="font-display text-lg font-bold bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] bg-clip-text text-transparent">
                  SOL-MESH
                </span>
                <Sparkles className="w-3.5 h-3.5 text-[#F472B6]" />
              </div>
              <div className="text-[11px] font-semibold text-[#7C5D8C]">
                Operator Console Access
              </div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFEBF4] border border-[#F9C6DC] text-[10px] font-bold text-[#DB2777]">
            <Lock className="w-3 h-3" />
            Protected
          </span>
        </div>

        {loading ? (
          <div className="text-xs text-[#6B527A] py-6 text-center">Checking operator status…</div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] p-3 text-xs text-[#0369A1] space-y-1">
              {setupRequired ? (
                <>
                  <div className="font-bold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" />
                    First-Run Operator Setup
                  </div>
                  <p className="text-[#4B315E]">
                    No <span className="font-mono">OPERATOR_ADMIN_PASSWORD</span> env secret is set yet. Claim a strong password (10+ chars) now to lock the console. Setting the env secret later will always override it.
                  </p>
                </>
              ) : (
                <div className="flex items-center gap-1.5 font-semibold">
                  <KeyRound className="w-4 h-4" />
                  Sign in to access RPC pool, vault, tenants &amp; P&amp;L ({source === 'ENV' ? 'Env Secret' : 'Claimed Password'}).
                </div>
              )}
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[#6B527A]">
                {setupRequired ? 'Create Operator Password' : 'Operator Password'}
              </span>
              <input
                type="password"
                autoComplete={setupRequired ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter at least 10 characters"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                required
              />
            </label>

            {setupRequired && (
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#6B527A]">Confirm Password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat password"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                  required
                />
              </label>
            )}

            {error && (
              <div className="rounded-lg bg-[#FFE4EF] border border-[#FDA4C4] px-3 py-2 text-xs font-semibold text-[#BE123C]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
            >
              <Lock className="w-3.5 h-3.5" />
              {busy
                ? 'Verifying…'
                : setupRequired
                ? 'Claim & Unlock Console'
                : 'Unlock Operator Console'}
            </button>
          </form>
        )}

        <button
          type="button"
          onClick={onBackToDocs}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6B527A] hover:text-[#DB2777] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Public API Docs
        </button>
      </div>
    </div>
  );
};
