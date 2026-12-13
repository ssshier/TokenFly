import { useId, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, Folder, FolderOpen, Loader2 } from 'lucide-react';
import { t, type ResolvedLocale } from '../i18n';

interface Props {
  locale: ResolvedLocale;
  current: string;
  basename: (path: string) => string;
  workspaces: string[];
  compact: boolean;
  inSession: boolean;
  disabled: boolean;
  busy: boolean;
  onChoose: (path?: string) => Promise<boolean>;
}

export function WorkspacePicker({ locale, current, basename, workspaces, compact, inSession, disabled, busy, onChoose }: Props) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const title = t(locale, inSession ? 'newInFolder' : 'selectFolder');
  const choose = async (directory?: string) => {
    setError('');
    try {
      if (await onChoose(directory)) menu.current?.hidePopover();
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, 'folderError'));
    }
  };
  return (
    <>
      <button type="button" className={'tf-pill-control workspace-trigger' + (compact ? ' compact' : '')}
        popoverTarget={id} title={title + ' · ' + current} disabled={disabled || busy}>
        {busy ? <Loader2 size={14} className="spin" /> : <Folder size={14} />}
        {!compact && <><span>{basename(current)}</span><ChevronDown size={12} className="pill-chevron" /></>}
      </button>
      <div id={id} ref={menu} className="workspace-menu" popover="auto" role="group" aria-label={title}
        onToggle={(event) => {
          if (!event.currentTarget.matches(':popover-open')) { setError(''); setPath(''); }
        }}>
        <div className="permission-question">{inSession ? title : t(locale, 'workspaceLabel')}</div>
        <button className="workspace-browse" disabled={busy} onClick={() => void choose()}>
          <FolderOpen size={16} />{t(locale, 'selectFolder')}…
        </button>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (busy || !path.trim()) return;
          const input = path.trim();
          const home = /^~([/\\]|$)/.test(input);
          const absolute = window.tokenflyDesktop?.platform === 'win32'
            ? /^(?:[a-z]:[/\\]|\\\\)/i.test(input) : input.startsWith('/');
          if (!absolute && !home) { setError(t(locale, 'absoluteFolder')); return; }
          void choose(input);
        }}>
          <input aria-label={t(locale, 'absoluteFolder')} placeholder={t(locale, 'absoluteFolder')} value={path}
            spellCheck={false} onChange={(event) => { setPath(event.target.value); setError(''); }} />
          <button className="icon-btn" title={title} disabled={busy || !path.trim()}>
            {busy ? <Loader2 size={15} className="spin" /> : <ArrowRight size={15} />}
          </button>
        </form>
        {error && <div role="alert">{error}</div>}
        <div className="workspace-choices">
          {workspaces.map((ws) => (
            <button key={ws} title={ws} disabled={busy} aria-pressed={ws === current}
              onClick={() => void choose(ws)}>
              <Folder size={14} />
              <span>{basename(ws)}<small dir="auto">{ws}</small></span>
              {ws === current && <Check size={14} />}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
