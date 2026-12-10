import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

type Role = 'a' | 'b';
type Room = Partial<Record<Role, WebSocket>>;

function equalToken(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function frameSize(data: RawData): number {
  if (Array.isArray(data)) return data.reduce((size, part) => size + part.byteLength, 0);
  return data.byteLength;
}

/** A loopback-only relay for transport testing. It does not implement E2EE or device pairing. */
export function createDevelopmentRelay(token: string): { server: Server; close: () => Promise<void> } {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Development token must be 32 random bytes in hex');
  const rooms = new Map<string, Room>();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 60 * 1024, perMessageDeflate: false });
  const server = createServer((_request, response) => {
    response.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    response.end('Not found');
  });

  server.on('upgrade', (request, socket, head) => {
    const host = (request.headers.host ?? '').split(':')[0]?.toLowerCase();
    const remote = request.socket.remoteAddress ?? '';
    const auth = request.headers.authorization ?? '';
    const match = /^\/v0\/rooms\/([0-9a-f]{32})\/(a|b)$/.exec(request.url ?? '');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) ||
        !host || !['127.0.0.1', 'localhost'].includes(host) || request.headers.origin || !match ||
        !auth.startsWith('Bearer ') || !equalToken(auth.slice(7), token)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    if (sockets.clients.size >= 100) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    const [, roomId, rawRole] = match;
    const role = rawRole as Role;
    const room = rooms.get(roomId) ?? {};
    if (room[role]) {
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => {
      room[role] = client;
      rooms.set(roomId, room);
      const otherRole: Role = role === 'a' ? 'b' : 'a';
      const peer = room[otherRole];
      if (peer?.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ type: 'peer-online' }));
        peer.send(JSON.stringify({ type: 'peer-online' }));
      }
      client.on('message', (data, binary) => {
        if (!binary) { client.close(1003, 'Binary payload required'); return; }
        const destination = room[otherRole];
        if (!destination || destination.readyState !== WebSocket.OPEN) {
          client.send(JSON.stringify({ type: 'peer-unavailable' }));
          return;
        }
        if (destination.bufferedAmount + frameSize(data) > 1024 * 1024) {
          destination.terminate();
          client.close(1013, 'Peer is too slow');
          return;
        }
        destination.send(data, { binary: true }, (error) => { if (error) destination.terminate(); });
      });
      client.on('error', () => client.terminate());
      client.on('close', () => {
        if (room[role] === client) delete room[role];
        const destination = room[otherRole];
        if (destination?.readyState === WebSocket.OPEN) destination.send(JSON.stringify({ type: 'peer-offline' }));
        if (!room.a && !room.b) rooms.delete(roomId);
      });
    });
  });
  return {
    server,
    close: async () => {
      for (const client of sockets.clients) client.terminate();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      sockets.close();
    },
  };
}
