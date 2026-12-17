import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileCode2,
  Folder,
  Image,
  Laptop,
  Loader2,
  PanelLeft,
  PanelRight,
  Paperclip,
  Plus,
  Puzzle,
  QrCode,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { AGENT_IDS } from '../../../../packages/protocol/src/agents';
import lightLogo from './assets/tokenfly-icon.svg';
import darkLogo from './assets/tokenfly-icon-dark.svg';
import { groupTimeline, noticeText, turnActivity, turnLabel } from './turns';
import { TokenFlyApiClient } from './api';
import { MediaFile, imagePath } from './components/MediaFile';
import { MarkdownMessage } from './components/MarkdownMessage';
import { NativeImportModal } from './components/NativeImportModal';
import { PairingModal } from './components/PairingModal';
import { SessionContextMenu } from './components/SessionContextMenu';
import { SessionSidebar } from './components/SessionSidebar';
import { SkillPicker } from './components/SkillPicker';
import { WorkspaceInspector } from './components/WorkspaceInspector';
import { WorkspacePicker } from './components/WorkspacePicker';
import { PermissionPicker } from './components/PermissionPicker';
import { SettingsPage } from './components/SettingsPage';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { useTypography } from './typography';
import { ModelPicker, splitConfigOptions } from './components/ModelPicker';
import {
  AgentIcon,
  ConfigOptionIcon,
  ConnectionBadge,
  ThemeModeIcon,
  type ThemeMode,
} from './components/StatusGlyphs';
import { TimelineMinimap, type MinimapEntry } from './components/TimelineMinimap';
import {
  agentDisplayName,
  getSavedLocale,
  resolveLocale,
  saveLocale,
  t,
  type LocalePreference,
} from './i18n';
import {
  GROUP_BY_STORAGE_KEY,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  SLASH_COMMANDS,
  THEME_STORAGE_KEY,
  basename,
  formatBytes,
  getSavedGroupBy,
  getSavedTheme,
  groupVisibleSessions,
  mergeTimelineItems,
  readFileAsBase64,
  type PendingAttachment,
  type SessionGroupBy,
} from './utils/sessionHelpers';
import {
  HISTORY_PAGE_VISIBLE_LIMIT,
  loadEarlierHistoryBatch,
} from '../../../../packages/protocol/src/history';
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

function AttachmentIcon({ file }: { file: File }) {
  const [uri, setUri] = useState('');
  useEffect(() => {
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) return;
    const url = URL.createObjectURL(file);
    setUri(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return uri ? <img alt={file.name} src={uri} /> : <Paperclip size={11} />;
}

export function App() {
  const [client, setClient] = useState<TokenFlyApiClient | null>(null);
  const [corePort, setCorePort] = useState<number | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [coreStatus, setCoreStatus] = useState<'connecting' | 'online' | 'reconnecting' | 'error'>('connecting');
  const retryCoreRef = useRef<(() => void) | null>(null);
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
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const resolvedTheme = themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode;
  const tokenflyLogo = resolvedTheme === 'dark' ? darkLogo : lightLogo;
  const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
  const [localePref, setLocalePref] = useState<LocalePreference>(() => getSavedLocale());
  const locale = useMemo(() => resolveLocale(localePref), [localePref]);

  const themeAction = t(locale, nextTheme === 'dark' ? 'switchToDark' : 'switchToLight');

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
  const [fonts, setFonts] = useTypography();
  const [agentFilter, setAgentFilter] = useState<AgentKind[]>([]);
  const [configBusy, setConfigBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [oldestLoadedSequence, setOldestLoadedSequence] = useState<number | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [mentionEntries, setMentionEntries] = useState<WorkspaceEntry[]>([]);

  // Composer & New Session Options
  const [availableAgents, setAvailableAgents] = useState<AgentKind[]>([...AGENT_IDS]);
  const [draft, setDraft] = useState('');
  const uploadRef = useRef<AbortController | null>(null);
  const [uploadProgress, setUploadProgress] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [newAgent, setNewAgent] = useState<AgentKind>('codex');
  const [choosingWorkspace, setChoosingWorkspace] = useState(false);
  const [newWorkspace, setNewWorkspace] = useState('');
  const [newPermission, setNewPermission] = useState<PermissionMode>('default');
  const [newSessionOptions, setNewSessionOptions] = useState<SessionConfigOption[]>([]);
  const [newConfigValues, setNewConfigValues] = useState<Record<string, string>>({});
  const [loadingNewOptions, setLoadingNewOptions] = useState(false);
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const selectedSkill = useRef<string | null>(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skillsDismissed, setSkillsDismissed] = useState(false);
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
  const timelineInnerRef = useRef<HTMLDivElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isNearBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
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
  const historyLoadRequestRef = useRef(0);
  const configRequestRef = useRef(0);
  const pendingConfigRef = useRef(0);
  const pendingConfigSessionRef = useRef<string | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;

  // Apply light/dark theme to <html data-theme="...">
  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // ignore
    }
  }, [themeMode]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    const link = document.querySelector<HTMLLinkElement>('link[rel=icon]');
    if (link) link.href = tokenflyLogo;
    window.tokenflyDesktop?.setWindowTheme(resolvedTheme);
  }, [resolvedTheme, tokenflyLogo]);

  useEffect(() => {
    saveLocale(localePref);
    document.documentElement.lang = locale;
  }, [localePref, locale]);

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
        setActiveSession((prev) => ({
          ...res.session,
          configOptions: pendingConfigRef.current > 0 && pendingConfigSessionRef.current === id && prev?.id === id
            ? prev.configOptions
            : res.session.configOptions,
          projectionEpoch: res.projectionEpoch,
          timeline: items,
        }));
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
          configOptions: pendingConfigRef.current > 0 && pendingConfigSessionRef.current === id
            ? prev.configOptions
            : res.session.configOptions,
          projectionEpoch: res.projectionEpoch,
          timeline: mergeTimelineItems(prev.timeline, items),
        };
      });
    } catch {
      const fallback = await api.getSession(id);
      setActiveSession((prev) => ({
        ...fallback.session,
        configOptions: pendingConfigRef.current > 0 && pendingConfigSessionRef.current === id && prev?.id === id
          ? prev.configOptions
          : fallback.session.configOptions,
      }));
      setHasMoreHistory(false);
      setOldestLoadedSequence(fallback.session.timeline[0]?.sequence ?? null);
    }
  }, []);

  // Global keyboard shortcuts (Cmd/Ctrl + , / K / N / B / J)
  useGlobalShortcuts({
    settingsOpen,
    nativeImportOpen,
    searchInputRef,
    onCloseSettings: () => setSettingsOpen(false),
    onOpenSettings: () => setSettingsOpen(true),
    onOpenSearch: () => {
      setSidebarOpen(true);
      setSearchOpen(true);
    },
    onNewChat: () => navigateToSession(null),
    onToggleSidebar: () => setSidebarOpen((v) => !v),
    onToggleInspector: () => setInspectorOpen((v) => !v),
  });

  // Bootstrap connection to TokenFly execution core
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let initialized = false;
    let retryAttempt = 0;
    let connecting = false;
    const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
    const getReconnectMessage = () => t(localeRef.current, 'coreReconnecting');

    const scheduleReconnect = () => {
      if (cancelled || reconnectTimer) return;
      const delay = BACKOFF_MS[Math.min(retryAttempt, BACKOFF_MS.length - 1)];
      retryAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        void connect();
      }, delay);
    };

    const triggerRetry = () => {
      if (cancelled || connecting) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      retryAttempt = 0;
      void connect();
    };
    retryCoreRef.current = triggerRetry;

    const connect = async () => {
      if (cancelled || connecting) return;
      connecting = true;
      setCoreStatus(initialized ? 'reconnecting' : 'connecting');
      let shouldRetry = false;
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
        retryAttempt = 0;
        unsubscribe?.();
        setClient(api);
        setCoreStatus('online');
        setBootError(null);
        setErrorBanner((current) => current === getReconnectMessage() ? null : current);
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
          setCoreStatus('reconnecting');
          setErrorBanner(getReconnectMessage());
          scheduleReconnect();
        });
      } catch (error) {
        if (!cancelled) {
          if (initialized) {
            setCoreStatus('reconnecting');
            setErrorBanner(getReconnectMessage());
          } else {
            setCoreStatus('error');
            setBootError(error instanceof Error ? error.message : 'Failed to connect to TokenFly core');
          }
          shouldRetry = true;
        }
      } finally {
        connecting = false;
      }
      if (shouldRetry) scheduleReconnect();
    };
    void connect();

    return () => {
      cancelled = true;
      if (retryCoreRef.current === triggerRetry) retryCoreRef.current = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      unsubscribe?.();
    };
  }, [refreshActiveSession, refreshSessions]);

  useEffect(() => {
    const handleOnline = () => {
      if (client) {
        void client.reconnectRelay().then(setRelayStatus).catch(() => {});
      } else {
        retryCoreRef.current?.();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [client]);

  const scrollToTimelineBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = timelineScrollRef.current;
    if (!el) return;
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    programmaticScrollRef.current = true;
    if (behavior === 'smooth') {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      el.scrollTop = targetTop;
      lastScrollTopRef.current = el.scrollTop;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
  }, []);

  // Load selected session detail
  useEffect(() => {
    historyLoadRequestRef.current += 1;
    setLoadingHistory(false);
    setHasMoreHistory(false);
    setOldestLoadedSequence(null);
    lastScrollTopRef.current = 0;
    programmaticScrollRef.current = false;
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

  // Keep pinned to the bottom whenever streamed tokens, tool calls, or status grow the timeline.
  const lastTimelineItem = activeSession?.timeline[activeSession.timeline.length - 1];
  useLayoutEffect(() => {
    if (isNearBottomRef.current && !loadingHistory) {
      scrollToTimelineBottom('auto');
    }
  }, [
    selectedId,
    activeSession?.id,
    activeSession?.revision,
    activeSession?.timeline.length,
    lastTimelineItem?.id,
    lastTimelineItem?.text.length,
    activeSession?.approvals.length,
    activeSession?.status,
    loadingHistory,
    scrollToTimelineBottom,
  ]);

  useEffect(() => {
    const inner = timelineInnerRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (isNearBottomRef.current && !loadingHistory) {
        scrollToTimelineBottom('auto');
      }
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [activeSession?.id, loadingHistory, scrollToTimelineBottom]);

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
  const previewRequest = useRef(0);
  useEffect(() => {
    // A workspace change invalidates relative paths and in-flight reads from the previous root.
    previewRequest.current++;
    setFilePath('');
    setPreviewFile(null);
    setFileEntries([]);
    setDiffData(null);
    setMentionEntries([]);
    if (!client || !activeWorkspace) return;
    let cancelled = false;
    void client.listFiles(activeWorkspace, '').then(({ entries }) => {
      if (!cancelled) setMentionEntries(entries);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [client, activeWorkspace]);

  useEffect(() => {
    if (!client || !inspectorOpen || !activeWorkspace) return;
    let cancelled = false;
    if (inspectorTab === 'changes') {
      void client.getDiff(activeWorkspace).then((diff) => {
        if (!cancelled) setDiffData(diff);
      }).catch(() => { if (!cancelled) setDiffData(null); });
    } else {
      void client.listFiles(activeWorkspace, filePath).then(({ entries }) => {
        if (!cancelled) setFileEntries(entries);
      }).catch(() => { if (!cancelled) setFileEntries([]); });
    }
    return () => { cancelled = true; };
  }, [client, inspectorOpen, inspectorTab, activeWorkspace, filePath, activeSession?.revision]);

  const showImage = useCallback((path: string) => client && imagePath.test(path)
    ? <MediaFile key={path} client={client} workspace={activeWorkspace} sessionId={activeSession?.id} path={path} locale={locale} />
    : null, [client, activeWorkspace, activeSession?.id, locale]);
  const showAttachments = (item: TimelineItem) => client && item.attachments?.map(file => (
    <MediaFile key={file.id} client={client} workspace={activeWorkspace} sessionId={activeSession?.id}
      path={file.relativePath} attachment={file} locale={locale} />
  ));
  const messageBody = (item: TimelineItem) => item.attachments?.length
    ? item.text.replace(/(?:\n\n)?\[附件: [^\n]*\]$/, '') : item.text;

  const handleOpenInspectorFile = useCallback(async (targetPath: string) => {
    if (!client || !activeWorkspace) return;
    const request = ++previewRequest.current;
    setInspectorOpen(true);
    setInspectorTab('files');
    try {
      if (imagePath.test(targetPath) || /\.(pdf|zip|docx?|xlsx?|pptx?)$/i.test(targetPath)) {
        setPreviewFile({ path: targetPath, content: '' });
        return;
      }
      const res = await client.readFile(activeWorkspace, targetPath.replace(/^\/+/, ''));
      if (request === previewRequest.current) setPreviewFile({ path: res.path, content: res.content });
    } catch (error) {
      if (request !== previewRequest.current) return;
      setPreviewFile({ path: targetPath, content: '' });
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
      next.push({
        id: crypto.randomUUID(),
        name: file.name || `paste-${Date.now()}.png`,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        file,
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
  const optionsRequestRef = useRef(0);
  const loadNewSessionOptions = useCallback((refresh: boolean) => {
    if (!client || !targetNewWorkspace) return;
    const requestId = ++optionsRequestRef.current;
    if (!refresh) setNewSessionOptions([]);
    setLoadingNewOptions(true);
    client.probeAgentOptions(newAgent, targetNewWorkspace, refresh)
      .then((res) => {
        if (requestId !== optionsRequestRef.current) return;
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
      .catch((err) => {
        if (requestId !== optionsRequestRef.current) return;
        if (refresh) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to refresh models');
        } else {
          setNewSessionOptions([]);
          setNewConfigValues({});
        }
      })
      .finally(() => {
        if (requestId === optionsRequestRef.current) setLoadingNewOptions(false);
      });
  }, [client, newAgent, targetNewWorkspace]);

  useEffect(() => {
    if (selectedId !== null || !client || !targetNewWorkspace) {
      optionsRequestRef.current += 1;
      setLoadingNewOptions(false);
      return;
    }
    loadNewSessionOptions(false);
    return () => { optionsRequestRef.current += 1; };
  }, [client, selectedId, newAgent, targetNewWorkspace, loadNewSessionOptions]);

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

  const filteredSessions = useMemo(() => agentFilter.length
    ? sessions.filter((session) => agentFilter.includes(session.agent)) : sessions, [sessions, agentFilter]);

  // Group sessions matching Android SessionOrganization (Pinned + 2-level Agent/Workspace or Workspace/Agent)
  const { pinnedSessions, sessionGroups } = useMemo(
    () => groupVisibleSessions({ filteredSessions, agentFilter, workspaces, searchQuery, groupBy }),
    [filteredSessions, agentFilter, workspaces, searchQuery, groupBy],
  );

  const archivedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return filteredSessions
      .filter((s) => s.archived && (!q || s.title.toLowerCase().includes(q) || s.workspace.toLowerCase().includes(q)))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id));
  }, [filteredSessions, searchQuery]);

  const backgroundApprovals = useMemo(
    () => sessions.filter((s) => !s.archived && s.status === 'waiting_approval' && s.id !== selectedId),
    [sessions, selectedId],
  );

  const composerAgent = activeSession?.agent ?? newAgent;
  const skillQuery = /^(?:\$|\/skill:)([^\s]*)$/.exec(draft)?.[1];
  const showSkills = skillsOpen || (!skillsDismissed && skillQuery !== undefined);
  useEffect(() => {
    selectedSkill.current = null;
    setSkillsOpen(false);
    setSkillsDismissed(true);
  }, [selectedId, composerAgent, activeWorkspace]);

  const slashSuggestions = useMemo(() => {
    if (!draft.startsWith('/') || draft.includes(' ') || draft.includes('\n')) return [];
    const q = draft.toLowerCase();
    const commands = [...SLASH_COMMANDS, { cmd: '/skills', prompt: t(locale, 'skillsTitle') }];
    return commands.filter((item) => item.cmd.startsWith(q));
  }, [draft, locale]);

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
    if (item.cmd === '/skills') {
      setDraft('');
      setSkillsOpen(true);
      return;
    }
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
    const prevTop = lastScrollTopRef.current;
    const currentTop = el.scrollTop;
    lastScrollTopRef.current = currentTop;

    const distFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    if (distFromBottom < 48) {
      programmaticScrollRef.current = false;
      isNearBottomRef.current = true;
      setShowJumpToBottom((prev) => (prev ? false : prev));
      return;
    }

    // Ignore intermediate frames from smooth Jump-to-bottom or instant follow-tail updates
    // unless the user actively scrolled upward.
    if (programmaticScrollRef.current && currentTop >= prevTop) {
      return;
    }

    programmaticScrollRef.current = false;
    isNearBottomRef.current = false;
    setShowJumpToBottom((prev) => (prev ? prev : true));
  }, []);

  const handleLoadEarlierHistory = useCallback(async () => {
    if (!client || !activeSession || loadingHistory || !hasMoreHistory || oldestLoadedSequence === null) return;
    const sessionId = activeSession.id;
    const epoch = activeSession.projectionEpoch ?? 1;
    const startSequence = oldestLoadedSequence;
    const requestId = ++historyLoadRequestRef.current;
    setLoadingHistory(true);
    const chunks: TimelineItem[][] = [];
    let latestCursor = startSequence;
    let latestHasMore = true;

    const isCurrent = () =>
      historyLoadRequestRef.current === requestId
      && activeSessionRef.current?.id === sessionId
      && (activeSessionRef.current?.projectionEpoch ?? 1) === epoch;

    const applyLoaded = (items: TimelineItem[], oldestSeq: number, moreOlder: boolean) => {
      if (!isCurrent()) return;
      const el = timelineScrollRef.current;
      const prevScrollHeight = el?.scrollHeight ?? 0;
      if (items.length > 0) {
        setActiveSession((prev) => {
          if (!prev || prev.id !== sessionId || (prev.projectionEpoch ?? 1) !== epoch) return prev;
          return { ...prev, timeline: mergeTimelineItems(items, prev.timeline) };
        });
        setOldestLoadedSequence(oldestSeq > 0 ? oldestSeq : null);
      }
      setHasMoreHistory(moreOlder);
      if (el && items.length > 0) {
        requestAnimationFrame(() => {
          const delta = el.scrollHeight - prevScrollHeight;
          if (delta > 0) el.scrollTop += delta;
        });
      }
    };

    try {
      const res = await loadEarlierHistoryBatch({
        beforeSequence: startSequence,
        targetVisible: HISTORY_PAGE_VISIBLE_LIMIT,
        fetchPage: (cursor, limit) => client.getHistoryPage(sessionId, epoch, cursor, limit),
        shouldContinue: isCurrent,
        onPage: (page) => {
          chunks.push(page.items);
          latestCursor = page.oldestSequence;
          latestHasMore = page.hasMoreOlder;
        },
      });
      if (!res.aborted) {
        applyLoaded(res.items, res.oldestSequence, res.hasMoreOlder);
      }
    } catch (error) {
      if (chunks.length > 0) {
        applyLoaded(chunks.reverse().flat(), latestCursor, latestHasMore);
      }
      if (isCurrent()) {
        setErrorBanner(error instanceof Error ? error.message : 'Failed to load earlier history');
      }
    } finally {
      if (historyLoadRequestRef.current === requestId) {
        setLoadingHistory(false);
      }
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
    if (!client || (!draft.trim() && attachments.length === 0) || sending || choosingWorkspace || configBusy || isReadOnly) return;
    if (draft.trim() === '/skills') {
      setDraft('');
      setSkillsOpen(true);
      return;
    }
    setSending(true);
    setErrorBanner(null);
    const rawText = draft.trim();
    const matchedSlash = SLASH_COMMANDS.find((item) => item.cmd === rawText.toLowerCase());
    const text = matchedSlash && selectedSkill.current !== rawText ? matchedSlash.prompt : rawText;
    const payloadAttachments: Array<{ uploadId: string }> = [];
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
      for (const attachment of attachments) {
        const { name, mimeType, size, file } = attachment;
        const sessionId = targetId;
        const controller = new AbortController();
        uploadRef.current = controller;
        const { uploadId, chunkBytes, received } = await client.media<{ uploadId: string; chunkBytes: number; received: number }>(
          'workspace.upload.open', { sessionId, name, mimeType, size, resumeKey: attachment.id }, controller.signal);
        try {
          for (let offset = received; offset < size; offset += chunkBytes) {
            setUploadProgress(name + ' · ' + Math.round(offset * 100 / size) + '%');
            const dataBase64 = await readFileAsBase64(file.slice(offset, offset + chunkBytes));
            await client.media('workspace.upload.chunk', { sessionId, uploadId, offset, dataBase64 }, controller.signal);
          }
          await client.media('workspace.upload.commit', { sessionId, uploadId }, controller.signal);
          payloadAttachments.push({ uploadId });
        } catch (error) {
          if (controller.signal.aborted) {
            await client.media('workspace.upload.abort', { sessionId, uploadId }).catch(() => {});
          }
          throw error;
        }
      }
      setUploadProgress('');
      await client.sendPrompt(targetId, text, payloadAttachments);
      setDraft((current) => current === draft ? '' : current);
      setAttachments((current) => current.filter((attachment) => !sentAttachmentIds.has(attachment.id)));
      await refreshActiveSession(client, targetId);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : 'Send failed');
    } finally {
      setUploadProgress('');
      uploadRef.current = null;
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

  // The native picker and typed paths can point outside every known workspace.
  // Register the chosen root before probing the agent or opening its file browser.
  const chooseWorkspace = async (directory?: string, fromSettings = false) => {
    if (!client || choosingWorkspace) return false;
    setChoosingWorkspace(true);
    try {
      const picked = directory ?? await window.tokenflyDesktop?.pickDirectory();
      if (!picked) return false;
      const res = await client.registerWorkspace(picked);
      setWorkspaces(res.workspaces);
      if (!fromSettings && activeSession) {
        startNewChatIn({ workspace: res.workspace, agent: activeSession.agent });
      } else {
        setNewWorkspace(res.workspace);
      }
      return true;
    } finally {
      setChoosingWorkspace(false);
    }
  };

  const handleAddWorkspace = (fromSettings = false) => {
    void chooseWorkspace(undefined, fromSettings).catch((error) =>
      setErrorBanner(error instanceof Error ? error.message : t(locale, 'folderError')));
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

  const handleReconnectRelay = async () => {
    if (!client) return;
    setRelayBusy(true);
    setRelayError(null);
    try {
      const status = await client.reconnectRelay();
      setRelayStatus(status);
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : 'Failed to reconnect relay');
    } finally {
      setRelayBusy(false);
    }
  };

  const handleGenerateQr = useCallback(async () => {
    if (!client) return;
    setRelayError(null);
    try {
      const invite = await client.createPairingInvite();
      setPairingQr({ qrDataUrl: invite.qrDataUrl, expiresAt: invite.expiresAt });
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : 'Failed to generate pairing QR');
    }
  }, [client]);

  const timelineBlocks = useMemo(() => groupTimeline(activeSession?.timeline ?? []), [activeSession?.timeline]);
  if (bootError) {
    return (
      <div className="empty-state" style={{ height: '100vh' }}>
        <img src={tokenflyLogo} alt="TokenFly" className="empty-hero-logo" />
        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{t(locale, 'bootErrorTitle')}</div>
        <div style={{ maxWidth: 460, whiteSpace: 'pre-wrap' }}>{bootError}</div>
        <button className="btn-primary" onClick={() => retryCoreRef.current?.()}>{t(locale, 'retryNow')}</button>
      </div>
    );
  }

  const isRunning = activeSession?.status === 'running' || activeSession?.status === 'dispatching';
  const currentPermission = activeSession?.permissionMode ?? newPermission;
  const isReadOnly = currentPermission === 'read_only';
  const canAttach = Boolean(client) && !sending && !isReadOnly && attachments.length < MAX_ATTACHMENTS;
  const currentConfigOptions = activeSession ? (activeSession.configOptions ?? []) : newSessionOptions;
  const { model, effort, speed, other } = splitConfigOptions(activeSession ? currentConfigOptions :
    currentConfigOptions.map((opt) => ({ ...opt, currentValue: newConfigValues[opt.id] ?? opt.currentValue })));
  const configDisabled = sending || (activeSession !== null && activeSession.status !== 'idle');
  const showPermissionInline = toolbarWidth >= 360;
  const showNewAgentInline = !activeSession && toolbarWidth >= 460;
  const showActiveAgentInline = Boolean(activeSession) && toolbarWidth >= 520;
  const hasCollapsedControls = (!activeSession && !showNewAgentInline)
    || (Boolean(activeSession) && !showActiveAgentInline)
    || other.length > 0;
  const handlePermissionChange = (mode: PermissionMode) => {
    if (!activeSession) {
      setNewPermission(mode);
      return;
    }
    if (!client) return;
    void client.setPermissionMode(activeSession.id, mode)
      .then(({ session }) => setActiveSession((current) => current?.id === session.id ? session : current))
      .catch((error) => setErrorBanner(error.message));
  };
  const handleConfigOptionChange = (optionId: string, nextVal: string) => {
    if (activeSession) {
      if (!client || configDisabled) return;
      const sessionId = activeSession.id;
      const previousOptions = activeSession.configOptions;
      const requestId = ++configRequestRef.current;
      pendingConfigRef.current += 1;
      pendingConfigSessionRef.current = sessionId;
      setConfigBusy(true);
      setActiveSession((current) => current?.id === sessionId
        ? {
            ...current,
            configOptions: (current.configOptions ?? []).map((opt) =>
              opt.id === optionId ? { ...opt, currentValue: nextVal } : opt),
          }
        : current);
      void client.setConfigOption(sessionId, optionId, nextVal)
        .then(({ session }) => {
          if (requestId !== configRequestRef.current) return;
          setActiveSession((current) => current?.id === session.id
            ? { ...current, configOptions: session.configOptions } : current);
        })
        .catch((err) => {
          if (requestId === configRequestRef.current) {
            setActiveSession((current) => current?.id === sessionId
              ? { ...current, configOptions: previousOptions } : current);
          }
          setErrorBanner(err instanceof Error ? err.message : 'Config update failed');
        })
        .finally(() => {
          pendingConfigRef.current = Math.max(0, pendingConfigRef.current - 1);
          if (pendingConfigRef.current === 0) {
            pendingConfigSessionRef.current = null;
            setConfigBusy(false);
          }
        });
    } else {
      setNewConfigValues((prev) => ({ ...prev, [optionId]: nextVal }));
    }
  };
  const activity = client && activeSession && turnActivity(activeSession);
  const renderReply = (item: TimelineItem) => (
    <>
      <MarkdownMessage text={messageBody(item)} renderImage={showImage} onOpenFilePath={handleOpenInspectorFile} />
      {showAttachments(item)}
    </>
  );
  const minimapEntries: MinimapEntry[] = timelineBlocks.map((block) => (
    block.type === 'tools'
      ? { id: block.id, kind: 'tools', preview: block.durationMs === undefined
          ? `${t(locale, 'stepsCount')} (${block.items.length})` : turnLabel(locale, block.durationMs) }
      : {
          id: block.item.id,
          kind: block.item.kind === 'user' ? 'user' : block.item.kind === 'notice' ? 'notice' : 'assistant',
          preview: block.item.text.slice(0, 60),
        }
  ));

  return (
    <div className={settingsOpen ? 'app-shell in-settings' : 'app-shell'} data-platform={window.tokenflyDesktop?.platform}>
      {/* Left Sidebar */}
      {sidebarOpen && (
        <SessionSidebar
          locale={locale}
          tokenflyLogo={tokenflyLogo}
          deviceName={deviceName}
          hasActiveSession={Boolean(activeSession)}
          canAddWorkspace={Boolean(client) && !sending && !choosingWorkspace}
          agentFilter={agentFilter}
          onAgentFilterChange={setAgentFilter}
          searchOpen={searchOpen}
          searchQuery={searchQuery}
          searchInputRef={searchInputRef}
          onToggleSearch={() => { setSearchOpen(!searchOpen); setSearchQuery(""); }}
          onSearchQueryChange={setSearchQuery}
          onCloseSearch={() => { setSearchOpen(false); setSearchQuery(""); }}
          inspectorOpen={inspectorOpen}
          inspectorTab={inspectorTab}
          onOpenChangesInspector={() => {
            setInspectorOpen(!inspectorOpen || inspectorTab !== "changes");
            setInspectorTab("changes");
          }}
          onCollapseSidebar={() => setSidebarOpen(false)}
          onStartNewChat={startNewChatIn}
          onAddWorkspace={() => handleAddWorkspace()}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          pinnedSessions={pinnedSessions}
          sessionGroups={sessionGroups}
          archivedSessions={archivedSessions}
          collapsedGroups={collapsedGroups}
          onToggleGroupCollapse={(key, next) => setCollapsedGroups((prev) => ({ ...prev, [key]: next }))}
          archivedExpanded={archivedExpanded}
          onToggleArchivedExpanded={() => setArchivedExpanded((v) => !v)}
          selectedId={selectedId}
          contextMenuSessionId={sessionMenu?.session.id ?? null}
          renamingSessionId={renamingSessionId}
          sidebarTitleDraft={sidebarTitleDraft}
          onSidebarTitleDraftChange={setSidebarTitleDraft}
          onCommitSidebarRename={(s) => void handleCommitSidebarRename(s)}
          onCancelSidebarRename={() => setRenamingSessionId(null)}
          onSelectSession={(id) => navigateToSession(id)}
          onOpenSessionContextMenu={openSessionContextMenu}
          onTogglePin={(s) => void handleTogglePin(s)}
          onArchiveToggle={(s, archived) => void handleArchiveToggle(s, archived)}
          onOpenSettings={() => setSettingsOpen(true)}
        />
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
            <ConnectionBadge connected={Boolean(client)} status={coreStatus} locale={locale} />
            <button
              className="icon-btn theme-toggle"
              title={themeAction}
              aria-label={themeAction}
              onClick={() => setThemeMode(nextTheme)}
            >
              <ThemeModeIcon mode={nextTheme} size={16} />
            </button>
            <button className="icon-btn pairing-shortcut" title={t(locale, 'mobilePairing')} onClick={() => void handleOpenPairing()}>
              <QrCode size={16} />
              {relayStatus.connectedClients > 0 && <span className="paired-dot" />}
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
            <div className="error-banner-actions">
              {!client && (
                <button className="btn-subtle" onClick={() => retryCoreRef.current?.()}>{t(locale, 'retryNow')}</button>
              )}
              <button onClick={() => setErrorBanner(null)}><X size={14} /></button>
            </div>
          </div>
        )}

        <div className="workspace-body">
          {/* Center Chat & Execution Timeline */}
          <section className="chat-column">
            {activeSession && (
              <TimelineMinimap
                locale={locale}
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
                <div ref={timelineInnerRef} className="timeline-inner">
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
                      const timed = block.durationMs !== undefined;
                      const groupLabel = block.durationMs !== undefined
                        ? turnLabel(locale, block.durationMs)
                        : `${t(locale, hasThought ? 'thoughtSteps' : 'stepsCount')} (${block.items.length})`;
                      return (
                        <div
                          key={block.id}
                          ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                          className={timed ? 'tool-group turn-summary' : 'tool-group'}
                        >
                          {block.items.length === 0 ? <span>{groupLabel}</span> : <button
                            className="tool-group-toggle"
                            aria-expanded={expanded}
                            onClick={() => setExpandedToolGroups((prev) => ({ ...prev, [block.id]: !expanded }))}
                          >
                            {!timed && (hasThought && !hasTool ? <Sparkles size={13} /> : <Terminal size={13} />)}
                            <span>{groupLabel}</span>
                            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          </button>}
                          {expanded && (
                            <div className="tool-group-list">
                              {block.items.map((entry) => entry.kind === 'assistant' ? (
                                <div key={entry.id} className="timeline-assistant">{renderReply(entry)}</div>
                              ) : (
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
                      const body = messageBody(item);
                      return (
                        <div
                          key={item.id}
                          ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                          className="timeline-user"
                        >
                          {showAttachments(item)}
                          {body.trim() && <div className="user-bubble">{body}</div>}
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
                        · {noticeText(locale, item)}
                        </div>
                      );
                    }
                    return (
                      <div
                        key={item.id}
                        ref={(el) => { if (el) blockRefs.current.set(blockId, el); else blockRefs.current.delete(blockId); }}
                        className="timeline-assistant"
                      >
                        {renderReply(item)}
                      </div>
                    );
                  })}

                  {activity && (
                    <div className="turn-activity" role="status">
                      <span>{t(locale, activity)}</span>
                    </div>
                  )}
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
                  scrollToTimelineBottom('smooth');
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
              {showSkills && client && activeWorkspace && (
                <SkillPicker
                  key={JSON.stringify([selectedId, composerAgent, activeWorkspace])}
                  agent={composerAgent} workspace={activeWorkspace} sessionId={selectedId}
                  client={client} locale={locale} query={skillsOpen ? undefined : skillQuery}
                  textarea={composerTextareaRef}
                  onDismiss={() => { setSkillsOpen(false); setSkillsDismissed(true); }}
                  onSelect={(invocation) => {
                    selectedSkill.current = invocation;
                    setDraft(invocation + ' ' + (skillQuery === undefined ? draft : ''));
                    setSkillsOpen(false);
                    composerTextareaRef.current?.focus();
                  }}
                />
              )}
              {!showSkills && (slashSuggestions.length > 0 || mentionSuggestions.length > 0) && (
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
                    {uploadProgress && <button className="attachment-chip" onClick={() => uploadRef.current?.abort()}>{uploadProgress}<X size={14}/></button>}
                    {attachments.map((att) => (
                      <span key={att.id} className="attachment-chip">
                        <AttachmentIcon file={att.file} />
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
                  onChange={(e) => {
                    if (!e.target.value.startsWith(selectedSkill.current ?? '')) selectedSkill.current = null;
                    setSkillsDismissed(false);
                    setDraft(e.target.value);
                  }}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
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

                          <button type="button" className="composer-menu-item skills-button"
                            disabled={!client || !activeWorkspace || isReadOnly}
                            onClick={() => { setPlusMenuOpen(false); setSkillsOpen(true); }}>
                            <span className="composer-menu-item-icon"><Puzzle size={15} /></span>
                            <span className="composer-menu-item-text">
                              <span className="composer-menu-item-title">{t(locale, 'skillsTitle')}</span>
                              <span className="composer-menu-item-sub">{agentDisplayName(composerAgent)} · /skills</span>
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

                          {hasCollapsedControls && <>
                            <div className="composer-menu-divider" />
                            <div className="composer-menu-section">{t(locale, 'modelsAndConfigs')}</div>
                          </>}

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

                          {other.map((opt) => (
                            <div key={`menu-${opt.id}`} className="composer-menu-config-row">
                              <span className="composer-menu-config-label" title={opt.description || opt.name}>
                                <ConfigOptionIcon category={opt.category} id={opt.id} size={14} />
                                <span>{opt.name}</span>
                              </span>
                              <span className="tf-pill-control">
                                <select
                                  className="inline-select"
                                  value={opt.currentValue}
                                  disabled={configDisabled}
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

                    <PermissionPicker
                      key={selectedId ?? 'new'}
                      value={currentPermission} compact={!showPermissionInline}
                      locale={locale} onChange={handlePermissionChange}
                    />

                    <WorkspacePicker
                      locale={locale} current={activeWorkspace} basename={basename} workspaces={workspaces}
                      compact={Boolean(activeSession) || toolbarWidth < 660} inSession={Boolean(activeSession)}
                      disabled={!client || sending} busy={choosingWorkspace} onChoose={chooseWorkspace}
                    />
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

                    {!activeSession && loadingNewOptions && newSessionOptions.length === 0 ? (
                      <span className="tf-pill-control loading-pill">
                        <Loader2 size={12} className="spin" />
                        <span>{t(locale, 'loadingModels')}</span>
                      </span>
                    ) : (model || effort || speed) && (
                      <ModelPicker
                        key={activeSession?.id ?? newAgent}
                        model={model}
                        effort={effort}
                        speed={speed}
                        locale={locale}
                        disabled={configDisabled}
                        onChange={handleConfigOptionChange}
                        onRefresh={!activeSession ? () => loadNewSessionOptions(true) : undefined}
                        refreshing={!activeSession && loadingNewOptions}
                      />
                    )}

                    {(isRunning || activeSession?.status === 'cancelling') && activeSession && client ? (
                      <button className="send-btn" disabled={!isRunning}
                        title={t(locale, isRunning ? 'stop' : 'statusCancelling')}
                        onClick={() => void client.cancelSession(activeSession.id).catch((err) => setErrorBanner(err.message))}>
                        {isRunning ? <Square size={12} fill="currentColor" /> : <Loader2 size={14} className="spin" />}
                      </button>
                    ) : (
                      <button
                        className="send-btn"
                        disabled={(!draft.trim() && attachments.length === 0) || sending || choosingWorkspace || configBusy || !client || isReadOnly}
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
            <WorkspaceInspector
              locale={locale}
              client={client}
              activeWorkspace={activeWorkspace}
              inspectorTab={inspectorTab}
              onTabChange={setInspectorTab}
              diffData={diffData}
              filePath={filePath}
              fileEntries={fileEntries}
              previewFile={previewFile}
              onBackToDir={() => setPreviewFile(null)}
              onNavigateDir={setFilePath}
              onOpenFile={(targetPath) => void handleOpenInspectorFile(targetPath)}
              onQuotePath={handleQuoteToComposer}
            />
          )}
        </div>
      </main>

      {/* Mobile Pairing & Devices Modal */}
      {pairingOpen && (
        <PairingModal
          locale={locale}
          client={client}
          relayStatus={relayStatus}
          relayError={relayError}
          relayBusy={relayBusy}
          relayUrlInput={relayUrlInput}
          relayUserInput={relayUserInput}
          relayPassInput={relayPassInput}
          relayRemember={relayRemember}
          pairingQr={pairingQr}
          pendingPairings={pendingPairings}
          pairedClients={pairedClients}
          onClose={() => setPairingOpen(false)}
          onRelayUrlChange={setRelayUrlInput}
          onRelayUserChange={setRelayUserInput}
          onRelayPassChange={setRelayPassInput}
          onRelayRememberChange={setRelayRemember}
          onConnectRelayAndPair={() => void handleConnectRelayAndPair()}
          onReconnectRelay={() => void handleReconnectRelay()}
          onGenerateQr={() => void handleGenerateQr()}
          onDisconnectRelay={(clearCredentials) => void handleDisconnectRelay(clearCredentials)}
          onRelayError={setRelayError}
          onPendingPairingsChange={setPendingPairings}
          onPairedClientsChange={setPairedClients}
        />
      )}

      {sessionMenu && (
        <SessionContextMenu
          menuRef={sessionMenuRef}
          locale={locale}
          session={sessionMenu.session}
          x={sessionMenu.x}
          y={sessionMenu.y}
          onClose={() => setSessionMenu(null)}
          onRename={(target) => {
            setSidebarTitleDraft(target.title);
            setRenamingSessionId(target.id);
          }}
          onTogglePin={(target) => void handleTogglePin(target)}
          onOpenWorkspace={(ws) => void window.tokenflyDesktop?.openPath(ws)}
          onFork={(target) => void handleForkSession(target)}
          onExportMarkdown={(target) => void handleExportMarkdown(target)}
          onCopyWorkspacePath={(ws) => void navigator.clipboard?.writeText(ws)}
          onArchiveToggle={(target, archived) => void handleArchiveToggle(target, archived)}
          onDelete={(target) => void handleDeleteSession(target)}
        />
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
            setSettingsOpen(false);
            navigateToSession(sessionId);
          }
        }}
      />

      {settingsOpen && <SettingsPage
        fonts={fonts}
        onFontsChange={setFonts}
        error={errorBanner}
        onDismissError={() => setErrorBanner(null)}
        themeMode={themeMode}
        localePref={localePref}
        onLocaleChange={setLocalePref}
        onThemeChange={setThemeMode}
        onImport={() => setNativeImportOpen(true)}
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
        onAddWorkspace={() => handleAddWorkspace(true)}
        onRemoveWorkspace={(ws) => void handleRemoveWorkspace(ws)}
        onClose={() => setSettingsOpen(false)}
      />}
    </div>
  );
}
