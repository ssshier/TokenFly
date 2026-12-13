import type { RefObject } from 'react';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Download,
  Folder,
  GitFork,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';
import { t, type ResolvedLocale } from '../i18n';
import type { SessionSummary } from '../types';

export interface SessionContextMenuProps {
  menuRef: RefObject<HTMLDivElement | null>;
  locale: ResolvedLocale;
  session: SessionSummary;
  x: number;
  y: number;
  onClose: () => void;
  onRename: (session: SessionSummary) => void;
  onTogglePin: (session: SessionSummary) => void;
  onOpenWorkspace: (workspace: string) => void;
  onFork: (session: SessionSummary) => void;
  onExportMarkdown: (session: SessionSummary) => void;
  onCopyWorkspacePath: (workspace: string) => void;
  onArchiveToggle: (session: SessionSummary, archived: boolean) => void;
  onDelete: (session: SessionSummary) => void;
}

export function SessionContextMenu({
  menuRef,
  locale,
  session,
  x,
  y,
  onClose,
  onRename,
  onTogglePin,
  onOpenWorkspace,
  onFork,
  onExportMarkdown,
  onCopyWorkspacePath,
  onArchiveToggle,
  onDelete,
}: SessionContextMenuProps) {
  return (
    <div
      ref={menuRef}
      className="session-context-menu"
      style={{ left: x, top: y }}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="session-context-item"
        onClick={() => {
          onClose();
          onRename(session);
        }}
      >
        <Pencil size={14} />
        <span>{t(locale, 'renameSession')}</span>
      </button>
      {!session.archived && (
        <button
          type="button"
          className="session-context-item"
          onClick={() => {
            onClose();
            onTogglePin(session);
          }}
        >
          {session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
          <span>{session.pinned ? t(locale, 'unpin') : t(locale, 'pin')}</span>
        </button>
      )}
      <button
        type="button"
        className="session-context-item"
        onClick={() => {
          onClose();
          onOpenWorkspace(session.workspace);
        }}
      >
        <Folder size={14} />
        <span>{t(locale, 'openWorkspace')}</span>
      </button>

      <div className="session-context-divider" />

      <button
        type="button"
        className="session-context-item"
        onClick={() => {
          onClose();
          onFork(session);
        }}
      >
        <GitFork size={14} />
        <span>{t(locale, 'forkSession')}</span>
      </button>
      <button
        type="button"
        className="session-context-item"
        onClick={() => {
          onClose();
          onExportMarkdown(session);
        }}
      >
        <Download size={14} />
        <span>{t(locale, 'exportMarkdown')}</span>
      </button>
      <button
        type="button"
        className="session-context-item"
        onClick={() => {
          onClose();
          onCopyWorkspacePath(session.workspace);
        }}
      >
        <Copy size={14} />
        <span>{t(locale, 'copyWorkspacePath')}</span>
      </button>

      <div className="session-context-divider" />

      <button
        type="button"
        className="session-context-item"
        onClick={() => {
          onClose();
          onArchiveToggle(session, !session.archived);
        }}
      >
        {session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
        <span>{session.archived ? t(locale, 'unarchive') : t(locale, 'archive')}</span>
      </button>
      <button
        type="button"
        className="session-context-item danger"
        onClick={() => {
          onClose();
          onDelete(session);
        }}
      >
        <Trash2 size={14} />
        <span>{t(locale, 'deleteSession')}</span>
      </button>
    </div>
  );
}
