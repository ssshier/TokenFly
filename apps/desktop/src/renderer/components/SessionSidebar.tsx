import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  GitCompare,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  SquarePen,
} from 'lucide-react';
import { AgentFilter } from './AgentFilter';
import { AgentIcon, SessionStatusIcon } from './StatusGlyphs';
import { t, type ResolvedLocale } from '../i18n';
import type { AgentKind, SessionSummary } from '../types';
import type { SessionGroup, SessionGroupBy } from '../utils/sessionHelpers';

export interface SessionSidebarProps {
  locale: ResolvedLocale;
  tokenflyLogo: string;
  deviceName: string;
  hasActiveSession: boolean;
  canAddWorkspace: boolean;
  agentFilter: AgentKind[];
  onAgentFilterChange: (next: AgentKind[]) => void;
  searchOpen: boolean;
  searchQuery: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onToggleSearch: () => void;
  onSearchQueryChange: (value: string) => void;
  onCloseSearch: () => void;
  inspectorOpen: boolean;
  inspectorTab: 'changes' | 'files';
  onOpenChangesInspector: () => void;
  onCollapseSidebar: () => void;
  onStartNewChat: (opts?: { agent?: AgentKind; workspace?: string }) => void;
  onAddWorkspace: () => void;
  groupBy: SessionGroupBy;
  onGroupByChange: (next: SessionGroupBy) => void;
  pinnedSessions: SessionSummary[];
  sessionGroups: SessionGroup[];
  archivedSessions: SessionSummary[];
  collapsedGroups: Record<string, boolean>;
  onToggleGroupCollapse: (key: string, nextCollapsed: boolean) => void;
  archivedExpanded: boolean;
  onToggleArchivedExpanded: () => void;
  selectedId: string | null;
  contextMenuSessionId: string | null;
  renamingSessionId: string | null;
  sidebarTitleDraft: string;
  onSidebarTitleDraftChange: (value: string) => void;
  onCommitSidebarRename: (session: SessionSummary) => void;
  onCancelSidebarRename: () => void;
  onSelectSession: (id: string) => void;
  onOpenSessionContextMenu: (event: ReactMouseEvent, session: SessionSummary) => void;
  onTogglePin: (session: SessionSummary) => void;
  onArchiveToggle: (session: SessionSummary, archived: boolean) => void;
  onOpenSettings: () => void;
}

export function SessionSidebar({
  locale,
  tokenflyLogo,
  deviceName,
  hasActiveSession,
  canAddWorkspace,
  agentFilter,
  onAgentFilterChange,
  searchOpen,
  searchQuery,
  searchInputRef,
  onToggleSearch,
  onSearchQueryChange,
  onCloseSearch,
  inspectorOpen,
  inspectorTab,
  onOpenChangesInspector,
  onCollapseSidebar,
  onStartNewChat,
  onAddWorkspace,
  groupBy,
  onGroupByChange,
  pinnedSessions,
  sessionGroups,
  archivedSessions,
  collapsedGroups,
  onToggleGroupCollapse,
  archivedExpanded,
  onToggleArchivedExpanded,
  selectedId,
  contextMenuSessionId,
  renamingSessionId,
  sidebarTitleDraft,
  onSidebarTitleDraftChange,
  onCommitSidebarRename,
  onCancelSidebarRename,
  onSelectSession,
  onOpenSessionContextMenu,
  onTogglePin,
  onArchiveToggle,
  onOpenSettings,
}: SessionSidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar-drag-header">
        <AgentFilter locale={locale} value={agentFilter} onChange={onAgentFilterChange} />
        <button className="icon-btn" title={t(locale, 'collapseSidebar')} onClick={onCollapseSidebar}>
          <PanelLeft size={16} />
        </button>
      </div>

      <div className="sidebar-actions">
        <button className="nav-item" onClick={() => onStartNewChat()}>
          <SquarePen size={16} />
          <span>{t(locale, 'newChat')}</span>
          <kbd>{window.tokenflyDesktop?.platform === 'darwin' ? '⌘N' : 'Ctrl N'}</kbd>
        </button>
        <button
          className={`icon-btn ${searchOpen ? 'active' : ''}`}
          title={t(locale, 'searchSessions')}
          onClick={onToggleSearch}
        >
          <Search size={16} />
        </button>
        <button
          className={`icon-btn ${inspectorOpen && inspectorTab === 'changes' ? 'active' : ''}`}
          title={t(locale, 'codeReview')}
          onClick={onOpenChangesInspector}
        >
          <GitCompare size={16} />
        </button>
      </div>

      {searchOpen && (
        <div className="sidebar-search">
          <Search size={13} color="var(--text-muted)" />
          <input
            ref={searchInputRef}
            autoFocus
            placeholder={t(locale, 'searchPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onCloseSearch();
            }}
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
          />
        </div>
      )}

      <div className="sidebar-scroll">
        {pinnedSessions.length > 0 && (
          <div className="pinned-section">
            <div className="section-label">
              <span className="section-label-left">
                <Pin size={11} />
                <span>{t(locale, 'pinned')}</span>
                <span className="group-count">{pinnedSessions.length}</span>
              </span>
            </div>
            {pinnedSessions.map((s) => (
              <div
                key={`pin-${s.id}`}
                className={`session-row pinned-row ${selectedId === s.id ? 'active' : ''} ${contextMenuSessionId === s.id ? 'context-open' : ''}`}
                onClick={() => onSelectSession(s.id)}
                onContextMenu={(e) => onOpenSessionContextMenu(e, s)}
              >
                <AgentIcon agent={s.agent} size={13} />
                {renamingSessionId === s.id ? (
                  <input
                    autoFocus
                    className="session-inline-rename"
                    value={sidebarTitleDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onSidebarTitleDraftChange(e.target.value)}
                    onBlur={() => onCommitSidebarRename(s)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onCommitSidebarRename(s);
                      if (e.key === 'Escape') onCancelSidebarRename();
                    }}
                  />
                ) : (
                  <span className="session-row-title">{s.title}</span>
                )}
                <span className="session-status-indicator">
                  <SessionStatusIcon resumable={s.canAttemptResume} status={s.status} locale={locale} />
                </span>
                <span className="session-row-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="icon-btn small pinned-active"
                    title={t(locale, 'unpin')}
                    onClick={() => onTogglePin(s)}
                  >
                    <PinOff size={12} />
                  </button>
                  <button
                    className="icon-btn small"
                    title={t(locale, 'archive')}
                    onClick={() => onArchiveToggle(s, true)}
                  >
                    <Archive size={12} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="section-label">
          <div className="group-mode-toggle" role="tablist">
            <button
              type="button"
              className={`group-mode-btn ${groupBy === 'agent_workspace' ? 'active' : ''}`}
              onClick={() => onGroupByChange('agent_workspace')}
            >
              {t(locale, 'groupByAgent')}
            </button>
            <button
              type="button"
              className={`group-mode-btn ${groupBy === 'workspace_agent' ? 'active' : ''}`}
              onClick={() => onGroupByChange('workspace_agent')}
            >
              {t(locale, 'groupByWorkspace')}
            </button>
          </div>
          <button
            className="icon-btn small"
            title={t(locale, hasActiveSession ? 'newInFolder' : 'addWorkspace')}
            disabled={!canAddWorkspace}
            onClick={onAddWorkspace}
          >
            <FolderPlus size={14} />
          </button>
        </div>

        {sessionGroups.map((group) => {
          const collapsed = collapsedGroups[group.key] === true;
          return (
            <div key={group.key} className="project-group">
              <div
                className="project-header"
                onClick={() => onToggleGroupCollapse(group.key, !collapsed)}
              >
                <span className="project-header-left">
                  {group.agent ? <AgentIcon agent={group.agent} size={14} /> : <Folder size={14} />}
                  <span className="project-name">{group.title}</span>
                  {group.count > 0 && <span className="group-count">{group.count}</span>}
                </span>
                <span className="project-header-right">
                  <button
                    type="button"
                    className="icon-btn small group-quick-add"
                    title={t(locale, 'newInGroup')}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartNewChat({ agent: group.agent, workspace: group.workspace });
                    }}
                  >
                    <Plus size={12} />
                  </button>
                  <span className="group-chevron">
                    {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  </span>
                </span>
              </div>

              {!collapsed && group.subgroups.map((sub) => {
                const subCollapsed = collapsedGroups[sub.key] === true;
                return (
                  <div key={sub.key} className="subgroup-block">
                    <div
                      className="subgroup-header"
                      onClick={() => onToggleGroupCollapse(sub.key, !subCollapsed)}
                    >
                      <span className="project-header-left">
                        {groupBy === 'agent_workspace'
                          ? <Folder size={12} />
                          : <AgentIcon agent={sub.agent ?? 'codex'} size={12} />}
                        <span className="subgroup-name">{sub.title}</span>
                        <span className="group-count">{sub.sessions.length}</span>
                      </span>
                      <span className="project-header-right">
                        <button
                          type="button"
                          className="icon-btn small group-quick-add"
                          title={t(locale, 'newInGroup')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onStartNewChat({ agent: sub.agent, workspace: sub.workspace });
                          }}
                        >
                          <Plus size={11} />
                        </button>
                        <span className="group-chevron">
                          {subCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                        </span>
                      </span>
                    </div>

                    {!subCollapsed && sub.sessions.map((s) => (
                      <div
                        key={s.id}
                        className={`session-row nested-row ${selectedId === s.id ? 'active' : ''} ${contextMenuSessionId === s.id ? 'context-open' : ''}`}
                        onClick={() => onSelectSession(s.id)}
                        onContextMenu={(e) => onOpenSessionContextMenu(e, s)}
                      >
                        {renamingSessionId === s.id ? (
                          <input
                            autoFocus
                            className="session-inline-rename"
                            value={sidebarTitleDraft}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => onSidebarTitleDraftChange(e.target.value)}
                            onBlur={() => onCommitSidebarRename(s)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') onCommitSidebarRename(s);
                              if (e.key === 'Escape') onCancelSidebarRename();
                            }}
                          />
                        ) : (
                          <span className="session-row-title">{s.title}</span>
                        )}
                        <span className="session-status-indicator">
                          <SessionStatusIcon resumable={s.canAttemptResume} status={s.status} locale={locale} />
                        </span>
                        <span className="session-row-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="icon-btn small"
                            title={s.pinned ? t(locale, 'unpin') : t(locale, 'pin')}
                            onClick={() => onTogglePin(s)}
                          >
                            {s.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                          </button>
                          <button
                            className="icon-btn small"
                            title={t(locale, 'archive')}
                            onClick={() => onArchiveToggle(s, true)}
                          >
                            <Archive size={12} />
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          );
        })}

        {!!agentFilter.length && !sessionGroups.length && !pinnedSessions.length && !archivedSessions.length && (
          <div className="filter-empty">
            {t(locale, 'noFilteredSessions')}
            <button onClick={() => onAgentFilterChange([])}>{t(locale, 'filterAll')}</button>
          </div>
        )}

        {archivedSessions.length > 0 && (
          <div className="archived-section">
            <div className="project-header" onClick={onToggleArchivedExpanded}>
              <span className="project-header-left">
                <Archive size={13} />
                <span className="project-name">{t(locale, 'archivedSection')}</span>
                <span className="group-count">{archivedSessions.length}</span>
              </span>
              <span className="project-header-right">
                <span className="group-chevron">
                  {archivedExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </span>
              </span>
            </div>
            {archivedExpanded && archivedSessions.map((s) => (
              <div
                key={`arch-${s.id}`}
                className={`session-row pinned-row archived-row ${selectedId === s.id ? 'active' : ''} ${contextMenuSessionId === s.id ? 'context-open' : ''}`}
                onClick={() => onSelectSession(s.id)}
                onContextMenu={(e) => onOpenSessionContextMenu(e, s)}
              >
                <AgentIcon agent={s.agent} size={13} />
                <span className="session-row-title">{s.title}</span>
                <span className="session-row-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="icon-btn small"
                    title={t(locale, 'unarchive')}
                    onClick={() => onArchiveToggle(s, false)}
                  >
                    <ArchiveRestore size={12} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        <button className="sidebar-settings" title={t(locale, 'settingsTitle')} onClick={onOpenSettings}>
          <img src={tokenflyLogo} alt="" className="brand-logo" />
          <span className="sidebar-device-name" title={deviceName}>{deviceName}</span>
          <Settings size={15} />
          <span>{t(locale, 'settingsLabel')}</span>
        </button>
      </div>
    </aside>
  );
}
