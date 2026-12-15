/**
 * Minimal Cloudflare Workers / D1 / Durable Objects (with SQLite storage) structural types.
 * Defined locally so root `tsc --noEmit` succeeds without requiring
 * `@cloudflare/workers-types` to be installed in the Node workspace.
 */

export interface D1ResultMeta {
  changes?: number;
  last_row_id?: number;
  duration?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: D1ResultMeta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<D1Result<T>>>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface CfWebSocket {
  readonly readyState: number;
  accept(): void;
  send(message: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(attachment: unknown): void;
  deserializeAttachment(): unknown;
}

export interface CfWebSocketPair {
  0: CfWebSocket;
  1: CfWebSocket;
}

export interface SqlStorageCursor<T = Record<string, unknown>> {
  readonly rowsRead: number;
  readonly rowsWritten: number;
  toArray(): T[];
  one(): T;
  [Symbol.iterator](): IterableIterator<T>;
}

export interface SqlStorage {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
}

export interface DurableObjectStorage {
  readonly sql?: SqlStorage;
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string | string[]): Promise<boolean | number>;
  list<T = unknown>(options?: { prefix?: string; limit?: number }): Promise<Map<string, T>>;
}

export interface DurableObjectState {
  readonly storage: DurableObjectStorage;
  acceptWebSocket(ws: CfWebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): CfWebSocket[];
  setWebSocketAutoResponse?(pair?: unknown): void;
}

export interface DurableObjectStub {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

export interface CfExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface RelayWorkerEnv {
  RELAY_DB: D1Database;
  RELAY_HUB: DurableObjectNamespace;
  TOKENFLY_RELAY_ADMIN_TOKEN: string;
  TOKENFLY_RELAY_PUBLIC_URL?: string;
  TOKENFLY_RELAY_ALLOWED_HOSTS?: string;
  TOKENFLY_RELAY_ALLOWED_COUNTRIES?: string;
  TOKENFLY_RELAY_ADMIN_EMAIL?: string;
  TOKENFLY_RELAY_ADMIN_PASSWORD?: string;
  TOKENFLY_RELAY_ADMIN_DISPLAY_NAME?: string;
  TOKENFLY_RELAY_API_RATE_LIMIT?: string;
  TOKENFLY_RELAY_UPGRADE_RATE_LIMIT?: string;
  TOKENFLY_RELAY_MAX_FRAMES_PER_10S?: string;
  TOKENFLY_RELAY_MAX_CLIENTS?: string;
  TOKENFLY_RELAY_CHALLENGE_TTL_MS?: string;
  TOKENFLY_RELAY_CONFIG_KEY?: string;
}

export function createCfWebSocketPair(): [CfWebSocket, CfWebSocket] {
  const Ctor = (globalThis as unknown as { WebSocketPair?: new () => CfWebSocketPair }).WebSocketPair;
  if (!Ctor) {
    throw new Error('WebSocketPair is only available in the Cloudflare Workers runtime');
  }
  const pair = new Ctor();
  return [pair[0], pair[1]];
}

export function createCfUpgradeResponse(clientSocket: CfWebSocket): Response {
  return new Response(null, {
    status: 101,
    webSocket: clientSocket,
  } as ResponseInit);
}

export function tryCreateAutoResponsePair(requestText: string, responseText: string): unknown | undefined {
  const Ctor = (globalThis as unknown as {
    WebSocketRequestResponsePair?: new (req: string, res: string) => unknown;
  }).WebSocketRequestResponsePair;
  if (!Ctor) return undefined;
  return new Ctor(requestText, responseText);
}
