import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  CreditCard,
  FileCode2,
  KeyRound,
  Mail,
  Plus,
  RotateCcw,
  Send,
  Server,
  Shield,
  ShieldAlert,
  Sliders,
  Trash2,
  Unlock,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { AuditLogsView } from './AuditLogsView.tsx';
import { ExternalServicesPanel } from './ExternalServicesPanel.tsx';
import {
  apiFetch,
  formatDateOnly,
  resetWorkspaceData,
  signInWithFirebaseGoogle,
} from '../lib/api.ts';
import { signInWithGooglePopup } from '../lib/firebase.ts';
import type {
  AppSettingsRecord,
  BillingProfile,
  ClientRecord,
  EmailTemplateKey,
  EmailTemplateRecord,
  NotificationLogRecord,
  SettingsRuntimeStatus,
  UserAccount,
  UserRole,
} from '../../shared/types.ts';

interface SettingsViewProps {
  currentUser: UserAccount;
  clients: ClientRecord[];
  initialSubTab?: SettingsTab;
  initialTemplateKey?: EmailTemplateKey;
  onSettingsUpdated: (settings: AppSettingsRecord, billingProfile?: BillingProfile) => void;
  onUserUpdated: (user: UserAccount) => void;
  onRefreshAll: () => Promise<void>;
}

type SettingsTab =
  | 'general'
  | 'users'
  | 'audit'
  | 'external_services'
  | 'firebase'
  | 'resend'
  | 'paystack'
  | 'templates';

function escapePreviewHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\r?\n/g, '<br />');
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  currentUser,
  clients,
  initialSubTab,
  initialTemplateKey,
  onSettingsUpdated,
  onUserUpdated,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<SettingsTab>(initialSubTab || 'general');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Settings & runtime status
  const [settings, setSettings] = useState<AppSettingsRecord | null>(null);
  const [status, setStatus] = useState<SettingsRuntimeStatus | null>(null);
  const [billingProfile, setBillingProfile] = useState<BillingProfile | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  // System Users state
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'All' | UserRole>('All');
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);

  // Create / Edit User form fields
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uRole, setURole] = useState<UserRole>('Technician');
  const [uPhone, setUPhone] = useState('');
  const [uSpecialty, setUSpecialty] = useState('');
  const [uClientId, setUClientId] = useState('');
  const [uPassword, setUPassword] = useState('');
  const [uAuthProvider, setUAuthProvider] = useState<'local' | 'google'>('local');

  // Resend test states
  const [testEmailRecipient, setTestEmailRecipient] = useState(currentUser.email);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [copiedPaystackWebhook, setCopiedPaystackWebhook] = useState(false);
  const [simFrom, setSimFrom] = useState('client.ops@example.com');
  const [simSubject, setSimSubject] = useState('Core Switch Uplink Alarm');
  const [simBody, setSimBody] = useState(
    'Hello helpdesk, our primary switch uplink dropped on Floor 2. Please dispatch an engineer.',
  );
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetKeepStaff, setResetKeepStaff] = useState(false);

  // HTML Email Templates state
  const [templates, setTemplates] = useState<EmailTemplateRecord[]>([]);
  const [placeholders, setPlaceholders] = useState<Array<{ key: string; label: string }>>([]);
  const [activeTemplateKey, setActiveTemplateKey] = useState<EmailTemplateKey>(
    initialTemplateKey || 'ticket_logged',
  );
  const [editSubject, setEditSubject] = useState('');
  const [editHtml, setEditHtml] = useState('');
  const [templateTestEmail, setTemplateTestEmail] = useState(currentUser.email);
  const htmlTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (initialTemplateKey) setActiveTemplateKey(initialTemplateKey);
  }, [initialTemplateKey]);

  const loadSettingsAndUsers = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsResp, usersResp, templatesResp] = await Promise.all([
        apiFetch<{
          settings: AppSettingsRecord;
          billing_profile?: BillingProfile;
          status: SettingsRuntimeStatus;
        }>('/settings'),
        apiFetch<{ items: UserAccount[] }>('/users'),
        apiFetch<{
          items: EmailTemplateRecord[];
          placeholders: Array<{ key: string; label: string }>;
        }>('/email-templates'),
      ]);
      setSettings(settingsResp.settings);
      setStatus(settingsResp.status);
      if (settingsResp.billing_profile) {
        setBillingProfile(settingsResp.billing_profile);
      }
      setUsers(usersResp.items);
      setTemplates(templatesResp.items || []);
      setPlaceholders(templatesResp.placeholders || []);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load application settings',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettingsAndUsers();
  }, [loadSettingsAndUsers]);

  const activeTemplate = useMemo(
    () => templates.find((t) => t.template_key === activeTemplateKey) || null,
    [templates, activeTemplateKey],
  );

  useEffect(() => {
    if (activeTemplate) {
      setEditSubject(activeTemplate.subject_template);
      setEditHtml(activeTemplate.html_template);
    }
  }, [activeTemplate]);

  async function handleSaveSettings(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{
        settings: AppSettingsRecord;
        billing_profile?: BillingProfile;
        status: SettingsRuntimeStatus;
      }>('/settings', {
        method: 'PATCH',
        body: JSON.stringify(settings),
      });
      setSettings(resp.settings);
      setStatus(resp.status);
      if (resp.billing_profile) setBillingProfile(resp.billing_profile);
      onSettingsUpdated(resp.settings, resp.billing_profile);
      await onRefreshAll();
      setFeedback({ type: 'ok', text: 'Application settings saved.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save settings',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setFeedback({ type: 'err', text: 'Invoice logo must be 2 MB or smaller (PNG, JPG, WebP).' });
      return;
    }
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected logo file.'));
        reader.readAsDataURL(file);
      });
      const resp = await apiFetch<{
        settings: AppSettingsRecord;
        billing_profile?: BillingProfile;
      }>('/settings/logo', {
        method: 'POST',
        body: JSON.stringify({
          data: dataUrl,
          filename: file.name,
          contentType: file.type,
        }),
      });
      setSettings(resp.settings);
      if (resp.billing_profile) setBillingProfile(resp.billing_profile);
      onSettingsUpdated(resp.settings, resp.billing_profile);
      setFeedback({ type: 'ok', text: 'Invoice & quote logo updated.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to upload logo.',
      });
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleResetLogo() {
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{
        settings: AppSettingsRecord;
        billing_profile?: BillingProfile;
      }>('/settings/logo', { method: 'DELETE' });
      setSettings(resp.settings);
      if (resp.billing_profile) setBillingProfile(resp.billing_profile);
      onSettingsUpdated(resp.settings, resp.billing_profile);
      setFeedback({ type: 'ok', text: 'Reset invoice logo to default.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reset logo.',
      });
    } finally {
      setUploadingLogo(false);
    }
  }

  function openCreateUserModal() {
    setEditingUser(null);
    setUName('');
    setUEmail('');
    setURole('Technician');
    setUPhone('');
    setUSpecialty('');
    setUClientId(clients[0] ? String(clients[0].id) : '');
    setUPassword('');
    setUAuthProvider('local');
    setCreateUserOpen(true);
  }

  function openEditUserModal(u: UserAccount) {
    setEditingUser(u);
    setUName(u.name);
    setUEmail(u.email);
    setURole(u.role);
    setUPhone(u.phone || '');
    setUSpecialty(u.specialty || '');
    setUClientId(u.client_id ? String(u.client_id) : '');
    setUPassword('');
    setUAuthProvider(u.auth_provider === 'google' ? 'google' : 'local');
    setCreateUserOpen(true);
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      if (editingUser) {
        await apiFetch<{ item: UserAccount }>(`/users/${editingUser.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: uName.trim(),
            role: uRole,
            phone: uPhone.trim(),
            specialty: uSpecialty.trim(),
            client_id: uRole === 'Client' && uClientId ? Number(uClientId) : null,
            password: uPassword.trim() ? uPassword.trim() : undefined,
          }),
        });
        setFeedback({ type: 'ok', text: `Updated system user ${uName.trim()}.` });
      } else {
        await apiFetch<{ item: UserAccount }>('/users', {
          method: 'POST',
          body: JSON.stringify({
            name: uName.trim(),
            email: uEmail.trim(),
            role: uRole,
            phone: uPhone.trim(),
            specialty: uSpecialty.trim(),
            client_id: uRole === 'Client' && uClientId ? Number(uClientId) : null,
            password: uPassword.trim() ? uPassword.trim() : undefined,
            auth_provider: uAuthProvider,
          }),
        });
        setFeedback({ type: 'ok', text: `Created system user ${uEmail.trim()}.` });
      }
      setCreateUserOpen(false);
      await loadSettingsAndUsers();
      await onRefreshAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save system user',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleUserActive(u: UserAccount) {
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: u.active === 1 ? 0 : 1 }),
      });
      await loadSettingsAndUsers();
      await onRefreshAll();
      setFeedback({
        type: 'ok',
        text: `${u.name} is now ${u.active === 1 ? 'deactivated' : 'active'}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update user status',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleUnlockUser(u: UserAccount) {
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ unlock: true }),
      });
      await loadSettingsAndUsers();
      setFeedback({ type: 'ok', text: `Unlocked account ${u.email} and cleared failed attempts.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to unlock account',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestGoogleSignIn() {
    setSaving(true);
    setFeedback(null);
    try {
      const fbUser = await signInWithGooglePopup();
      const res = await signInWithFirebaseGoogle(fbUser.idToken);
      onUserUpdated(res.user);
      setFeedback({
        type: 'ok',
        text: `Google Sign-In verified for ${res.user.email} (${res.user.role}).`,
      });
      await loadSettingsAndUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Google Sign-In test failed',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSendTestSender(channel: 'helpdesk' | 'billing' | 'notifications') {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        item: NotificationLogRecord;
        channel: string;
        from_address: string;
      }>('/settings/test-sender', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          recipient_email: testEmailRecipient.trim(),
        }),
      });
      await onRefreshAll();
      setFeedback({
        type: res.item.delivery_status === 'Failed' ? 'err' : 'ok',
        text:
          res.item.delivery_status === 'Failed'
            ? `${channel} test failed (${res.from_address}): ${res.item.error_message || 'Check RESEND_API_KEY and verified sender domain'}`
            : `Test (${res.item.delivery_status}) sent from ${res.from_address} to ${res.item.recipient_email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `${channel} test email failed`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSimulateResendInbound(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{ item: { ticket_number?: string; action_taken: string } }>(
        '/inbound-email/test',
        {
          method: 'POST',
          body: JSON.stringify({
            from: simFrom.trim(),
            to: settings.helpdesk_email,
            subject: simSubject.trim(),
            bodyText: simBody.trim(),
          }),
        },
      );
      await onRefreshAll();
      setFeedback({
        type: 'ok',
        text: `Inbound email processed (${resp.item.action_taken}${resp.item.ticket_number ? ` · ${resp.item.ticket_number}` : ''}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Inbound simulation failed',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveTemplate(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!editSubject.trim() || !editHtml.trim()) {
      setFeedback({ type: 'err', text: 'Subject template and HTML body cannot be empty.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{ item: EmailTemplateRecord }>(
        `/email-templates/${activeTemplateKey}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            subject_template: editSubject,
            html_template: editHtml,
          }),
        },
      );
      setTemplates((prev) =>
        prev.map((t) => (t.template_key === resp.item.template_key ? resp.item : t)),
      );
      setFeedback({ type: 'ok', text: `Saved HTML template "${resp.item.name}".` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save email template',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleResetTemplate() {
    setSaving(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{ item: EmailTemplateRecord }>(
        `/email-templates/${activeTemplateKey}/reset`,
        { method: 'POST' },
      );
      setTemplates((prev) =>
        prev.map((t) => (t.template_key === resp.item.template_key ? resp.item : t)),
      );
      setEditSubject(resp.item.subject_template);
      setEditHtml(resp.item.html_template);
      setFeedback({ type: 'ok', text: `Restored default HTML for "${resp.item.name}".` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to reset email template',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSendTemplateTest() {
    const recipient = templateTestEmail.trim();
    if (!recipient || !recipient.includes('@')) {
      setFeedback({ type: 'err', text: 'Enter a valid recipient email for the sample test.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{ item: NotificationLogRecord }>(
        `/email-templates/${activeTemplateKey}/test`,
        {
          method: 'POST',
          body: JSON.stringify({
            recipient_email: recipient,
            subject_template: editSubject,
            html_template: editHtml,
          }),
        },
      );
      await onRefreshAll();
      setFeedback({
        type: resp.item.delivery_status === 'Failed' ? 'err' : 'ok',
        text:
          resp.item.delivery_status === 'Failed'
            ? `Test failed: ${resp.item.error_message || 'Check RESEND_API_KEY and verified sender domain'}`
            : `Sample email (${resp.item.delivery_status}) dispatched via ${resp.item.provider} to ${resp.item.recipient_email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to send sample email',
      });
    } finally {
      setSaving(false);
    }
  }

  function insertPlaceholderIntoHtml(variableKey: string) {
    const token = `{{${variableKey}}}`;
    const el = htmlTextareaRef.current;
    if (!el) {
      setEditHtml((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? editHtml.length;
    const end = el.selectionEnd ?? editHtml.length;
    const next = `${editHtml.slice(0, start)}${token}${editHtml.slice(end)}`;
    setEditHtml(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const templatePreview = useMemo(() => {
    const companyName = settings?.company_name || 'Codexict CRM';
    const domain = settings?.resend_receiving_domain || 'tickets.codexict.co.ke';
    const supportEmail = settings?.helpdesk_email || 'support@codexict.co.ke';
    const sampleMap: Record<string, string> = {
      company_name: companyName,
      ticket_code: 'TKT-1042',
      ticket_title: 'Core Router Fiber Uplink Intermittency',
      ticket_description:
        'Primary WAN interface on Floor 2 Rack B is reporting CRC errors and packet loss.',
      ticket_status:
        activeTemplateKey === 'ticket_closed'
          ? 'Closed'
          : activeTemplateKey === 'ticket_assigned'
            ? 'Assigned'
            : 'New',
      ticket_priority: 'High',
      ticket_category: 'Support',
      client_name: 'Commission for University Education',
      contact_name: currentUser.name,
      site_name: 'Red Hill Branch',
      assigned_tech_name: 'Grace Wanjiku',
      assigned_tech_email: currentUser.email,
      sla_cutoff: 'Dec 16, 2026, 04:30 PM',
      closed_at: 'Dec 16, 2026, 02:15 PM',
      work_summary:
        'Replaced degraded SFP transceiver on Core Switch Gi0/1 and verified zero packet loss over 30 minutes.',
      hours_logged: '2.5',
      reply_message:
        'Our engineer is on-site testing the SFP module now and will share final diagnostics shortly.',
      agent_name: currentUser.name,
      reply_to_email: `support+TKT-1042@${domain}`,
      support_email: supportEmail,
      campaign_title: 'Scheduled Fiber Maintenance & Network Upgrade',
      campaign_subject: `${companyName}: Network Maintenance & Upgrade Notice`,
      campaign_body:
        'We are upgrading our core routing infrastructure this Saturday between 01:00 and 04:00 EAT to improve uptime and throughput.\n\nNo action is required on your end. Our NOC engineers will monitor all client links throughout the window.',
      cta_label: 'View Service Portal',
      cta_url: 'https://codexict.co.ke',
    };

    const renderedSubject = editSubject.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k) => {
      return sampleMap[k] ?? '';
    });
    const renderedHtml = editHtml.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k) => {
      return escapePreviewHtml(sampleMap[k] ?? '');
    });
    return { subject: renderedSubject, html: renderedHtml };
  }, [editSubject, editHtml, activeTemplateKey, settings, currentUser.email, currentUser.name]);

  const templateIsDirty = Boolean(
    activeTemplate &&
      (editSubject !== activeTemplate.subject_template ||
        editHtml !== activeTemplate.html_template),
  );


  const rawInboundWebhook = status?.resend_webhook_url || 'https://crm.codexict.co.ke/api/webhooks/resend-inbound';
  const webhookEndpoint = /^https?:\/\//i.test(rawInboundWebhook)
    ? rawInboundWebhook
    : `https://crm.codexict.co.ke${rawInboundWebhook.startsWith('/') ? '' : '/'}${rawInboundWebhook}`;
  const rawPaystackWebhook = status?.paystack_webhook_url || '/api/payments/paystack/webhook';
  const paystackWebhookEndpoint = /^https?:\/\//i.test(rawPaystackWebhook)
    ? rawPaystackWebhook
    : `${typeof window !== 'undefined' ? window.location.origin : ''}${rawPaystackWebhook}`;

  const filteredUsers = users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (q && !`${u.name} ${u.email} ${u.specialty} ${u.client_name || ''}`.toLowerCase().includes(q)) {
      return false;
    }
    if (roleFilter !== 'All' && u.role !== roleFilter) return false;
    return true;
  });

  if (loading || !settings) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-xl border border-slate-200 bg-white" />
        <div className="h-72 animate-pulse rounded-xl border border-slate-200 bg-white" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Sub-Navigation Toolbar */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-100 p-1">
          {(
            [
              { key: 'general', label: 'App Settings', icon: Sliders },
              { key: 'users', label: `System Users (${users.length})`, icon: Users },
              { key: 'audit', label: 'Audit Log', icon: ShieldAlert },
              { key: 'firebase', label: 'Authentication & Login', icon: Shield },
              { key: 'resend', label: 'Email Delivery & Inbound', icon: Mail },
              { key: 'paystack', label: 'Online Payments', icon: CreditCard },
              { key: 'templates', label: 'Email Templates', icon: FileCode2 },
              ...(currentUser.is_super_admin
                ? [{ key: 'external_services' as const, label: 'External Services', icon: Server }]
                : []),
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setFeedback(null);
                  setSubTab(t.key);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  subTab === t.key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {subTab === 'users' && (
          <button
            type="button"
            onClick={openCreateUserModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            Create System User
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* TAB 1: GENERAL APP SETTINGS */}
      {subTab === 'general' && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveSettings}
            className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-200"
          >
            <div className="p-5">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Organization &amp; Workspace Defaults
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Configure branding, billing tax defaults, currency display, and default ticket SLA cutoffs.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Company / Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={settings.company_name}
                  onChange={(e) => setSettings({ ...settings, company_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Workspace Header Title
                </label>
                <input
                  type="text"
                  required
                  value={settings.support_portal_title}
                  onChange={(e) =>
                    setSettings({ ...settings, support_portal_title: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Default Billing Currency
                </label>
                <select
                  value={settings.default_currency}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      default_currency: e.target.value as AppSettingsRecord['default_currency'],
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value="KES">KSh (Kenyan Shilling)</option>
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                  <option value="GBP">GBP (£)</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Default Tax / VAT (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={settings.default_tax_rate}
                    onChange={(e) =>
                      setSettings({ ...settings, default_tax_rate: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Default SLA Cutoff (hrs)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={settings.default_sla_hours}
                    onChange={(e) =>
                      setSettings({ ...settings, default_sla_hours: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>
              <div className="sm:col-span-2 pt-2 border-t border-slate-100">
                <h4 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Invoice, Company &amp; VAT Identity
                </h4>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Shown on printed quotes, invoices, PDF downloads, and emailed receipts.
                </p>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Legal Company Name (Billed By)
                </label>
                <input
                  type="text"
                  value={settings.company_legal_name || ''}
                  onChange={(e) => setSettings({ ...settings, company_legal_name: e.target.value })}
                  placeholder="Codexict Solutions Ltd"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  VAT / Tax PIN Number
                </label>
                <input
                  type="text"
                  value={settings.company_vat_number || ''}
                  onChange={(e) => setSettings({ ...settings, company_vat_number: e.target.value })}
                  placeholder="P051791671L"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Address Line 1
                </label>
                <input
                  type="text"
                  value={settings.company_address_line1 || ''}
                  onChange={(e) =>
                    setSettings({ ...settings, company_address_line1: e.target.value })
                  }
                  placeholder="Nairobi,"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Address Line 2
                </label>
                <input
                  type="text"
                  value={settings.company_address_line2 || ''}
                  onChange={(e) =>
                    setSettings({ ...settings, company_address_line2: e.target.value })
                  }
                  placeholder="Kenya - 05000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Billing Email Address
                </label>
                <input
                  type="email"
                  value={settings.company_email || ''}
                  onChange={(e) => setSettings({ ...settings, company_email: e.target.value })}
                  placeholder="service@codexict.co.ke"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Billing Phone Number
                </label>
                <input
                  type="text"
                  value={settings.company_phone || ''}
                  onChange={(e) => setSettings({ ...settings, company_phone: e.target.value })}
                  placeholder="+254 752 269300"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2 pt-2 border-t border-slate-100">
                <h4 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Bank Payment Details
                </h4>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Account Name</label>
                <input
                  type="text"
                  value={settings.bank_account_name || ''}
                  onChange={(e) => setSettings({ ...settings, bank_account_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Account Number</label>
                <input
                  type="text"
                  value={settings.bank_account_number || ''}
                  onChange={(e) =>
                    setSettings({ ...settings, bank_account_number: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">SWIFT Code</label>
                <input
                  type="text"
                  value={settings.bank_swift_code || ''}
                  onChange={(e) => setSettings({ ...settings, bank_swift_code: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Bank Name</label>
                <input
                  type="text"
                  value={settings.bank_name || ''}
                  onChange={(e) => setSettings({ ...settings, bank_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Branch Name</label>
                <input
                  type="text"
                  value={settings.bank_branch || ''}
                  onChange={(e) => setSettings({ ...settings, bank_branch: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2 pt-2 border-t border-slate-100 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <label className="flex items-center gap-2.5 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.auto_send_payment_receipts)}
                    onChange={(e) =>
                      setSettings({ ...settings, auto_send_payment_receipts: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>
                    Automatically email payment receipts when payments are recorded or verified
                  </span>
                </label>

                <div className="text-xs font-medium text-slate-600 whitespace-nowrap">
                  PDF Generation Service:{' '}
                  <span className={status?.apdf_configured ? 'text-emerald-700' : 'text-amber-700'}>
                    {status?.apdf_configured ? 'Connected' : 'Not configured (HTML fallback)'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 p-5 bg-slate-50/40">
              <div className="flex items-center gap-4">
                <div className="flex h-14 w-36 items-center justify-center rounded-lg border border-slate-200 bg-white p-2">
                  <img
                    src={billingProfile?.invoice_logo_url || '/images/Logo_new.png'}
                    alt="Invoice Logo"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
                <div>
                  <div className="text-xs font-medium text-slate-800">Invoice &amp; Quote Logo</div>
                  <div className="text-[11px] text-slate-500">PNG, JPG, or WebP (max 2 MB)</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => void handleLogoUpload(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingLogo}
                      onClick={() => logoInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Upload className="h-3 w-3" />
                      {uploadingLogo ? 'Uploading...' : 'Upload Logo'}
                    </button>
                    {settings.invoice_logo_storage_key && (
                      <button
                        type="button"
                        disabled={uploadingLogo}
                        onClick={() => void handleResetLogo()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        Reset Default
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between bg-slate-50/70 px-5 py-3.5">
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                Last updated: {formatDateOnly(settings.updated_at)}
              </span>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
              >
                {saving ? 'Saving...' : 'Save App Settings'}
              </button>
            </div>
          </form>

          {/* Safeguarded Workspace Reset */}
          <div className="rounded-xl border border-red-200 bg-white divide-y divide-red-100">
            <div className="p-5">
              <h3 className="font-display text-sm font-semibold text-red-800">
                Reset Operational Workspace Data
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                Permanently clears clients, sites, assets, tickets, jobcards, projects, quotes, invoices,
                payments, stock items, and email logs while preserving Administrator accounts.
              </p>
            </div>
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-end sm:justify-between">
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={resetKeepStaff}
                    onChange={(e) => setResetKeepStaff(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>Keep non-admin staff &amp; client user accounts</span>
                </label>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Type <span className="font-mono font-semibold text-red-700">RESET</span> to confirm
                  </label>
                  <input
                    type="text"
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    placeholder="RESET"
                    className="w-48 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                  />
                </div>
              </div>
              <button
                type="button"
                disabled={saving || resetConfirmText.trim().toUpperCase() !== 'RESET'}
                onClick={async () => {
                  setSaving(true);
                  setFeedback(null);
                  try {
                    const result = await resetWorkspaceData({
                      confirm: resetConfirmText.trim(),
                      keep_staff: resetKeepStaff,
                    });
                    setResetConfirmText('');
                    setFeedback({
                      type: 'ok',
                      text: `Operational data cleared. ${result.remaining_admins} active Admin account(s) preserved.`,
                    });
                    await loadSettingsAndUsers();
                    await onRefreshAll();
                  } catch (err) {
                    setFeedback({
                      type: 'err',
                      text: err instanceof Error ? err.message : 'Unable to reset workspace data.',
                    });
                  } finally {
                    setSaving(false);
                  }
                }}
                className="rounded-lg border border-red-300 bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40 whitespace-nowrap"
              >
                Reset Operational Data
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SYSTEM USERS */}
      {subTab === 'users' && (
        <div className="space-y-4">
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1">
              {(['All', 'Admin', 'Dispatcher', 'Technician', 'Client'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRoleFilter(r)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    roleFilter === r
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>

            <input
              type="search"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Search name, email, client..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none sm:w-64"
            />
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                  <th className="px-5 py-3">User &amp; Email</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Sign-In Method</th>
                  <th className="px-4 py-3">Linked Client / Specialty</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const isAutoAdmin = u.email.trim().toLowerCase() === 'ngugimaina4@gmail.com';
                  return (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 align-top">
                        <div className="font-semibold text-slate-900">
                          {u.name}
                          {isSelf ? ' (You)' : ''}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">{u.email}</div>
                      </td>
                      <td className="px-4 py-3 align-top font-medium text-slate-800">{u.role}</td>
                      <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-600">
                        {u.auth_provider === 'hybrid'
                          ? 'Password + Google'
                          : u.auth_provider === 'google'
                            ? 'Google (Firebase)'
                            : 'Password'}
                      </td>
                      <td className="px-4 py-3 align-top text-slate-600">
                        {u.role === 'Client'
                          ? u.client_name || 'Client Portal'
                          : u.specialty || '—'}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={`font-medium ${
                              u.active === 1 ? 'text-emerald-700' : 'text-red-600'
                            }`}
                          >
                            {u.active === 1 ? 'Active' : 'Deactivated'}
                          </span>
                          {u.locked_until && Date.parse(u.locked_until) > Date.now() && (
                            <span className="inline-flex items-center rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                              Locked
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right align-top">
                        <div className="inline-flex items-center gap-2">
                          {u.locked_until && Date.parse(u.locked_until) > Date.now() && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleUnlockUser(u)}
                              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Unlock className="h-3 w-3" />
                              Unlock
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditUserModal(u)}
                            className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            Edit
                          </button>
                          {!isSelf && !isAutoAdmin && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleToggleUserActive(u)}
                              className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                            >
                              {u.active === 1 ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: AUTHENTICATION & LOGIN */}
      {subTab === 'firebase' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Single Sign-On (SSO) Service</div>
              <div
                className={`mt-1 text-sm font-semibold ${
                  status?.firebase_configured ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {status?.firebase_configured ? 'Connected (Web + Server Verify)' : 'Not Provisioned'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Server verifies Google ID tokens before issuing Codexict CRM sessions.
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500">Identity Provider Scope</div>
              <div className="mt-1 font-mono text-xs font-semibold text-slate-900">
                {status?.firebase_configured ? 'Google OAuth 2.0 Active' : 'Pending Setup'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Token verification is handled strictly on the backend server.
              </div>
            </div>
            <div className="flex flex-col justify-between gap-2">
              <div className="text-xs text-slate-600">
                Verify your Google sign-in flow and link your account immediately.
              </div>
              <button
                type="button"
                disabled={saving || !settings.google_auth_enabled}
                onClick={() => void handleTestGoogleSignIn()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <KeyRound className="h-3.5 w-3.5 text-blue-700" />
                Test Google Sign-In Popup
              </button>
            </div>
          </div>

          <form
            onSubmit={handleSaveSettings}
            className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-200"
          >
            <div className="p-5">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Google Sign-In &amp; Provisioning Rules
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Control whether users can sign in with Google and how new Google accounts are provisioned.
              </p>
            </div>

            <div className="space-y-4 p-5">
              <label className="flex items-start gap-3 text-xs">
                <input
                  type="checkbox"
                  checked={settings.google_auth_enabled}
                  onChange={(e) =>
                    setSettings({ ...settings, google_auth_enabled: e.target.checked })
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>
                  <span className="block font-semibold text-slate-900">
                    Enable Login with Google
                  </span>
                  <span className="text-slate-500">
                    Displays the Continue with Google button in the Sign-In modal and verifies Google ID tokens on the server.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 text-xs">
                <input
                  type="checkbox"
                  checked={settings.google_auto_create_users}
                  onChange={(e) =>
                    setSettings({ ...settings, google_auto_create_users: e.target.checked })
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>
                  <span className="block font-semibold text-slate-900">
                    Auto-Create System Users on First Google Sign-In
                  </span>
                  <span className="text-slate-500">
                    When unchecked, only users pre-created in System Users can sign in with Google.
                  </span>
                </span>
              </label>

              <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Default Role for New Google Users
                  </label>
                  <select
                    value={settings.google_auto_provision_role}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        google_auto_provision_role: e.target.value as AppSettingsRecord['google_auto_provision_role'],
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="Client">Client (auto-links Client Portal)</option>
                    <option value="Technician">Technician</option>
                    <option value="Dispatcher">Dispatcher</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Allowed Google Domains (optional, comma-separated)
                  </label>
                  <input
                    type="text"
                    value={settings.google_allowed_domains}
                    onChange={(e) =>
                      setSettings({ ...settings, google_allowed_domains: e.target.value })
                    }
                    placeholder="e.g. codexict.co.ke, fieldgrid.io (blank = any)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end bg-slate-50/70 px-5 py-3.5">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
              >
                {saving ? 'Saving...' : 'Save Login Settings'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 4: EMAIL DELIVERY & INBOUND */}
      {subTab === 'resend' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Outbound Email Service</div>
              <div
                className={`mt-1 text-sm font-semibold ${
                  status?.resend_api_configured ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {status?.resend_api_configured
                  ? 'Configured (Active)'
                  : 'Not Configured'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Credentials stay strictly on the server and are never exposed to the browser.
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Inbound Webhook Verification</div>
              <div
                className={`mt-1 text-sm font-semibold ${
                  status?.resend_webhook_configured ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {status?.resend_webhook_configured
                  ? 'Signature Verification Active'
                  : 'Not Configured'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Verifies incoming email webhook payloads against the raw request body.
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Inbound Webhook Endpoint</div>
              <div className="mt-1 flex items-center gap-1.5">
                <code className="truncate rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-blue-700">
                  {webhookEndpoint}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(webhookEndpoint);
                    setCopiedWebhook(true);
                    setTimeout(() => setCopiedWebhook(false), 2000);
                  }}
                  className="rounded border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-50"
                  title="Copy webhook URL"
                >
                  {copiedWebhook ? (
                    <Check className="h-3.5 w-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-500">
                Reply-To: support+TKT-XXXX@{settings.resend_receiving_domain}
              </div>
            </div>
          </div>

          <form
            onSubmit={handleSaveSettings}
            className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-200"
          >
            <div className="p-5">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Email Delivery &amp; Inbound Settings
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Manage sender addresses and automatic email-to-ticket creation with threaded client replies.
              </p>
            </div>

            <div className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Inbound Email Engine
                  </label>
                  <select
                    value={settings.inbound_provider}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        inbound_provider: e.target.value as AppSettingsRecord['inbound_provider'],
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="resend">Webhook Email Receiving</option>
                    <option value="imap_fallback">IMAP Mailbox Fallback + Webhook</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Primary Helpdesk Intake Email
                  </label>
                  <input
                    type="email"
                    required
                    value={settings.helpdesk_email}
                    onChange={(e) =>
                      setSettings({ ...settings, helpdesk_email: e.target.value })
                    }
                    placeholder="helpdesk@codexict.co.ke"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Helpdesk Outbound From Address
                  </label>
                  <input
                    type="text"
                    required
                    value={settings.resend_from_email}
                    onChange={(e) =>
                      setSettings({ ...settings, resend_from_email: e.target.value })
                    }
                    placeholder="helpdesk@codexict.co.ke"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Billing From Address (Invoices, Quotes, Receipts &amp; Statements)
                  </label>
                  <input
                    type="text"
                    required
                    value={settings.billing_from_email}
                    onChange={(e) =>
                      setSettings({ ...settings, billing_from_email: e.target.value })
                    }
                    placeholder="billing@clients.codexict.co.ke"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Notifications From Address (SLA Alerts, Campaigns &amp; System Emails)
                  </label>
                  <input
                    type="text"
                    required
                    value={settings.notifications_from_email}
                    onChange={(e) =>
                      setSettings({ ...settings, notifications_from_email: e.target.value })
                    }
                    placeholder="notifications@clients.codexict.co.ke"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Receiving Domain (for Reply-To + Addressing)
                  </label>
                  <input
                    type="text"
                    required
                    value={settings.resend_receiving_domain}
                    onChange={(e) =>
                      setSettings({ ...settings, resend_receiving_domain: e.target.value })
                    }
                    placeholder="codexict.co.ke"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                <label className="flex items-start gap-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={settings.auto_reply_enabled}
                    onChange={(e) =>
                      setSettings({ ...settings, auto_reply_enabled: e.target.checked })
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>
                    <span className="block font-semibold text-slate-900">
                      Auto-Send Confirmation Email on New Inbound Tickets
                    </span>
                    <span className="text-slate-500">
                      Sends [TKT-XXXX] acknowledgement with SLA cutoff and Reply-To header.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={settings.reopen_closed_on_reply}
                    onChange={(e) =>
                      setSettings({ ...settings, reopen_closed_on_reply: e.target.checked })
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>
                    <span className="block font-semibold text-slate-900">
                      Reopen Completed/Closed Tickets on Client Reply
                    </span>
                    <span className="text-slate-500">
                      Automatically reopens resolved tickets and notifies the assigned technician.
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="email"
                  value={testEmailRecipient}
                  onChange={(e) => setTestEmailRecipient(e.target.value)}
                  placeholder="test@example.com"
                  className="w-48 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSendTestSender('helpdesk')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  Test Helpdesk
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSendTestSender('billing')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  Test Billing
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSendTestSender('notifications')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  Test Notifications
                </button>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
              >
                {saving ? 'Saving...' : 'Save Email Settings'}
              </button>
            </div>
          </form>

          {/* Quick Inbound Email-to-Ticket Test */}
          <form
            onSubmit={handleSimulateResendInbound}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
          >
            <div>
              <h4 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-500">
                Verify Inbound Email-to-Ticket Routing
              </h4>
              <p className="mt-0.5 text-xs text-slate-500">
                Runs the inbound email consolidation pipeline using your configured helpdesk email ({settings.helpdesk_email}).
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="email"
                required
                value={simFrom}
                onChange={(e) => setSimFrom(e.target.value)}
                placeholder="Sender email"
                className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <input
                type="text"
                required
                value={simSubject}
                onChange={(e) => setSimSubject(e.target.value)}
                placeholder="Email subject (include [TKT-XXXX] to test reply threading)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <textarea
              rows={2}
              value={simBody}
              onChange={(e) => setSimBody(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                Run Inbound Pipeline Test
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 4.5: ONLINE PAYMENTS */}
      {subTab === 'paystack' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Payment Gateway</div>
              <div
                className={`mt-1 text-sm font-semibold ${
                  status?.paystack_configured
                    ? status.paystack_mode === 'live'
                      ? 'text-emerald-700'
                      : 'text-blue-700'
                    : 'text-amber-700'
                }`}
              >
                {status?.paystack_configured
                  ? status.paystack_mode === 'live'
                    ? 'Live Mode Active'
                    : 'Test Mode Active'
                  : 'Not Configured'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Credentials are stored exclusively on the server and never exposed to the browser.
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Currency &amp; Channels</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                {settings.default_currency} &middot; M-Pesa, Card &amp; Bank
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {settings.default_currency === 'KES'
                  ? 'KES enables Safaricom M-Pesa STK Push, Visa/Mastercard, and Bank Transfer.'
                  : 'Switch Default Currency to KES in App Settings to enable direct M-Pesa STK Push.'}
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Payment Webhook Endpoint</div>
              <div className="mt-1 flex items-center gap-1.5">
                <code className="truncate rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-blue-700">
                  {paystackWebhookEndpoint}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(paystackWebhookEndpoint);
                    setCopiedPaystackWebhook(true);
                    setTimeout(() => setCopiedPaystackWebhook(false), 2000);
                  }}
                  className="rounded border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-50"
                  title="Copy payment webhook URL"
                >
                  {copiedPaystackWebhook ? (
                    <Check className="h-3.5 w-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-500">
                Verified via HMAC-SHA512 signature header
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-xs">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              How Online Checkout &amp; Webhooks Work
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-slate-600 leading-relaxed">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
                <div className="font-semibold text-slate-900">1. Server Configuration</div>
                <p>
                  Configure the payment gateway secret key in server environment secrets (test mode for sandbox validation or live mode for production).
                </p>
                <p>
                  Checkout sessions initialize server-side and open inline payment prompts using single-use session tokens.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
                <div className="font-semibold text-slate-900">2. Webhook Settlement</div>
                <p>
                  Point your payment gateway webhook URL to the endpoint above so asynchronous payment confirmations automatically mark invoices Paid.
                </p>
                <p>
                  Every webhook payload is authenticated with HMAC-SHA512 over the raw body and re-verified before issuing a receipt.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: ADMIN HTML EMAIL TEMPLATES */}
      {subTab === 'templates' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-col justify-between gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Client Email Notification Templates (HTML)
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Customize HTML layouts sent when tickets are logged, assigned (CC&apos;ing the technician), closed, replied to by staff, or broadcast via Email Campaigns.
                </p>
              </div>
              {activeTemplate && (
                <div className="text-xs text-slate-500 whitespace-nowrap">
                  Last edited by {activeTemplate.updated_by || 'System'} &middot;{' '}
                  {formatDateOnly(activeTemplate.updated_at)}
                </div>
              )}
            </div>

            {/* Template Selector Strip */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 px-5 py-3">
              {templates.map((tpl) => {
                const isSelected = tpl.template_key === activeTemplateKey;
                return (
                  <button
                    key={tpl.template_key}
                    type="button"
                    onClick={() => {
                      setFeedback(null);
                      setActiveTemplateKey(tpl.template_key);
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'border-blue-700 bg-blue-700 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {tpl.name}
                  </button>
                );
              })}
            </div>

            {activeTemplate && (
              <form onSubmit={handleSaveTemplate} className="space-y-5 p-5">
                <div className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 sm:flex-row sm:items-center">
                  <div className="text-xs text-slate-700">{activeTemplate.description}</div>
                  {templateIsDirty && (
                    <span className="text-xs font-medium text-amber-700 whitespace-nowrap">
                      Unsaved changes
                    </span>
                  )}
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-700">
                    Email Subject Template
                  </label>
                  <input
                    type="text"
                    required
                    value={editSubject}
                    onChange={(e) => setEditSubject(e.target.value)}
                    placeholder="[{{ticket_code}}] ..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="mt-1.5 text-xs text-slate-500">
                    Preview subject:{' '}
                    <span className="font-medium text-slate-800">{templatePreview.subject}</span>
                  </div>
                </div>

                {/* Clickable Placeholder Variable Buttons */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-700">
                      Insert Dynamic Variable into HTML (click at cursor)
                    </span>
                    <span className="text-xs text-slate-400">
                      Variables are HTML-escaped on delivery
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {placeholders.map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        title={p.label}
                        onClick={() => insertPlaceholderIntoHtml(p.key)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 whitespace-nowrap"
                      >
                        {`{{${p.key}}}`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Side-by-Side HTML Code Editor & Live Sandboxed Preview */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="flex flex-col">
                    <div className="mb-1.5 flex items-center justify-between">
                      <label className="text-xs font-medium text-slate-700">
                        HTML Source Code
                      </label>
                      <span className="text-[11px] text-slate-400">
                        Inline CSS recommended for email clients
                      </span>
                    </div>
                    <textarea
                      ref={htmlTextareaRef}
                      required
                      value={editHtml}
                      onChange={(e) => setEditHtml(e.target.value)}
                      spellCheck={false}
                      className="h-[460px] w-full rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-col">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-700">
                        Live Rendered Preview (Sample Ticket TKT-1042)
                      </span>
                      <span className="text-[11px] text-slate-400">Sandboxed render</span>
                    </div>
                    <iframe
                      title="Email template preview"
                      sandbox=""
                      srcDoc={templatePreview.html}
                      className="h-[460px] w-full rounded-lg border border-slate-200 bg-slate-100"
                    />
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="flex flex-col justify-between gap-3 border-t border-slate-200 pt-4 lg:flex-row lg:items-center">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="email"
                      value={templateTestEmail}
                      onChange={(e) => setTemplateTestEmail(e.target.value)}
                      placeholder="recipient@domain.com"
                      className="w-60 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSendTemplateTest}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send Sample Test
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleResetTemplate}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset Default HTML
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {saving ? 'Saving...' : 'Save Email Template'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* TAB: IMMUTABLE SYSTEM AUDIT LOG */}
      {subTab === 'audit' && <AuditLogsView />}

      {/* TAB: EXTERNAL SERVICES (SUPER ADMIN ONLY) */}
      {subTab === 'external_services' && currentUser.is_super_admin && (
        <ExternalServicesPanel
          onOpenConfigTab={(tab) => {
            setFeedback(null);
            setSubTab(tab);
          }}
        />
      )}

      {/* CREATE / EDIT SYSTEM USER MODAL */}
      {createUserOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {editingUser ? `Edit System User · ${editingUser.email}` : 'Create System User'}
              </h3>
              <button
                type="button"
                onClick={() => setCreateUserOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveUser} className="space-y-4 p-6 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Full Name</label>
                  <input
                    type="text"
                    required
                    value={uName}
                    onChange={(e) => setUName(e.target.value)}
                    placeholder="e.g. Grace Wanjiku"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Email Address</label>
                  <input
                    type="email"
                    required
                    disabled={Boolean(editingUser)}
                    value={uEmail}
                    onChange={(e) => setUEmail(e.target.value)}
                    placeholder="user@codexict.co.ke"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">System Role</label>
                  <select
                    value={uRole}
                    onChange={(e) => setURole(e.target.value as UserRole)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="Admin">Admin</option>
                    <option value="Dispatcher">Dispatcher</option>
                    <option value="Technician">Technician</option>
                    <option value="Client">Client</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Phone</label>
                  <input
                    type="text"
                    value={uPhone}
                    onChange={(e) => setUPhone(e.target.value)}
                    placeholder="+254 700 000000"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              {uRole === 'Client' ? (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Linked Client Organization
                  </label>
                  <select
                    value={uClientId}
                    onChange={(e) => setUClientId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="">Auto-create / match Client record by email</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.email})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Department / Field Specialty
                  </label>
                  <input
                    type="text"
                    value={uSpecialty}
                    onChange={(e) => setUSpecialty(e.target.value)}
                    placeholder="e.g. Fiber Optics & MikroTik Routing"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}

              {!editingUser && (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Sign-In Mode</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setUAuthProvider('local')}
                      className={`rounded-lg border px-3 py-2 text-left font-medium ${
                        uAuthProvider === 'local'
                          ? 'border-blue-600 bg-blue-50/50 text-blue-900'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      Password + Google
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUAuthProvider('google');
                        setUPassword('');
                      }}
                      className={`rounded-lg border px-3 py-2 text-left font-medium ${
                        uAuthProvider === 'google'
                          ? 'border-blue-600 bg-blue-50/50 text-blue-900'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      Google Sign-In Only
                    </button>
                  </div>
                </div>
              )}

              {(uAuthProvider === 'local' || editingUser) && (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    {editingUser ? 'New Password (leave blank to keep current)' : 'Initial Password'}
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    required={!editingUser && uAuthProvider === 'local'}
                    value={uPassword}
                    onChange={(e) => setUPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateUserOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingUser ? 'Update User' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
