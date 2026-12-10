import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

type RpcId = number | string;
type PermissionResult = acp.RequestPermissionResponse;
type PendingPermission = {
  request: PermissionRequest;
  resolve: (result: PermissionResult) => void;
  reject: (error: Error) => void;
};

export interface PermissionRequest {
  id: RpcId;
  sessionId: string;
  toolCall: unknown;
  options: Array<{ optionId: string; name: string; kind: string }>;
}

export interface AcpClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  maxLineBytes?: number;
}

/** Owns one ACP v1 process and its official SDK connection. */
export class AcpClient extends EventEmitter {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly connection: acp.ClientConnection;
  private readonly permissions = new Map<RpcId, PendingPermission>();
  private lastStderrHint = '';
  private ended = false;

  constructor(options: AcpClientOptions) {
    super();
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Drain stderr without printing secrets; retain only a short redacted hint if the process exits unexpectedly.
    this.child.stderr.on('data', (chunk: Buffer | string) => {
      const text = (typeof chunk === 'string' ? chunk : chunk.toString('utf8')).trim();
      if (!text) return;
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const last = lines.at(-1);
      if (last) {
        this.lastStderrHint = last
          .replace(/(Bearer\s+|sk-[A-Za-z0-9_-]{8,}|token[=:]\s*['"]?)[A-Za-z0-9._-]+/gi, '$1[redacted]')
          .slice(0, 160);
      }
    });
    const app = acp.client({ name: 'tokenfly' })
      .onNotification(acp.methods.client.session.update, ({ params }) => { this.emit('update', params); })
      .onRequest(acp.methods.client.session.requestPermission, ({ params, requestId, signal }) => {
        if (requestId === null) throw new Error('Permission request must have a non-null ID');
        return new Promise<PermissionResult>((resolve, reject) => {
          const request: PermissionRequest = { id: requestId, sessionId: params.sessionId, toolCall: params.toolCall, options: params.options };
          this.permissions.set(requestId, { request, resolve, reject });
          signal.addEventListener('abort', () => {
            this.permissions.delete(requestId);
            reject(new Error('Permission request closed'));
          }, { once: true });
          this.emit('permission', request);
        });
      });
    const output = Writable.toWeb(this.child.stdin) as unknown as WritableStream<Uint8Array>;
    const input = Readable.toWeb(this.child.stdout) as unknown as ReadableStream<Uint8Array>;
    this.connection = app.connect(acp.ndJsonStream(output, input, { maxMessageBytes: options.maxLineBytes ?? 1024 * 1024 }));
    void this.connection.closed.then(() => this.end(new Error('ACP connection closed')));
    this.child.on('error', (error) => this.end(error));
    this.child.on('exit', (code, signal) => {
      const hint = code && code !== 0 && this.lastStderrHint ? `: ${this.lastStderrHint}` : '';
      this.end(new Error(`ACP process exited (code=${code}, signal=${signal})${hint}`));
    });
    this.child.stdin.on('error', (error) => this.end(error));
  }

  async initialize(): Promise<unknown> {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'tokenfly', title: 'TokenFly', version: '0.1.0' },
    }, 15_000);
  }

  request(method: string, params: unknown, timeoutMs = 0): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error('ACP process is not running'));
    return this.connection.agent.request<unknown, unknown>(method, params, timeoutMs > 0 ? {
      cancellationSignal: AbortSignal.timeout(timeoutMs), stopWaitingOnCancel: true,
    } : undefined);
  }

  respondPermission(id: RpcId, optionId: string): void {
    const pending = this.permissions.get(id);
    if (!pending || !pending.request.options.some((option) => option.optionId === optionId)) {
      throw new Error('Approval is no longer pending or the option is invalid');
    }
    this.permissions.delete(id);
    pending.resolve({ outcome: { outcome: 'selected', optionId } });
  }

  rejectPermissionRequest(id: RpcId): void {
    const pending = this.permissions.get(id);
    if (!pending) return;
    this.permissions.delete(id);
    pending.reject(new Error('Unknown or inactive session'));
  }

  cancelTurn(sessionId: string): void {
    if (this.ended) throw new Error('ACP process is not running');
    void this.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId })
      .catch((error: unknown) => this.end(error instanceof Error ? error : new Error('ACP cancellation failed')));
    for (const [id, pending] of this.permissions) {
      if (pending.request.sessionId === sessionId) {
        this.permissions.delete(id);
        pending.resolve({ outcome: { outcome: 'cancelled' } });
      }
    }
  }

  close(): void { this.end(new Error('ACP process closed')); }

  private end(error: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.connection.close(error);
    for (const permission of this.permissions.values()) permission.reject(error);
    this.permissions.clear();
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGTERM');
      // A wedged Agent may ignore SIGTERM. This only covers the direct child;
      // independently detached commands still require inspection by the user.
      const timer = setTimeout(() => {
        if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL');
      }, 1_500);
      timer.unref();
      this.child.once('exit', () => clearTimeout(timer));
    }
    this.emit('closed', error);
  }
}
