import { useEffect, useRef, useState } from 'react';
import { QrCode, RefreshCw, Smartphone, Trash2, X } from 'lucide-react';
import { t, type ResolvedLocale } from '../i18n';
import type { TokenFlyApiClient } from '../api';
import type { PairedClient, PendingPairing, RelayConnectionState, RelayStatus } from '../types';

export interface PairingModalProps {
  locale: ResolvedLocale;
  client: TokenFlyApiClient | null;
  relayStatus: RelayStatus;
  relayError: string | null;
  relayBusy: boolean;
  relayUrlInput: string;
  relayUserInput: string;
  relayPassInput: string;
  relayRemember: boolean;
  pairingQr: { qrDataUrl: string; expiresAt: number } | null;
  pendingPairings: PendingPairing[];
  pairedClients: PairedClient[];
  onClose: () => void;
  onRelayUrlChange: (value: string) => void;
  onRelayUserChange: (value: string) => void;
  onRelayPassChange: (value: string) => void;
  onRelayRememberChange: (checked: boolean) => void;
  onConnectRelayAndPair: () => void;
  onReconnectRelay?: () => void;
  onGenerateQr: () => void;
  onDisconnectRelay: (clearCredentials: boolean) => void;
  onRelayError: (message: string | null) => void;
  onPendingPairingsChange: (updater: (prev: PendingPairing[]) => PendingPairing[]) => void;
  onPairedClientsChange: (clients: PairedClient[]) => void;
}

export function PairingModal({
  locale,
  client,
  relayStatus,
  relayError,
  relayBusy,
  relayUrlInput,
  relayUserInput,
  relayPassInput,
  relayRemember,
  pairingQr,
  pendingPairings,
  pairedClients,
  onClose,
  onRelayUrlChange,
  onRelayUserChange,
  onRelayPassChange,
  onRelayRememberChange,
  onConnectRelayAndPair,
  onReconnectRelay,
  onGenerateQr,
  onDisconnectRelay,
  onRelayError,
  onPendingPairingsChange,
  onPairedClientsChange,
}: PairingModalProps) {
  const [now, setNow] = useState(() => Date.now());
  const autoRefreshedExpiryRef = useRef<number | null>(null);
  const effectiveState: RelayConnectionState = relayStatus.state ?? (relayStatus.enabled ? 'connected' : 'disabled');
  const displayedError = relayError || relayStatus.lastError || null;
  const remainingSec = pairingQr ? Math.max(0, Math.ceil((pairingQr.expiresAt - now) / 1000)) : null;

  useEffect(() => {
    if (!pairingQr) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [pairingQr?.expiresAt]);

  useEffect(() => {
    if (!pairingQr || remainingSec === null || remainingSec > 0) return;
    if (relayBusy || !relayStatus.enabled || effectiveState === 'error' || effectiveState === 'disabled') return;
    if (autoRefreshedExpiryRef.current === pairingQr.expiresAt) return;
    autoRefreshedExpiryRef.current = pairingQr.expiresAt;
    onGenerateQr();
  }, [effectiveState, onGenerateQr, pairingQr, relayBusy, relayStatus.enabled, remainingSec]);

  const dotClass = effectiveState === 'connected'
    ? 'online'
    : effectiveState === 'connecting' || effectiveState === 'reconnecting'
      ? 'warning'
      : effectiveState === 'error'
        ? 'error'
        : '';

  const statusText = effectiveState === 'connected'
    ? t(locale, 'relayOnline', {
        connected: relayStatus.connectedClients,
        direct: relayStatus.directClients,
      })
    : effectiveState === 'connecting'
      ? t(locale, 'relayConnecting')
      : effectiveState === 'reconnecting'
        ? t(locale, 'relayReconnecting')
        : effectiveState === 'error'
          ? t(locale, 'relayErrorState')
          : t(locale, 'relayDisabled');

  const formattedCountdown = remainingSec !== null
    ? `${String(Math.floor(remainingSec / 60)).padStart(2, '0')}:${String(remainingSec % 60).padStart(2, '0')}`
    : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="pairing-modal-header">
          <div className="pairing-modal-title">{t(locale, 'pairingTitle')}</div>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="pairing-status-card">
          <div className="pairing-status-row">
            <span className={`pairing-status-dot ${dotClass}`} />
            <span>{statusText}</span>
          </div>
          {(relayStatus.enabled || effectiveState === 'connecting' || effectiveState === 'reconnecting' || effectiveState === 'error')
            && (relayStatus.username || relayStatus.savedUsername || relayStatus.relayUrl || relayStatus.savedRelayUrl) && (
            <div className="pairing-account-meta">
              <span className="pairing-account-user" title={relayStatus.username || relayStatus.savedUsername || '-'}>
                {t(locale, 'relayAccountLabel')}: {relayStatus.username || relayStatus.savedUsername || '-'}
              </span>
              {(relayStatus.relayUrl || relayStatus.savedRelayUrl) && (
                <span className="pairing-account-url" title={relayStatus.relayUrl || relayStatus.savedRelayUrl}>
                  {relayStatus.relayUrl || relayStatus.savedRelayUrl}
                </span>
              )}
            </div>
          )}
        </div>

        {displayedError && (
          <div className="pairing-error-box">
            {displayedError}
          </div>
        )}

        {!relayStatus.enabled ? (
          <form
            className="relay-login-form"
            onSubmit={(e) => {
              e.preventDefault();
              onConnectRelayAndPair();
            }}
          >
            <label className="relay-field">
              <span>{t(locale, 'relayUrlLabel')}</span>
              <input
                className="relay-input"
                value={relayUrlInput}
                onChange={(e) => onRelayUrlChange(e.target.value)}
                placeholder="https://relay.example.com"
                required
              />
            </label>
            <label className="relay-field">
              <span>{t(locale, 'relayUsernameLabel')}</span>
              <input
                className="relay-input"
                value={relayUserInput}
                onChange={(e) => onRelayUserChange(e.target.value)}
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
                onChange={(e) => onRelayPassChange(e.target.value)}
                placeholder="••••••••"
                required
              />
            </label>
            <label className="relay-checkbox">
              <input
                type="checkbox"
                checked={relayRemember}
                onChange={(e) => onRelayRememberChange(e.target.checked)}
              />
              <span>{t(locale, 'relayRememberLabel')}</span>
            </label>
            <button type="submit" className="btn-primary pairing-primary-btn" disabled={relayBusy}>
              {relayBusy ? t(locale, 'relayConnecting') : t(locale, 'relayConnectBtn')}
            </button>
            {relayStatus.hasSavedCredentials && onReconnectRelay && (
              <button type="button" className="btn-subtle" disabled={relayBusy} onClick={onReconnectRelay}>
                <RefreshCw size={13} />
                <span>{t(locale, 'relayReconnectBtn')}</span>
              </button>
            )}
          </form>
        ) : (
          <div className="pairing-qr-section">
            {pairingQr && (
              <>
                <div className="pairing-qr-frame">
                  <img src={pairingQr.qrDataUrl} alt="Pairing QR" className="pairing-qr-img" />
                </div>
                <div className="pairing-qr-countdown">
                  {remainingSec === 0
                    ? t(locale, 'qrExpiredRefreshing')
                    : t(locale, 'qrExpiresIn', { time: formattedCountdown ?? '00:00' })}
                </div>
              </>
            )}
            <div className="pairing-actions-stack">
              <button className="btn-primary pairing-primary-btn" onClick={onGenerateQr}>
                <QrCode size={14} />
                <span>{t(locale, 'generateQr')}</span>
              </button>
              <div className="pairing-secondary-actions">
                {onReconnectRelay && (
                  <button className="btn-subtle" disabled={relayBusy} onClick={onReconnectRelay}>
                    <RefreshCw size={13} />
                    <span>{t(locale, 'relayReconnectBtn')}</span>
                  </button>
                )}
                <button className="btn-subtle" disabled={relayBusy} onClick={() => onDisconnectRelay(false)}>
                  {t(locale, 'relayDisconnectBtn')}
                </button>
                {relayStatus.hasSavedCredentials && (
                  <button className="btn-danger-ghost" disabled={relayBusy} onClick={() => onDisconnectRelay(true)}>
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
                        onRelayError(null);
                        void client.acceptPairing(p.pendingId)
                          .then(() => {
                            onPendingPairingsChange((prev) => prev.filter((item) => item.pendingId !== p.pendingId));
                            return client.listClients().then((r) => onPairedClientsChange(r.clients));
                          })
                          .catch((err) => {
                            onRelayError(err instanceof Error ? err.message : 'Failed to accept pairing');
                            void client.listPendingPairings().then((r) => onPendingPairingsChange(() => r.pending)).catch(() => {});
                          });
                      }}
                    >
                      {t(locale, 'allow')}
                    </button>
                    <button
                      className="btn-subtle"
                      onClick={() => {
                        onRelayError(null);
                        void client.rejectPairing(p.pendingId)
                          .then(() => {
                            onPendingPairingsChange((prev) => prev.filter((item) => item.pendingId !== p.pendingId));
                          })
                          .catch((err) => {
                            onRelayError(err instanceof Error ? err.message : 'Failed to reject pairing');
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

        {pairedClients.length > 0 && client && (() => {
          const revokedCount = pairedClients.filter((c) => c.revokedAt !== null).length;
          const refreshClients = () => client.listClients().then((r) => onPairedClientsChange(r.clients));
          return (
            <div className="pairing-section">
              <div className="pairing-section-head">
                <div className="pairing-section-title">{t(locale, 'pairedDevices')}</div>
                {revokedCount > 0 && (
                  <button
                    type="button"
                    className="pairing-clear-btn"
                    onClick={() => {
                      onRelayError(null);
                      void client.clearRevokedClients()
                        .then(refreshClients)
                        .catch((err) => {
                          onRelayError(err instanceof Error ? err.message : 'Failed to clear revoked devices');
                        });
                    }}
                  >
                    {t(locale, 'clearRevoked')} ({revokedCount})
                  </button>
                )}
              </div>
              <div className="pairing-device-list">
                {[...pairedClients]
                  .sort((a, b) => Number(Boolean(a.revokedAt)) - Number(Boolean(b.revokedAt)))
                  .map((c) => (
                    <div key={c.clientId} className={`pairing-device-row ${c.revokedAt ? 'revoked' : ''}`}>
                      <div className="pairing-device-info">
                        <span className="pairing-device-icon"><Smartphone size={14} /></span>
                        <span className="pairing-device-name" title={c.clientName}>{c.clientName}</span>
                      </div>
                      <div className="pairing-device-actions">
                        {c.revokedAt ? (
                          <span className="pairing-revoked-badge">{t(locale, 'revoked')}</span>
                        ) : (
                          <button
                            type="button"
                            className="btn-danger-ghost"
                            onClick={() => {
                              onRelayError(null);
                              void client.revokeClient(c.clientId)
                                .then(refreshClients)
                                .catch((err) => {
                                  onRelayError(err instanceof Error ? err.message : 'Failed to revoke device');
                                });
                            }}
                          >
                            {t(locale, 'revoke')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="pairing-delete-btn"
                          title={t(locale, 'deleteDevice')}
                          aria-label={t(locale, 'deleteDevice')}
                          onClick={() => {
                            if (!c.revokedAt && !window.confirm(t(locale, 'confirmDeleteActiveDevice', { name: c.clientName }))) {
                              return;
                            }
                            onRelayError(null);
                            void client.deleteClient(c.clientId)
                              .then(refreshClients)
                              .catch((err) => {
                                onRelayError(err instanceof Error ? err.message : 'Failed to delete device');
                              });
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
