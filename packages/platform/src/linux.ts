import { spawn } from 'node:child_process';
import { createPosixBaseAdapter } from './posix.ts';
import type { PlatformAdapter } from './types.ts';

export const linuxPlatform: PlatformAdapter = createPosixBaseAdapter('linux', (filePath, onError) => {
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    onError();
    return;
  }
  const viewer = spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' });
  viewer.on('error', onError);
  viewer.unref();
});
