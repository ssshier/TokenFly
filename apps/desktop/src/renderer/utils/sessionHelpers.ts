import { AGENT_IDS } from '../../../../../packages/protocol/src/agents';
import type { ThemeMode } from '../components/StatusGlyphs';
import { agentDisplayName } from '../i18n';
import type { AgentKind, SessionSummary, TimelineItem } from '../types';

export interface PendingAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  file: File;
}

export type SessionGroupBy = 'agent_workspace' | 'workspace_agent';

export interface SessionSubgroup {
  key: string;
  title: string;
  agent?: AgentKind;
  workspace?: string;
  sessions: SessionSummary[];
}

export interface SessionGroup {
  key: string;
  title: string;
  agent?: AgentKind;
  workspace?: string;
  count: number;
  subgroups: SessionSubgroup[];
}

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const THEME_STORAGE_KEY = 'tokenfly.desktop.theme';
export const GROUP_BY_STORAGE_KEY = 'tokenfly.desktop.groupBy';
export const AGENT_ORDER = Object.fromEntries(AGENT_IDS.map((id, index) => [id, index]));

export const SLASH_COMMANDS = [
  { cmd: '/review', prompt: 'Review the current uncommitted git diff and point out bugs, risks, and improvements.' },
  { cmd: '/fix', prompt: 'Investigate and fix the current error or failing test with minimal changes.' },
  { cmd: '/test', prompt: 'Run the relevant test suite and summarize any failures.' },
  { cmd: '/explain', prompt: 'Explain how the referenced code works step by step.' },
  { cmd: '/commit', prompt: 'Summarize the current changes and prepare a concise commit message.' },
] as const;

export function getSavedTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'system' || raw === 'light' || raw === 'dark') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

export function getSavedGroupBy(): SessionGroupBy {
  try {
    const raw = window.localStorage.getItem(GROUP_BY_STORAGE_KEY);
    if (raw === 'agent_workspace' || raw === 'workspace_agent') return raw;
  } catch {
    // ignore
  }
  return 'agent_workspace';
}

export function basename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function mergeTimelineItems(existing: TimelineItem[], incoming: TimelineItem[]): TimelineItem[] {
  if (incoming.length === 0) return existing;
  const byId = new Map<string, TimelineItem>();
  for (const item of existing) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => (a.sequence - b.sequence) || a.id.localeCompare(b.id));
}

export function groupVisibleSessions(params: {
  filteredSessions: SessionSummary[];
  agentFilter: AgentKind[];
  workspaces: string[];
  searchQuery: string;
  groupBy: SessionGroupBy;
}): { pinnedSessions: SessionSummary[]; sessionGroups: SessionGroup[] } {
  const { filteredSessions, agentFilter, workspaces, searchQuery, groupBy } = params;
  const q = searchQuery.trim().toLowerCase();
  const visible = filteredSessions.filter((s) =>
    !s.archived && (
      !q
      || s.title.toLowerCase().includes(q)
      || s.workspace.toLowerCase().includes(q)
      || agentDisplayName(s.agent).toLowerCase().includes(q)
    ),
  );
  const byUpdatedDesc = (a: SessionSummary, b: SessionSummary) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id);
  const pinned = visible.filter((s) => s.pinned).sort(byUpdatedDesc);
  const remaining = visible.filter((s) => !s.pinned);

  const groups: SessionGroup[] = [];
  if (groupBy === 'agent_workspace') {
    const byAgent = new Map<AgentKind, SessionSummary[]>();
    for (const s of remaining) {
      const list = byAgent.get(s.agent) ?? [];
      list.push(s);
      byAgent.set(s.agent, list);
    }
    const sortedAgents = [...byAgent.entries()].sort(([a], [b]) =>
      (AGENT_ORDER[a] ?? 99) - (AGENT_ORDER[b] ?? 99) || a.localeCompare(b),
    );
    for (const [agent, agentSessions] of sortedAgents) {
      const byWs = new Map<string, SessionSummary[]>();
      for (const s of agentSessions) {
        const list = byWs.get(s.workspace) ?? [];
        list.push(s);
        byWs.set(s.workspace, list);
      }
      const subgroups: SessionSubgroup[] = [...byWs.entries()]
        .sort(([wsA, a], [wsB, b]) => Math.max(...b.map((x) => x.updatedAt ?? 0)) - Math.max(...a.map((x) => x.updatedAt ?? 0)) || wsA.localeCompare(wsB))
        .map(([ws, list]) => ({
          key: `agent:${agent}|ws:${ws}`,
          title: basename(ws),
          agent,
          workspace: ws,
          sessions: list.sort(byUpdatedDesc),
        }));
      groups.push({
        key: `agent:${agent}`,
        title: agentDisplayName(agent),
        agent,
        count: agentSessions.length,
        subgroups,
      });
    }
  } else {
    const byWs = new Map<string, SessionSummary[]>();
    for (const ws of workspaces) {
      if (!agentFilter.length && (!q || ws.toLowerCase().includes(q))) byWs.set(ws, []);
    }
    for (const s of remaining) {
      const list = byWs.get(s.workspace) ?? [];
      list.push(s);
      byWs.set(s.workspace, list);
    }
    const sortedWorkspaces = [...byWs.entries()].sort(([wsA, a], [wsB, b]) => {
      const maxA = a.length ? Math.max(...a.map((x) => x.updatedAt ?? 0)) : -1;
      const maxB = b.length ? Math.max(...b.map((x) => x.updatedAt ?? 0)) : -1;
      return maxB - maxA || wsA.localeCompare(wsB);
    });
    for (const [ws, wsSessions] of sortedWorkspaces) {
      const byAgent = new Map<AgentKind, SessionSummary[]>();
      for (const s of wsSessions) {
        const list = byAgent.get(s.agent) ?? [];
        list.push(s);
        byAgent.set(s.agent, list);
      }
      const subgroups: SessionSubgroup[] = [...byAgent.entries()]
        .sort(([a], [b]) => (AGENT_ORDER[a] ?? 99) - (AGENT_ORDER[b] ?? 99) || a.localeCompare(b))
        .map(([agent, list]) => ({
          key: `ws:${ws}|agent:${agent}`,
          title: agentDisplayName(agent),
          agent,
          workspace: ws,
          sessions: list.sort(byUpdatedDesc),
        }));
      groups.push({
        key: `ws:${ws}`,
        title: basename(ws),
        workspace: ws,
        count: wsSessions.length,
        subgroups,
      });
    }
  }
  return { pinnedSessions: pinned, sessionGroups: groups };
}
