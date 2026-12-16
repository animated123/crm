import fs from 'node:fs';
import path from 'node:path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

interface FirebaseAppletConfig {
  projectId?: string;
  authDomain?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

let cachedConfig: FirebaseAppletConfig | null = null;

function loadFirebaseConfig(): FirebaseAppletConfig {
  if (cachedConfig) return cachedConfig;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    cachedConfig = {};
    return cachedConfig;
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    cachedConfig = JSON.parse(raw) as FirebaseAppletConfig;
  } catch {
    cachedConfig = {};
  }
  return cachedConfig;
}

export function isFirebaseConfigured(): boolean {
  const cfg = loadFirebaseConfig();
  return Boolean(
    cfg.projectId &&
      cfg.projectId !== 'remixed-project-id' &&
      cfg.apiKey &&
      cfg.authDomain,
  );
}

export function getFirebaseRuntimeStatus(): {
  firebase_configured: boolean;
  firebase_project_id: string;
  firebase_auth_domain: string;
} {
  const cfg = loadFirebaseConfig();
  return {
    firebase_configured: isFirebaseConfigured(),
    firebase_project_id: cfg.projectId || '',
    firebase_auth_domain: cfg.authDomain || '',
  };
}

function getFirebaseAdminApp() {
  const cfg = loadFirebaseConfig();
  if (!isFirebaseConfigured() || !cfg.projectId) {
    throw new Error('Firebase is not configured in firebase-applet-config.json.');
  }
  return getApps().length > 0 ? getApp() : initializeApp({ projectId: cfg.projectId });
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
}

export async function verifyFirebaseGoogleIdToken(
  idToken: string,
): Promise<VerifiedFirebaseUser> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase ID token.');
  }
  const app = getFirebaseAdminApp();
  const decoded = await getAuth(app).verifyIdToken(idToken);
  const email = (decoded.email || '').trim().toLowerCase();
  if (!email) {
    throw new Error('Google account did not provide an email address.');
  }
  if (decoded.email_verified !== true) {
    throw new Error('Google account email is not verified.');
  }
  return {
    uid: decoded.uid,
    email,
    emailVerified: true,
    name: String(decoded.name || email.split('@')[0]).trim(),
    picture: decoded.picture || null,
  };
}
