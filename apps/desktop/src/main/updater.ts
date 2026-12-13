import { app, shell } from 'electron';
import {
  DesktopUpdaterCore,
  compareSemver,
  type DesktopUpdateState,
  type UpdateStatusKind,
} from '../../../../packages/platform/src/desktop-updater';

export { compareSemver, type DesktopUpdateState, type UpdateStatusKind };

export class DesktopUpdater extends DesktopUpdaterCore {
  constructor(currentVersion = app.getVersion()) {
    super({
      currentVersion,
      isPackaged: app.isPackaged,
      openExternal: (url) => shell.openExternal(url),
    });
  }
}
