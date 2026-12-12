import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, MessageSquareQuote } from 'lucide-react';

interface DiffViewerProps {
  staged: string;
  unstaged: string;
  emptyLabel?: string;
  stagedLabel?: string;
  unstagedLabel?: string;
  quoteLabel?: string;
  onQuotePath?: (reference: string) => void;
}

interface DiffLine {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
  newLine?: number;
}

interface DiffFileBlock {
  path: string;
  added: number;
  deleted: number;
  lines: DiffLine[];
}

function parseDiffFiles(raw: string): DiffFileBlock[] {
  if (!raw.trim()) return [];
  const rawLines = raw.split('\n');
  const files: DiffFileBlock[] = [];
  let current: DiffFileBlock | null = null;
  let currentNewLine = 0;

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const path = match ? match[2] : line.slice(11).trim();
      current = { path, added: 0, deleted: 0, lines: [] };
      files.push(current);
      currentNewLine = 0;
      continue;
    }
    if (!current) {
      current = { path: 'diff', added: 0, deleted: 0, lines: [] };
      files.push(current);
    }
    if (line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      if (line.startsWith('+++ b/')) {
        current.path = line.slice(6).trim();
      }
      current.lines.push({ kind: 'meta', text: line });
      continue;
    }
    if (line.startsWith('@@')) {
      const hunkMatch = /\+(\d+)/.exec(line);
      currentNewLine = hunkMatch ? Number(hunkMatch[1]) : 0;
      current.lines.push({ kind: 'hunk', text: line, newLine: currentNewLine || undefined });
      continue;
    }
    if (line.startsWith('+')) {
      current.added += 1;
      current.lines.push({ kind: 'add', text: line, newLine: currentNewLine || undefined });
      if (currentNewLine > 0) currentNewLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      current.deleted += 1;
      current.lines.push({ kind: 'del', text: line });
      continue;
    }
    current.lines.push({ kind: 'ctx', text: line, newLine: currentNewLine || undefined });
    if (currentNewLine > 0) currentNewLine += 1;
  }

  return files;
}

function DiffSection({
  title,
  raw,
  quoteLabel,
  onQuotePath,
}: {
  title: string;
  raw: string;
  quoteLabel: string;
  onQuotePath?: (reference: string) => void;
}) {
  const files = useMemo(() => parseDiffFiles(raw), [raw]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  if (files.length === 0) return null;

  return (
    <div className="diff-section">
      <div className="diff-section-title">{title} ({files.length})</div>
      <div className="diff-files">
        {files.map((file, idx) => {
          const key = `${file.path}-${idx}`;
          const isCollapsed = collapsed[key] === true;
          return (
            <div key={key} className="diff-file-card">
              <div
                className="diff-file-header"
                onClick={() => setCollapsed((prev) => ({ ...prev, [key]: !isCollapsed }))}
              >
                <span className="diff-file-header-left">
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <span className="diff-file-path" title={file.path}>{file.path}</span>
                </span>
                <span className="diff-file-header-right">
                  {file.added > 0 && <span className="diff-stat-add">+{file.added}</span>}
                  {file.deleted > 0 && <span className="diff-stat-del">-{file.deleted}</span>}
                  {onQuotePath && (
                    <button
                      type="button"
                      className="icon-btn small"
                      title={quoteLabel}
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuotePath(`@${file.path}`);
                      }}
                    >
                      <MessageSquareQuote size={12} />
                    </button>
                  )}
                </span>
              </div>
              {!isCollapsed && (
                <div className="diff-lines">
                  {file.lines.map((line, lineIdx) => (
                    <div
                      key={lineIdx}
                      className={`diff-line diff-line-${line.kind} ${onQuotePath && line.newLine ? 'diff-line-quotable' : ''}`}
                      title={onQuotePath && line.newLine ? `${quoteLabel}: @${file.path}:${line.newLine}` : undefined}
                      onClick={() => {
                        if (onQuotePath && line.newLine) {
                          onQuotePath(`@${file.path}:${line.newLine}`);
                        }
                      }}
                    >
                      {line.text || ' '}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Interactive per-file Git diff viewer with collapse and click-to-quote into composer. */
export function DiffViewer({
  staged,
  unstaged,
  emptyLabel = 'No uncommitted changes',
  stagedLabel = 'Staged Changes',
  unstagedLabel = 'Unstaged Changes',
  quoteLabel = 'Quote in chat',
  onQuotePath,
}: DiffViewerProps) {
  const hasAny = staged.trim().length > 0 || unstaged.trim().length > 0;
  if (!hasAny) {
    return <div className="diff-empty">{emptyLabel}</div>;
  }

  return (
    <div className="diff-root">
      <DiffSection title={stagedLabel} raw={staged} quoteLabel={quoteLabel} onQuotePath={onQuotePath} />
      <DiffSection title={unstagedLabel} raw={unstaged} quoteLabel={quoteLabel} onQuotePath={onQuotePath} />
    </div>
  );
}
