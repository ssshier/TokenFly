import { useEffect, useState } from 'react';
import { Check, Copy, Folder, FolderPlus, Trash2, X } from 'lucide-react';
import { agentDisplayName, t, type ResolvedLocale } from '../i18n';
import type { AgentKind, RelayStatus } from '../types';
import { AgentIcon } from './StatusGlyphs';

interface SettingsModalProps {
  open: boolean;
  locale: ResolvedLocale;
  deviceName: string;
  corePort: number | null;
  workspaces: string[];
  defaultWorkspace: string;
  availableAgents: AgentKind[];
  relayStatus: RelayStatus;
  keepAwake: boolean;
  onToggleKeepAwake: () => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (path: string) => void;
  onClose: () => void;
}

export function SettingsModal({
  open,
  locale,
  deviceName,
  corePort,
  workspaces,
  defaultWorkspace,
  availableAgents,
  relayStatus,
  keepAwake,
  onToggleKeepAwake,
  onAddWorkspace,
  onRemoveWorkspace,
  onClose,
}: SettingsModalProps) {
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    void window.tokenflyDesktop?.getOpenAtLogin?.().then(setOpenAtLogin).catch(() => {});
  }, [open]);

  if (!open) return null;

  const handleToggleOpenAtLogin = () => {
    const next = !openAtLogin;
    setOpenAtLogin(next);
    void window.tokenflyDesktop?.setOpenAtLogin?.(next).then(setOpenAtLogin).catch(() => {});
  };

  const handleCopyDiagnostics = async () => {
    const report = [
      `TokenFly Desktop Diagnostics`,
      `Device: ${deviceName}`,
      `Platform: ${window.tokenflyDesktop?.platform ?? 'unknown'}`,
      `Local Core Port: ${corePort ?? 'disconnected'}`,
      `Agents: ${availableAgents.join(', ')}`,
      `Workspaces (${workspaces.length}): ${workspaces.join(' | ')}`,
      `Relay Enabled: ${relayStatus.enabled}`,
      `Relay URL: ${relayStatus.relayUrl ?? '-'}`,
      `Relay Online Clients: ${relayStatus.connectedClients} (direct: ${relayStatus.directClients})`,
      `Keep Awake: ${keepAwake}`,
      `Launch at Login: ${openAtLogin}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-card-wide" onClick={(e) => e.stopPropagation()}>
        <div className="pairing-modal-header">
          <div className="pairing-modal-title">{t(locale, 'settingsTitle')}</div>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="pairing-section">
          <div className="pairing-section-title">{t(locale, 'systemSection')}</div>
          <div className="pairing-device-list">
            <div className="pairing-device-row">
              <div className="pairing-device-info">
                <span className="pairing-device-name">{t(locale, 'launchAtLogin')}</span>
              </div>
              <button
                type="button"
                className={openAtLogin ? 'btn-primary' : 'btn-subtle'}
                onClick={handleToggleOpenAtLogin}
              >
                {openAtLogin ? t(locale, 'enabledLabel') : t(locale, 'disabledLabel')}
              </button>
            </div>
            <div className="pairing-device-row">
              <div className="pairing-device-info">
                <span className="pairing-device-name">{t(locale, 'keepAwakeLabel')}</span>
              </div>
              <button
                type="button"
                className={keepAwake ? 'btn-primary' : 'btn-subtle'}
                onClick={onToggleKeepAwake}
              >
                {keepAwake ? t(locale, 'enabledLabel') : t(locale, 'disabledLabel')}
              </button>
            </div>
          </div>
        </div>

        <div className="pairing-section">
          <div className="settings-section-header">
            <span className="pairing-section-title">{t(locale, 'workspacesSection')}</span>
            <button type="button" className="btn-subtle" onClick={onAddWorkspace}>
              <FolderPlus size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
              {t(locale, 'addWorkspace')}
            </button>
          </div>
          <div className="pairing-device-list">
            {workspaces.map((ws) => {
              const isDefault = ws === defaultWorkspace && workspaces.length === 1;
              return (
                <div key={ws} className="pairing-device-row">
                  <div className="pairing-device-info">
                    <span className="pairing-device-icon"><Folder size={14} /></span>
                    <span className="pairing-device-name" title={ws}>{ws}</span>
                  </div>
                  {!isDefault && (
                    <button
                      type="button"
                      className="btn-danger-ghost"
                      title={t(locale, 'removeWorkspace')}
                      onClick={() => onRemoveWorkspace(ws)}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="pairing-section">
          <div className="settings-section-header">
            <span className="pairing-section-title">{t(locale, 'diagnosticsSection')}</span>
            <button type="button" className="btn-subtle" onClick={() => void handleCopyDiagnostics()}>
              {copied ? <Check size={12} style={{ marginRight: 4 }} /> : <Copy size={12} style={{ marginRight: 4 }} />}
              {copied ? t(locale, 'copiedLabel') : t(locale, 'copyDiagnostics')}
            </button>
          </div>
          <div className="pairing-status-card">
            <div className="diagnostics-grid">
              <span>{t(locale, 'localCorePort')}</span>
              <span className="diagnostics-mono">{corePort ? `127.0.0.1:${corePort}` : '-'}</span>
              <span>{t(locale, 'relayStatusLabel')}</span>
              <span className="diagnostics-mono">
                {relayStatus.enabled ? `${relayStatus.connectedClients} online (${relayStatus.directClients} direct)` : t(locale, 'offline')}
              </span>
              <span>{t(locale, 'availableAgentsLabel')}</span>
              <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {availableAgents.map((agent) => (
                  <span key={agent} className="diagnostics-agent-chip">
                    <AgentIcon agent={agent} size={12} />
                    <span>{agentDisplayName(agent)}</span>
                  </span>
                ))}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
