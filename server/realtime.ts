import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { getUserById, verifyToken } from './auth.ts';
import type { UserAccount } from '../shared/types.ts';

interface SocketMeta {
  ws: WebSocket;
  user: UserAccount;
}

const connectedClients = new Set<SocketMeta>();

export function setupRealtimeWebSocket(server: HttpServer): void {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const token = url.searchParams.get('token') || '';
      const payload = verifyToken(token);
      if (!payload) {
        ws.close(4001, 'Unauthorized');
        return;
      }
      const user = getUserById(payload.uid);
      if (!user) {
        ws.close(4001, 'Unauthorized');
        return;
      }

      const meta: SocketMeta = { ws, user };
      connectedClients.add(meta);

      ws.send(
        JSON.stringify({
          event: 'session:connected',
          data: { userId: user.id, role: user.role },
          timestamp: new Date().toISOString(),
        }),
      );

      ws.on('close', () => {
        connectedClients.delete(meta);
      });

      ws.on('error', () => {
        connectedClients.delete(meta);
      });
    } catch {
      ws.close(4000, 'Invalid connection');
    }
  });
}

export function broadcastEvent(
  event: string,
  data: Record<string, unknown>,
  clientIdScope?: number | null,
): void {
  const message = JSON.stringify({
    event,
    data,
    timestamp: new Date().toISOString(),
  });

  for (const client of connectedClients) {
    if (client.ws.readyState !== WebSocket.OPEN) continue;

    // Enforce tenant isolation for Client role over WebSocket
    if (client.user.role === 'Client') {
      if (clientIdScope == null || client.user.client_id !== clientIdScope) {
        continue;
      }
    }

    try {
      client.ws.send(message);
    } catch {
      connectedClients.delete(client);
    }
  }
}
