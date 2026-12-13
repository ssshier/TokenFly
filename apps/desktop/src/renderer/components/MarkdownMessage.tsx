import { useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { codeToHtml, type ThemeRegistration } from 'shiki';
import { palettes, type Variant } from '../../../../../packages/theme/src/palette';
import { Check, Copy } from 'lucide-react';

interface MarkdownMessageProps {
  text: string;
  renderImage?: (path: string) => React.ReactNode;
  onOpenFilePath?: (filePath: string) => void;
}

const FILE_PATH_PATTERN = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|kt|java|json|toml|yaml|yml|md|css|html|sh|py|rs|go|xml|gradle|png|jpg|jpeg|gif|webp)$/;
const REMARK_PLUGINS = [remarkGfm];
const highlightCache = new Map<string, string>();

// Align token roles with the Android Markdown renderer.
function codeTheme(mode: Variant): ThemeRegistration {
  const p = palettes[mode];
  return {
    name: 'tokenfly-codex-' + mode,
    type: mode,
    colors: { 'editor.background': p.codeSurface, 'editor.foreground': p.ink },
    tokenColors: [
      { scope: ['keyword', 'storage', 'constant.language'], settings: { foreground: p.skillText } },
      { scope: ['entity.name', 'support', 'variable.function'], settings: { foreground: p.accentText } },
      { scope: ['constant.numeric', 'entity.other.attribute-name'], settings: { foreground: p.codeNumber } },
      { scope: ['string', 'markup.inserted'], settings: { foreground: p.diffAddedText } },
      { scope: 'markup.deleted', settings: { foreground: p.diffRemovedText } },
      { scope: 'comment', settings: { foreground: p.muted, fontStyle: 'italic' } },
    ],
  };
}

const codeThemes = { light: codeTheme('light'), dark: codeTheme('dark') };

function normalizeLanguage(rawLang: string): string {
  const lower = rawLang.trim().toLowerCase();
  if (!lower) return 'text';
  const aliases: Record<string, string> = {
    ts: 'typescript',
    js: 'javascript',
    sh: 'bash',
    shell: 'bash',
    zsh: 'bash',
    yml: 'yaml',
    py: 'python',
    kt: 'kotlin',
    rs: 'rust',
    md: 'markdown',
  };
  return aliases[lower] ?? lower;
}

function ShikiCodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const lang = normalizeLanguage(language);
  const cacheKey = `${lang}:${code}`;
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(() => highlightCache.get(cacheKey) ?? null);

  useEffect(() => {
    const cached = highlightCache.get(cacheKey);
    if (cached) {
      setHighlightedHtml(cached);
      return;
    }
    if (lang === 'text') {
      setHighlightedHtml(null);
      return;
    }
    setHighlightedHtml(null);
    let cancelled = false;
    void codeToHtml(code, {
      lang,
      themes: codeThemes,
      defaultColor: false,
    })
      .then((html) => {
        if (cancelled) return;
        if (highlightCache.size > 300) {
          const first = highlightCache.keys().next().value;
          if (first) highlightCache.delete(first);
        }
        highlightCache.set(cacheKey, html);
        setHighlightedHtml(html);
      })
      .catch(() => {
        if (!cancelled) setHighlightedHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, code, lang]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    });
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span>{language || 'text'}</span>
        <button type="button" className="md-copy-btn" onClick={handleCopy}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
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

/** Markdown renderer built with react-markdown + remark-gfm + shiki. */
export function MarkdownMessage({ text, onOpenFilePath, renderImage }: MarkdownMessageProps) {
  const components = useMemo<Components>(() => ({
    img: ({ src, alt }) => {
      if (typeof src === 'string' && src && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(src) && renderImage) {
        try { return <>{renderImage(decodeURIComponent(src))}</>; } catch { /* malformed path */ }
      }
      return <span>{alt}</span>;
    },
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children, ...props }) => {
      const match = /language-([\w-]+)/.exec(className ?? '');
      const rawText = String(children ?? '');
      const isBlock = Boolean(match) || rawText.includes('\n');

      if (isBlock) {
        return <ShikiCodeBlock language={match?.[1] ?? ''} code={rawText.replace(/\n$/, '')} />;
      }

      const trimmed = rawText.trim();
      if (onOpenFilePath && trimmed.length > 0 && FILE_PATH_PATTERN.test(trimmed)) {
        return (
          <button
            type="button"
            className="md-file-link"
            title={trimmed}
            onClick={() => onOpenFilePath(trimmed)}
          >
            {trimmed}
          </button>
        );
      }

      return <code className={className} {...props}>{children}</code>;
    },
    a: ({ href, children, ...props }) => {
      if (href && !/^(?:https?:|mailto:)/i.test(href) && onOpenFilePath) {
        return (
          <button
            type="button"
            className="md-file-link"
            title={href}
            onClick={() => onOpenFilePath(href)}
          >
            {children}
          </button>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer" {...props}>
          {children}
        </a>
      );
    },
  }), [onOpenFilePath, renderImage]);

  return (
    <div className="md-root">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
