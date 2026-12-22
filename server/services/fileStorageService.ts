import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE_DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join('/tmp', 'fieldgrid-data')
    : path.resolve(process.cwd(), 'data');

export const RECEIPTS_DIR = path.resolve(BASE_DATA_DIR, 'receipts');
export const BRANDING_DIR = path.resolve(BASE_DATA_DIR, 'branding');

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024; // 8 MB
const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB

const RECEIPT_ALLOWED_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

const LOGO_ALLOWED_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
};

export interface DecodedUpload {
  buffer: Buffer;
  contentType: string;
  extension: string;
  safeFilename: string;
}

function sanitizeFilename(raw: string, fallbackExt: string): string {
  const base = path.basename(raw || `file${fallbackExt}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const trimmed = base.slice(0, 80);
  if (!trimmed) return `file${fallbackExt}`;
  return trimmed.includes('.') ? trimmed : `${trimmed}${fallbackExt}`;
}

export function decodeBase64Upload(params: {
  dataUrlOrBase64: string;
  filename?: string;
  contentType?: string;
  allowedTypes: Record<string, string>;
  maxBytes: number;
}): DecodedUpload {
  const raw = String(params.dataUrlOrBase64 || '').trim();
  if (!raw) {
    throw new Error('No file data provided.');
  }

  let declaredMime = String(params.contentType || '').trim().toLowerCase();
  let b64 = raw;

  const dataUrlMatch = raw.match(/^data:([^;,]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    declaredMime = dataUrlMatch[1].trim().toLowerCase();
    b64 = dataUrlMatch[2].trim();
  }

  if (declaredMime === 'image/jpg') declaredMime = 'image/jpeg';

  const ext = params.allowedTypes[declaredMime];
  if (!ext) {
    const allowedList = Array.from(new Set(Object.values(params.allowedTypes))).join(', ');
    throw new Error(`Unsupported file type. Allowed formats: ${allowedList}.`);
  }

  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.byteLength) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.byteLength > params.maxBytes) {
    throw new Error(`File exceeds maximum size of ${Math.round(params.maxBytes / (1024 * 1024))} MB.`);
  }

  return {
    buffer,
    contentType: declaredMime,
    extension: ext,
    safeFilename: sanitizeFilename(params.filename || `upload${ext}`, ext),
  };
}

function resolveConfinedPath(baseDir: string, storageKey: string): string | null {
  if (!storageKey) return null;
  const cleanKey = path.basename(storageKey);
  if (!cleanKey || cleanKey !== storageKey || cleanKey.includes('..')) {
    return null;
  }
  const resolved = path.resolve(baseDir, cleanKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function saveExpenseReceiptFile(params: {
  dataUrlOrBase64: string;
  filename?: string;
  contentType?: string;
}): { storageKey: string; filename: string; contentType: string; size: number } {
  const decoded = decodeBase64Upload({
    ...params,
    allowedTypes: RECEIPT_ALLOWED_TYPES,
    maxBytes: MAX_RECEIPT_BYTES,
  });

  fs.mkdirSync(RECEIPTS_DIR, { recursive: true });
  const storageKey = `rcp-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${decoded.extension}`;
  const target = resolveConfinedPath(RECEIPTS_DIR, storageKey);
  if (!target) {
    throw new Error('Invalid receipt storage path.');
  }
  fs.writeFileSync(target, decoded.buffer);

  return {
    storageKey,
    filename: decoded.safeFilename,
    contentType: decoded.contentType,
    size: decoded.buffer.byteLength,
  };
}

export function getExpenseReceiptPath(storageKey: string): string | null {
  const resolved = resolveConfinedPath(RECEIPTS_DIR, storageKey);
  if (!resolved || !fs.existsSync(resolved)) return null;
  return resolved;
}

export function removeExpenseReceiptFile(storageKey: string): void {
  const resolved = resolveConfinedPath(RECEIPTS_DIR, storageKey);
  if (resolved && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // Ignore cleanup error
    }
  }
}

export function saveInvoiceLogoFile(params: {
  dataUrlOrBase64: string;
  filename?: string;
  contentType?: string;
}): { storageKey: string; contentType: string; size: number } {
  const decoded = decodeBase64Upload({
    ...params,
    allowedTypes: LOGO_ALLOWED_TYPES,
    maxBytes: MAX_LOGO_BYTES,
  });

  fs.mkdirSync(BRANDING_DIR, { recursive: true });
  const storageKey = `logo-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${decoded.extension}`;
  const target = resolveConfinedPath(BRANDING_DIR, storageKey);
  if (!target) {
    throw new Error('Invalid logo storage path.');
  }
  fs.writeFileSync(target, decoded.buffer);

  return {
    storageKey,
    contentType: decoded.contentType,
    size: decoded.buffer.byteLength,
  };
}

export function getInvoiceLogoFilePath(storageKey: string): {
  filePath: string;
  contentType: string;
} | null {
  const resolved = resolveConfinedPath(BRANDING_DIR, storageKey);
  if (resolved && fs.existsSync(resolved)) {
    const ext = path.extname(resolved).toLowerCase();
    const contentType =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/jpeg';
    return { filePath: resolved, contentType };
  }
  return null;
}

export function removeInvoiceLogoFile(storageKey: string): void {
  const resolved = resolveConfinedPath(BRANDING_DIR, storageKey);
  if (resolved && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // Ignore cleanup error
    }
  }
}

export function resolveDefaultLogoFilePath(): { filePath: string; contentType: string } | null {
  const candidates = [
    path.resolve(process.cwd(), 'public', 'images', 'Logo_new.png'),
    path.resolve(process.cwd(), 'images', 'Logo_new.png'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return { filePath, contentType: 'image/png' };
    }
  }
  return null;
}
