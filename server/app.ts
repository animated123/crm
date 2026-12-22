import express from 'express';
import { initDatabase } from './db.ts';
import { createApiRouter } from './routes.ts';

export interface CreateExpressAppOptions {
  mountRootApiFallback?: boolean;
}

function resolveAllowedCorsOrigin(req: express.Request): string | null {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return null;

  const rawAllowed = String(process.env.CORS_ORIGIN || '').trim();
  if (rawAllowed && rawAllowed !== '*') {
    const allowedList = rawAllowed
      .split(',')
      .map((o) => o.trim())
      .filter((o) => o && o !== '*');
    if (allowedList.includes(origin)) {
      return origin;
    }
  }

  try {
    const originUrl = new URL(origin);
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (requestHost && originUrl.host.toLowerCase() === requestHost) {
      return origin;
    }
  } catch {
    return null;
  }

  return null;
}

export function createExpressApp(options: CreateExpressAppOptions = {}): express.Express {
  initDatabase();

  const app = express();
  app.set('trust proxy', true);

  app.use('/api', (req, res, next) => {
    const allowedOrigin = resolveAllowedCorsOrigin(req);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Requested-With, svix-id, svix-timestamp, svix-signature, x-webhook-secret, x-inbound-secret, x-payment-signature, x-paystack-signature',
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '12mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  const apiRouter = createApiRouter();
  app.use('/api', apiRouter);
  if (options.mountRootApiFallback) {
    app.use('/', apiRouter);
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('Unhandled API error:', err);
      if (res.headersSent) return;
      const message = err instanceof Error ? err.message : 'Internal server error.';
      res.status(500).json({ error: message });
    },
  );

  return app;
}
