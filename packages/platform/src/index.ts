import { darwinPlatform } from './darwin.ts';
import { linuxPlatform } from './linux.ts';
import type { PlatformAdapter } from './types.ts';
import { win32Platform } from './win32.ts';

export type { PlatformAdapter, PlatformRootEntry, SpawnAgentOptions, SupportedPlatform } from './types.ts';
export { darwinPlatform } from './darwin.ts';
export { linuxPlatform } from './linux.ts';
export { win32Platform } from './win32.ts';

/** Selects the independent platform adapter for the given Node platform identifier. */
export function getPlatformAdapter(platform: NodeJS.Platform = process.platform): PlatformAdapter {
  switch (platform) {
    case 'darwin':
      return darwinPlatform;
    case 'win32':
      return win32Platform;
    case 'linux':
    default:
      return linuxPlatform;
  }
}

export const currentPlatform: PlatformAdapter = getPlatformAdapter();
