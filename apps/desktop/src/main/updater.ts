import { app, shell } from 'electron';

export type UpdateStatusKind = 'idle' | 'checking' | 'available' | 'up-to-date' | 'error';

export interface DesktopUpdateState {
  status: UpdateStatusKind;
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  checkedAt?: number;
  error?: string;
}

const GITHUB_OWNER = 'ssshier';
const GITHUB_REPO = 'TokenFly';
const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const RELEASES_PAGE_PREFIX = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const CHECK_TIMEOUT_MS = 10_000;

function parseSemver(raw: string): [number, number, number, string] | null {
  const clean = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ''];
}

/** Returns >0 if `a > b`, <0 if `a < b`, 0 if equal or unparseable. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return (pa[i] as number) - (pb[i] as number);
  }
  const preA = pa[3];
  const preB = pb[3];
  if (preA === preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;
  return preA.localeCompare(preB);
}

function isTrustedReleaseUrl(url: string | undefined): url is string {
  return typeof url === 'string' && (url === RELEASES_PAGE_PREFIX || url.startsWith(`${RELEASES_PAGE_PREFIX}/`));
}

export class DesktopUpdater {
  private state: DesktopUpdateState;
  private readonly listeners = new Set<(state: DesktopUpdateState) => void>();
  private inFlight?: Promise<DesktopUpdateState>;
  private startupTimer?: ReturnType<typeof setTimeout>;

  constructor(currentVersion = app.getVersion()) {
    this.state = {
      status: 'idle',
      currentVersion,
    };
  }

  getState(): DesktopUpdateState {
    return { ...this.state };
  }

  subscribe(listener: (state: DesktopUpdateState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(next: DesktopUpdateState): DesktopUpdateState {
    this.state = next;
    for (const listener of this.listeners) {
      try {
        listener(this.getState());
      } catch {
        // ignore listener errors
      }
    }
    return this.getState();
  }

  scheduleBackgroundCheck(delayMs = 15_000): void {
    if (!app.isPackaged || this.startupTimer) return;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      void this.checkForUpdates().catch(() => {});
    }, delayMs);
    this.startupTimer.unref();
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
    this.listeners.clear();
  }

  async checkForUpdates(): Promise<DesktopUpdateState> {
    if (this.inFlight) return this.inFlight;
    const run = this.performCheck();
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = undefined;
    }
  }

  private async performCheck(): Promise<DesktopUpdateState> {
    this.update({
      ...this.state,
      status: 'checking',
      error: undefined,
    });
    try {
      const response = await fetch(LATEST_RELEASE_API, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': `TokenFly-Desktop/${this.state.currentVersion}`,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      if (response.status === 404) {
        return this.update({
          status: 'up-to-date',
          currentVersion: this.state.currentVersion,
          latestVersion: this.state.currentVersion,
          releaseUrl: RELEASES_PAGE_PREFIX,
          checkedAt: Date.now(),
        });
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
      const tag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
      const latestVersion = tag.replace(/^v/i, '');
      const releaseUrl = isTrustedReleaseUrl(typeof payload.html_url === 'string' ? payload.html_url : undefined)
        ? (payload.html_url as string)
        : RELEASES_PAGE_PREFIX;
      if (!latestVersion || !parseSemver(latestVersion)) {
        throw new Error('Invalid release version metadata');
      }
      const hasUpdate = compareSemver(latestVersion, this.state.currentVersion) > 0;
      return this.update({
        status: hasUpdate ? 'available' : 'up-to-date',
        currentVersion: this.state.currentVersion,
        latestVersion,
        releaseUrl,
        checkedAt: Date.now(),
      });
    } catch (error) {
      return this.update({
        status: 'error',
        currentVersion: this.state.currentVersion,
        latestVersion: this.state.latestVersion,
        releaseUrl: this.state.releaseUrl,
        checkedAt: Date.now(),
        error: error instanceof Error ? error.message : 'Update check failed',
      });
    }
  }

  async openReleasePage(): Promise<boolean> {
    const target = isTrustedReleaseUrl(this.state.releaseUrl) ? this.state.releaseUrl : RELEASES_PAGE_PREFIX;
    await shell.openExternal(target);
    return true;
  }
}
