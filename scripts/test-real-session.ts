import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { DaemonRelayBridge, type HostPendingPairing } from '../apps/tokenfly/src/relay-bridge.ts';
import { createAuthenticatedDevelopmentRelay } from '../apps/relay/src/authenticated.ts';
import { SessionManager, type AgentKind, type SessionView } from '../packages/core/src/sessions.ts';
import {
  ClientE2eeSession,
  PairingManager,
  PairingStore,
  generateX25519KeyPair,
  loadOrCreateDaemonIdentity,
} from '../packages/crypto/src/index.ts';
import {
  AuthenticatedDevelopmentRelayClient,
  RelayRoutingIdentity,
} from '../packages/relay-client/src/client.ts';

class RealSessionRpcClient {
  private readonly socket: WebSocket;
  private readonly e2ee: ClientE2eeSession;
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private readonly authPromise: Promise<void>;

  constructor(socket: WebSocket, e2ee: ClientE2eeSession) {
    this.socket = socket;
    this.e2ee = e2ee;
    this.authPromise = new Promise((resolveAuth, rejectAuth) => {
      let peerOnline = false;
      let started = false;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          rejectAuth(new Error('Timed out waiting for E2EE authorization'));
        }
      }, 15_000);
      timer.unref();
      const tryStart = () => {
        if (!started && peerOnline && socket.readyState === WebSocket.OPEN) {
          started = true;
          socket.send(e2ee.start(), { binary: true });
        }
      };
      socket.on('open', tryStart);
      socket.on('message', (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(String(data)) as { type?: string };
          if (msg.type === 'peer-online') {
            peerOnline = true;
            tryStart();
          }
          return;
        }
        try {
          const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          const res = e2ee.receiveFrame(frame);
          for (const out of res.outgoing) socket.send(out, { binary: true });
          if (res.authorized && !settled) {
            settled = true;
            clearTimeout(timer);
            resolveAuth();
          }
          if (res.businessMessage) {
            const parsed = JSON.parse(res.businessMessage.toString('utf8')) as {
              kind?: string;
              requestId?: string;
              ok?: boolean;
              result?: unknown;
              error?: { message?: string };
            };
            if (parsed.kind === 'response' && parsed.requestId) {
              const waiter = this.pending.get(parsed.requestId);
              if (waiter) {
                this.pending.delete(parsed.requestId);
                if (parsed.ok) waiter.resolve(parsed.result);
                else waiter.reject(new Error(parsed.error?.message ?? 'RPC failed'));
              }
            }
          }
        } catch (error) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            rejectAuth(error instanceof Error ? error : new Error('E2EE error'));
          }
          socket.close();
        }
      });
      socket.on('close', () => {
        for (const waiter of this.pending.values()) waiter.reject(new Error('Connection closed'));
        this.pending.clear();
      });
    });
  }

  waitForAuthorized(): Promise<void> {
    return this.authPromise;
  }

  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const requestId = randomUUID();
    const frames = this.e2ee.sendBusinessMessage(Buffer.from(JSON.stringify({ kind: 'request', requestId, method, params }), 'utf8'));
    return await new Promise<T>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        rejectCall(new Error(`RPC ${method} timed out`));
      }, 60_000);
      timer.unref();
      this.pending.set(requestId, {
        resolve: (v) => { clearTimeout(timer); resolveCall(v as T); },
        reject: (e) => { clearTimeout(timer); rejectCall(e); },
      });
      for (const frame of frames) this.socket.send(frame, { binary: true });
    });
  }

  close(): void {
    this.e2ee.close();
    this.socket.close();
  }
}

async function runRealAgentSession(agent: AgentKind): Promise<void> {
  const marker = `TOKENFLY_REAL_${randomBytes(6).toString('hex').toUpperCase()}`;
  const workspaceDir = mkdtempSync(join(tmpdir(), `tokenfly-real-${agent}-`));
  writeFileSync(join(workspaceDir, 'hello.txt'), `${marker}\n`, 'utf8');
  execFileSync('git', ['init'], { cwd: workspaceDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@tokenfly.local'], { cwd: workspaceDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'TokenFly Test'], { cwd: workspaceDir, stdio: 'ignore' });
  execFileSync('git', ['add', 'hello.txt'], { cwd: workspaceDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: workspaceDir, stdio: 'ignore' });

  const manager = new SessionManager({
    workspace: workspaceDir,
    commands: {
      codex: { command: resolve('node_modules/.bin/codex-acp'), args: [] },
      opencode: { command: process.env.TOKENFLY_OPENCODE_BIN ?? 'opencode', args: ['acp'] },
    },
  });

  const adminToken = randomBytes(32).toString('hex');
  const relay = createAuthenticatedDevelopmentRelay({ adminToken });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const addr = relay.server.address();
  if (!addr || typeof addr === 'string') throw new Error('Relay address unavailable');
  const relayUrl = `http://127.0.0.1:${addr.port}`;

  const daemonIdentity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const pairingStore = new PairingStore();
  const pairing = new PairingManager({ deviceId: daemonIdentity.deviceId, keyPair: daemonIdentity.keyPair, store: pairingStore });
  const daemonRouting = RelayRoutingIdentity.temporary();
  const daemonRelay = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, daemonRouting);
  await daemonRelay.register(adminToken);

  let notifyPending: ((p: HostPendingPairing) => void) | null = null;
  let latestPending: HostPendingPairing | null = null;
  const bridge = new DaemonRelayBridge({
    manager,
    pairing,
    relayClient: daemonRelay,
    onPendingPairing: (pending) => {
      latestPending = pending;
      notifyPending?.(pending);
    },
  });
  bridge.start();

  let client: RealSessionRpcClient | null = null;
  try {
    const { qr } = bridge.createPairingInvite();
    const clientRouting = RelayRoutingIdentity.temporary();
    const clientRelay = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, clientRouting);
    await clientRelay.register(adminToken);

    const pairE2ee = new ClientE2eeSession({
      mode: 'pairing',
      qr,
      clientKeyPair: generateX25519KeyPair(),
      clientId: randomBytes(16).toString('hex'),
      clientName: 'Real-Agent-Runner',
      routingEndpointId: clientRouting.endpointId,
    });
    const pendingPromise = new Promise<HostPendingPairing>((resolvePending) => {
      if (latestPending) resolvePending(latestPending);
      else notifyPending = resolvePending;
    });
    const socket = await clientRelay.connect(qr.roomId, 'b');
    client = new RealSessionRpcClient(socket, pairE2ee);
    const pending = await pendingPromise;
    if (pending.verificationCode !== pairE2ee.getVerificationCode()) {
      throw new Error('SAS mismatch');
    }
    pending.accept();
    await client.waitForAuthorized();

    const hello = await client.call<{ workspace: string }>('system.hello');
    console.log(`[${agent}] E2EE paired & connected to workspace: ${hello.workspace}`);

    const { session } = await client.call<{ session: SessionView }>('sessions.create', {
      agent,
      operationId: `real_create_${agent}_${Date.now()}`,
    });
    console.log(`[${agent}] Created ACP session ${session.id} (status=${session.status})`);

    await client.call('turns.prompt', {
      sessionId: session.id,
      operationId: `real_prompt_${agent}_${Date.now()}`,
      text: 'Read hello.txt in the current workspace and reply with its exact text content. Do not edit any files.',
    });

    const deadline = Date.now() + 90_000;
    let finalView: SessionView | null = null;
    const answeredApprovals = new Set<string>();

    while (Date.now() < deadline) {
      const { session: current } = await client.call<{ session: SessionView }>('sessions.get', { sessionId: session.id });
      for (const approval of current.approvals) {
        if (!answeredApprovals.has(approval.id)) {
          answeredApprovals.add(approval.id);
          const allow = approval.options.find((opt) => opt.kind === 'allow_once')
            ?? approval.options.find((opt) => opt.kind.startsWith('allow'))
            ?? approval.options[0];
          console.log(`[${agent}] Responding to approval ${approval.id} with option ${allow.optionId} (${allow.name})`);
          await client.call('approvals.respond', {
            sessionId: session.id,
            approvalId: approval.id,
            optionId: allow.optionId,
          });
        }
      }
      if (current.status === 'idle' || current.status === 'failed' || current.status === 'unknown') {
        finalView = current;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (!finalView) {
      throw new Error(`[${agent}] Timed out waiting for real agent turn completion`);
    }

    const assistantText = finalView.timeline
      .filter((item) => item.kind === 'assistant')
      .map((item) => item.text)
      .join('\n');
    const itemKinds = finalView.timeline.reduce<Record<string, number>>((acc, item) => {
      acc[item.kind] = (acc[item.kind] ?? 0) + 1;
      return acc;
    }, {});

    console.log(`[${agent}] Final status=${finalView.status}, timeline=${JSON.stringify(itemKinds)}, approvals=${answeredApprovals.size}`);
    if (finalView.error) console.log(`[${agent}] Notice/Error: ${finalView.error}`);
    console.log(`[${agent}] Assistant reply preview: ${assistantText.slice(0, 240).replace(/\s+/g, ' ')}`);

    if (finalView.status !== 'idle') {
      throw new Error(`[${agent}] Expected idle status after turn, got ${finalView.status}: ${finalView.error ?? ''}`);
    }
    if (!assistantText.includes(marker)) {
      throw new Error(`[${agent}] Expected assistant reply to contain marker ${marker}`);
    }

    const diff = await client.call<{ staged: string; unstaged: string }>('workspace.diff');
    if (diff.staged || diff.unstaged) {
      throw new Error(`[${agent}] Expected no workspace modifications`);
    }
    console.log(`[${agent}] PASS: real ACP session over authenticated E2EE relay verified.`);
  } finally {
    client?.close();
    bridge.close();
    pairing.close();
    pairingStore.close();
    manager.close();
    await relay.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  }
}

const target = process.argv[2];
if (target !== 'codex' && target !== 'opencode' && target !== 'omp' && target !== 'all') {
  console.error('Usage: node scripts/test-real-session.ts codex|opencode|omp|all');
  process.exit(2);
}

const targets: AgentKind[] = target === 'all' ? ['codex', 'opencode', 'omp'] : [target];
for (const agent of targets) {
  await runRealAgentSession(agent);
}
