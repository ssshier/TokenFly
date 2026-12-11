import { spawn } from 'node:child_process';
import { createPosixBaseAdapter } from './posix.ts';
import type { PlatformAdapter } from './types.ts';

export const darwinPlatform: PlatformAdapter = createPosixBaseAdapter('darwin', (filePath, onError) => {
  const viewer = spawn('open', [filePath], { detached: true, stdio: 'ignore' });
  viewer.on('error', onError);
  viewer.unref();
});
