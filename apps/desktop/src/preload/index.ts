import { contextBridge, ipcRenderer } from 'electron';
import type { CoreReadyInfo } from '../main/core-process';

export interface TokenFlyDesktopBridge {
  readonly platform: NodeJS.Platform;
  getCoreConnection(): Promise<CoreReadyInfo>;
  pickDirectory(): Promise<string | null>;
  openPath(targetPath: string): Promise<void>;
  getKeepAwake(): Promise<boolean>;
  toggleKeepAwake(force?: boolean): Promise<boolean>;
  notify(title: string, body: string): Promise<void>;
}

const bridge: TokenFlyDesktopBridge = {
  platform: process.platform,
  getCoreConnection: () => ipcRenderer.invoke('core:get-connection'),
  pickDirectory: () => ipcRenderer.invoke('dialog:pick-directory'),
  openPath: (targetPath) => ipcRenderer.invoke('shell:open-path', targetPath),
  getKeepAwake: () => ipcRenderer.invoke('power:get-keep-awake'),
  toggleKeepAwake: (force) => ipcRenderer.invoke('power:toggle-keep-awake', force),
  notify: (title, body) => ipcRenderer.invoke('notify:send', { title, body }),
};

contextBridge.exposeInMainWorld('tokenflyDesktop', bridge);
