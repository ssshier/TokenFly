import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coffee,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Folder,
  FolderPlus,
  GitCompare,
  GitFork,
  Globe,
  History,
  Image,
  Laptop,
  Loader2,
  MessageSquareQuote,
  OctagonX,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  QrCode,
  Search,
  Settings,
  Smartphone,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import tokenflyLogo from './assets/tokenfly-icon.svg';
import { TokenFlyApiClient } from './api';
import { DiffViewer } from './components/DiffViewer';
import { MarkdownMessage } from './components/MarkdownMessage';
import { NativeImportModal } from './components/NativeImportModal';
import { SettingsModal } from './components/SettingsModal';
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

const SLASH_COMMANDS = [
  { cmd: '/review', prompt: 'Review the current uncommitted git diff and point out bugs, risks, and improvements.' },
  { cmd: '/fix', prompt: 'Investigate and fix the current error or failing test with minimal changes.' },
  { cmd: '/test', prompt: 'Run the relevant test suite and summarize any failures.' },
  { cmd: '/explain', prompt: 'Explain how the referenced code works step by step.' },
  { cmd: '/commit', prompt: 'Summarize the current changes and prepare a concise commit message.' },
] as const;

function mergeTimelineItems(existing: TimelineItem[], incoming: TimelineItem[]): TimelineItem[] {
  if (incoming.length === 0) return existing;
  const byId = new Map<string, TimelineItem>();
  for (const item of existing) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => (a.sequence - b.sequence) || a.id.localeCompare(b.id));
}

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
  const [corePort, setCorePort] = useState<number | null>(null);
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
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [sidebarTitleDraft, setSidebarTitleDraft] = useState('');
  const [sessionMenu, setSessionMenu] = useState<{ session: SessionSummary; x: number; y: number } | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [nativeImportOpen, setNativeImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [oldestLoadedSequence, setOldestLoadedSequence] = useState<number | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [mentionEntries, setMentionEntries] = useState<WorkspaceEntry[]>([]);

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
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isNearBottomRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const composerToolbarRef = useRef<HTMLDivElement | null>(null);
  const plusMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const blockRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const activeSessionRef = useRef<SessionDetail | null>(null);
  activeSessionRef.current = activeSession;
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

  useEffect(() => {
    if (!sessionMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(event.target as Node)) {
        setSessionMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSessionMenu(null);
    };
    const onClose = () => setSessionMenu(null);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [sessionMenu]);

  const openSessionContextMenu = useCallback((event: ReactMouseEvent, session: SessionSummary) => {
    event.preventDefault();
    event.stopPropagation();
    const menuWidth = 220;
    const menuHeight = 324;
    const x = Math.min(Math.max(8, event.clientX), Math.max(8, window.innerWidth - menuWidth - 8));
    const y = Math.min(Math.max(8, event.clientY), Math.max(8, window.innerHeight - menuHeight - 8));
    setSessionMenu({ session, x, y });
  }, []);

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

  const refreshActiveSession = useCallback(async (api: TokenFlyApiClient, id: string, forceSnapshot = false) => {
    const current = activeSessionRef.current;
    const canDelta = !forceSnapshot && current && current.id === id && current.projectionEpoch !== undefined;
    try {
      const res = await api.syncSession(id, canDelta
        ? { knownEpoch: current.projectionEpoch, afterRevision: current.revision, pageSize: 60 }
        : { pageSize: 60 });
      const items = Array.isArray(res.items) ? res.items : [];
      if (res.mode === 'snapshot') {
        setActiveSession({
          ...res.session,
          projectionEpoch: res.projectionEpoch,
          timeline: items,
        });
        setHasMoreHistory(Boolean(res.hasMoreOlder));
        setOldestLoadedSequence(res.oldestSequence || items[0]?.sequence || null);
        return;
      }
      setActiveSession((prev) => {
        if (!prev || prev.id !== id) {
          return { ...res.session, projectionEpoch: res.projectionEpoch, timeline: items };
        }
        return {
          ...prev,
          ...res.session,
          projectionEpoch: res.projectionEpoch,
          timeline: mergeTimelineItems(prev.timeline, items),
        };
      });
    } catch {
      const fallback = await api.getSession(id);
      setActiveSession(fallback.session);
      setHasMoreHistory(false);
      setOldestLoadedSequence(fallback.session.timeline[0]?.sequence ?? null);
    }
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
        setCorePort(conn.port);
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
    setHasMoreHistory(false);
    setOldestLoadedSequence(null);
    isNearBottomRef.current = true;
    setShowJumpToBottom(false);
    if (!client || !selectedId) {
      setActiveSession(null);
      return;
    }
    void refreshActiveSession(client, selectedId, true).catch((err) => {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to load session');
    });
  }, [client, selectedId, refreshActiveSession]);

  // Smart auto-scroll: only scroll when user is near the bottom
  useEffect(() => {
    if (isNearBottomRef.current) {
      timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeSession?.timeline.length, activeSession?.approvals.length]);

  // Sync desktop tray status summary (active sessions, pending approvals, online mobiles)
  useEffect(() => {
    const activeCount = sessions.filter((s) => !s.archived && (s.status === 'running' || s.status === 'dispatching' || s.status === 'starting')).length;
    const approvalCount = sessions.filter((s) => !s.archived && s.status === 'waiting_approval').length;
    void window.tokenflyDesktop?.updateTrayStatus?.({
      activeCount,
      approvalCount,
      mobileOnline: relayStatus.connectedClients,
    });
  }, [sessions, relayStatus.connectedClients]);

  // Load inspector data & @file mention entries
  const activeWorkspace = activeSession?.workspace || newWorkspace || defaultWorkspace;
  useEffect(() => {
    if (!client || !activeWorkspace) {
      setMentionEntries([]);
      return;
    }
    void client.listFiles(activeWorkspace, '').then((r) => setMentionEntries(r.entries)).catch(() => setMentionEntries([]));
  }, [client, activeWorkspace]);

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

  const archivedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions
      .filter((s) => s.archived && (!q || s.title.toLowerCase().includes(q) || s.workspace.toLowerCase().includes(q)))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [sessions, searchQuery]);

  const backgroundApprovals = useMemo(
    () => sessions.filter((s) => !s.archived && s.status === 'waiting_approval' && s.id !== selectedId),
    [sessions, selectedId],
  );

  const slashSuggestions = useMemo(() => {
    if (!draft.startsWith('/') || draft.includes(' ') || draft.includes('\n')) return [];
    const q = draft.toLowerCase();
    return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(q));
  }, [draft]);

  const mentionSuggestions = useMemo(() => {
    if (slashSuggestions.length > 0) return [];
    const match = /(?:^|\s)@([^\s@]*)$/.exec(draft);
    if (!match) return [];
    const q = match[1].toLowerCase();
    return mentionEntries
      .filter((entry) => !q || entry.name.toLowerCase().includes(q) || entry.path.toLowerCase().includes(q))
      .slice(0, 8);
  }, [draft, mentionEntries, slashSuggestions.length]);

  const handleQuoteToComposer = useCallback((reference: string) => {
    setDraft((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} ${reference} ` : `${reference} `;
    });
    setTimeout(() => composerTextareaRef.current?.focus(), 0);
  }, []);

  const handleSelectSlashCommand = useCallback((item: { cmd: string; prompt: string }) => {
    setDraft(`${item.prompt} `);
    setTimeout(() => composerTextareaRef.current?.focus(), 0);
  }, []);

  const handleSelectMention = useCallback((entry: WorkspaceEntry) => {
    setDraft((prev) => prev.replace(/(^|\s)@[^\s@]*$/, `$1@${entry.path} `));
    setTimeout(() => composerTextareaRef.current?.focus(), 0);
  }, []);

  const handleTimelineScroll = useCallback(() => {
    const el = timelineScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distFromBottom < 96;
    isNearBottomRef.current = near;
    setShowJumpToBottom(!near);
  }, []);

  const handleLoadEarlierHistory = useCallback(async () => {
    if (!client || !activeSession || loadingHistory || !hasMoreHistory || oldestLoadedSequence === null) return;
    setLoadingHistory(true);
    const el = timelineScrollRef.current;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    try {
      const res = await client.getHistoryPage(
        activeSession.id,
        activeSession.projectionEpoch ?? 1,
        oldestLoadedSequence,
        50,
      );
      setActiveSession((prev) => {
        if (!prev || prev.id !== activeSession.id) return prev;
        return { ...prev, timeline: mergeTimelineItems(res.items, prev.timeline) };
      });
      setHasMoreHistory(Boolean(res.hasMoreOlder));
      setOldestLoadedSequence(res.oldestSequence || null);
      if (el) {
        requestAnimationFrame(() => {
          const delta = el.scrollHeight - prevScrollHeight;
          if (delta > 0) el.scrollTop += delta;
        });
      }
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Failed to load earlier history');
    } finally {
      setLoadingHistory(false);
    }
  }, [client, activeSession, loadingHistory, hasMoreHistory, oldestLoadedSequence]);

  const handleDeleteSession = useCallback(async (session: SessionSummary) => {
    if (!client) return;
    if (!window.confirm(t(locale, 'confirmDeleteSession', { title: session.title }))) return;
    try {
      await client.deleteSession(session.id);
      if (selectedId === session.id) navigateToSession(null);
      await refreshSessions(client);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Delete failed');
    }
  }, [client, locale, selectedId, navigateToSession, refreshSessions]);

  const handleArchiveToggle = useCallback(async (session: SessionSummary, archived: boolean) => {
    if (!client) return;
    try {
      await client.updateSessionMeta(session.id, { archived });
      if (archived && selectedId === session.id) navigateToSession(null);
      await refreshSessions(client);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Archive update failed');
    }
  }, [client, selectedId, navigateToSession, refreshSessions]);

  const handleCommitSidebarRename = useCallback(async (session: SessionSummary) => {
    setRenamingSessionId(null);
    const trimmed = sidebarTitleDraft.trim();
    if (!client || !trimmed || trimmed === session.title) return;
    try {
      const res = await client.updateSessionMeta(session.id, { title: trimmed });
      if (activeSessionRef.current?.id === session.id) setActiveSession(res.session);
      await refreshSessions(client);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Rename failed');
    }
  }, [client, sidebarTitleDraft, refreshSessions]);

  const handleExportMarkdown = useCallback(async (target?: SessionSummary) => {
    if (!client && !activeSession) return;
    try {
      const detail = target && target.id !== activeSession?.id
        ? (await client!.getSession(target.id)).session
        : activeSession;
      if (!detail) return;
      const lines: string[] = [
        `# ${detail.title}`,
        '',
        `- Agent: ${agentDisplayName(detail.agent)}`,
        `- Workspace: ${detail.workspace}`,
        '',
      ];
      for (const item of detail.timeline) {
        if (item.kind === 'user') {
          lines.push('## User', '', item.text, '');
        } else if (item.kind === 'assistant') {
          lines.push('## Assistant', '', item.text, '');
        } else if (item.kind === 'tool') {
          lines.push(`> Tool: ${item.text}`, '');
        } else if (item.kind === 'notice') {
          lines.push(`_${item.text}_`, '');
        }
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = detail.title.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').slice(0, 48) || 'session';
      a.href = url;
      a.download = `${safeName}.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Export failed');
    }
  }, [client, activeSession]);

  const handleForkSession = useCallback(async (target?: SessionSummary) => {
    if (!client) return;
    try {
      const detail = target && target.id !== activeSession?.id
        ? (await client.getSession(target.id)).session
        : activeSession;
      if (!detail) return;
      const configPayload: Record<string, string> = {};
      for (const opt of detail.configOptions ?? []) {
        if (opt.currentValue) configPayload[opt.id] = opt.currentValue;
      }
      const created = await client.createSession({
        agent: detail.agent,
        workspace: detail.workspace,
        permissionMode: detail.permissionMode ?? 'default',
        ...(Object.keys(configPayload).length > 0 ? { config: configPayload } : {}),
      });
      const lastAssistant = [...detail.timeline].reverse().find((item) => item.kind === 'assistant');
      if (lastAssistant) {
        setDraft(`Continue from session "${detail.title}":\n> ${lastAssistant.text.slice(0, 240).replace(/\n/g, ' ')}\n\n`);
      }
      navigateToSession(created.session.id);
      setActiveSession(created.session);
      await refreshSessions(client);
      setTimeout(() => composerTextareaRef.current?.focus(), 20);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Fork failed');
    }
  }, [client, activeSession, navigateToSession, refreshSessions]);

  const handleSend = async () => {
    if (!client || (!draft.trim() && attachments.length === 0) || sending) return;
    setSending(true);
    setErrorBanner(null);
    const rawText = draft.trim();
    const matchedSlash = SLASH_COMMANDS.find((item) => item.cmd === rawText.toLowerCase());
    const text = matchedSlash ? matchedSlash.prompt : rawText;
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

  const handleRemoveWorkspace = async (targetPath: string) => {
    if (!client) return;
    try {
      const res = await client.removeWorkspace(targetPath);
      setWorkspaces(res.workspaces);
      if (newWorkspace === targetPath) {
        setNewWorkspace(res.workspaces[0] ?? defaultWorkspace);
      }
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Failed to remove workspace');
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
  const inlineSecondaryCandidates = secondaryConfigOptions.filter((opt) => {
    const key = `${opt.id} ${opt.name}`.toLowerCase();
    if (/(fast|collaboration|collab|approval|sandbox|\bmode\b)/i.test(key)) return false;
    return opt.category === 'thought_level' || /(reason|effort|thought|thinking)/i.test(key);
  });
  const showPermissionInline = toolbarWidth >= 360;
  const showNewAgentInline = !activeSession && toolbarWidth >= 460;
  const showWorkspaceInline = !activeSession && workspaces.length > 0 && toolbarWidth >= 580;
  const showActiveAgentInline = Boolean(activeSession) && toolbarWidth >= 520;
  const showInlineSecondary = inlineSecondaryCandidates.length > 0
    && (activeSession ? toolbarWidth >= 580 : toolbarWidth >= 680);
  const inlineSecondaryOptions = showInlineSecondary ? inlineSecondaryCandidates.slice(0, 1) : [];
  const hasCollapsedControls = !showPermissionInline
    || (!activeSession && workspaces.length > 0 && !showWorkspaceInline)
    || (!activeSession && !showNewAgentInline)
    || (Boolean(activeSession) && !showActiveAgentInline)
    || inlineSecondaryOptions.length < secondaryConfigOptions.length;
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
            <button className="nav-item" onClick={() => setNativeImportOpen(true)}>
              <History size={15} />
              <span>{t(locale, 'importCliNav')}</span>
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
                    className={`session-row pinned-row ${selectedId === s.id ? 'active' : ''} ${sessionMenu?.session.id === s.id ? 'context-open' : ''}`}
                    onClick={() => navigateToSession(s.id)}
                    onContextMenu={(e) => openSessionContextMenu(e, s)}
                  >
                    <AgentIcon agent={s.agent} size={13} />
                    {renamingSessionId === s.id ? (
                      <input
                        autoFocus
                        className="session-inline-rename"
                        value={sidebarTitleDraft}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setSidebarTitleDraft(e.target.value)}
                        onBlur={() => void handleCommitSidebarRename(s)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleCommitSidebarRename(s);
                          if (e.key === 'Escape') setRenamingSessionId(null);
                        }}
                      />
                    ) : (
                      <span className="session-row-title">{s.title}</span>
                    )}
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
                        onClick={() => void handleArchiveToggle(s, true)}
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
                            className={`session-row nested-row ${selectedId === s.id ? 'active' : ''} ${sessionMenu?.session.id === s.id ? 'context-open' : ''}`}
                            onClick={() => navigateToSession(s.id)}
                            onContextMenu={(e) => openSessionContextMenu(e, s)}
                          >
                            {renamingSessionId === s.id ? (
                              <input
                                autoFocus
                                className="session-inline-rename"
                                value={sidebarTitleDraft}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setSidebarTitleDraft(e.target.value)}
                                onBlur={() => void handleCommitSidebarRename(s)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void handleCommitSidebarRename(s);
                                  if (e.key === 'Escape') setRenamingSessionId(null);
                                }}
                              />
                            ) : (
                              <span className="session-row-title">{s.title}</span>
                            )}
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
                                onClick={() => void handleArchiveToggle(s, true)}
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

            {archivedSessions.length > 0 && (
              <div className="archived-section">
                <div
                  className="project-header"
                  onClick={() => setArchivedExpanded((v) => !v)}
                >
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
                    className={`session-row pinned-row archived-row ${selectedId === s.id ? 'active' : ''} ${sessionMenu?.session.id === s.id ? 'context-open' : ''}`}
                    onClick={() => navigateToSession(s.id)}
                    onContextMenu={(e) => openSessionContextMenu(e, s)}
                  >
                    <AgentIcon agent={s.agent} size={13} />
                    <span className="session-row-title">{s.title}</span>
                    <span className="session-row-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="icon-btn small"
                        title={t(locale, 'unarchive')}
                        onClick={() => void handleArchiveToggle(s, false)}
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
              <button
                className="icon-btn small"
                title={t(locale, 'settingsTitle')}
                onClick={() => setSettingsOpen(true)}
              >
                <Settings size={13} />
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
                onContextMenu={(e) => {
                  if (activeSession) openSessionContextMenu(e, activeSession);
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

        {backgroundApprovals.length > 0 && (
          <div className="bg-approval-banner">
            <div className="bg-approval-banner-left">
              <AlertTriangle size={14} />
              <span>
                {t(locale, 'bgApprovalBanner', {
                  count: backgroundApprovals.length,
                  title: backgroundApprovals[0].title,
                })}
              </span>
            </div>
            <button
              type="button"
              className="btn-primary bg-approval-jump-btn"
              onClick={() => navigateToSession(backgroundApprovals[0].id)}
            >
              {t(locale, 'jumpToApprove')}
            </button>
          </div>
        )}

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
              <div ref={timelineScrollRef} className="timeline-scroll" onScroll={handleTimelineScroll}>
                <div className="timeline-inner">
                  {hasMoreHistory && (
                    <div className="load-earlier-wrap">
                      <button
                        type="button"
                        className="btn-subtle"
                        disabled={loadingHistory}
                        onClick={() => void handleLoadEarlierHistory()}
                      >
                        {loadingHistory ? t(locale, 'loadingHistory') : t(locale, 'loadEarlier')}
                      </button>
                    </div>
                  )}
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

            {activeSession && showJumpToBottom && (
              <button
                type="button"
                className="jump-bottom-btn"
                onClick={() => {
                  isNearBottomRef.current = true;
                  setShowJumpToBottom(false);
                  timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                }}
              >
                <ArrowDown size={13} />
                <span>{t(locale, 'jumpToBottom')}</span>
              </button>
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
              {(slashSuggestions.length > 0 || mentionSuggestions.length > 0) && (
                <div className="composer-autocomplete">
                  <div className="composer-autocomplete-hint">
                    {slashSuggestions.length > 0 ? t(locale, 'slashHint') : t(locale, 'mentionHint')}
                  </div>
                  {slashSuggestions.map((item) => (
                    <button
                      key={item.cmd}
                      type="button"
                      className="composer-autocomplete-item"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectSlashCommand(item);
                      }}
                    >
                      <span className="composer-autocomplete-key">{item.cmd}</span>
                      <span className="composer-autocomplete-desc">{item.prompt}</span>
                    </button>
                  ))}
                  {mentionSuggestions.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      className="composer-autocomplete-item"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectMention(entry);
                      }}
                    >
                      {entry.kind === 'directory' ? <Folder size={13} /> : <FileCode2 size={13} />}
                      <span className="composer-autocomplete-key">@{entry.path}</span>
                    </button>
                  ))}
                </div>
              )}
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
                  ref={composerTextareaRef}
                  className="composer-textarea"
                  placeholder={t(locale, 'composerPlaceholder', {
                    agent: agentDisplayName(activeSession?.agent ?? newAgent),
                  })}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab' && slashSuggestions.length > 0) {
                      e.preventDefault();
                      handleSelectSlashCommand(slashSuggestions[0]);
                      return;
                    }
                    if (e.key === 'Tab' && mentionSuggestions.length > 0) {
                      e.preventDefault();
                      handleSelectMention(mentionSuggestions[0]);
                      return;
                    }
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

                    {(isRunning || activeSession?.status === 'cancelling') && activeSession && client ? (
                      <div className="stop-btn-group">
                        {isRunning && (
                          <button
                            className="send-btn"
                            title={t(locale, 'stop')}
                            onClick={() => void client.cancelSession(activeSession.id)}
                          >
                            <Square size={12} fill="currentColor" />
                          </button>
                        )}
                        <button
                          className="send-btn force-stop-btn"
                          title={t(locale, 'forceStop')}
                          onClick={() => void client.forceStopSession(activeSession.id)}
                        >
                          <OctagonX size={14} />
                        </button>
                      </div>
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
                    quoteLabel={t(locale, 'quoteInChat')}
                    onQuotePath={handleQuoteToComposer}
                  />
                ) : previewFile ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <button className="btn-secondary" onClick={() => setPreviewFile(null)}>
                        {t(locale, 'backToDir')}
                      </button>
                      <button
                        className="btn-subtle"
                        onClick={() => handleQuoteToComposer(`@${previewFile.path}`)}
                      >
                        <MessageSquareQuote size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
                        {t(locale, 'quoteInChat')}
                      </button>
                    </div>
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

      {sessionMenu && (
        <div
          ref={sessionMenuRef}
          className="session-context-menu"
          style={{ left: sessionMenu.x, top: sessionMenu.y }}
          role="menu"
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="session-context-item"
            onClick={() => {
              const target = sessionMenu.session;
              setSessionMenu(null);
              setSidebarTitleDraft(target.title);
              setRenamingSessionId(target.id);
            }}
          >
            <Pencil size={14} />
            <span>{t(locale, 'renameSession')}</span>
          </button>
          {!sessionMenu.session.archived && (
            <button
              type="button"
              className="session-context-item"
              onClick={() => {
                const target = sessionMenu.session;
                setSessionMenu(null);
                void handleTogglePin(target);
              }}
            >
              {sessionMenu.session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              <span>{sessionMenu.session.pinned ? t(locale, 'unpin') : t(locale, 'pin')}</span>
            </button>
          )}
          <button
            type="button"
            className="session-context-item"
            onClick={() => {
              const ws = sessionMenu.session.workspace;
              setSessionMenu(null);
              void window.tokenflyDesktop?.openPath(ws);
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
              const target = sessionMenu.session;
              setSessionMenu(null);
              void handleForkSession(target);
            }}
          >
            <GitFork size={14} />
            <span>{t(locale, 'forkSession')}</span>
          </button>
          <button
            type="button"
            className="session-context-item"
            onClick={() => {
              const target = sessionMenu.session;
              setSessionMenu(null);
              void handleExportMarkdown(target);
            }}
          >
            <Download size={14} />
            <span>{t(locale, 'exportMarkdown')}</span>
          </button>
          <button
            type="button"
            className="session-context-item"
            onClick={() => {
              const ws = sessionMenu.session.workspace;
              setSessionMenu(null);
              void navigator.clipboard?.writeText(ws);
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
              const target = sessionMenu.session;
              setSessionMenu(null);
              void handleArchiveToggle(target, !target.archived);
            }}
          >
            {sessionMenu.session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            <span>{sessionMenu.session.archived ? t(locale, 'unarchive') : t(locale, 'archive')}</span>
          </button>
          <button
            type="button"
            className="session-context-item danger"
            onClick={() => {
              const target = sessionMenu.session;
              setSessionMenu(null);
              void handleDeleteSession(target);
            }}
          >
            <Trash2 size={14} />
            <span>{t(locale, 'deleteSession')}</span>
          </button>
        </div>
      )}

      <NativeImportModal
        open={nativeImportOpen}
        client={client}
        locale={locale}
        availableAgents={availableAgents}
        onClose={() => setNativeImportOpen(false)}
        onImported={(sessionId) => {
          if (client) void refreshSessions(client);
          if (sessionId) {
            setNativeImportOpen(false);
            navigateToSession(sessionId);
          }
        }}
      />

      <SettingsModal
        open={settingsOpen}
        locale={locale}
        deviceName={deviceName}
        corePort={corePort}
        workspaces={workspaces}
        defaultWorkspace={defaultWorkspace}
        availableAgents={availableAgents}
        relayStatus={relayStatus}
        keepAwake={keepAwake}
        onToggleKeepAwake={() => {
          void window.tokenflyDesktop?.toggleKeepAwake().then(setKeepAwake);
        }}
        onAddWorkspace={() => void handleAddWorkspace()}
        onRemoveWorkspace={(ws) => void handleRemoveWorkspace(ws)}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
