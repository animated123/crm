import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { initDatabase } from './server/db.ts';
import { createApiRouter } from './server/routes.ts';
import { setupRealtimeWebSocket } from './server/realtime.ts';
import { checkSlaCutoffsAndNotify } from './server/services/emailService.ts';
import { pollImapHelpdeskInbox } from './server/services/inboundEmailService.ts';

const PORT = 3000;

async function startServer(): Promise<void> {
  initDatabase();

  const app = express();
  app.set('trust proxy', true);
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.use('/api', createApiRouter());

  const httpServer = http.createServer(app);
  setupRealtimeWebSocket(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Run SLA cutoff monitor & helpdesk IMAP inbox poller every 30 seconds
  setInterval(() => {
    void checkSlaCutoffsAndNotify().catch(() => {
      // Non-fatal background monitor guard
    });
    void pollImapHelpdeskInbox().catch(() => {
      // Non-fatal IMAP poll guard
    });
  }, 30_000);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`FieldGrid server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
