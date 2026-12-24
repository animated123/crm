import React, { useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, AlertCircle, Lock } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { ExternalServiceEntry } from '../../shared/types.ts';

interface ExternalServicesPanelProps {
  onOpenConfigTab: (tab: 'firebase' | 'resend' | 'paystack' | 'general') => void;
}

export const ExternalServicesPanel: React.FC<ExternalServicesPanelProps> = ({
  onOpenConfigTab,
}) => {
  const [services, setServices] = useState<ExternalServiceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiFetch<{ items: ExternalServiceEntry[] }>('/settings/external-services')
      .then((res) => {
        if (active) setServices(res.items || []);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load external services.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return <div className="h-56 animate-pulse rounded-xl border border-slate-200 bg-white" />;
  }

  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
        {error}
      </div>
    );
  }

  const connectedCount = services.filter((s) => s.configured).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
            <Lock className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              External Services &amp; Provider Registry
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Super Admin only view mapping each service in the workspace to its underlying external provider and environment configuration.
            </p>
          </div>
        </div>
        <div className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
          {connectedCount} / {services.length} connected
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-3">Provider Name</th>
                <th className="px-4 py-3">Service Offered</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Environment Keys</th>
                <th className="px-5 py-3 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {services.map((svc) => (
                <tr key={svc.id} className="hover:bg-slate-50/80">
                  <td className="px-5 py-3.5 align-top">
                    <div className="font-semibold text-slate-900">{svc.provider}</div>
                  </td>
                  <td className="px-4 py-3.5 align-top">
                    <div className="font-medium text-slate-800">{svc.service_name}</div>
                    <div className="mt-0.5 max-w-md text-[11px] text-slate-500 break-words">
                      {svc.detail}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 align-top text-slate-600 whitespace-nowrap">
                    {svc.category}
                  </td>
                  <td className="px-4 py-3.5 align-top whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1.5 font-medium ${
                        svc.configured ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {svc.configured ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5" />
                      )}
                      {svc.status_label}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 align-top">
                    <div className="flex flex-wrap gap-1">
                      {svc.env_keys.map((k) => (
                        <code
                          key={k}
                          className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                        >
                          {k}
                        </code>
                      ))}
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-right align-top whitespace-nowrap">
                    {svc.config_tab ? (
                      <button
                        type="button"
                        onClick={() => onOpenConfigTab(svc.config_tab!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Configure
                        <ArrowUpRight className="h-3 w-3" />
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
