import type { BillingProfile, UserAccount } from '../../shared/types.ts';

let memoryToken: string | null = null;

export const API_BASE_URL = String(import.meta.env.VITE_API_BASE_URL || '')
  .trim()
  .replace(/\/+$/, '');

export function resolveApiUrl(pathOrApiUrl: string): string {
  if (pathOrApiUrl.startsWith('http://') || pathOrApiUrl.startsWith('https://')) {
    return pathOrApiUrl;
  }
  const normalized = pathOrApiUrl.startsWith('/api')
    ? pathOrApiUrl
    : `/api${pathOrApiUrl.startsWith('/') ? pathOrApiUrl : `/${pathOrApiUrl}`}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalized}` : normalized;
}

export function getWebSocketUrl(token: string): string {
  if (API_BASE_URL) {
    const u = new URL(API_BASE_URL);
    const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${u.host}/ws?token=${encodeURIComponent(token)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(resolveApiUrl(path), {
    ...init,
    credentials: init.credentials ?? 'include',
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 405 && !data.error) {
      throw new Error(
        'API endpoint returned HTTP 405 (static host without backend). Deploy the Node/Vercel API handler or configure BACKEND_URL / VITE_API_BASE_URL.',
      );
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function downloadAuthenticatedFile(url: string, filename: string): Promise<void> {
  if (!url.startsWith('/api/')) {
    throw new Error('Only internal API attachment downloads are supported.');
  }
  const headers = new Headers();
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const res = await fetch(resolveApiUrl(url), { headers, credentials: 'include' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename || 'attachment';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function fetchAuthenticatedBlobUrl(url: string): Promise<string> {
  if (!url.startsWith('/api/')) {
    throw new Error('Only internal API attachment previews are supported.');
  }
  const headers = new Headers();
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const res = await fetch(resolveApiUrl(url), { headers, credentials: 'include' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Unable to load file (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function fetchAuthConfig(): Promise<{
  google_auth_enabled: boolean;
  firebase_configured: boolean;
  needs_admin_setup: boolean;
  company_name: string;
  support_portal_title: string;
  default_currency: 'USD' | 'KES' | 'EUR' | 'GBP';
  default_tax_rate: number;
  default_sla_hours: number;
  billing_profile?: BillingProfile;
  apdf_configured?: boolean;
}> {
  return apiFetch('/auth/config');
}

export async function signInWithFirebaseGoogle(
  idToken: string,
): Promise<{ token: string; user: UserAccount }> {
  const result = await apiFetch<{ token: string; user: UserAccount }>('/auth/firebase-google', {
    method: 'POST',
    body: JSON.stringify({ idToken }),
  });
  setAuthToken(result.token);
  return result;
}

export async function loginWithCredentials(
  email: string,
  password: string,
): Promise<{ token: string; user: UserAccount }> {
  const result = await apiFetch<{ token: string; user: UserAccount }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setAuthToken(result.token);
  return result;
}

export async function registerClientAccount(payload: {
  name: string;
  email: string;
  password: string;
  company_name?: string;
  phone?: string;
}): Promise<{ token: string; user: UserAccount }> {
  const result = await apiFetch<{ token: string; user: UserAccount }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  setAuthToken(result.token);
  return result;
}

export async function setupInitialAdmin(payload: {
  name: string;
  email: string;
  password: string;
}): Promise<{ token: string; user: UserAccount }> {
  const result = await apiFetch<{ token: string; user: UserAccount }>('/auth/setup-admin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  setAuthToken(result.token);
  return result;
}

export async function restoreSession(): Promise<{ user: UserAccount; token: string } | null> {
  try {
    const res = await fetch(resolveApiUrl('/auth/me'), {
      method: 'GET',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(memoryToken ? { Authorization: `Bearer ${memoryToken}` } : {}),
      },
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as { user?: UserAccount; token?: string };
    if (!data.user || !data.token) {
      return null;
    }
    setAuthToken(data.token);
    return { user: data.user, token: data.token };
  } catch {
    return null;
  }
}

export async function logoutSession(): Promise<void> {
  setAuthToken(null);
  try {
    await fetch(resolveApiUrl('/auth/logout'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
  } catch {
    // Best-effort cookie clear
  }
}

export async function resetWorkspaceData(payload: {
  confirm: string;
  keep_staff?: boolean;
}): Promise<{ ok: boolean; remaining_admins: number }> {
  return apiFetch('/settings/reset-data', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

let activeCurrency: 'USD' | 'KES' | 'EUR' | 'GBP' = 'KES';

export function setWorkspaceCurrency(currency: 'USD' | 'KES' | 'EUR' | 'GBP'): void {
  activeCurrency = currency;
}

export function getWorkspaceCurrency(): 'USD' | 'KES' | 'EUR' | 'GBP' {
  return activeCurrency;
}

export function formatCurrency(amount: number): string {
  const num = Number(amount || 0);
  if (activeCurrency === 'KES') {
    const formatted = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(num));
    return num < 0 ? `-KSh ${formatted}` : `KSh ${formatted}`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: activeCurrency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function getSlaCountdown(
  slaCutoffAt: string,
  status: string,
  nowMs: number,
): { label: string; state: 'nominal' | 'warning' | 'overdue' | 'closed' } {
  if (status === 'Completed' || status === 'Closed') {
    return { label: 'Completed', state: 'closed' };
  }
  const diffMs = new Date(slaCutoffAt).getTime() - nowMs;
  const absMins = Math.floor(Math.abs(diffMs) / 60_000);
  const hrs = Math.floor(absMins / 60);
  const mins = absMins % 60;
  const secs = Math.floor((Math.abs(diffMs) % 60_000) / 1000);

  if (diffMs < 0) {
    return {
      label: `Overdue ${hrs}h ${String(mins).padStart(2, '0')}m`,
      state: 'overdue',
    };
  }
  if (absMins <= 60) {
    return {
      label: `${mins}m ${String(secs).padStart(2, '0')}s left`,
      state: 'warning',
    };
  }
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return {
      label: `${days}d ${hrs % 24}h left`,
      state: 'nominal',
    };
  }
  return {
    label: `${hrs}h ${String(mins).padStart(2, '0')}m left`,
    state: 'nominal',
  };
}
