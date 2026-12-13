import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export type UpdateStatusKind =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'up-to-date'
  | 'error';

export interface DesktopUpdateState {
  status: UpdateStatusKind;
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  canAutoInstall?: boolean;
  assetName?: string;
  assetDownloadUrl?: string;
  checksumsUrl?: string;
  downloadProgress?: number;
  downloadedPath?: string;
  checkedAt?: number;
  error?: string;
}

export interface DesktopUpdaterDeps {
  currentVersion: string;
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  downloadDir?: string;
  openExternal: (url: string) => Promise<void>;
  launchInstallerAndQuit?: (installerPath: string) => Promise<void> | void;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export const GITHUB_OWNER = 'ssshier';
export const GITHUB_REPO = 'TokenFly';
export const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
export const RELEASES_PAGE_PREFIX = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const CHECK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

interface ReleaseAssetPayload {
  name?: unknown;
  browser_download_url?: unknown;
}

function parseSemver(raw: string): [number, number, number, string] | null {
  const clean = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ''];
}

function comparePrerelease(preA: string, preB: string): number {
  const partsA = preA.split('.');
  const partsB = preB.split('.');
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const a = partsA[i];
    const b = partsB[i];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) return Number(a) - Number(b);
    if (aNum !== bNum) return aNum ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/** Returns >0 if `a > b`, <0 if `a < b`, 0 if equal or unparseable (SemVer 2.0.0). */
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
  return comparePrerelease(preA, preB);
}

export function isTrustedReleaseUrl(url: string | undefined): url is string {
  return typeof url === 'string' && (url === RELEASES_PAGE_PREFIX || url.startsWith(`${RELEASES_PAGE_PREFIX}/`));
}

export function isTrustedDownloadUrl(url: string | undefined): url is string {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!TRUSTED_DOWNLOAD_HOSTS.has(host)) return false;
    if (host === 'github.com') {
      return parsed.pathname.startsWith(`/${GITHUB_OWNER}/${GITHUB_REPO}/releases/`);
    }
    return true;
  } catch {
    return false;
  }
}

export function parseSha256Sums(content: string, filename: string): string | undefined {
  const target = basename(filename);
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const entryName = basename(match[2].trim());
    if (entryName === target) return match[1].toLowerCase();
  }
  return undefined;
}

function selectWindowsInstallerAsset(assets: unknown): {
  assetName?: string;
  assetDownloadUrl?: string;
  checksumsUrl?: string;
} {
  if (!Array.isArray(assets)) return {};
  const valid: Array<{ name: string; url: string }> = [];
  for (const raw of assets as ReleaseAssetPayload[]) {
    if (typeof raw?.name !== 'string' || typeof raw?.browser_download_url !== 'string') continue;
    const name = basename(raw.name.trim());
    const url = raw.browser_download_url.trim();
    if (!name || !isTrustedDownloadUrl(url)) continue;
    valid.push({ name, url });
  }
  const checksums = valid.find((item) => item.name.toUpperCase() === 'SHA256SUMS.TXT');
  const exeCandidates = valid.filter((item) => item.name.toLowerCase().endsWith('.exe'));
  const preferredExe =
    exeCandidates.find((item) => /setup/i.test(item.name)) ??
    exeCandidates[0];
  return {
    assetName: preferredExe?.name,
    assetDownloadUrl: preferredExe?.url,
    checksumsUrl: checksums?.url,
  };
}

function sanitizeFileName(name: string): string {
  const safe = basename(name).replace(/[^A-Za-z0-9._ -]/g, '_').trim();
  return safe || 'TokenFly-Setup.exe';
}

export class DesktopUpdaterCore {
  private state: DesktopUpdateState;
  private readonly listeners = new Set<(state: DesktopUpdateState) => void>();
  private readonly isPackaged: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly downloadDir: string;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly launchInstallerAndQuit?: (installerPath: string) => Promise<void> | void;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private inFlightCheck?: Promise<DesktopUpdateState>;
  private inFlightDownload?: Promise<DesktopUpdateState>;
  private startupTimer?: ReturnType<typeof setTimeout>;

  constructor(deps: DesktopUpdaterDeps) {
    this.state = {
      status: 'idle',
      currentVersion: deps.currentVersion,
    };
    this.isPackaged = deps.isPackaged;
    this.platform = deps.platform ?? process.platform;
    this.downloadDir = deps.downloadDir ?? join(tmpdir(), 'tokenfly-updates');
    this.openExternal = deps.openExternal;
    this.launchInstallerAndQuit = deps.launchInstallerAndQuit;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => Date.now());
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
    if (!this.isPackaged || this.startupTimer) return;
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
    if (this.inFlightCheck) return this.inFlightCheck;
    const run = this.performCheck();
    this.inFlightCheck = run;
    try {
      return await run;
    } finally {
      if (this.inFlightCheck === run) this.inFlightCheck = undefined;
    }
  }

  private async performCheck(): Promise<DesktopUpdateState> {
    this.update({
      ...this.state,
      status: 'checking',
      error: undefined,
    });
    try {
      const response = await this.fetchImpl(LATEST_RELEASE_API, {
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
          canAutoInstall: false,
          checkedAt: this.now(),
        });
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as {
        tag_name?: unknown;
        html_url?: unknown;
        assets?: unknown;
      };
      const tag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
      const latestVersion = tag.replace(/^v/i, '');
      const releaseUrl = isTrustedReleaseUrl(typeof payload.html_url === 'string' ? payload.html_url : undefined)
        ? (payload.html_url as string)
        : RELEASES_PAGE_PREFIX;
      if (!latestVersion || !parseSemver(latestVersion)) {
        throw new Error('Invalid release version metadata');
      }
      const hasUpdate = compareSemver(latestVersion, this.state.currentVersion) > 0;
      if (!hasUpdate) {
        void this.cleanupDownloadDir();
      }
      const winAsset = this.platform === 'win32' ? selectWindowsInstallerAsset(payload.assets) : {};
      const canAutoInstall = Boolean(
        hasUpdate &&
        this.platform === 'win32' &&
        winAsset.assetDownloadUrl &&
        winAsset.checksumsUrl &&
        this.launchInstallerAndQuit,
      );
      return this.update({
        status: hasUpdate ? 'available' : 'up-to-date',
        currentVersion: this.state.currentVersion,
        latestVersion,
        releaseUrl,
        canAutoInstall,
        assetName: winAsset.assetName,
        assetDownloadUrl: winAsset.assetDownloadUrl,
        checksumsUrl: winAsset.checksumsUrl,
        checkedAt: this.now(),
      });
    } catch (error) {
      return this.update({
        status: 'error',
        currentVersion: this.state.currentVersion,
        latestVersion: this.state.latestVersion,
        releaseUrl: this.state.releaseUrl,
        canAutoInstall: this.state.canAutoInstall,
        assetName: this.state.assetName,
        assetDownloadUrl: this.state.assetDownloadUrl,
        checksumsUrl: this.state.checksumsUrl,
        checkedAt: this.now(),
        error: error instanceof Error ? error.message : 'Update check failed',
      });
    }
  }

  private async fetchTrustedAsset(initialUrl: string, timeoutMs: number): Promise<Response> {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!isTrustedDownloadUrl(currentUrl)) {
        throw new Error('Untrusted update download URL');
      }
      const response = await this.fetchImpl(currentUrl, {
        headers: {
          'user-agent': `TokenFly-Desktop/${this.state.currentVersion}`,
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error(`Redirect without location (HTTP ${response.status})`);
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (!response.ok) {
        throw new Error(`Download failed (HTTP ${response.status})`);
      }
      return response;
    }
    throw new Error('Too many redirects while downloading update');
  }

  private async cleanupDownloadDir(keepFileName?: string): Promise<void> {
    try {
      const entries = await readdir(this.downloadDir);
      await Promise.all(
        entries
          .filter((name) => name !== keepFileName)
          .map((name) => unlink(join(this.downloadDir, name)).catch(() => {})),
      );
    } catch {
      // ignore missing directory or cleanup errors
    }
  }

  async downloadUpdate(): Promise<DesktopUpdateState> {
    if (this.inFlightDownload) return this.inFlightDownload;
    if (
      this.platform !== 'win32' ||
      !this.state.canAutoInstall ||
      !this.state.assetDownloadUrl ||
      !this.state.assetName ||
      !this.state.checksumsUrl
    ) {
      throw new Error('In-app update download requires Windows with verified checksums');
    }
    const run = this.performDownload(
      this.state.assetDownloadUrl,
      this.state.assetName,
      this.state.checksumsUrl,
    );
    this.inFlightDownload = run;
    try {
      return await run;
    } finally {
      if (this.inFlightDownload === run) this.inFlightDownload = undefined;
    }
  }

  private async performDownload(
    downloadUrl: string,
    assetName: string,
    checksumsUrl: string,
  ): Promise<DesktopUpdateState> {
    this.update({
      ...this.state,
      status: 'downloading',
      downloadProgress: 0,
      downloadedPath: undefined,
      error: undefined,
    });
    const safeName = sanitizeFileName(assetName);
    const targetPath = join(this.downloadDir, safeName);
    const partPath = `${targetPath}.part`;
    try {
      const sumsResponse = await this.fetchTrustedAsset(checksumsUrl, CHECK_TIMEOUT_MS);
      const sumsText = await sumsResponse.text();
      const expectedSha256 = parseSha256Sums(sumsText, assetName);
      if (!expectedSha256) {
        throw new Error(`SHA-256 entry missing for ${assetName} in SHA256SUMS.txt`);
      }

      await mkdir(this.downloadDir, { recursive: true });
      await this.cleanupDownloadDir(safeName);
      const response = await this.fetchTrustedAsset(downloadUrl, DOWNLOAD_TIMEOUT_MS);
      const totalBytes = Number(response.headers.get('content-length') ?? 0);
      if (Number.isFinite(totalBytes) && totalBytes > MAX_DOWNLOAD_BYTES) {
        throw new Error('Update installer exceeds maximum allowed size');
      }
      if (!response.body) {
        throw new Error('Empty download stream');
      }
      const hash = createHash('sha256');
      const writer = createWriteStream(partPath, { mode: 0o600 });
      const reader = response.body.getReader();
      let receivedBytes = 0;
      let lastReportedProgress = 0;
      let lastReportedAt = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          receivedBytes += value.byteLength;
          if (receivedBytes > MAX_DOWNLOAD_BYTES) {
            throw new Error('Update installer exceeds maximum allowed size');
          }
          hash.update(value);
          if (!writer.write(value)) {
            await new Promise<void>((resolve, reject) => {
              writer.once('drain', resolve);
              writer.once('error', reject);
            });
          }
          if (totalBytes > 0) {
            const pct = Math.min(99, Math.floor((receivedBytes * 100) / totalBytes));
            const nowMs = this.now();
            if (pct >= lastReportedProgress + 2 || nowMs - lastReportedAt >= 150) {
              lastReportedProgress = pct;
              lastReportedAt = nowMs;
              this.update({
                ...this.state,
                status: 'downloading',
                downloadProgress: pct,
              });
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          writer.end(() => resolve());
          writer.once('error', reject);
        });
      } catch (err) {
        writer.destroy();
        await unlink(partPath).catch(() => {});
        throw err;
      }

      const actualSha256 = hash.digest('hex').toLowerCase();
      if (expectedSha256 !== actualSha256) {
        await unlink(partPath).catch(() => {});
        throw new Error('Installer SHA-256 verification failed');
      }

      await rename(partPath, targetPath);
      return this.update({
        ...this.state,
        status: 'downloaded',
        downloadProgress: 100,
        downloadedPath: targetPath,
        error: undefined,
      });
    } catch (error) {
      await unlink(partPath).catch(() => {});
      return this.update({
        ...this.state,
        status: 'error',
        downloadProgress: undefined,
        downloadedPath: undefined,
        error: error instanceof Error ? error.message : 'Update download failed',
      });
    }
  }

  async installDownloadedUpdate(): Promise<boolean> {
    if (
      this.platform !== 'win32' ||
      this.state.status !== 'downloaded' ||
      !this.state.downloadedPath ||
      !this.launchInstallerAndQuit
    ) {
      return false;
    }
    const installerPath = this.state.downloadedPath;
    try {
      const info = await stat(installerPath);
      if (!info.isFile() || info.size <= 0) {
        throw new Error('Downloaded installer is missing');
      }
      this.update({
        ...this.state,
        status: 'installing',
        error: undefined,
      });
      await this.launchInstallerAndQuit(installerPath);
      return true;
    } catch (error) {
      this.update({
        ...this.state,
        status: 'error',
        error: error instanceof Error ? error.message : 'Failed to launch installer',
      });
      return false;
    }
  }

  async openReleasePage(): Promise<boolean> {
    const target = isTrustedReleaseUrl(this.state.releaseUrl) ? this.state.releaseUrl : RELEASES_PAGE_PREFIX;
    await this.openExternal(target);
    return true;
  }
}
