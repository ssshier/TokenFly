import { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ShikiCodeBlock } from './ShikiCodeBlock';

interface MarkdownMessageProps {
  text: string;
  renderImage?: (path: string) => React.ReactNode;
  onOpenFilePath?: (filePath: string) => void;
}

const FILE_PATH_PATTERN = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|kt|java|json|toml|yaml|yml|md|css|html|sh|py|rs|go|xml|gradle|png|jpg|jpeg|gif|webp)$/;
const REMARK_PLUGINS = [remarkGfm];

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
