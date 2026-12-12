import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Download, Folder, Loader2, RefreshCw, Search, X } from 'lucide-react';
import type { TokenFlyApiClient } from '../api';
import { agentDisplayName, t, type ResolvedLocale } from '../i18n';
import type { AgentKind, NativeSessionCandidate } from '../types';
import { AgentIcon } from './StatusGlyphs';

interface NativeImportModalProps {
  open: boolean;
  client: TokenFlyApiClient | null;
  locale: ResolvedLocale;
  availableAgents: AgentKind[];
  onClose: () => void;
  onImported: (sessionId?: string) => void;
}

function basename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function NativeImportModal({
  open,
  client,
  locale,
  availableAgents,
  onClose,
  onImported,
}: NativeImportModalProps) {
  const [loading, setLoading] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [importingAll, setImportingAll] = useState(false);
  const [candidates, setCandidates] = useState<NativeSessionCandidate[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [agentFilter, setAgentFilter] = useState<'all' | AgentKind>('all');
  const [query, setQuery] = useState('');

  const loadCandidates = useCallback(async (refresh = false) => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const res = await client.discoverNativeSessions({ refresh });
      const list = Array.isArray(res.nativeSessions)
        ? res.nativeSessions
        : Array.isArray(res.candidates)
          ? res.candidates
          : [];
      setCandidates(list);
      const nextWarnings: string[] = Array.isArray(res.warnings) ? [...res.warnings] : [];
      if (Array.isArray(res.unavailableAgents) && res.unavailableAgents.length > 0) {
        nextWarnings.push(t(locale, 'unavailableAgentsWarning', {
          agents: res.unavailableAgents.map((a) => agentDisplayName(a)).join(', '),
        }));
      }
      setWarnings(nextWarnings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to scan native sessions');
    } finally {
      setLoading(false);
    }
  }, [client, locale]);

  useEffect(() => {
    if (open && client) {
      void loadCandidates(false);
    }
  }, [open, client, loadCandidates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates
      .filter((item) => (agentFilter === 'all' || item.agent === agentFilter))
      .filter((item) => !q || item.title.toLowerCase().includes(q) || item.workspace.toLowerCase().includes(q))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [candidates, agentFilter, query]);

  const unimportedCount = useMemo(
    () => filtered.filter((item) => !item.importedSessionId).length,
    [filtered],
  );

  if (!open) return null;

  const handleImportOne = async (candidate: NativeSessionCandidate) => {
    if (!client || importingKey) return;
    const key = `${candidate.agent}:${candidate.agentSessionId}`;
    setImportingKey(key);
    setError(null);
    try {
      const res = await client.importNativeSession({
        agent: candidate.agent,
        agentSessionId: candidate.agentSessionId,
        workspace: candidate.workspace,
        title: candidate.title,
        updatedAt: candidate.updatedAt,
      });
      setCandidates((prev) => prev.map((item) => (
        item.agent === candidate.agent && item.agentSessionId === candidate.agentSessionId
          ? { ...item, importedSessionId: res.session.id }
          : item
      )));
      onImported(res.session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImportingKey(null);
    }
  };

  const handleImportAll = async () => {
    if (!client || importingAll || unimportedCount === 0) return;
    setImportingAll(true);
    setError(null);
    try {
      const result = await client.importAllNativeSessions({
        agent: agentFilter === 'all' ? undefined : agentFilter,
        refresh: false,
      });
      if (Array.isArray(result.errors) && result.errors.length > 0) {
        setError(result.errors[0]);
      }
      await loadCandidates(true);
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch import failed');
    } finally {
      setImportingAll(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-card-wide" onClick={(e) => e.stopPropagation()}>
        <div className="pairing-modal-header">
          <div className="pairing-modal-title">{t(locale, 'importCliTitle')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="icon-btn"
              title={t(locale, 'refresh')}
              disabled={loading}
              onClick={() => void loadCandidates(true)}
            >
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
            </button>
            <button className="icon-btn" onClick={onClose}><X size={16} /></button>
          </div>
        </div>

        <div className="native-import-toolbar">
          <div className="group-mode-toggle" role="tablist">
            <button
              type="button"
              className={`group-mode-btn ${agentFilter === 'all' ? 'active' : ''}`}
              onClick={() => setAgentFilter('all')}
            >
              {t(locale, 'allAgents')}
            </button>
            {availableAgents.map((agent) => (
              <button
                key={agent}
                type="button"
                className={`group-mode-btn ${agentFilter === agent ? 'active' : ''}`}
                onClick={() => setAgentFilter(agent)}
              >
                <AgentIcon agent={agent} size={12} />
                {agentDisplayName(agent)}
              </button>
            ))}
          </div>

          <div className="native-import-search">
            <Search size={13} color="var(--text-muted)" />
            <input
              placeholder={t(locale, 'searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        {error && <div className="pairing-error-box">{error}</div>}
        {warnings.length > 0 && (
          <div className="native-import-warning">{warnings[0]}</div>
        )}

        <div className="native-import-list">
          {loading && candidates.length === 0 ? (
            <div className="native-import-empty">
              <Loader2 size={16} className="spin" />
              <span>{t(locale, 'scanningSessions')}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="native-import-empty">{t(locale, 'noNativeSessions')}</div>
          ) : (
            filtered.map((item) => {
              const key = `${item.agent}:${item.agentSessionId}`;
              const isImporting = importingKey === key;
              const imported = Boolean(item.importedSessionId);
              return (
                <div key={key} className="pairing-device-row">
                  <div className="pairing-device-info">
                    <span className="pairing-device-icon">
                      <AgentIcon agent={item.agent} size={14} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="pairing-device-name" title={item.title}>
                        {item.title || item.agentSessionId}
                      </div>
                      <div className="native-import-meta">
                        <Folder size={11} />
                        <span title={item.workspace}>{basename(item.workspace)}</span>
                      </div>
                    </div>
                  </div>
                  {imported ? (
                    <span className="pairing-revoked-badge">
                      <Check size={11} style={{ marginRight: 3 }} />
                      {t(locale, 'importedBadge')}
                    </span>
                  ) : (
                    <button
                      className="btn-subtle"
                      disabled={isImporting || importingAll}
                      onClick={() => void handleImportOne(item)}
                    >
                      {isImporting ? <Loader2 size={12} className="spin" /> : t(locale, 'importOne')}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="native-import-footer">
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {t(locale, 'nativeFoundCount', { total: filtered.length, pending: unimportedCount })}
          </span>
          <button
            className="btn-primary pairing-primary-btn"
            disabled={unimportedCount === 0 || importingAll || loading}
            onClick={() => void handleImportAll()}
          >
            {importingAll ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
            <span>{t(locale, 'importAll')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
