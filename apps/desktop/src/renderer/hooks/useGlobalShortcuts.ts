import { useEffect, type RefObject } from 'react';

interface UseGlobalShortcutsOptions {
  settingsOpen: boolean;
  nativeImportOpen: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onCloseSettings: () => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  onNewChat: () => void;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
}

export function useGlobalShortcuts({
  settingsOpen,
  nativeImportOpen,
  searchInputRef,
  onCloseSettings,
  onOpenSettings,
  onOpenSearch,
  onNewChat,
  onToggleSidebar,
  onToggleInspector,
}: UseGlobalShortcutsOptions): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (settingsOpen) {
        if (event.key === 'Escape' && !nativeImportOpen) onCloseSettings();
        return;
      }
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === ',' && !document.querySelector('.modal-backdrop')) {
        event.preventDefault();
        document.querySelectorAll<HTMLElement>(':popover-open').forEach((element) => element.hidePopover());
        onOpenSettings();
      } else if (key === 'k') {
        event.preventDefault();
        onOpenSearch();
        setTimeout(() => searchInputRef.current?.focus(), 20);
      } else if (key === 'n') {
        event.preventDefault();
        onNewChat();
      } else if (key === 'b') {
        event.preventDefault();
        onToggleSidebar();
      } else if (key === 'j') {
        event.preventDefault();
        onToggleInspector();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    settingsOpen,
    nativeImportOpen,
    searchInputRef,
    onCloseSettings,
    onOpenSettings,
    onOpenSearch,
    onNewChat,
    onToggleSidebar,
    onToggleInspector,
  ]);
}
