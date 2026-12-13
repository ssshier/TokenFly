import { rm } from 'node:fs/promises';
import type { SessionManager } from '../../packages/core/src/sessions.ts';

export async function closeAndRemove(manager: SessionManager, ...dirs: string[]) {
  // Windows keeps the database and agent working directories locked until shutdown.
  manager.close();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
