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

type MainLocale = 'zh' | 'en' | 'ja' | 'ko';

interface MainStrings {
  runningCount: (n: number) => string;
  approvalCount: (n: number) => string;
  mobileOnlineCount: (n: number) => string;
  statusRunning: (port: number, summary: string) => string;
  statusStarting: string;
  openMainWindow: string;
  keepAwakeOn: string;
  keepAwakeOff: string;
  openAtLoginOn: string;
  openAtLoginOff: string;
  restartToInstall: (version: string) => string;
  downloadingUpdate: (progress: number) => string;
  downloadNewVersion: (version: string) => string;
  newVersionAvailable: (version: string) => string;
  checkForUpdates: string;
  updateNotifyTitle: string;
  updateNotifyAutoBody: (version: string) => string;
  updateNotifyManualBody: (version: string) => string;
  quit: string;
  pickWorkspaceTitle: string;
  coreStartFallbackError: string;
  coreStartFailedTitle: string;
}

const MAIN_STRINGS: Record<MainLocale, MainStrings> = {
  zh: {
    runningCount: (n) => `${n} 运行中`,
    approvalCount: (n) => `${n} 待审批`,
    mobileOnlineCount: (n) => `${n} 手机在线`,
    statusRunning: (port, summary) => `TokenFly 运行中 (:${port})${summary}`,
    statusStarting: 'TokenFly 启动中...',
    openMainWindow: '打开主窗口',
    keepAwakeOn: '✓ 防休眠已开启',
    keepAwakeOff: '开启防休眠（后台任务）',
    openAtLoginOn: '✓ 开机自动启动',
    openAtLoginOff: '开机自动启动',
    restartToInstall: (version) => `重启并安装 v${version}`,
    downloadingUpdate: (progress) => `正在下载更新 (${progress}%)...`,
    downloadNewVersion: (version) => `下载新版本 v${version}`,
    newVersionAvailable: (version) => `发现新版本 v${version}`,
    checkForUpdates: '检查更新...',
    updateNotifyTitle: 'TokenFly 有新版本可用',
    updateNotifyAutoBody: (version) => `v${version} 已发布，可在设置页或托盘菜单直接下载并重启安装。`,
    updateNotifyManualBody: (version) => `v${version} 已发布，可在设置页或托盘菜单打开下载页。`,
    quit: '退出 TokenFly',
    pickWorkspaceTitle: '选择工作区目录',
    coreStartFallbackError: '无法启动 TokenFly 执行核心',
    coreStartFailedTitle: 'TokenFly 启动失败',
  },
  en: {
    runningCount: (n) => `${n} running`,
    approvalCount: (n) => `${n} pending approval`,
    mobileOnlineCount: (n) => `${n} mobile online`,
    statusRunning: (port, summary) => `TokenFly running (:${port})${summary}`,
    statusStarting: 'TokenFly starting...',
    openMainWindow: 'Open main window',
    keepAwakeOn: '✓ Keep awake enabled',
    keepAwakeOff: 'Keep awake (background tasks)',
    openAtLoginOn: '✓ Launch at login',
    openAtLoginOff: 'Launch at login',
    restartToInstall: (version) => `Restart to install v${version}`,
    downloadingUpdate: (progress) => `Downloading update (${progress}%)...`,
    downloadNewVersion: (version) => `Download v${version}`,
    newVersionAvailable: (version) => `Update available: v${version}`,
    checkForUpdates: 'Check for updates...',
    updateNotifyTitle: 'TokenFly update available',
    updateNotifyAutoBody: (version) => `v${version} is ready. Download and restart from Settings or the tray menu.`,
    updateNotifyManualBody: (version) => `v${version} is out. Open the download page from Settings or the tray menu.`,
    quit: 'Quit TokenFly',
    pickWorkspaceTitle: 'Select workspace directory',
    coreStartFallbackError: 'Unable to start TokenFly core',
    coreStartFailedTitle: 'Failed to start TokenFly',
  },
  ja: {
    runningCount: (n) => `${n} 実行中`,
    approvalCount: (n) => `${n} 承認待ち`,
    mobileOnlineCount: (n) => `${n} モバイル接続中`,
    statusRunning: (port, summary) => `TokenFly 実行中 (:${port})${summary}`,
    statusStarting: 'TokenFly 起動中...',
    openMainWindow: 'メインウィンドウを開く',
    keepAwakeOn: '✓ スリープ防止オン',
    keepAwakeOff: 'スリープ防止（バックグラウンド）',
    openAtLoginOn: '✓ ログイン時に起動',
    openAtLoginOff: 'ログイン時に起動',
    restartToInstall: (version) => `再起動して v${version} をインストール`,
    downloadingUpdate: (progress) => `アップデートをダウンロード中 (${progress}%)...`,
    downloadNewVersion: (version) => `v${version} をダウンロード`,
    newVersionAvailable: (version) => `新しいバージョン v${version}`,
    checkForUpdates: 'アップデートを確認...',
    updateNotifyTitle: 'TokenFly の新しいバージョンがあります',
    updateNotifyAutoBody: (version) => `v${version} が公開されました。設定またはトレイメニューからダウンロードして再起動できます。`,
    updateNotifyManualBody: (version) => `v${version} が公開されました。設定またはトレイメニューからダウンロードページを開けます。`,
    quit: 'TokenFly を終了',
    pickWorkspaceTitle: 'ワークスペースディレクトリを選択',
    coreStartFallbackError: 'TokenFly コアを起動できませんでした',
    coreStartFailedTitle: 'TokenFly の起動に失敗しました',
  },
  ko: {
    runningCount: (n) => `${n}개 실행 중`,
    approvalCount: (n) => `${n}개 승인 대기`,
    mobileOnlineCount: (n) => `모바일 ${n}대 온라인`,
    statusRunning: (port, summary) => `TokenFly 실행 중 (:${port})${summary}`,
    statusStarting: 'TokenFly 시작 중...',
    openMainWindow: '메인 창 열기',
    keepAwakeOn: '✓ 절전 방지 켜짐',
    keepAwakeOff: '절전 방지 켜기 (백그라운드 작업)',
    openAtLoginOn: '✓ 로그인 시 자동 실행',
    openAtLoginOff: '로그인 시 자동 실행',
    restartToInstall: (version) => `재시작하여 v${version} 설치`,
    downloadingUpdate: (progress) => `업데이트 다운로드 중 (${progress}%)...`,
    downloadNewVersion: (version) => `새 버전 v${version} 다운로드`,
    newVersionAvailable: (version) => `새 버전 v${version} 사용 가능`,
    checkForUpdates: '업데이트 확인...',
    updateNotifyTitle: 'TokenFly 새 버전 사용 가능',
    updateNotifyAutoBody: (version) => `v${version}이 출시되었습니다. 설정이나 트레이 메뉴에서 바로 다운로드하고 재시작할 수 있습니다.`,
    updateNotifyManualBody: (version) => `v${version}이 출시되었습니다. 설정이나 트레이 메뉴에서 다운로드 페이지를 여세요.`,
    quit: 'TokenFly 종료',
    pickWorkspaceTitle: '작업 공간 디렉터리 선택',
    coreStartFallbackError: 'TokenFly 실행 코어를 시작할 수 없습니다',
    coreStartFailedTitle: 'TokenFly 시작 실패',
  },
};

function getMainStrings(): MainStrings {
  const raw = (app.getLocale?.() ?? '').toLowerCase();
  if (raw.startsWith('zh')) return MAIN_STRINGS.zh;
  if (raw.startsWith('ja')) return MAIN_STRINGS.ja;
  if (raw.startsWith('ko')) return MAIN_STRINGS.ko;
  return MAIN_STRINGS.en;
}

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
  const strings = getMainStrings();
  const conn = coreManager.getConnection();
  const statusParts: string[] = [];
  if (trayStatus.activeCount > 0) statusParts.push(strings.runningCount(trayStatus.activeCount));
  if (trayStatus.approvalCount > 0) statusParts.push(strings.approvalCount(trayStatus.approvalCount));
  if (trayStatus.mobileOnline > 0) statusParts.push(strings.mobileOnlineCount(trayStatus.mobileOnline));
  const summary = statusParts.length > 0 ? ` · ${statusParts.join(' · ')}` : '';
  tray.setToolTip(`TokenFly${summary}`);
  const openAtLogin = getOpenAtLogin();
  const menu = Menu.buildFromTemplate([
    {
      label: conn ? strings.statusRunning(conn.port, summary) : strings.statusStarting,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: strings.openMainWindow,
      click: () => {
        if (!mainWindow) createMainWindow();
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: keepAwakeBlockerId !== null ? strings.keepAwakeOn : strings.keepAwakeOff,
      click: () => {
        toggleKeepAwake();
        updateTrayMenu();
      },
    },
    {
      label: openAtLogin ? strings.openAtLoginOn : strings.openAtLoginOff,
      click: () => {
        setOpenAtLogin(!openAtLogin);
      },
    },
    {
      label: (() => {
        const st = desktopUpdater.getState();
        if (st.status === 'downloaded' && st.latestVersion) return strings.restartToInstall(st.latestVersion);
        if (st.status === 'downloading') return strings.downloadingUpdate(st.downloadProgress ?? 0);
        if (st.status === 'available' && st.latestVersion) {
          return st.canAutoInstall ? strings.downloadNewVersion(st.latestVersion) : strings.newVersionAvailable(st.latestVersion);
        }
        return strings.checkForUpdates;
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
              const notifyStrings = getMainStrings();
              const version = next.latestVersion ?? '';
              new Notification({
                title: notifyStrings.updateNotifyTitle,
                body: next.canAutoInstall
                  ? notifyStrings.updateNotifyAutoBody(version)
                  : notifyStrings.updateNotifyManualBody(version),
              }).show();
            }
          });
        }
      },
    },
    { type: 'separator' },
    {
      label: strings.quit,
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

function isExternalProtocol(protocol: string): boolean {
  return protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:';
}

function openExternalUrl(url: string): void {
  try {
    const parsed = new URL(url);
    if (isExternalProtocol(parsed.protocol)) {
      void shell.openExternal(parsed.toString());
    }
  } catch {
    // Ignore malformed URLs.
  }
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

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devOrigin = process.env.ELECTRON_RENDERER_URL
      ? (() => { try { return new URL(process.env.ELECTRON_RENDERER_URL).origin; } catch { return ''; } })()
      : '';
    let parsed: URL | null = null;
    try { parsed = new URL(url); } catch { parsed = null; }
    if (!parsed) return;
    if (devOrigin && parsed.origin === devOrigin) return;
    if (parsed.protocol === 'file:') return;
    if (isExternalProtocol(parsed.protocol)) {
      event.preventDefault();
      void shell.openExternal(parsed.toString());
    }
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
      title: getMainStrings().pickWorkspaceTitle,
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
      const strings = getMainStrings();
      const message = error instanceof Error ? error.message : strings.coreStartFallbackError;
      console.error(`[tokenfly-desktop] core start failed: ${message}`);
      if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) {
        dialog.showErrorBox(strings.coreStartFailedTitle, message);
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
