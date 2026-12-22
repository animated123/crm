import React, { useState } from 'react';
import {
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Phone,
  ShieldAlert,
  User,
} from 'lucide-react';
import {
  loginWithCredentials,
  registerClientAccount,
  setupInitialAdmin,
  signInWithFirebaseGoogle,
} from '../lib/api.ts';
import { signInWithGooglePopup } from '../lib/firebase.ts';
import type { UserAccount } from '../../shared/types.ts';

interface LoginPageProps {
  portalTitle: string;
  companyName: string;
  googleEnabled: boolean;
  needsAdminSetup?: boolean;
  onAuthenticated: (user: UserAccount) => void;
}

type AuthMode = 'signin' | 'signup';

export const LoginPage: React.FC<LoginPageProps> = ({
  portalTitle,
  companyName,
  googleEnabled,
  needsAdminSetup = false,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [name, setName] = useState('');
  const [companyInput, setCompanyInput] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    setError(null);
    setPassword('');
    setConfirmPassword('');
  }

  async function handleSignInSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await loginWithCredentials(email.trim(), password);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSignUpSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      if (needsAdminSetup) {
        const res = await setupInitialAdmin({
          name: name.trim(),
          email: email.trim(),
          password,
        });
        onAuthenticated(res.user);
      } else {
        const res = await registerClientAccount({
          name: name.trim(),
          email: email.trim(),
          password,
          company_name: companyInput.trim(),
          phone: phone.trim(),
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setLoading(true);
    try {
      const fbUser = await signInWithGooglePopup();
      const res = await signInWithFirebaseGoogle(fbUser.idToken);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Sign-In could not be completed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid min-h-screen grid-cols-1 bg-[#F8FAFC] text-[#0F172A] lg:grid-cols-12">
      {/* Left Operational Showcase Panel (bigger screens only) */}
      <section className="hidden flex-col justify-between bg-slate-900 p-8 text-white lg:col-span-6 lg:flex lg:p-12">
        <div className="flex items-center gap-3">
          <img
            src="/assets/aistudio/ISMP_logo_2_956d0cb7.jpeg"
            alt="ISMP Logo"
            className="h-10 w-10 rounded-xl border border-slate-700/80 object-cover"
          />
          <div className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
            {portalTitle}
          </div>
        </div>

        <div className="my-10 space-y-8">
          <div className="max-w-xl">
            <h1
              className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl"
              style={{ textWrap: 'balance' }}
            >
              Field Service, Inventory &amp; Project Cost Operations
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Coordinate dispatch teams, monitor SLA cutoff deadlines, track warehouse stock and
              project budgets in KSh, and manage client billing from a unified workspace.
            </p>
          </div>

          <div className="relative overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
            {!imgFailed ? (
              <img
                src="/src/assets/images/rack_after_cabling_1797359003532.jpg"
                alt="Structured network rack cabling and field infrastructure deployment"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="h-52 w-full object-cover opacity-85 sm:h-60"
              />
            ) : (
              <div className="flex h-52 w-full items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 sm:h-60">
                <span className="font-display text-sm font-semibold text-slate-300">
                  {companyName}
                </span>
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/30 to-transparent" />
            <div className="absolute bottom-0 left-0 right-0 p-5">
              <div className="text-xs font-medium text-slate-300">
                Enterprise ICT &amp; Infrastructure CRM
              </div>
              <div className="mt-0.5 font-display text-sm font-semibold text-white">
                NOC Dispatch · Site Assets · Jobcards · Invoicing
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-x-8 gap-y-4 border-t border-slate-800 pt-6 text-xs sm:grid-cols-2">
            <div>
              <div className="font-display font-semibold text-white">
                01. SLA Dispatch &amp; Jobcards
              </div>
              <p className="mt-1 text-slate-400">
                Live cutoff timers, site checklists, and digital client sign-off.
              </p>
            </div>
            <div>
              <div className="font-display font-semibold text-white">
                02. Project Cost &amp; Margin
              </div>
              <p className="mt-1 text-slate-400">
                Budget utilization tracking, stock issuance, and billable invoicing in KSh.
              </p>
            </div>
            <div>
              <div className="font-display font-semibold text-white">
                03. Inventory &amp; Restock
              </div>
              <p className="mt-1 text-slate-400">
                Serialized hardware tracking, reservations, and reorder drafts.
              </p>
            </div>
            <div>
              <div className="font-display font-semibold text-white">
                04. Email-to-Ticket Sync
              </div>
              <p className="mt-1 text-slate-400">
                Automated Resend inbound threading with unified ticket replies.
              </p>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-800 pt-5 text-xs text-slate-400">{companyName}</div>
      </section>

      {/* Right Authentication Panel */}
      <section className="flex items-center justify-center p-6 sm:p-10 lg:col-span-6 lg:p-12">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 sm:p-8">
          {needsAdminSetup ? (
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-700">
                <ShieldAlert className="h-4 w-4" />
                <span>Initial Workspace Bootstrap</span>
              </div>
              <h2 className="mt-2 font-display text-xl font-bold tracking-tight text-slate-900">
                Create Primary Admin Account
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                No users exist in {portalTitle} yet. Create the first Administrator account to
                unlock the CRM.
              </p>

              <form onSubmit={(e) => void handleSignUpSubmit(e)} className="mt-6 space-y-4">
                <div>
                  <label
                    htmlFor="setup-name"
                    className="mb-1.5 block text-xs font-medium text-slate-700"
                  >
                    Administrator Name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="setup-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your full name"
                      className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="setup-email"
                    className="mb-1.5 block text-xs font-medium text-slate-700"
                  >
                    Admin Email
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="setup-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@codexict.co.ke"
                      className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="setup-password"
                    className="mb-1.5 block text-xs font-medium text-slate-700"
                  >
                    Password (min 8 characters)
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="setup-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create strong password"
                      className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="setup-confirm"
                    className="mb-1.5 block text-xs font-medium text-slate-700"
                  >
                    Confirm Password
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="setup-confirm"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repeat password"
                      className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                {error && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <span>{loading ? 'Creating Admin...' : 'Initialize Admin Account'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3.5">
                <img
                  src="/assets/aistudio/ISMP_logo_2_956d0cb7.jpeg"
                  alt="ISMP Logo"
                  className="h-12 w-12 shrink-0 rounded-xl border border-slate-200 object-cover"
                />
                <div className="min-w-0">
                  <h2 className="font-display text-xl font-bold tracking-tight text-slate-900">
                    {mode === 'signin'
                      ? `Sign in to ${portalTitle}`
                      : `Create ${portalTitle} Account`}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">
                    {mode === 'signin'
                      ? 'Authorized credentials or Google authentication required.'
                      : 'Register a client portal account to submit tickets and track jobs.'}
                  </p>
                </div>
              </div>

              {/* Sign In / Sign Up Mode Switcher */}
              <div className="mt-5 grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className={`rounded-md py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === 'signin'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className={`rounded-md py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === 'signup'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign Up
                </button>
              </div>

              <div className="mt-5 space-y-5">
                {googleEnabled && (
                  <>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void handleGoogleSignIn()}
                      className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                    >
                      <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.09.73-2.48 1.16-4.22 1.16-3.24 0-5.99-2.19-6.97-5.13H1.04v3.14C3.05 21.14 7.21 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.03 14.02c-.25-.73-.39-1.51-.39-2.32s.14-1.59.39-2.32V6.24H1.04C.38 7.55 0 9.03 0 11.7s.38 4.15 1.04 5.46l3.99-3.14z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.8 0 3.41.62 4.68 1.83l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.86 1.04 7.04l3.99 3.14c.98-2.94 3.73-5.43 6.97-5.43z"
                        />
                      </svg>
                      <span>{loading ? 'Connecting...' : 'Continue with Google'}</span>
                    </button>

                    <div className="relative flex items-center">
                      <div className="flex-grow border-t border-slate-200" />
                      <span className="mx-3 shrink-0 text-[11px] font-medium text-slate-400">
                        {mode === 'signin' ? 'or sign in with email' : 'or register with email'}
                      </span>
                      <div className="flex-grow border-t border-slate-200" />
                    </div>
                  </>
                )}

                {mode === 'signin' ? (
                  <form onSubmit={(e) => void handleSignInSubmit(e)} className="space-y-4">
                    <div>
                      <label
                        htmlFor="login-email"
                        className="mb-1.5 block text-xs font-medium text-slate-700"
                      >
                        Work Email
                      </label>
                      <div className="relative">
                        <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          id="login-email"
                          type="email"
                          autoComplete="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@codexict.co.ke"
                          className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="login-password"
                        className="mb-1.5 block text-xs font-medium text-slate-700"
                      >
                        Password
                      </label>
                      <div className="relative">
                        <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          id="login-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
                        >
                          {showPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {error && (
                      <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                        {error}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={loading}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </form>
                ) : (
                  <form onSubmit={(e) => void handleSignUpSubmit(e)} className="space-y-3.5">
                    <div>
                      <label
                        htmlFor="signup-name"
                        className="mb-1 block text-xs font-medium text-slate-700"
                      >
                        Full Name
                      </label>
                      <div className="relative">
                        <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          id="signup-name"
                          type="text"
                          required
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="Jane Doe"
                          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="signup-company"
                          className="mb-1 block text-xs font-medium text-slate-700"
                        >
                          Company (Optional)
                        </label>
                        <div className="relative">
                          <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                          <input
                            id="signup-company"
                            type="text"
                            value={companyInput}
                            onChange={(e) => setCompanyInput(e.target.value)}
                            placeholder="Organization name"
                            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="signup-phone"
                          className="mb-1 block text-xs font-medium text-slate-700"
                        >
                          Phone (Optional)
                        </label>
                        <div className="relative">
                          <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                          <input
                            id="signup-phone"
                            type="tel"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            placeholder="+254 7XX XXX XXX"
                            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="signup-email"
                        className="mb-1 block text-xs font-medium text-slate-700"
                      >
                        Email Address
                      </label>
                      <div className="relative">
                        <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          id="signup-email"
                          type="email"
                          autoComplete="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@company.co.ke"
                          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="signup-password"
                          className="mb-1 block text-xs font-medium text-slate-700"
                        >
                          Password (8+ chars)
                        </label>
                        <div className="relative">
                          <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                          <input
                            id="signup-password"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            required
                            minLength={8}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Min 8 characters"
                            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
                          >
                            {showPassword ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="signup-confirm"
                          className="mb-1 block text-xs font-medium text-slate-700"
                        >
                          Confirm Password
                        </label>
                        <input
                          id="signup-confirm"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          minLength={8}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Repeat password"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                    </div>

                    {error && (
                      <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                        {error}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={loading}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <span>{loading ? 'Creating account...' : 'Create Account'}</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </form>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
};
