import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  shell,
  Tray,
} from 'electron';
import { palettes, type Variant } from '../../../../packages/theme/src/palette';
import { TokenFlyCoreManager } from './core-process';
import { DesktopUpdater } from './updater';

const coreManager = new TokenFlyCoreManager();
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
const desktopUpdater = new DesktopUpdater(app.getVersion(), () => {
  isQuitting = true;
});
let keepAwakeBlockerId: number | null = null;
let trayStatus = { activeCount: 0, approvalCount: 0, mobileOnline: 0 };

function resolveAppIconPath(mode: Variant = 'light'): string | undefined {
  const filename = mode === 'dark' ? 'icon-dark.png' : 'icon.png';
  const candidates = [
    join(__dirname, '../../build', filename),
    join(process.resourcesPath, filename),
    join(process.cwd(), 'build', filename),
  ];
  return candidates.find((p) => existsSync(p));
}

function createTrayIcon() {
  const iconPath = resolveAppIconPath('light');
  if (iconPath && process.platform !== 'darwin') {
    return nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
  }
  // Monochrome TokenFly wing silhouette matching assets/tokenfly-icon.svg for macOS menu bar template icon.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="black"><path d="M5.5 4.2l13.2 4.3c1.5.5 2.4 1.8 2.2 3.3l-1.5 7.4c-.2.9-1.2 1.2-1.8.5l-2.3-2.5-9.5-3.1c-.9-.3-1.3-1.2-1-2.1l.4-1.2 8.2 2.7.5-1.5-8.2-2.7.5-1.5 8.2 2.7.5-1.5-9.4-3.1c-.9-.3-1.3-1.2-1-2.1l.4-1.2z"/><rect x="2.2" y="6.2" width="1.8" height="1.8" rx="0.4"/><rect x="3.2" y="9.8" width="1.8" height="1.8" rx="0.4"/><rect x="4.6" y="13.2" width="1.6" height="1.6" rx="0.4"/></svg>`;
  const image = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  if (process.platform === 'darwin') image.setTemplateImage(true);
  return image;
}

function getOpenAtLogin(): boolean {
  try {
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}

function setOpenAtLogin(enabled: boolean): boolean {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
  } catch {
    // ignore unsupported platforms
  }
  updateTrayMenu();
  return getOpenAtLogin();
}

function updateTrayMenu(): void {
  if (!tray) return;
  const conn = coreManager.getConnection();
  const statusParts: string[] = [];
  if (trayStatus.activeCount > 0) statusParts.push(`${trayStatus.activeCount} 运行中`);
  if (trayStatus.approvalCount > 0) statusParts.push(`${trayStatus.approvalCount} 待审批`);
  if (trayStatus.mobileOnline > 0) statusParts.push(`${trayStatus.mobileOnline} 手机在线`);
  const summary = statusParts.length > 0 ? ` · ${statusParts.join(' · ')}` : '';
  tray.setToolTip(`TokenFly${summary}`);
  const openAtLogin = getOpenAtLogin();
  const menu = Menu.buildFromTemplate([
    {
      label: conn ? `TokenFly 运行中 (:${conn.port})${summary}` : 'TokenFly 启动中...',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: '打开主窗口',
      click: () => {
        if (!mainWindow) createMainWindow();
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: keepAwakeBlockerId !== null ? '✓ 防休眠已开启' : '开启防休眠（后台任务）',
      click: () => {
        toggleKeepAwake();
        updateTrayMenu();
      },
    },
    {
      label: openAtLogin ? '✓ 开机自动启动' : '开机自动启动',
      click: () => {
        setOpenAtLogin(!openAtLogin);
      },
    },
    {
      label: (() => {
        const st = desktopUpdater.getState();
        if (st.status === 'downloaded' && st.latestVersion) return `重启并安装 v${st.latestVersion}`;
        if (st.status === 'downloading') return `正在下载更新 (${st.downloadProgress ?? 0}%)...`;
        if (st.status === 'available' && st.latestVersion) {
          return st.canAutoInstall ? `下载新版本 v${st.latestVersion}` : `发现新版本 v${st.latestVersion}`;
        }
        return '检查更新...';
      })(),
      enabled: desktopUpdater.getState().status !== 'downloading' && desktopUpdater.getState().status !== 'installing',
      click: () => {
        const current = desktopUpdater.getState();
        if (current.status === 'downloaded') {
          void desktopUpdater.installDownloadedUpdate();
        } else if (current.status === 'available') {
          if (current.canAutoInstall) {
            void desktopUpdater.downloadUpdate();
          } else {
            void desktopUpdater.openReleasePage();
          }
        } else {
          void desktopUpdater.checkForUpdates().then((next) => {
            if (next.status === 'available' && Notification.isSupported()) {
              new Notification({
                title: 'TokenFly 有新版本可用',
                body: next.canAutoInstall
                  ? `v${next.latestVersion} 已发布，可在设置页或托盘菜单直接下载并重启安装。`
                  : `v${next.latestVersion} 已发布，可在设置页或托盘菜单打开下载页。`,
              }).show();
            }
          });
        }
      },
    },
    { type: 'separator' },
    {
      label: '退出 TokenFly',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function toggleKeepAwake(force?: boolean): boolean {
  const next = force ?? (keepAwakeBlockerId === null);
  if (next && keepAwakeBlockerId === null) {
    keepAwakeBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!next && keepAwakeBlockerId !== null) {
    powerSaveBlocker.stop(keepAwakeBlockerId);
    keepAwakeBlockerId = null;
  }
  updateTrayMenu();
  return keepAwakeBlockerId !== null;
}

function createMainWindow(): void {
  const isMac = process.platform === 'darwin';
  const mode = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  const appIconPath = resolveAppIconPath('light');
  if (isMac && appIconPath) {
    app.dock?.setIcon(appIconPath);
  }
  const { surface, ink } = palettes[mode];
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    ...(appIconPath ? { icon: appIconPath } : {}),
    backgroundColor: surface,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 14 } }
      : { titleBarOverlay: { color: surface, symbolColor: ink, height: 42 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('core:get-connection', async () => {
    try {
      return coreManager.getConnection() ?? await coreManager.start();
    } finally {
      updateTrayMenu();
    }
  });

  ipcMain.on('window:theme', (event, mode: Variant) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || (mode !== 'light' && mode !== 'dark')) return;
    const { surface, ink } = palettes[mode];
    mainWindow.setBackgroundColor(surface);
    if (process.platform !== 'darwin') {
      mainWindow.setTitleBarOverlay({ color: surface, symbolColor: ink });
    }
  });

  ipcMain.handle('dialog:pick-directory', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined as unknown as BrowserWindow, {
      properties: process.platform === 'darwin'
        ? ['openDirectory', 'createDirectory', 'showHiddenFiles', 'treatPackageAsDirectory']
        : ['openDirectory', 'showHiddenFiles'],
      title: '选择工作区目录',
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('shell:open-path', async (_event, targetPath: string) => {
    await shell.openPath(targetPath);
  });

  ipcMain.handle('power:get-keep-awake', () => keepAwakeBlockerId !== null);
  ipcMain.handle('power:toggle-keep-awake', (_event, force?: boolean) => toggleKeepAwake(force));

  ipcMain.handle('app:get-open-at-login', () => getOpenAtLogin());
  ipcMain.handle('app:set-open-at-login', (_event, enabled: boolean) => setOpenAtLogin(Boolean(enabled)));

  ipcMain.handle('tray:update-status', (_event, payload: { activeCount?: number; approvalCount?: number; mobileOnline?: number }) => {
    trayStatus = {
      activeCount: Math.max(0, Number(payload?.activeCount ?? 0)),
      approvalCount: Math.max(0, Number(payload?.approvalCount ?? 0)),
      mobileOnline: Math.max(0, Number(payload?.mobileOnline ?? 0)),
    };
    updateTrayMenu();
  });

  ipcMain.handle('notify:send', (_event, payload: { title: string; body: string }) => {
    if (Notification.isSupported()) {
      new Notification({ title: payload.title, body: payload.body }).show();
    }
  });

  ipcMain.handle('updater:get-state', () => desktopUpdater.getState());
  ipcMain.handle('updater:check', () => desktopUpdater.checkForUpdates());
  ipcMain.handle('updater:download', () => desktopUpdater.downloadUpdate());
  ipcMain.handle('updater:install', () => desktopUpdater.installDownloadedUpdate());
  ipcMain.handle('updater:open-release', () => desktopUpdater.openReleasePage());
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  tray = new Tray(createTrayIcon());
  tray.setToolTip('TokenFly');
  tray.on('double-click', () => {
    if (!mainWindow) createMainWindow();
    mainWindow?.show();
    mainWindow?.focus();
  });
  updateTrayMenu();

  createMainWindow();

  void coreManager.start()
    .then(() => {
      updateTrayMenu();
    })
    .catch((error) => {
      updateTrayMenu();
      const message = error instanceof Error ? error.message : '无法启动 TokenFly 执行核心';
      console.error(`[tokenfly-desktop] core start failed: ${message}`);
      if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) {
        dialog.showErrorBox('TokenFly 启动失败', message);
      }
    });

  desktopUpdater.subscribe((state) => {
    updateTrayMenu();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:status', state);
    }
  });
  desktopUpdater.scheduleBackgroundCheck();

  const triggerRelayWakeReconnect = () => {
    const conn = coreManager.getConnection();
    if (!conn) return;
    void fetch(`http://127.0.0.1:${conn.port}/api/relay/reconnect`, {
      method: 'POST',
      headers: { authorization: `Bearer ${conn.token}`, 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => {});
  };
  powerMonitor.on('resume', triggerRelayWakeReconnect);
  powerMonitor.on('unlock-screen', triggerRelayWakeReconnect);

  app.on('activate', () => {
    if (!mainWindow) createMainWindow();
    mainWindow?.show();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  desktopUpdater.dispose();
  if (keepAwakeBlockerId !== null) {
    powerSaveBlocker.stop(keepAwakeBlockerId);
    keepAwakeBlockerId = null;
  }
  coreManager.stop();
});

app.on('window-all-closed', () => {
  // Stay resident in tray so mobile clients remain connected until explicit quit.
});
