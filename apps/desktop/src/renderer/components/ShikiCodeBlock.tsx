import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { getCachedHighlight, highlightCode, normalizeLanguage } from '../utils/codeHighlight';

export interface ShikiCodeBlockProps {
  language: string;
  code: string;
  label?: string;
  copyLabel?: string;
  copiedLabel?: string;
  className?: string;
}

export function ShikiCodeBlock({
  language,
  code,
  label,
  copyLabel = 'Copy',
  copiedLabel = 'Copied',
  className,
}: ShikiCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const lang = normalizeLanguage(language);
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(() => getCachedHighlight(code, lang));

  useEffect(() => {
    setCopied(false);
    if (copyTimerRef.current !== undefined) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = undefined;
    }
  }, [code]);

  useEffect(() => () => {
    if (copyTimerRef.current !== undefined) {
      window.clearTimeout(copyTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const cached = getCachedHighlight(code, lang);
    if (cached) {
      setHighlightedHtml(cached);
      return;
    }
    setHighlightedHtml(null);
    if (lang === 'text') return;
    let cancelled = false;
    void highlightCode(code, lang).then((html) => {
      if (!cancelled) setHighlightedHtml(html);
    });
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = undefined;
      }, 1_500);
    }).catch(() => {});
  };

  return (
    <div className={className ? `md-code-block ${className}` : 'md-code-block'}>
      <div className="md-code-header">
        <span className="md-code-lang">{label ?? (language || 'text')}</span>
        <button type="button" className="md-copy-btn" onClick={handleCopy}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      {highlightedHtml ? (
        <div className="md-shiki-wrap" dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
      ) : (
        <pre className="md-code-pre"><code>{code}</code></pre>
      )}
    </div>
  );
}
