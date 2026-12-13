import { useEffect, useState, type ComponentProps } from 'react';
import { defaultFonts, sizes, type Typography } from '../typography';
import {
  Activity, ArrowLeft, Check, ChevronDown, ChevronRight, Coffee, Copy, Folder, FolderPlus,
  Globe, History, Palette, Power, Settings, Trash2, X,
} from 'lucide-react';
import { agentDisplayName, LOCALE_OPTIONS, t, type LocalePreference, type ResolvedLocale } from '../i18n';
import type { AgentKind, RelayStatus } from '../types';
import { AgentIcon, ThemeModeIcon, type ThemeMode } from './StatusGlyphs';

interface SettingsPageProps {
  fonts: Typography;
  onFontsChange: (fonts: Typography) => void;
  error: string | null;
  onDismissError: () => void;
  locale: ResolvedLocale;
  localePref: LocalePreference;
  themeMode: ThemeMode;
  onLocaleChange: (value: LocalePreference) => void;
  onThemeChange: (value: ThemeMode) => void;
  onImport: () => void;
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

function SettingsSelect(props: ComponentProps<'select'>) {
  return (
    <span className="settings-select">
      <select {...props} />
      <ChevronDown size={14} aria-hidden="true" />
    </span>
  );
}

const categories = [
  ['generalTab', Settings],
  ['themeLabel', Palette],
  ['workspaceTab', Folder],
  ['diagnosticsTab', Activity],
] as const;

const suggestions = {
  ui: ['Helvetica Neue', 'Arial', 'PingFang SC', 'Songti SC', 'Microsoft YaHei', 'Segoe UI', 'Noto Sans', 'Georgia', 'Inter', 'Verdana'],
  code: ['Menlo', 'Monaco', 'SF Mono', 'Consolas', 'JetBrains Mono', 'Fira Code', 'Source Code Pro', 'Courier New'],
};

function FontRow({ kind, locale, fonts, onFontsChange }:
  Pick<SettingsPageProps, 'locale' | 'fonts' | 'onFontsChange'> & { kind: 'ui' | 'code' }) {
  const [families, setFamilies] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const sizeKey = kind === 'ui' ? 'uiSize' : 'codeSize';
  const label = t(locale, kind === 'ui' ? 'uiFont' : 'codeFont');
  const custom = editing || (fonts[kind] && !families.includes(fonts[kind]));

  useEffect(() => {
    // Only suggest faces available locally. Users can enter any other installed family.
    void Promise.all(suggestions[kind].map(async (name) => {
      try {
        // FontFace.local accepts full and PostScript names, not just the family name.
        const faces = [name, name + ' Regular', name.replaceAll(' ', '') + '-Regular'];
        await new FontFace(name, faces.map((face) => 'local("' + face + '")').join(', ')).load();
        return name;
      } catch {
        return '';
      }
    })).then((names) => setFamilies(names.filter(Boolean)));
  }, [kind]);

  return (
    <div className="pairing-device-row font-row">
      <label htmlFor={kind + '-family'}>{label}</label>
      <div className="font-family-fields">
        <SettingsSelect id={kind + '-family'} value={custom ? 'custom' : fonts[kind]}
          onChange={(event) => {
            const next = event.target.value;
            setEditing(next === 'custom');
            if (next !== 'custom') onFontsChange({ ...fonts, [kind]: next });
          }}>
          <option value="">{t(locale, 'systemFont')}</option>
          {families.map((name) => <option key={name} value={name}>{name}</option>)}
          <option value="custom">{t(locale, 'customFont')}</option>
        </SettingsSelect>
        {custom && <input aria-label={label} maxLength={80} spellCheck={false}
          placeholder={t(locale, 'enterFont')} value={fonts[kind]}
          onChange={(event) => onFontsChange({ ...fonts, [kind]: event.target.value })} />}
      </div>
      <SettingsSelect className="font-size" aria-label={label + ' · ' + t(locale, 'fontSize')} value={fonts[sizeKey]}
        onChange={(event) => onFontsChange({ ...fonts, [sizeKey]: Number(event.target.value) })}>
        {sizes.map((size) => <option key={size} value={size}>{size} px</option>)}
      </SettingsSelect>
    </div>
  );
}

export function SettingsPage({
  fonts,
  onFontsChange,
  error,
  onDismissError,
  locale,
  localePref,
  themeMode,
  onLocaleChange,
  onThemeChange,
  onImport,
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
}: SettingsPageProps) {
  const [resetCount, setResetCount] = useState(0);
  const [tab, setTab] = useState<typeof categories[number][0]>('generalTab');
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void window.tokenflyDesktop?.getOpenAtLogin?.().then(setOpenAtLogin).catch(() => {});
  }, []);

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
    <div className="settings-page">
      <nav aria-label={t(locale, 'settingsLabel')}>
        <button className="settings-back" onClick={onClose}>
          <ArrowLeft size={16} />{t(locale, 'backToChat')}
        </button>
        {categories.map(([key, Icon]) => (
          <button key={key} data-tab={key} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>
            <Icon size={16} />{t(locale, key)}
          </button>
        ))}
      </nav>
      <main key={tab}>
        <div className="settings-content">
          <h1>{t(locale, tab)}</h1>
          {error && <div className="error-banner">
            {error}<button onClick={onDismissError}><X size={14} /></button>
          </div>}
          {tab === 'generalTab' && <section className="pairing-section">
            <div className="pairing-section-title">{t(locale, 'systemSection')}</div>
            <div className="pairing-device-list">
              <label className="pairing-device-row">
                <span className="pairing-device-info"><Globe size={15} />{t(locale, 'languageLabel')}</span>
                <SettingsSelect className="locale-select" value={localePref} onChange={(e) => onLocaleChange(e.target.value as LocalePreference)}>
                  {LOCALE_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </SettingsSelect>
              </label>
              <div className="pairing-device-row">
                <div className="pairing-device-info">
                  <Power size={15} />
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
                  <Coffee size={15} />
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
          </section>}

          {tab === 'themeLabel' && <>
            <div className="pairing-device-list">
              <label className="pairing-device-row">
                <span className="pairing-device-info"><ThemeModeIcon mode={themeMode} size={15} />{t(locale, 'themeLabel')}</span>
                <SettingsSelect className="theme-select" value={themeMode} onChange={(e) => onThemeChange(e.target.value as ThemeMode)}>
                  <option value="system">{t(locale, 'themeSystem')}</option>
                  <option value="light">{t(locale, 'themeLight')}</option>
                  <option value="dark">{t(locale, 'themeDark')}</option>
                </SettingsSelect>
              </label>
            </div>
            <section className="pairing-section">
              <div className="settings-section-header">
                <span className="pairing-section-title">{t(locale, 'fontsSection')}</span>
                <button className="btn-subtle reset-fonts" onClick={() => { onFontsChange(defaultFonts); setResetCount((count) => count + 1); }}>{t(locale, 'resetFonts')}</button>
              </div>
              <div className="pairing-device-list">
                {(['ui', 'code'] as const).map((kind) => (
                  <FontRow key={kind + resetCount} kind={kind} locale={locale} fonts={fonts} onFontsChange={onFontsChange} />
                ))}
                <div className="font-preview">
                  {t(locale, 'fontExample')}
                  <code>const app = "TokenFly";</code>
                </div>
              </div>
            </section>
          </>}

          {tab === 'workspaceTab' && <section className="pairing-section">
            <div className="settings-section-header">
              <span className="pairing-section-title">{t(locale, 'workspacesSection')}</span>
              <button type="button" className="btn-subtle" onClick={onAddWorkspace}>
                <FolderPlus size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
                {t(locale, 'addWorkspace')}
              </button>
            </div>
            <div className="pairing-device-list">
              <button className="pairing-device-row settings-import" onClick={onImport}>
                <span className="pairing-device-info"><History size={15} />{t(locale, 'importCliNav')}</span>
                <ChevronRight size={14} />
              </button>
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
          </section>}

          {tab === 'diagnosticsTab' && <section className="pairing-section">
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
          </section>}
        </div>
      </main>
    </div>
  );
}
