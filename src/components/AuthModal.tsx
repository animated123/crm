import React, { useState } from 'react';
import { X } from 'lucide-react';
import { loginWithCredentials, switchDemoRole } from '../lib/api.ts';
import type { UserAccount, UserRole } from '../../shared/types.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (user: UserAccount) => void;
}

const ROLE_OPTIONS: Array<{ role: UserRole; label: string; email: string; scope: string }> = [
  {
    role: 'Admin',
    label: 'Admin',
    email: 'admin@fieldgrid.io',
    scope: 'Full CRM, inventory, billing, webhooks, AMC & dispatch',
  },
  {
    role: 'Dispatcher',
    label: 'Dispatcher',
    email: 'dispatch@fieldgrid.io',
    scope: 'Ticketing, technician dispatch, SLA cutoffs & stock',
  },
  {
    role: 'Technician',
    label: 'Technician',
    email: 'sarah.tech@fieldgrid.io',
    scope: 'Assigned jobcards, checklists, parts issue & site sign-off',
  },
  {
    role: 'Client',
    label: 'Client',
    email: 'it-ops@meridianlogistics.co.ke',
    scope: 'Meridian Logistics portal: tickets, assets, quotes & invoices',
  },
];

export const AuthModal: React.FC<AuthModalProps> = ({ open, onClose, onAuthenticated }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  async function handleCredentialSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await loginWithCredentials(email, password);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleQuickSwitch(role: UserRole) {
    setError(null);
    setLoading(true);
    try {
      const res = await switchDemoRole(role);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role switch failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Account &amp; Role Access
            </h2>
            <p className="text-xs text-slate-500">
              Switch workspace roles or authenticate with account credentials
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-6 p-6">
          <div>
            <div className="mb-2.5 text-xs font-medium text-slate-500">
              Instant Role Switcher (Server-Verified Bearer Session)
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ROLE_OPTIONS.map((opt) => (
                <button
                  key={opt.role}
                  type="button"
                  disabled={loading}
                  onClick={() => void handleQuickSwitch(opt.role)}
                  className="flex flex-col items-start rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-left transition-colors hover:border-blue-600 hover:bg-blue-50/40 disabled:opacity-50"
                >
                  <span className="text-sm font-semibold text-slate-900">{opt.label}</span>
                  <span className="mt-0.5 font-mono text-[11px] text-slate-500">{opt.email}</span>
                  <span className="mt-1.5 text-xs leading-snug text-slate-600">{opt.scope}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-200 pt-5">
            <div className="mb-3 text-xs font-medium text-slate-500">
              Sign In With Credentials
            </div>
            <form onSubmit={handleCredentialSubmit} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@fieldgrid.io"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter account password"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              {error && <p className="text-xs font-medium text-red-600">{error}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {loading ? 'Signing in...' : 'Sign In'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
