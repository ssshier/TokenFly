import { contextBridge, ipcRenderer } from 'electron';
import type { CoreReadyInfo } from '../main/core-process';

export interface TokenFlyDesktopBridge {
  readonly platform: NodeJS.Platform;
  getCoreConnection(): Promise<CoreReadyInfo>;
  setWindowTheme(mode: 'light' | 'dark'): void;
  pickDirectory(): Promise<string | null>;
  openPath(targetPath: string): Promise<void>;
  getKeepAwake(): Promise<boolean>;
  toggleKeepAwake(force?: boolean): Promise<boolean>;
  getOpenAtLogin(): Promise<boolean>;
  setOpenAtLogin(enabled: boolean): Promise<boolean>;
  updateTrayStatus(payload: { activeCount: number; approvalCount: number; mobileOnline: number }): Promise<void>;
  notify(title: string, body: string): Promise<void>;
}

const bridge: TokenFlyDesktopBridge = {
  platform: process.platform,
  getCoreConnection: () => ipcRenderer.invoke('core:get-connection'),
  setWindowTheme: (mode) => ipcRenderer.send('window:theme', mode),
  pickDirectory: () => ipcRenderer.invoke('dialog:pick-directory'),
  openPath: (targetPath) => ipcRenderer.invoke('shell:open-path', targetPath),
  getKeepAwake: () => ipcRenderer.invoke('power:get-keep-awake'),
  toggleKeepAwake: (force) => ipcRenderer.invoke('power:toggle-keep-awake', force),
  getOpenAtLogin: () => ipcRenderer.invoke('app:get-open-at-login'),
  setOpenAtLogin: (enabled) => ipcRenderer.invoke('app:set-open-at-login', enabled),
  updateTrayStatus: (payload) => ipcRenderer.invoke('tray:update-status', payload),
  notify: (title, body) => ipcRenderer.invoke('notify:send', { title, body }),
};

contextBridge.exposeInMainWorld('tokenflyDesktop', bridge);
