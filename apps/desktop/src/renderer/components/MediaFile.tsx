import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, File, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { TokenFlyApiClient } from '../api';
import { t, type ResolvedLocale } from '../i18n';
import type { TimelineItem } from '../types';

export const imagePath = /\.(?:png|jpe?g|gif|webp)$/i;
type Props = {
  client: TokenFlyApiClient;
  locale: ResolvedLocale;
  workspace: string;
  sessionId?: string;
  attachment?: NonNullable<TimelineItem['attachments']>[number];
  path: string;
  inspector?: boolean;
};

export function MediaFile({ client, locale, workspace, sessionId, attachment, path, inspector }: Props) {
  const name = attachment?.name ?? path.split('/').at(-1) ?? path;
  const image = attachment ? attachment.mimeType.startsWith('image/') : imagePath.test(path);
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  // Preserve the thumbnail's layout when lazy loading releases its bytes.
  const [aspectRatio, setAspectRatio] = useState<number>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState(false);
  const [src, setSrc] = useState('');
  const [progress, setProgress] = useState<number>();
  const download = useRef<AbortController | undefined>(undefined);
  const scope = useMemo(() => ({ workspace, path, sessionId, attachmentId: attachment?.id }),
    [workspace, path, sessionId, attachment?.id]);
  const edge = inspector || expanded ? 1600 : 480;

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '120px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setSrc('');
    setExpanded(false);
    setAspectRatio(undefined);
    setError(false);
    return () => download.current?.abort();
  }, [scope, client]);
  useEffect(() => {
    if (!image || (!visible && !expanded)) { setSrc(''); return; }
    const controller = new AbortController();
    setError(false);
    void client.media<{ dataBase64: string }>('workspace.thumbnail', { ...scope, edge }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setSrc('data:image/webp;base64,' + data.dataBase64); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [client, visible, expanded, image, scope, edge, attempt]);
  useEffect(() => {
    if (!expanded) return;
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpanded(false); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [expanded]);

  async function save() {
    if (download.current) { download.current.abort(); return; }
    const controller = new AbortController();
    download.current = controller;
    setProgress(0);
    setError(false);
    try {
      const data = await client.download(scope, setProgress, controller.signal);
      if (attachment && attachment.sha256 !== Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await data.arrayBuffer())),
        b => b.toString(16).padStart(2, '0')).join('')) throw new Error('Attachment changed');
      controller.signal.throwIfAborted();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(data);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { download.current = undefined; setProgress(undefined); }
  }
  const saveButton = <button type="button" onClick={() => void save()} title={t(locale, 'saveFile')}>
    {progress === undefined ? <Download size={16} /> : <>{progress}% <X size={14} /></>}
  </button>;
  const retryButton = error && <button type="button" onClick={() => { setError(false); retry(n => n + 1); }}>
    <RotateCw size={14} />{t(locale, 'retryMedia')}</button>;
  return <span ref={ref} className="media-file">
    {image && <button type="button" className="media-tile" style={{ aspectRatio }} onClick={() => { setZoom(1); setExpanded(true); }}>
      {src ? <img src={src} alt={name} onLoad={({ currentTarget }) => setAspectRatio(currentTarget.naturalWidth / currentTarget.naturalHeight)} /> : error ? name : '…'}
    </button>}
    <span className="media-caption">{!image && <File size={15}/>}<span title={name}>{name}</span>{retryButton}{saveButton}</span>
    {expanded && createPortal(<div className="media-viewer" role="dialog" aria-label={name} aria-modal="true">
      <div className="media-tools">
        <span>{name}</span>{retryButton}
        <button aria-label="−" onClick={() => setZoom(Math.max(1, zoom - 0.5))}><ZoomOut size={20} /></button>
        <button aria-label="+" onClick={() => setZoom(Math.min(6, zoom + 0.5))}><ZoomIn size={20} /></button>
        {saveButton}<button autoFocus onClick={() => setExpanded(false)}><X size={20} /></button>
      </div>
      <div className="media-canvas" onClick={e => { if (e.target === e.currentTarget) setExpanded(false); }}>
        {src && <img src={src} alt={name} style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}
          onDoubleClick={() => setZoom(zoom > 1 ? 1 : 2)} />}
      </div>
    </div>, document.body)}
  </span>;
}
