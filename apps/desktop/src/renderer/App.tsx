import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import {
  Archive,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coffee,
  ExternalLink,
  FileCode2,
  Folder,
  FolderPlus,
  GitCompare,
  Globe,
  Image,
  Laptop,
  Loader2,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  QrCode,
  Search,
  Smartphone,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  X,
} from 'lucide-react';
import tokenflyLogo from './assets/tokenfly-icon.svg';
import { TokenFlyApiClient } from './api';
import { DiffViewer } from './components/DiffViewer';
import { MarkdownMessage } from './components/MarkdownMessage';
import {
  AgentIcon,
  ConfigOptionIcon,
  ConnectionBadge,
  PermissionModeIcon,
  SessionStatusIcon,
  ThemeModeIcon,
  type ThemeMode,
} from './components/StatusGlyphs';
import { TimelineMinimap, type MinimapEntry } from './components/TimelineMinimap';
import {
  agentDisplayName,
  getSavedLocale,
  LOCALE_OPTIONS,
  resolveLocale,
  saveLocale,
  t,
  type LocalePreference,
} from './i18n';
import type {
  AgentKind,
  PairedClient,
  PendingPairing,
  PermissionMode,
  RelayStatus,
  SessionConfigOption,
  SessionDetail,
  SessionSummary,
  TimelineItem,
  WorkspaceEntry,
} from './types';

interface PendingAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

type SessionGroupBy = 'agent_workspace' | 'workspace_agent';

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const THEME_STORAGE_KEY = 'tokenfly.desktop.theme';
const GROUP_BY_STORAGE_KEY = 'tokenfly.desktop.groupBy';
const AGENT_ORDER: Record<string, number> = { codex: 0, opencode: 1, pi: 2 };

function getSavedTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'system' || raw === 'light' || raw === 'dark') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

function getSavedGroupBy(): SessionGroupBy {
  try {
    const raw = window.localStorage.getItem(GROUP_BY_STORAGE_KEY);
    if (raw === 'agent_workspace' || raw === 'workspace_agent') return raw;
  } catch {
    // ignore
  }
  return 'agent_workspace';
}

function basename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read file: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

type TimelineBlock =
  | { type: 'item'; item: TimelineItem }
  | { type: 'tools'; id: string; items: TimelineItem[] };

function groupTimeline(items: TimelineItem[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  for (const item of items) {
    if (item.kind === 'tool' || item.kind === 'thought') {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === 'tools') {
        prev.items.push(item);
      } else {
        blocks.push({ type: 'tools', id: item.id, items: [item] });
      }
    } else {
      blocks.push({ type: 'item', item });
    }
  }
  return blocks;
}

export function App() {
  const [client, setClient] = useState<TokenFlyApiClient | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState('TokenFly');
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [defaultWorkspace, setDefaultWorkspace] = useState('');
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(null);
  const [relayStatus, setRelayStatus] = useState<RelayStatus>({
    enabled: false,
    connectedClients: 0,
    directClients: 0,
    pendingCount: 0,
  });

  // Theme & Locale (aligned with Android TokenFlyTheme & AppLanguage)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getSavedTheme());
  const [localePref, setLocalePref] = useState<LocalePreference>(() => getSavedLocale());
  const locale = useMemo(() => resolveLocale(localePref), [localePref]);

  // Navigation history (< / >)
  const [navHistory, setNavHistory] = useState<Array<string | null>>([]);
  const [navIndex, setNavIndex] = useState(-1);

  // UI state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'changes' | 'files'>('changes');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [groupBy, setGroupBy] = useState<SessionGroupBy>(() => getSavedGroupBy());
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedToolGroups, setExpandedToolGroups] = useState<Record<string, boolean>>({});
  const [keepAwake, setKeepAwake] = useState(false);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  // Composer & New Session Options
  const [availableAgents, setAvailableAgents] = useState<AgentKind[]>(['codex', 'opencode', 'pi']);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [newAgent, setNewAgent] = useState<AgentKind>('codex');
  const [newWorkspace, setNewWorkspace] = useState('');
  const [newPermission, setNewPermission] = useState<PermissionMode>('default');
  const [newSessionOptions, setNewSessionOptions] = useState<SessionConfigOption[]>([]);
  const [newConfigValues, setNewConfigValues] = useState<Record<string, string>>({});
  const [loadingNewOptions, setLoadingNewOptions] = useState(false);
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [toolbarWidth, setToolbarWidth] = useState(720);

  // Inspector state
  const [diffData, setDiffData] = useState<{ staged: string; unstaged: string } | null>(null);
  const [filePath, setFilePath] = useState('');
  const [fileEntries, setFileEntries] = useState<WorkspaceEntry[]>([]);
  const [previewFile, setPreviewFile] = useState<{ path: string; content: string } | null>(null);

  // Pairing & Relay login modal state
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingQr, setPairingQr] = useState<{ qrDataUrl: string; expiresAt: number } | null>(null);
  const [pendingPairings, setPendingPairings] = useState<PendingPairing[]>([]);
  const [pairedClients, setPairedClients] = useState<PairedClient[]>([]);
  const [relayUrlInput, setRelayUrlInput] = useState('');
  const [relayUserInput, setRelayUserInput] = useState('');
  const [relayPassInput, setRelayPassInput] = useState('');
  const [relayRemember, setRelayRemember] = useState(true);
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);

  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const composerToolbarRef = useRef<HTMLDivElement | null>(null);
  const plusMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const blockRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const localeRef = useRef(locale);
  localeRef.current = locale;

  // Apply light/dark theme to <html data-theme="...">
  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // ignore
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = themeMode === 'system' ? (mq.matches ? 'dark' : 'light') : themeMode;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [themeMode]);

  useEffect(() => {
    saveLocale(localePref);
    document.documentElement.lang = locale;
  }, [localePref, locale]);

  const cycleThemeMode = () => {
    setThemeMode((prev) => (prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system'));
  };

  useEffect(() => {
    const el = composerToolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setToolbarWidth((prev) => (prev === next ? prev : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (plusMenuWrapRef.current && !plusMenuWrapRef.current.contains(event.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPlusMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [plusMenuOpen]);

  const navigateToSession = useCallback((nextId: string | null) => {
    setSelectedId(nextId);
    setRenamingTitle(false);
    setPlusMenuOpen(false);
    setNavHistory((prev) => {
      const sliced = prev.slice(0, navIndex + 1);
      if (sliced[sliced.length - 1] === nextId) return prev;
      const updated = [...sliced, nextId];
      setNavIndex(updated.length - 1);
      return updated;
    });
  }, [navIndex]);

  const handleNavStep = (delta: -1 | 1) => {
    const targetIdx = navIndex + delta;
    if (targetIdx < 0 || targetIdx >= navHistory.length) return;
    setNavIndex(targetIdx);
    setSelectedId(navHistory[targetIdx]);
    setRenamingTitle(false);
  };

  const refreshSessions = useCallback(async (api: TokenFlyApiClient) => {
    const res = await api.listSessions();
    setSessions(res.sessions);
  }, []);

  const refreshActiveSession = useCallback(async (api: TokenFlyApiClient, id: string) => {
    const res = await api.getSession(id);
    setActiveSession(res.session);
  }, []);

  // Global keyboard shortcuts (Cmd/Ctrl + K / N / B / J)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setSidebarOpen(true);
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 20);
      } else if (key === 'n') {
        event.preventDefault();
        navigateToSession(null);
      } else if (key === 'b') {
        event.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (key === 'j') {
        event.preventDefault();
        setInspectorOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigateToSession]);

  // Bootstrap connection to TokenFly execution core
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let initialized = false;
    const reconnectMessage = t(localeRef.current, 'coreReconnecting');

    const connect = async () => {
      try {
        const bridge = window.tokenflyDesktop;
        if (!bridge) {
          throw new Error('Please run inside Electron (npm run dev)');
        }
        const [conn, awake] = await Promise.all([bridge.getCoreConnection(), bridge.getKeepAwake()]);
        if (cancelled) return;
        setKeepAwake(awake);
        const api = new TokenFlyApiClient(conn.port, conn.token);

        const [info, list] = await Promise.all([api.getInfo(), api.listSessions()]);
        if (cancelled) return;
        unsubscribe?.();
        setClient(api);
        setBootError(null);
        setErrorBanner((current) => current === reconnectMessage ? null : current);
        setDeviceName(info.deviceName);
        setDefaultWorkspace(info.workspace);
        setWorkspaces(info.workspaces);
        if (Array.isArray(info.agents) && info.agents.length > 0) {
          setAvailableAgents(info.agents);
          setNewAgent((current) => info.agents.includes(current) ? current : info.agents[0]);
        }
        setNewWorkspace((current) => info.workspaces.includes(current) ? current : info.workspace);
        setRelayStatus(info.relay);
        setSessions(list.sessions);
        if (!initialized) {
          const initialId = list.sessions[0]?.id ?? null;
          setSelectedId(initialId);
          setNavHistory([initialId]);
          setNavIndex(0);
          initialized = true;
        } else if (selectedIdRef.current && !list.sessions.some((session) => session.id === selectedIdRef.current)) {
          setSelectedId(null);
        }

        unsubscribe = api.subscribeEvents((event) => {
          if (event.type === 'session.updated') {
            void refreshSessions(api).catch(() => {});
            if (selectedIdRef.current === event.sessionId) {
              void refreshActiveSession(api, event.sessionId).catch(() => {});
            }
            if (event.status === 'waiting_approval') {
              void window.tokenflyDesktop?.notify('TokenFly', t(localeRef.current, 'approvalTitle'));
            }
          } else if (event.type === 'pairing.pending') {
            setPendingPairings((prev) => [
              ...prev.filter((p) => p.pendingId !== event.pendingId),
              {
                pendingId: event.pendingId,
                clientId: event.clientId,
                clientName: event.clientName,
                verificationCode: event.verificationCode,
                expiresAt: event.expiresAt,
              },
            ]);
            setPairingOpen(true);
            void window.tokenflyDesktop?.notify(
              t(localeRef.current, 'pendingPairings'),
              `${event.clientName} · ${event.verificationCode}`,
            );
          } else if (event.type === 'relay.updated') {
            void api.getRelayStatus().then(setRelayStatus).catch(() => {});
          }
        }, () => {
          if (cancelled) return;
          setClient(null);
          setErrorBanner(reconnectMessage);
          reconnectTimer = setTimeout(() => { void connect(); }, 1_500);
        });
      } catch (error) {
        if (!cancelled) {
          if (initialized) setErrorBanner(reconnectMessage);
          else setBootError(error instanceof Error ? error.message : 'Failed to connect to TokenFly core');
          reconnectTimer = setTimeout(() => { void connect(); }, 2_500);
        }
      }
    };
    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      unsubscribe?.();
    };
  }, [refreshActiveSession, refreshSessions]);

  // Load selected session detail
  useEffect(() => {
    if (!client || !selectedId) {
      setActiveSession(null);
      return;
    }
    void refreshActiveSession(client, selectedId).catch((err) => {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to load session');
    });
  }, [client, selectedId, refreshActiveSession]);

  // Auto-scroll timeline on new messages
  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.timeline.length, activeSession?.approvals.length]);

  // Load inspector data when opened
  const activeWorkspace = activeSession?.workspace || newWorkspace || defaultWorkspace;
  useEffect(() => {
    if (!client || !inspectorOpen || !activeWorkspace) return;
    if (inspectorTab === 'changes') {
      void client.getDiff(activeWorkspace).then(setDiffData).catch(() => setDiffData({ staged: '', unstaged: '' }));
    } else {
      void client.listFiles(activeWorkspace, filePath).then((r) => setFileEntries(r.entries)).catch(() => setFileEntries([]));
    }
  }, [client, inspectorOpen, inspectorTab, activeWorkspace, filePath, activeSession?.revision]);

  const handleOpenInspectorFile = useCallback(async (targetPath: string) => {
    if (!client || !activeWorkspace) return;
    setInspectorOpen(true);
    setInspectorTab('files');
    try {
      const res = await client.readFile(activeWorkspace, targetPath.replace(/^\/+/, ''));
      setPreviewFile({ path: res.path, content: res.content });
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : `Failed to open ${targetPath}`);
    }
  }, [client, activeWorkspace]);

  const addFilesAsAttachments = async (files: File[]) => {
    if (files.length === 0) return;
    setErrorBanner(null);
    const next: PendingAttachment[] = [];
    for (const file of files) {
      if (attachments.length + next.length >= MAX_ATTACHMENTS) {
        setErrorBanner(t(locale, 'attachTooltip'));
        break;
      }
      if (file.size === 0 || file.size > MAX_ATTACHMENT_BYTES) {
        setErrorBanner(`${file.name}: ${t(locale, 'attachTooltip')}`);
        continue;
      }
      const dataBase64 = await readFileAsBase64(file);
      next.push({
        id: crypto.randomUUID(),
        name: file.name || `paste-${Date.now()}.png`,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        dataBase64,
      });
    }
    if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedFiles = [...event.clipboardData.files];
    if (pastedFiles.length > 0) {
      event.preventDefault();
      void addFilesAsAttachments(pastedFiles);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const dropped = [...event.dataTransfer.files];
    if (dropped.length > 0) void addFilesAsAttachments(dropped);
  };

  // Persist grouping preference
  useEffect(() => {
    try {
      window.localStorage.setItem(GROUP_BY_STORAGE_KEY, groupBy);
    } catch {
      // ignore
    }
  }, [groupBy]);

  // Probe model & config options when creating a new session
  const targetNewWorkspace = newWorkspace || defaultWorkspace;
  useEffect(() => {
    if (selectedId !== null || !client || !targetNewWorkspace) {
      return;
    }
    let cancelled = false;
    setLoadingNewOptions(true);
    client.probeAgentOptions(newAgent, targetNewWorkspace)
      .then((res) => {
        if (cancelled) return;
        const opts = Array.isArray(res.options) ? res.options : [];
        setNewSessionOptions(opts);
        setNewConfigValues((prev) => {
          const next: Record<string, string> = {};
          for (const opt of opts) {
            const prevVal = prev[opt.id];
            const validPrev = prevVal && opt.options.some((choice) => choice.value === prevVal);
            next[opt.id] = validPrev ? prevVal : (opt.currentValue || opt.options[0]?.value || '');
          }
          return next;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setNewSessionOptions([]);
          setNewConfigValues({});
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingNewOptions(false);
      });
    return () => { cancelled = true; };
  }, [client, selectedId, newAgent, targetNewWorkspace]);

  const startNewChatIn = useCallback((opts?: { agent?: AgentKind; workspace?: string }) => {
    if (opts?.agent) setNewAgent(opts.agent);
    if (opts?.workspace) setNewWorkspace(opts.workspace);
    navigateToSession(null);
  }, [navigateToSession]);

  const handleTogglePin = useCallback(async (session: SessionSummary) => {
    if (!client) return;
    const nextPinned = !session.pinned;
    setSessions((prev) => prev.map((item) => (item.id === session.id ? { ...item, pinned: nextPinned } : item)));
    setActiveSession((prev) => (prev && prev.id === session.id ? { ...prev, pinned: nextPinned } : prev));
    try {
      const res = await client.updateSessionMeta(session.id, { pinned: nextPinned });
      setActiveSession((prev) => (prev && prev.id === session.id ? res.session : prev));
      await refreshSessions(client);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Pin update failed');
      await refreshSessions(client).catch(() => {});
    }
  }, [client, refreshSessions]);

  // Group sessions matching Android SessionOrganization (Pinned + 2-level Agent/Workspace or Workspace/Agent)
  const { pinnedSessions, sessionGroups } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const visible = sessions.filter((s) =>
      !s.archived && (
        !q
        || s.title.toLowerCase().includes(q)
        || s.workspace.toLowerCase().includes(q)
        || agentDisplayName(s.agent).toLowerCase().includes(q)
      ),
    );
    const byUpdatedDesc = (a: SessionSummary, b: SessionSummary) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    const pinned = visible.filter((s) => s.pinned).sort(byUpdatedDesc);
    const remaining = visible.filter((s) => !s.pinned);

    interface SubgroupItem {
      key: string;
      title: string;
      agent?: AgentKind;
      workspace?: string;
      sessions: SessionSummary[];
    }
    interface GroupItem {
      key: string;
      title: string;
      agent?: AgentKind;
      workspace?: string;
      count: number;
      subgroups: SubgroupItem[];
    }

    const groups: GroupItem[] = [];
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
        const subgroups: SubgroupItem[] = [...byWs.entries()]
          .sort(([, a], [, b]) => Math.max(...b.map((x) => x.updatedAt ?? 0)) - Math.max(...a.map((x) => x.updatedAt ?? 0)))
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
        if (!q || ws.toLowerCase().includes(q)) byWs.set(ws, []);
      }
      for (const s of remaining) {
        const list = byWs.get(s.workspace) ?? [];
        list.push(s);
        byWs.set(s.workspace, list);
      }
      const sortedWorkspaces = [...byWs.entries()].sort(([, a], [, b]) => {
        const maxA = a.length ? Math.max(...a.map((x) => x.updatedAt ?? 0)) : -1;
        const maxB = b.length ? Math.max(...b.map((x) => x.updatedAt ?? 0)) : -1;
        return maxB - maxA;
      });
      for (const [ws, wsSessions] of sortedWorkspaces) {
        const byAgent = new Map<AgentKind, SessionSummary[]>();
        for (const s of wsSessions) {
          const list = byAgent.get(s.agent) ?? [];
          list.push(s);
          byAgent.set(s.agent, list);
        }
        const subgroups: SubgroupItem[] = [...byAgent.entries()]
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
  }, [sessions, workspaces, searchQuery, groupBy]);

  const handleSend = async () => {
    if (!client || (!draft.trim() && attachments.length === 0) || sending) return;
    setSending(true);
    setErrorBanner(null);
    const text = draft.trim();
    const payloadAttachments = attachments.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 }));
    const sentAttachmentIds = new Set(attachments.map((attachment) => attachment.id));
    try {
      let targetId = selectedId;
      if (!targetId) {
        const configPayload: Record<string, string> = {};
        for (const opt of newSessionOptions) {
          const val = newConfigValues[opt.id];
          if (val) configPayload[opt.id] = val;
        }
        const created = await client.createSession({
          agent: newAgent,
          workspace: activeWorkspace || defaultWorkspace,
          permissionMode: newPermission,
          ...(Object.keys(configPayload).length > 0 ? { config: configPayload } : {}),
        });
        targetId = created.session.id;
        navigateToSession(targetId);
        setActiveSession(created.session);
        await refreshSessions(client);
      }
      await client.sendPrompt(targetId, text, payloadAttachments);
      setDraft((current) => current === draft ? '' : current);
      setAttachments((current) => current.filter((attachment) => !sentAttachmentIds.has(attachment.id)));
      await refreshActiveSession(client, targetId);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Send failed');
    } finally {
      setSending(false);
    }
  };

  const handleCommitRename = async () => {
    setRenamingTitle(false);
    const trimmed = titleDraft.trim();
    if (!client || !activeSession || !trimmed || trimmed === activeSession.title) return;
    try {
      const res = await client.updateSessionMeta(activeSession.id, { title: trimmed });
      setActiveSession(res.session);
      await refreshSessions(client);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Rename failed');
    }
  };

  const handleAddWorkspace = async () => {
    if (!client || !window.tokenflyDesktop) return;
    const picked = await window.tokenflyDesktop.pickDirectory();
    if (!picked) return;
    try {
      const res = await client.registerWorkspace(picked);
      setWorkspaces(res.workspaces);
      setNewWorkspace(res.workspace);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Failed to add workspace');
    }
  };

  const handleOpenPairing = async () => {
    setPairingOpen(true);
    setRelayError(null);
    if (!client) return;
    try {
      const [status, pending, clients] = await Promise.all([
        client.getRelayStatus(),
        client.listPendingPairings(),
        client.listClients(),
      ]);
      setRelayStatus(status);
      if (!relayUrlInput && (status.savedRelayUrl || status.relayUrl)) {
        setRelayUrlInput(status.savedRelayUrl || status.relayUrl || '');
      }
      if (!relayUserInput && (status.savedUsername || status.username)) {
        setRelayUserInput(status.savedUsername || status.username || '');
      }
      setPendingPairings(pending.pending);
      setPairedClients(clients.clients);
    } catch {
      // ignore
    }
  };

  const handleConnectRelayAndPair = async () => {
    if (!client) return;
    const url = relayUrlInput.trim();
    const username = relayUserInput.trim();
    const password = relayPassInput;
    if (!url || !username || !password) return;
    setRelayBusy(true);
    setRelayError(null);
    try {
      const status = await client.connectRelay({ url, username, password, save: relayRemember });
      setRelayStatus(status);
      setRelayPassInput('');
      const invite = await client.createPairingInvite();
      setPairingQr({ qrDataUrl: invite.qrDataUrl, expiresAt: invite.expiresAt });
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : 'Failed to connect relay');
    } finally {
      setRelayBusy(false);
    }
  };

  const handleDisconnectRelay = async (clearCredentials: boolean) => {
    if (!client) return;
    setRelayBusy(true);
    setRelayError(null);
    try {
      const status = await client.disconnectRelay(clearCredentials);
      setRelayStatus(status);
      setPairingQr(null);
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : 'Failed to disconnect relay');
    } finally {
      setRelayBusy(false);
    }
  };

  const handleGenerateQr = async () => {
    if (!client) return;
    setRelayError(null);
    try {
      const invite = await client.createPairingInvite();
      setPairingQr({ qrDataUrl: invite.qrDataUrl, expiresAt: invite.expiresAt });
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : 'Failed to generate pairing QR');
    }
  };

  if (bootError) {
    return (
      <div className="empty-state" style={{ height: '100vh' }}>
        <img src={tokenflyLogo} alt="TokenFly" className="empty-hero-logo" />
        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{t(locale, 'bootErrorTitle')}</div>
        <div style={{ maxWidth: 460, whiteSpace: 'pre-wrap' }}>{bootError}</div>
      </div>
    );
  }

  const isRunning = activeSession?.status === 'running' || activeSession?.status === 'dispatching';
  const currentPermission = activeSession?.permissionMode ?? newPermission;
  const isReadOnly = currentPermission === 'read_only';
  const canAttach = Boolean(client) && !sending && !isReadOnly && attachments.length < MAX_ATTACHMENTS;
  const currentConfigOptions = activeSession ? (activeSession.configOptions ?? []) : newSessionOptions;
  const primaryModelOption = currentConfigOptions.find((opt) => opt.category === 'model') ?? currentConfigOptions[0] ?? null;
  const secondaryConfigOptions = currentConfigOptions.filter((opt) => opt.id !== primaryModelOption?.id);
  const showPermissionInline = toolbarWidth >= 380;
  const showWorkspaceInline = !activeSession && workspaces.length > 0 && toolbarWidth >= 560;
  const showNewAgentInline = !activeSession && toolbarWidth >= 470;
  const showActiveAgentInline = Boolean(activeSession) && toolbarWidth >= 600;
  const visibleSecondaryCount = activeSession
    ? (toolbarWidth >= 680 ? secondaryConfigOptions.length : toolbarWidth >= 500 ? Math.min(1, secondaryConfigOptions.length) : 0)
    : (toolbarWidth >= 680 ? secondaryConfigOptions.length : 0);
  const inlineSecondaryOptions = secondaryConfigOptions.slice(0, visibleSecondaryCount);
  const hasCollapsedControls = !showPermissionInline
    || (!activeSession && workspaces.length > 0 && !showWorkspaceInline)
    || (!activeSession && !showNewAgentInline)
    || (Boolean(activeSession) && !showActiveAgentInline)
    || visibleSecondaryCount < secondaryConfigOptions.length;
  const handlePermissionChange = (mode: PermissionMode) => {
    setNewPermission(mode);
    if (client && activeSession) {
      void client.setPermissionMode(activeSession.id, mode).then((r) => setActiveSession(r.session));
    }
  };
  const handleConfigOptionChange = (optionId: string, nextVal: string) => {
    if (activeSession) {
      if (!client) return;
      void client.setConfigOption(activeSession.id, optionId, nextVal)
        .then((r) => setActiveSession(r.session))
        .catch((err) => setErrorBanner(err instanceof Error ? err.message : 'Config update failed'));
    } else {
      setNewConfigValues((prev) => ({ ...prev, [optionId]: nextVal }));
    }
  };
  const timelineBlocks = activeSession ? groupTimeline(activeSession.timeline) : [];
  const minimapEntries: MinimapEntry[] = timelineBlocks.map((block) => (
    block.type === 'tools'
      ? { id: block.id, kind: 'tools', preview: `${t(locale, 'stepsCount')} (${block.items.length})` }
      : {
          id: block.item.id,
          kind: block.item.kind === 'user' ? 'user' : block.item.kind === 'notice' ? 'notice' : 'assistant',
          preview: block.item.text.slice(0, 60),
        }
  ));

  const themeTitle = themeMode === 'system'
    ? t(locale, 'themeSystem')
    : themeMode === 'light'
      ? t(locale, 'themeLight')
      : t(locale, 'themeDark');

  return (
    <div className="app-shell">
      {/* Left Sidebar */}
      {sidebarOpen && (
        <aside className="sidebar">
          <div className="sidebar-drag-header">
            <button className="icon-btn" title={t(locale, 'collapseSidebar')} onClick={() => setSidebarOpen(false)}>
              <PanelLeft size={16} />
            </button>
          </div>

          <div className="sidebar-brand-row">
            <div className="brand-title">
              <img src={tokenflyLogo} alt="TokenFly" className="brand-logo" />
              <span>TokenFly</span>
            </div>
            <button className="icon-btn" title={t(locale, 'searchSessions')} onClick={() => setSearchOpen((v) => !v)}>
              <Search size={15} />
            </button>
          </div>

          {searchOpen && (
            <div className="sidebar-search">
              <Search size={13} color="var(--text-muted)" />
              <input
                ref={searchInputRef}
                autoFocus
                placeholder={t(locale, 'searchPlaceholder')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          )}

          <div className="sidebar-scroll">
            <button
              className={`nav-item ${selectedId === null ? 'active' : ''}`}
              onClick={() => navigateToSession(null)}
            >
              <SquarePen size={15} />
              <span>{t(locale, 'newChat')}</span>
            </button>
            <button className="nav-item" onClick={() => { setInspectorOpen(true); setInspectorTab('changes'); }}>
              <GitCompare size={15} />
              <span>{t(locale, 'codeReview')}</span>
            </button>
            <button className="nav-item" onClick={() => void handleOpenPairing()}>
              <Smartphone size={15} />
              <span>{t(locale, 'mobilePairing')}</span>
              {relayStatus.connectedClients > 0 && (
                <span className="pill-count">{relayStatus.connectedClients}</span>
              )}
            </button>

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
                    className={`session-row pinned-row ${selectedId === s.id ? 'active' : ''}`}
                    onClick={() => navigateToSession(s.id)}
                  >
                    <AgentIcon agent={s.agent} size={13} />
                    <span className="session-row-title">{s.title}</span>
                    <span className="session-status-indicator">
                      <SessionStatusIcon status={s.status} locale={locale} />
                    </span>
                    <span className="session-row-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="icon-btn small pinned-active"
                        title={t(locale, 'unpin')}
                        onClick={() => void handleTogglePin(s)}
                      >
                        <PinOff size={12} />
                      </button>
                      <button
                        className="icon-btn small"
                        title={t(locale, 'archive')}
                        onClick={() => {
                          if (!client) return;
                          void client.updateSessionMeta(s.id, { archived: true }).then(() => {
                            if (selectedId === s.id) navigateToSession(null);
                            return refreshSessions(client);
                          });
                        }}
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
                  onClick={() => setGroupBy('agent_workspace')}
                >
                  {t(locale, 'groupByAgent')}
                </button>
                <button
                  type="button"
                  className={`group-mode-btn ${groupBy === 'workspace_agent' ? 'active' : ''}`}
                  onClick={() => setGroupBy('workspace_agent')}
                >
                  {t(locale, 'groupByWorkspace')}
                </button>
              </div>
              <button className="icon-btn small" title={t(locale, 'addWorkspace')} onClick={() => void handleAddWorkspace()}>
                <FolderPlus size={14} />
              </button>
            </div>

            {sessionGroups.map((group) => {
              const collapsed = collapsedGroups[group.key] === true;
              return (
                <div key={group.key} className="project-group">
                  <div
                    className="project-header"
                    onClick={() => setCollapsedGroups((prev) => ({ ...prev, [group.key]: !collapsed }))}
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
                          startNewChatIn({ agent: group.agent, workspace: group.workspace });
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
                          onClick={() => setCollapsedGroups((prev) => ({ ...prev, [sub.key]: !subCollapsed }))}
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
                                startNewChatIn({ agent: sub.agent, workspace: sub.workspace });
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
                            className={`session-row nested-row ${selectedId === s.id ? 'active' : ''}`}
                            onClick={() => navigateToSession(s.id)}
                          >
                            <span className="session-row-title">{s.title}</span>
                            <span className="session-status-indicator">
                              <SessionStatusIcon status={s.status} locale={locale} />
                            </span>
                            <span className="session-row-actions" onClick={(e) => e.stopPropagation()}>
                              <button
                                className="icon-btn small"
                                title={s.pinned ? t(locale, 'unpin') : t(locale, 'pin')}
                                onClick={() => void handleTogglePin(s)}
                              >
                                {s.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                              </button>
                              <button
                                className="icon-btn small"
                                title={t(locale, 'archive')}
                                onClick={() => {
                                  if (!client) return;
                                  void client.updateSessionMeta(s.id, { archived: true }).then(() => {
                                    if (selectedId === s.id) navigateToSession(null);
                                    return refreshSessions(client);
                                  });
                                }}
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
          </div>

          <div className="sidebar-footer">
            <div className="sidebar-device-info">
              <span className="avatar-badge">{deviceName.slice(0, 2).toUpperCase()}</span>
              <span className="sidebar-device-name">{deviceName}</span>
            </div>
            <div className="sidebar-footer-controls">
              <div className="locale-select-wrap" title={t(locale, 'languageLabel')}>
                <Globe size={12} />
                <select
                  className="locale-select"
                  value={localePref}
                  onChange={(e) => setLocalePref(e.target.value as LocalePreference)}
                >
                  {LOCALE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
                <ChevronDown size={11} className="pill-chevron" />
              </div>
              <button className="icon-btn small" title={themeTitle} onClick={cycleThemeMode}>
                <ThemeModeIcon mode={themeMode} size={13} />
              </button>
              <button
                className="icon-btn small"
                title={keepAwake ? t(locale, 'keepAwakeOn') : t(locale, 'keepAwakeOff')}
                style={{ color: keepAwake ? 'var(--status-warning)' : 'var(--text-muted)' }}
                onClick={() => {
                  void window.tokenflyDesktop?.toggleKeepAwake().then(setKeepAwake);
                }}
              >
                <Coffee size={13} />
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <main className="main-area">
        <header className={`topbar ${sidebarOpen ? '' : 'with-sidebar-hidden'}`}>
          <div className="topbar-left">
            {!sidebarOpen && (
              <button className="icon-btn" title={t(locale, 'expandSidebar')} onClick={() => setSidebarOpen(true)}>
                <PanelLeft size={16} />
              </button>
            )}
            <button
              className="icon-btn small"
              disabled={navIndex <= 0}
              title={t(locale, 'back')}
              onClick={() => handleNavStep(-1)}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              className="icon-btn small"
              disabled={navIndex >= navHistory.length - 1}
              title={t(locale, 'forward')}
              onClick={() => handleNavStep(1)}
            >
              <ChevronRight size={15} />
            </button>

            {renamingTitle && activeSession ? (
              <input
                autoFocus
                className="topbar-title-input"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void handleCommitRename()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCommitRename();
                  if (e.key === 'Escape') setRenamingTitle(false);
                }}
              />
            ) : (
              <span
                className="topbar-title"
                title={activeSession ? t(locale, 'doubleClickRename') : undefined}
                onDoubleClick={() => {
                  if (!activeSession) return;
                  setTitleDraft(activeSession.title);
                  setRenamingTitle(true);
                }}
              >
                {activeSession?.title ?? t(locale, 'newChat')}
              </span>
            )}

            {activeWorkspace && (
              <button
                className="tf-context-pill"
                title={`${t(locale, 'openInFinder')}: ${activeWorkspace}`}
                onClick={() => void window.tokenflyDesktop?.openPath(activeWorkspace)}
              >
                <Folder size={12} />
                <span>{basename(activeWorkspace)}</span>
                <span className="pill-divider" />
                <Laptop size={12} />
                <span>{deviceName}</span>
                <ExternalLink size={11} />
              </button>
            )}
            {activeSession && (
              <button
                className={`icon-btn small ${activeSession.pinned ? 'pinned-active' : ''}`}
                title={activeSession.pinned ? t(locale, 'unpin') : t(locale, 'pin')}
                onClick={() => void handleTogglePin(activeSession)}
              >
                {activeSession.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              </button>
            )}
          </div>

          <div className="topbar-right">
            <ConnectionBadge connected={Boolean(client)} locale={locale} />
            <button className="icon-btn" title={t(locale, 'mobilePairing')} onClick={() => void handleOpenPairing()}>
              <QrCode size={16} />
            </button>
            <button
              className="icon-btn"
              title={t(locale, 'toggleInspector')}
              onClick={() => setInspectorOpen((v) => !v)}
            >
              <PanelRight size={16} />
            </button>
          </div>
        </header>

        {errorBanner && (
          <div className="error-banner">
            <span>{errorBanner}</span>
            <button onClick={() => setErrorBanner(null)}><X size={14} /></button>
          </div>
        )}

        <div className="workspace-body">
          {/* Center Chat & Execution Timeline */}
          <section className="chat-column">
            {activeSession && (
              <TimelineMinimap
                entries={minimapEntries}
                activeId={activeBlockId}
                onJump={(id) => {
                  setActiveBlockId(id);
                  blockRefs.current.get(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              />
            )}

            {activeSession ? (
              <div className="timeline-scroll">
                <div className="timeline-inner">
                  {timelineBlocks.map((block) => {
                    const blockId = block.type === 'tools' ? block.id : block.item.id;
                    if (block.type === 'tools') {
                      const expanded = expandedToolGroups[block.id] ?? false;
                      const hasThought = block.items.some((entry) => entry.kind === 'thought');
                      const hasTool = block.items.some((entry) => entry.kind === 'tool');
                      const groupLabel = hasThought && !hasTool
                        ? t(locale, 'thoughtSteps')
                        : hasThought && hasTool
                          ? t(locale, 'thoughtSteps')
                          : t(locale, 'stepsCount');
                      return (
                        <div
                          key={block.id}
                          ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                          className="tool-group"
                        >
                          <button
                            className="tool-group-toggle"
                            onClick={() => setExpandedToolGroups((prev) => ({ ...prev, [block.id]: !expanded }))}
                          >
                            {hasThought && !hasTool ? <Sparkles size={13} /> : <Terminal size={13} />}
                            <span>{groupLabel} ({block.items.length})</span>
                            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          </button>
                          {expanded && (
                            <div className="tool-group-list">
                              {block.items.map((entry) => (
                                <div
                                  key={entry.id}
                                  className={`tool-item ${entry.kind === 'thought' ? 'thought' : ''}`}
                                  title={entry.text}
                                >
                                  {entry.kind === 'thought' ? <Sparkles size={12} /> : <FileCode2 size={12} />}
                                  <span>{entry.text}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    }
                    const { item } = block;
                    if (item.kind === 'user') {
                      return (
                        <div
                          key={item.id}
                          ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                          className="timeline-user"
                        >
                          {item.text}
                        </div>
                      );
                    }
                    if (item.kind === 'notice') {
                      return (
                        <div
                          key={item.id}
                          ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                          className="timeline-notice"
                        >
                          · {item.text}
                        </div>
                      );
                    }
                    return (
                      <div
                        key={item.id}
                        ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                        className="timeline-assistant"
                      >
                        <MarkdownMessage
                          text={item.text}
                          onOpenFilePath={handleOpenInspectorFile}
                        />
                      </div>
                    );
                  })}

                  {activeSession.canAttemptResume && client && (
                    <div>
                      <button
                        className="btn-secondary"
                        onClick={() => void client.resumeSession(activeSession.id).then((r) => setActiveSession(r.session))}
                      >
                        {t(locale, 'resumeSession')}
                      </button>
                    </div>
                  )}
                  <div ref={timelineEndRef} />
                </div>
              </div>
            ) : (
              <div className="empty-state">
                <img src={tokenflyLogo} alt="TokenFly" className="empty-hero-logo" />
                <div style={{ fontSize: 18, fontWeight: 650, color: 'var(--text-primary)' }}>
                  {t(locale, 'emptyTitle')}
                </div>
                <div style={{ fontSize: 13, maxWidth: 420 }}>
                  {t(locale, 'emptySubtitle')}
                </div>
                <div className="empty-agent-pills">
                  {availableAgents.map((agent) => (
                    <button
                      key={agent}
                      type="button"
                      className={`empty-agent-pill ${newAgent === agent ? 'active' : ''}`}
                      onClick={() => setNewAgent(agent)}
                    >
                      <AgentIcon agent={agent} size={14} />
                      <span>{agentDisplayName(agent)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Inline Tool Approval Card */}
            {activeSession && activeSession.approvals.length > 0 && client && (
              <div className="approval-bar">
                <div style={{ fontWeight: 600, fontSize: 13 }}>
                  {t(locale, 'approvalTitle')}: {String(activeSession.approvals[0].toolCall?.title ?? 'Tool call')}
                </div>
                <div className="approval-actions">
                  {activeSession.approvals[0].options.map((opt) => (
                    <button
                      key={opt.optionId}
                      className={opt.kind.startsWith('allow') ? 'btn-primary' : 'btn-secondary'}
                      onClick={() => void client.approveTool(activeSession.id, activeSession.approvals[0].id, opt.optionId)}
                    >
                      {opt.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Floating Composer with Android-style Option Pills */}
            <div className="composer-wrap">
              <div
                className={`composer-card ${dragOver ? 'drag-over' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
              >
                {attachments.length > 0 && (
                  <div className="attachment-strip">
                    {attachments.map((att) => (
                      <span key={att.id} className="attachment-chip">
                        <Paperclip size={11} />
                        <span>{att.name}</span>
                        <span style={{ color: 'var(--text-muted)' }}>({formatBytes(att.size)})</span>
                        <button
                          type="button"
                          onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const picked = [...(e.target.files ?? [])];
                    e.target.value = '';
                    void addFilesAsAttachments(picked);
                  }}
                />
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const picked = [...(e.target.files ?? [])];
                    e.target.value = '';
                    void addFilesAsAttachments(picked);
                  }}
                />

                <textarea
                  className="composer-textarea"
                  placeholder={t(locale, 'composerPlaceholder', {
                    agent: agentDisplayName(activeSession?.agent ?? newAgent),
                  })}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                />

                <div ref={composerToolbarRef} className="composer-toolbar">
                  <div className="composer-toolbar-group composer-toolbar-left">
                    <div ref={plusMenuWrapRef} className="composer-plus-wrap">
                      <button
                        type="button"
                        className={`icon-btn small composer-plus-btn ${plusMenuOpen ? 'open' : ''}`}
                        title={t(locale, 'moreActions')}
                        aria-expanded={plusMenuOpen}
                        onClick={() => setPlusMenuOpen((v) => !v)}
                      >
                        <Plus size={15} />
                        {hasCollapsedControls && <span className="composer-plus-dot" />}
                      </button>

                      {plusMenuOpen && (
                        <div className="composer-plus-menu" role="menu">
                          <button
                            type="button"
                            className="composer-menu-item"
                            disabled={!canAttach}
                            onClick={() => {
                              setPlusMenuOpen(false);
                              imageInputRef.current?.click();
                            }}
                          >
                            <span className="composer-menu-item-icon"><Image size={15} /></span>
                            <span className="composer-menu-item-text">
                              <span className="composer-menu-item-title">{t(locale, 'uploadPhotos')}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="composer-menu-item"
                            disabled={!canAttach}
                            onClick={() => {
                              setPlusMenuOpen(false);
                              fileInputRef.current?.click();
                            }}
                          >
                            <span className="composer-menu-item-icon"><Paperclip size={15} /></span>
                            <span className="composer-menu-item-text">
                              <span className="composer-menu-item-title">{t(locale, 'uploadFiles')}</span>
                              <span className="composer-menu-item-sub">
                                {attachments.length >= MAX_ATTACHMENTS
                                  ? t(locale, 'attachmentLimitReached')
                                  : t(locale, 'attachTooltip')}
                              </span>
                            </span>
                          </button>

                          {activeWorkspace && (
                            <>
                              <div className="composer-menu-divider" />
                              <button
                                type="button"
                                className="composer-menu-item"
                                onClick={() => {
                                  setPlusMenuOpen(false);
                                  setInspectorOpen(true);
                                  setInspectorTab('files');
                                }}
                              >
                                <span className="composer-menu-item-icon"><Folder size={15} /></span>
                                <span className="composer-menu-item-text">
                                  <span className="composer-menu-item-title">{t(locale, 'browseWorkspace')}</span>
                                  <span className="composer-menu-item-sub">
                                    {t(locale, 'browseWorkspaceSub', { workspace: basename(activeWorkspace) })}
                                  </span>
                                </span>
                              </button>
                            </>
                          )}

                          <div className="composer-menu-divider" />
                          <div className="composer-menu-section">{t(locale, 'modelsAndConfigs')}</div>

                          {!showPermissionInline && (
                            <div className="composer-menu-config-row">
                              <span className="composer-menu-config-label">
                                <PermissionModeIcon mode={currentPermission} size={14} />
                                <span>{t(locale, 'permissionLabel')}</span>
                              </span>
                              <span className={`tf-pill-control ${currentPermission === 'full_access' ? 'danger-mode' : ''}`}>
                                <select
                                  className="inline-select"
                                  value={currentPermission}
                                  onChange={(e) => handlePermissionChange(e.target.value as PermissionMode)}
                                >
                                  <option value="default">{t(locale, 'permDefault')}</option>
                                  <option value="auto_approve">{t(locale, 'permAutoApprove')}</option>
                                  <option value="read_only">{t(locale, 'permReadOnly')}</option>
                                  <option value="full_access">{t(locale, 'permFullAccess')}</option>
                                </select>
                                <ChevronDown size={12} className="pill-chevron" />
                              </span>
                            </div>
                          )}

                          {!activeSession && workspaces.length > 0 && !showWorkspaceInline && (
                            <div className="composer-menu-config-row">
                              <span className="composer-menu-config-label">
                                <Folder size={14} />
                                <span>{t(locale, 'workspaceLabel')}</span>
                              </span>
                              <span className="tf-pill-control">
                                <select
                                  className="inline-select"
                                  value={newWorkspace}
                                  onChange={(e) => setNewWorkspace(e.target.value)}
                                >
                                  {workspaces.map((ws) => (
                                    <option key={ws} value={ws}>{basename(ws)}</option>
                                  ))}
                                </select>
                                <ChevronDown size={12} className="pill-chevron" />
                              </span>
                            </div>
                          )}

                          {!activeSession && !showNewAgentInline && (
                            <div className="composer-menu-config-row">
                              <span className="composer-menu-config-label">
                                <AgentIcon agent={newAgent} size={14} />
                                <span>{t(locale, 'agentLabel')}</span>
                              </span>
                              <span className="tf-pill-control">
                                <select
                                  className="inline-select"
                                  value={newAgent}
                                  onChange={(e) => setNewAgent(e.target.value as AgentKind)}
                                >
                                  {availableAgents.map((agent) => (
                                    <option key={agent} value={agent}>{agentDisplayName(agent)}</option>
                                  ))}
                                </select>
                                <ChevronDown size={12} className="pill-chevron" />
                              </span>
                            </div>
                          )}

                          {activeSession && !showActiveAgentInline && (
                            <div className="composer-menu-config-row">
                              <span className="composer-menu-config-label">
                                <AgentIcon agent={activeSession.agent} size={14} />
                                <span>{t(locale, 'agentLabel')}</span>
                              </span>
                              <span className="tf-pill-control static-pill">
                                <span>{agentDisplayName(activeSession.agent)}</span>
                              </span>
                            </div>
                          )}

                          {currentConfigOptions.map((opt) => (
                            <div key={`menu-${opt.id}`} className="composer-menu-config-row">
                              <span className="composer-menu-config-label" title={opt.description || opt.name}>
                                <ConfigOptionIcon category={opt.category} id={opt.id} size={14} />
                                <span>{opt.name}</span>
                              </span>
                              <span className="tf-pill-control">
                                <select
                                  className="inline-select"
                                  value={activeSession ? opt.currentValue : (newConfigValues[opt.id] ?? opt.currentValue)}
                                  disabled={activeSession !== null && activeSession.status !== 'idle'}
                                  onChange={(e) => handleConfigOptionChange(opt.id, e.target.value)}
                                >
                                  {opt.options.map((choice) => (
                                    <option key={choice.value} value={choice.value}>{choice.name}</option>
                                  ))}
                                </select>
                                <ChevronDown size={12} className="pill-chevron" />
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {showPermissionInline && (
                      <span className={`tf-pill-control ${currentPermission === 'full_access' ? 'danger-mode' : ''}`}>
                        <PermissionModeIcon mode={currentPermission} size={13} />
                        <select
                          className="inline-select"
                          value={currentPermission}
                          onChange={(e) => handlePermissionChange(e.target.value as PermissionMode)}
                        >
                          <option value="default">{t(locale, 'permDefault')}</option>
                          <option value="auto_approve">{t(locale, 'permAutoApprove')}</option>
                          <option value="read_only">{t(locale, 'permReadOnly')}</option>
                          <option value="full_access">{t(locale, 'permFullAccess')}</option>
                        </select>
                        <ChevronDown size={12} className="pill-chevron" />
                      </span>
                    )}

                    {showWorkspaceInline && (
                      <span className="tf-pill-control">
                        <Folder size={13} />
                        <select
                          className="inline-select"
                          value={newWorkspace}
                          onChange={(e) => setNewWorkspace(e.target.value)}
                        >
                          {workspaces.map((ws) => (
                            <option key={ws} value={ws}>{basename(ws)}</option>
                          ))}
                        </select>
                        <ChevronDown size={12} className="pill-chevron" />
                      </span>
                    )}
                  </div>

                  <div className="composer-toolbar-group composer-toolbar-right">
                    {showNewAgentInline && (
                      <span className="tf-pill-control">
                        <AgentIcon agent={newAgent} size={13} />
                        <select
                          className="inline-select"
                          value={newAgent}
                          onChange={(e) => setNewAgent(e.target.value as AgentKind)}
                        >
                          {availableAgents.map((agent) => (
                            <option key={agent} value={agent}>{agentDisplayName(agent)}</option>
                          ))}
                        </select>
                        <ChevronDown size={12} className="pill-chevron" />
                      </span>
                    )}

                    {showActiveAgentInline && activeSession && (
                      <span className="tf-pill-control static-pill">
                        <AgentIcon agent={activeSession.agent} size={13} />
                        <span>{agentDisplayName(activeSession.agent)}</span>
                      </span>
                    )}

                    {!activeSession && loadingNewOptions ? (
                      <span className="tf-pill-control loading-pill">
                        <Loader2 size={12} className="spin" />
                        <span>{t(locale, 'loadingModels')}</span>
                      </span>
                    ) : (
                      <>
                        {primaryModelOption && (
                          <span
                            key={primaryModelOption.id}
                            className="tf-pill-control model-pill"
                            title={primaryModelOption.description || primaryModelOption.name}
                          >
                            <ConfigOptionIcon category={primaryModelOption.category} id={primaryModelOption.id} size={13} />
                            <select
                              className="inline-select"
                              value={activeSession ? primaryModelOption.currentValue : (newConfigValues[primaryModelOption.id] ?? primaryModelOption.currentValue)}
                              disabled={activeSession !== null && activeSession.status !== 'idle'}
                              onChange={(e) => handleConfigOptionChange(primaryModelOption.id, e.target.value)}
                            >
                              {primaryModelOption.options.map((choice) => (
                                <option key={choice.value} value={choice.value}>{choice.name}</option>
                              ))}
                            </select>
                            <ChevronDown size={12} className="pill-chevron" />
                          </span>
                        )}
                        {inlineSecondaryOptions.map((opt) => (
                          <span key={opt.id} className="tf-pill-control" title={opt.description || opt.name}>
                            <ConfigOptionIcon category={opt.category} id={opt.id} size={13} />
                            <select
                              className="inline-select"
                              value={activeSession ? opt.currentValue : (newConfigValues[opt.id] ?? opt.currentValue)}
                              disabled={activeSession !== null && activeSession.status !== 'idle'}
                              onChange={(e) => handleConfigOptionChange(opt.id, e.target.value)}
                            >
                              {opt.options.map((choice) => (
                                <option key={choice.value} value={choice.value}>{choice.name}</option>
                              ))}
                            </select>
                            <ChevronDown size={12} className="pill-chevron" />
                          </span>
                        ))}
                      </>
                    )}

                    {isRunning && activeSession && client ? (
                      <button
                        className="send-btn"
                        title={t(locale, 'stop')}
                        onClick={() => void client.cancelSession(activeSession.id)}
                      >
                        <Square size={12} fill="currentColor" />
                      </button>
                    ) : (
                      <button
                        className="send-btn"
                        disabled={(!draft.trim() && attachments.length === 0) || sending || !client || isReadOnly}
                        title={t(locale, 'send')}
                        onClick={() => void handleSend()}
                      >
                        {sending ? <Loader2 size={14} className="spin" /> : <ArrowUp size={15} />}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Right Collapsible Inspector */}
          {inspectorOpen && (
            <aside className="inspector">
              <div className="inspector-tabs">
                <button
                  className={`tab-btn ${inspectorTab === 'changes' ? 'active' : ''}`}
                  onClick={() => setInspectorTab('changes')}
                >
                  {t(locale, 'tabChanges')}
                </button>
                <button
                  className={`tab-btn ${inspectorTab === 'files' ? 'active' : ''}`}
                  onClick={() => setInspectorTab('files')}
                >
                  {t(locale, 'tabFiles')}
                </button>
              </div>
              <div className="inspector-body">
                {inspectorTab === 'changes' ? (
                  <DiffViewer
                    staged={diffData?.staged ?? ''}
                    unstaged={diffData?.unstaged ?? ''}
                    emptyLabel={t(locale, 'noChanges')}
                    stagedLabel={t(locale, 'stagedChanges')}
                    unstagedLabel={t(locale, 'unstagedChanges')}
                  />
                ) : previewFile ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <button className="btn-secondary" style={{ alignSelf: 'flex-start' }} onClick={() => setPreviewFile(null)}>
                      {t(locale, 'backToDir')}
                    </button>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>{previewFile.path}</div>
                    <pre className="code-block">{previewFile.content}</pre>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {filePath && (
                      <button
                        className="nav-item"
                        onClick={() => setFilePath(filePath.split('/').slice(0, -1).join('/'))}
                      >
                        ..
                      </button>
                    )}
                    {fileEntries.map((entry) => (
                      <button
                        key={entry.path}
                        className="nav-item"
                        onClick={() => {
                          if (entry.kind === 'directory') {
                            setFilePath(entry.path);
                          } else {
                            void handleOpenInspectorFile(entry.path);
                          }
                        }}
                      >
                        {entry.kind === 'directory' ? <Folder size={14} /> : <FileCode2 size={14} />}
                        <span>{entry.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      </main>

      {/* Mobile Pairing & Devices Modal */}
      {pairingOpen && (
        <div className="modal-backdrop" onClick={() => setPairingOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="pairing-modal-header">
              <div className="pairing-modal-title">{t(locale, 'pairingTitle')}</div>
              <button className="icon-btn" onClick={() => setPairingOpen(false)}><X size={16} /></button>
            </div>

            <div className="pairing-status-card">
              <div className="pairing-status-row">
                <span className={`pairing-status-dot ${relayStatus.enabled ? 'online' : ''}`} />
                <span>
                  {relayStatus.enabled
                    ? t(locale, 'relayOnline', {
                        connected: relayStatus.connectedClients,
                        direct: relayStatus.directClients,
                      })
                    : t(locale, 'relayDisabled')}
                </span>
              </div>
              {relayStatus.enabled && (relayStatus.username || relayStatus.relayUrl) && (
                <div className="pairing-account-meta">
                  <span className="pairing-account-user" title={relayStatus.username || '-'}>
                    {t(locale, 'relayAccountLabel')}: {relayStatus.username || '-'}
                  </span>
                  {relayStatus.relayUrl && (
                    <span className="pairing-account-url" title={relayStatus.relayUrl}>
                      {relayStatus.relayUrl}
                    </span>
                  )}
                </div>
              )}
            </div>

            {relayError && (
              <div className="pairing-error-box">
                {relayError}
              </div>
            )}

            {!relayStatus.enabled ? (
              <form
                className="relay-login-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleConnectRelayAndPair();
                }}
              >
                <label className="relay-field">
                  <span>{t(locale, 'relayUrlLabel')}</span>
                  <input
                    className="relay-input"
                    value={relayUrlInput}
                    onChange={(e) => setRelayUrlInput(e.target.value)}
                    placeholder="https://relay.example.com"
                    required
                  />
                </label>
                <label className="relay-field">
                  <span>{t(locale, 'relayUsernameLabel')}</span>
                  <input
                    className="relay-input"
                    value={relayUserInput}
                    onChange={(e) => setRelayUserInput(e.target.value)}
                    inputMode="email"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={254}
                    placeholder="name@example.com"
                    required
                  />
                </label>
                <label className="relay-field">
                  <span>{t(locale, 'relayPasswordLabel')}</span>
                  <input
                    className="relay-input"
                    type="password"
                    value={relayPassInput}
                    onChange={(e) => setRelayPassInput(e.target.value)}
                    placeholder="••••••••"
                    required
                  />
                </label>
                <label className="relay-checkbox">
                  <input
                    type="checkbox"
                    checked={relayRemember}
                    onChange={(e) => setRelayRemember(e.target.checked)}
                  />
                  <span>{t(locale, 'relayRememberLabel')}</span>
                </label>
                <button type="submit" className="btn-primary pairing-primary-btn" disabled={relayBusy}>
                  {relayBusy ? t(locale, 'relayConnecting') : t(locale, 'relayConnectBtn')}
                </button>
              </form>
            ) : (
              <div className="pairing-qr-section">
                {pairingQr && (
                  <div className="pairing-qr-frame">
                    <img src={pairingQr.qrDataUrl} alt="Pairing QR" className="pairing-qr-img" />
                  </div>
                )}
                <div className="pairing-actions-stack">
                  <button className="btn-primary pairing-primary-btn" onClick={() => void handleGenerateQr()}>
                    <QrCode size={14} />
                    <span>{t(locale, 'generateQr')}</span>
                  </button>
                  <div className="pairing-secondary-actions">
                    <button className="btn-subtle" disabled={relayBusy} onClick={() => void handleDisconnectRelay(false)}>
                      {t(locale, 'relayDisconnectBtn')}
                    </button>
                    {relayStatus.hasSavedCredentials && (
                      <button className="btn-danger-ghost" disabled={relayBusy} onClick={() => void handleDisconnectRelay(true)}>
                        {t(locale, 'relayForgetBtn')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {pendingPairings.length > 0 && client && (
              <div className="pairing-section">
                <div className="pairing-section-title">{t(locale, 'pendingPairings')}</div>
                <div className="pairing-device-list">
                  {pendingPairings.map((p) => (
                    <div key={p.pendingId} className="pairing-device-row">
                      <div className="pairing-device-info">
                        <span className="pairing-device-icon"><Smartphone size={14} /></span>
                        <div style={{ minWidth: 0 }}>
                          <div className="pairing-device-name">{p.clientName}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {t(locale, 'verifyCode')}: {p.verificationCode}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                        <button
                          className="btn-primary"
                          onClick={() => {
                            setRelayError(null);
                            void client.acceptPairing(p.pendingId)
                              .then(() => {
                                setPendingPairings((prev) => prev.filter((item) => item.pendingId !== p.pendingId));
                                return client.listClients().then((r) => setPairedClients(r.clients));
                              })
                              .catch((err) => {
                                setRelayError(err instanceof Error ? err.message : 'Failed to accept pairing');
                                void client.listPendingPairings().then((r) => setPendingPairings(r.pending)).catch(() => {});
                              });
                          }}
                        >
                          {t(locale, 'allow')}
                        </button>
                        <button
                          className="btn-subtle"
                          onClick={() => {
                            setRelayError(null);
                            void client.rejectPairing(p.pendingId)
                              .then(() => {
                                setPendingPairings((prev) => prev.filter((item) => item.pendingId !== p.pendingId));
                              })
                              .catch((err) => {
                                setRelayError(err instanceof Error ? err.message : 'Failed to reject pairing');
                              });
                          }}
                        >
                          {t(locale, 'reject')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {pairedClients.length > 0 && client && (
              <div className="pairing-section">
                <div className="pairing-section-title">{t(locale, 'pairedDevices')}</div>
                <div className="pairing-device-list">
                  {[...pairedClients]
                    .sort((a, b) => Number(Boolean(a.revokedAt)) - Number(Boolean(b.revokedAt)))
                    .map((c) => (
                      <div key={c.clientId} className={`pairing-device-row ${c.revokedAt ? 'revoked' : ''}`}>
                        <div className="pairing-device-info">
                          <span className="pairing-device-icon"><Smartphone size={14} /></span>
                          <span className="pairing-device-name" title={c.clientName}>{c.clientName}</span>
                        </div>
                        {c.revokedAt ? (
                          <span className="pairing-revoked-badge">{t(locale, 'revoked')}</span>
                        ) : (
                          <button
                            className="btn-danger-ghost"
                            onClick={() => {
                              setRelayError(null);
                              void client.revokeClient(c.clientId)
                                .then(() => client.listClients().then((r) => setPairedClients(r.clients)))
                                .catch((err) => {
                                  setRelayError(err instanceof Error ? err.message : 'Failed to revoke device');
                                });
                            }}
                          >
                            {t(locale, 'revoke')}
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
