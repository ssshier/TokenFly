import {
  AlertTriangle,
  Cpu,
  Hand,
  Lock,
  Monitor,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { isAgentKind } from '../../../../../packages/protocol/src/agents';
import codex from '../assets/agents/codex-color.svg';
import claude from '../assets/agents/claude.svg';
import opencode from '../assets/agents/opencode.svg';
import pi from '../assets/agents/pi.svg';
import omp from '../assets/agents/omp.svg';
import { t, type ResolvedLocale } from '../i18n';
import type { AgentKind, PermissionMode, SessionSummary } from '../types';

export type ThemeMode = 'system' | 'light' | 'dark';

/**
 * Matches Android `RunningStatusGlyph` (270-degree rounded-cap arc spinning at 900ms).
 */
export function RunningStatusGlyph({ size = 15, title }: { size?: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="tf-running-glyph"
      aria-label={title}
      role="img"
    >
      {title && <title>{title}</title>}
      <path
        d="M12 3a9 9 0 1 1-9 9"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Matches Android `SessionStatusIcon` semantics & colors.
 */
export function SessionStatusIcon({
  status,
  resumable,
  locale,
}: {
  status: SessionSummary['status'];
  resumable?: boolean;
  locale: ResolvedLocale;
}) {
  if (status === 'starting' || status === 'dispatching' || status === 'running') {
    const label = status === 'starting'
      ? t(locale, 'statusStarting')
      : status === 'dispatching'
        ? t(locale, 'statusDispatching')
        : t(locale, 'statusRunning');
    return (
      <span className="status-icon running" title={label}>
        <RunningStatusGlyph size={14} title={label} />
      </span>
    );
  }
  if (status === 'waiting_approval') {
    const label = t(locale, 'statusWaitingApproval');
    return (
      <span className="status-icon warning" title={label}>
        <AlertTriangle size={14} />
      </span>
    );
  }
  if (status === 'failed' && resumable) {
    return <span className="resumable-dot" title={t(locale, 'resumeSession')} />;
  }
  if (status === 'failed' || status === 'unknown') {
    const label = status === 'failed' ? t(locale, 'statusFailed') : t(locale, 'statusUnknown');
    return (
      <span className="status-icon error" title={label}>
        <AlertTriangle size={14} />
      </span>
    );
  }
  if (status === 'cancelling') {
    const label = t(locale, 'statusCancelling');
    return (
      <span className="status-icon muted" title={label}>
        <X size={14} />
      </span>
    );
  }
  return null;
}

/**
 * Matches Android `ConnectionBadge` capsule with breathing halo dot.
 */
export function ConnectionBadge({
  connected,
  status,
  locale,
}: {
  connected: boolean;
  status?: 'online' | 'connecting' | 'reconnecting' | 'error';
  locale: ResolvedLocale;
}) {
  const resolved = status ?? (connected ? 'online' : 'connecting');
  const label = resolved === 'online'
    ? t(locale, 'online')
    : resolved === 'reconnecting'
      ? t(locale, 'reconnecting')
      : resolved === 'error'
        ? t(locale, 'connectionError')
        : t(locale, 'connecting');
  return (
    <span className={`tf-connection-pill ${resolved}`} title={label}>
      <span className="tf-halo-wrap">
        <span className="tf-halo-ring" />
        <span className="tf-halo-dot" />
      </span>
      <span>{label}</span>
    </span>
  );
}

/**
 * Matches Android `PermissionModeGlyph`.
 */
export function PermissionModeIcon({ mode, size = 13 }: { mode: PermissionMode; size?: number }) {
  switch (mode) {
    case 'auto_approve':
      return <ShieldCheck size={size} />;
    case 'read_only':
      return <Lock size={size} />;
    case 'full_access':
      return <AlertTriangle size={size} />;
    default:
      return <Hand size={size} />;
  }
}

/**
 * Matches Android `ThemeModeGlyph`.
 */
export function ThemeModeIcon({ mode, size = 14 }: { mode: ThemeMode; size?: number }) {
  switch (mode) {
    case 'light':
      return <Sun size={size} />;
    case 'dark':
      return <Moon size={size} />;
    default:
      return <Monitor size={size} />;
  }
}

const agentLogos: Record<AgentKind, string> = { codex, claude, opencode, pi, omp };

export function AgentIcon({ agent, size = 13 }: { agent: string; size?: number }) {
  if (!isAgentKind(agent)) return <Cpu size={size} className="agent-glyph" />;
  return (
    <img
      className={agent === 'codex' || agent === 'claude' ? 'agent-glyph' : 'agent-glyph monochrome'}
      src={agentLogos[agent]}
      width={size}
      height={size}
      alt=""
      draggable={false}
    />
  );
}

export function ConfigOptionIcon({ category, id, size = 13 }: { category?: string; id: string; size?: number }) {
  const key = (category || id).toLowerCase();
  if (key.includes('model')) {
    return <Cpu size={size} />;
  }
  return <SlidersHorizontal size={size} />;
}
