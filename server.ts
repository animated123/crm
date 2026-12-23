import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createExpressApp } from './server/app.ts';
import { setupRealtimeWebSocket } from './server/realtime.ts';
import { checkSlaCutoffsAndNotify } from './server/services/emailService.ts';
import { pollImapHelpdeskInbox } from './server/services/inboundEmailService.ts';
import { runDailyAutomationChecks } from './server/services/schedulerService.ts';

const PORT = Number(process.env.PORT || 3000);

async function startServer(): Promise<void> {
  const app = createExpressApp();

  const httpServer = http.createServer(app);
  setupRealtimeWebSocket(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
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

  // Run daily AMC expiry alerts & weekly-deduped overdue invoice reminders (startup + every 6h)
  setTimeout(() => {
    void runDailyAutomationChecks().catch(() => {
      // Non-fatal background automation guard
    });
  }, 15_000);
  setInterval(() => {
    void runDailyAutomationChecks().catch(() => {
      // Non-fatal background automation guard
    });
  }, 6 * 60 * 60 * 1000);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`FieldGrid server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
