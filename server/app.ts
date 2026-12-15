import express from 'express';
import { initDatabase } from './db.ts';
import { createApiRouter } from './routes.ts';

export interface CreateExpressAppOptions {
  mountRootApiFallback?: boolean;
}

export function createExpressApp(options: CreateExpressAppOptions = {}): express.Express {
  initDatabase();

  const app = express();
  app.set('trust proxy', true);

  // Support cross-origin requests from split Cloudflare Pages / Vercel frontends
  const allowedOrigin = (process.env.CORS_ORIGIN || '*').trim();
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (allowedOrigin === '*' && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (allowedOrigin !== '*') {
      const allowedList = allowedOrigin.split(',').map((o) => o.trim()).filter(Boolean);
      if (origin && allowedList.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, svix-id, svix-timestamp, svix-signature, x-webhook-secret, x-inbound-secret, x-payment-signature');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '8mb',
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

  return app;
}
