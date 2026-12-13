import { readFileSync } from 'node:fs';

// Both the repository and the packaged desktop core include this manifest.
function readVersion(): string {
  try {
    const manifest = new URL('../../../package.json', import.meta.url);
    return JSON.parse(readFileSync(manifest, 'utf8')).version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

export const TOKENFLY_VERSION = readVersion();
