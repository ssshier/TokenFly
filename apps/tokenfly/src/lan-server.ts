import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';

const MAGIC = Buffer.from('TFL1', 'ascii');
const ROOM_ID_BYTES = 16;
const HEADER_BYTES = MAGIC.length + ROOM_ID_BYTES;
const MAX_FRAME_BYTES = 60 * 1024;
const MAX_CONNECTIONS = 16;
const HEADER_TIMEOUT_MS = 5_000;

export interface LanConnectionHandle {
  isOpen(): boolean;
  send(frame: Uint8Array): void;
  close(): void;
}

export interface LanConnectionCallbacks {
  onFrame: (frame: Buffer) => void;
  onClose: () => void;
}

/**
 * Lightweight LAN TCP listener carrying raw length-prefixed Noise XX E2EE frames.
 *
 * Uses raw TCP (not HTTP/WS) so Android can keep `usesCleartextTraffic="false"`
 * for HTTP while racing direct LAN connections alongside the Relay. Every frame
 * is still mutually authenticated and encrypted by Noise_XX_25519_ChaChaPoly_SHA256.
 *
 * Wire format:
 *   - Client preface: 4-byte ASCII "TFL1" + 16-byte raw roomId
 *   - Bidirectional frames: 4-byte big-endian uint32 length (1..61440) + payload
 */
export class LanE2eeServer {
  private server: Server | null = null;
  private port = 0;
  private closed = false;
  private readonly sockets = new Set<Socket>();
  private readonly onAcceptRoom: (roomId: string, handle: LanConnectionHandle) => LanConnectionCallbacks | null;
  private readonly onLog?: (message: string) => void;

  constructor(
    onAcceptRoom: (roomId: string, handle: LanConnectionHandle) => LanConnectionCallbacks | null,
    onLog?: (message: string) => void,
  ) {
    this.onAcceptRoom = onAcceptRoom;
    this.onLog = onLog;
  }

  async start(preferredPort = 0): Promise<string[]> {
    if (this.closed || this.server) return this.getEndpoints();
    const server = createServer((socket) => this.handleSocket(socket));
    this.server = server;
    return new Promise<string[]>((resolve) => {
      const onError = (err: Error) => {
        this.onLog?.(`LAN E2EE listener unavailable: ${err.message}`);
        this.server = null;
        this.port = 0;
        resolve([]);
      };
      server.once('error', onError);
      server.listen(preferredPort, '0.0.0.0', () => {
        server.off('error', onError);
        const addr = server.address() as AddressInfo | null;
        this.port = addr?.port ?? 0;
        server.unref();
        server.on('error', (err) => {
          this.onLog?.(`LAN E2EE listener error: ${err.message}`);
        });
        const endpoints = this.getEndpoints();
        if (endpoints.length > 0) {
          this.onLog?.(`LAN E2EE listener ready on port ${this.port} (${endpoints.join(', ')})`);
        }
        resolve(endpoints);
      });
    });
  }

  getPort(): number {
    return this.closed ? 0 : this.port;
  }

  getEndpoints(): string[] {
    if (this.closed || !this.server || this.port <= 0) return [];
    const results: string[] = [];
    const seen = new Set<string>();
    const ifaces = networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.family !== 'IPv4' || entry.internal) continue;
        if (entry.address.startsWith('169.254.')) continue;
        const ep = `${entry.address}:${this.port}`;
        if (!seen.has(ep)) {
          seen.add(ep);
          results.push(ep);
        }
      }
    }
    return results.slice(0, 8);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const socket of this.sockets) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this.sockets.clear();
    if (this.server) {
      try { this.server.close(); } catch { /* ignore */ }
      this.server = null;
    }
    this.port = 0;
  }

  private handleSocket(socket: Socket): void {
    if (this.closed || this.sockets.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);

    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let callbacks: LanConnectionCallbacks | null = null;
    let notifiedClose = false;

    const cleanup = () => {
      if (notifiedClose) return;
      notifiedClose = true;
      clearTimeout(headerTimer);
      this.sockets.delete(socket);
      try { callbacks?.onClose(); } catch { /* ignore */ }
      callbacks = null;
    };

    const headerTimer = setTimeout(() => {
      if (!callbacks) socket.destroy();
    }, HEADER_TIMEOUT_MS);
    headerTimer.unref();

    const handle: LanConnectionHandle = {
      isOpen: () => !this.closed && !notifiedClose && !socket.destroyed && socket.writable,
      send: (frame: Uint8Array) => {
        if (!handle.isOpen() || frame.byteLength === 0 || frame.byteLength > MAX_FRAME_BYTES) {
          throw new Error('LAN socket is unavailable');
        }
        const header = Buffer.allocUnsafe(4);
        header.writeUInt32BE(frame.byteLength, 0);
        socket.write(Buffer.concat([header, frame]));
      },
      close: () => {
        if (!socket.destroyed) socket.destroy();
        cleanup();
      },
    };

    socket.on('data', (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (!callbacks) {
        if (buffer.length > HEADER_BYTES + MAX_FRAME_BYTES + 4) {
          socket.destroy();
          return;
        }
        if (buffer.length < HEADER_BYTES) return;
        if (!buffer.subarray(0, MAGIC.length).equals(MAGIC)) {
          socket.destroy();
          return;
        }
        const roomId = buffer.subarray(MAGIC.length, HEADER_BYTES).toString('hex');
        buffer = buffer.subarray(HEADER_BYTES);
        clearTimeout(headerTimer);
        callbacks = this.onAcceptRoom(roomId, handle);
        if (!callbacks) {
          socket.destroy();
          return;
        }
      }
      while (buffer.length >= 4 && !socket.destroyed) {
        const frameLen = buffer.readUInt32BE(0);
        if (frameLen === 0 || frameLen > MAX_FRAME_BYTES) {
          socket.destroy();
          return;
        }
        if (buffer.length < 4 + frameLen) break;
        const frame = Buffer.from(buffer.subarray(4, 4 + frameLen));
        buffer = buffer.subarray(4 + frameLen);
        try {
          callbacks.onFrame(frame);
        } catch {
          socket.destroy();
          return;
        }
      }
    });

    socket.on('close', cleanup);
    socket.on('error', () => {
      socket.destroy();
      cleanup();
    });
  }
}
