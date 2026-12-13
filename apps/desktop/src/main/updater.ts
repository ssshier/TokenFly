import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { app, shell } from 'electron';
import {
  DesktopUpdaterCore,
  compareSemver,
  type DesktopUpdateState,
  type UpdateStatusKind,
} from '../../../../packages/platform/src/desktop-updater';

export { compareSemver, type DesktopUpdateState, type UpdateStatusKind };

export class DesktopUpdater extends DesktopUpdaterCore {
  constructor(currentVersion = app.getVersion(), onBeforeQuit?: () => void) {
    super({
      currentVersion,
      isPackaged: app.isPackaged,
      platform: process.platform,
      downloadDir: join(app.getPath('temp'), 'tokenfly-updates'),
      openExternal: (url) => shell.openExternal(url),
      launchInstallerAndQuit: process.platform === 'win32'
        ? (installerPath: string) => {
            const child = spawn(installerPath, ['/S', '--force-run'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: false,
            });
            child.unref();
            onBeforeQuit?.();
            app.quit();
          }
        : undefined,
    });
  }
}
