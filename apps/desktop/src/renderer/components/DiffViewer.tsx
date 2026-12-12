import { useMemo } from 'react';

interface DiffViewerProps {
  staged: string;
  unstaged: string;
  emptyLabel?: string;
  stagedLabel?: string;
  unstagedLabel?: string;
}

interface DiffLine {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
}

function parseDiffLines(raw: string): DiffLine[] {
  if (!raw.trim()) return [];
  return raw.split('\n').map((line) => {
    if (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      return { kind: 'meta', text: line };
    }
    if (line.startsWith('@@')) return { kind: 'hunk', text: line };
    if (line.startsWith('+')) return { kind: 'add', text: line };
    if (line.startsWith('-')) return { kind: 'del', text: line };
    return { kind: 'ctx', text: line };
  });
}

function DiffSection({ title, raw }: { title: string; raw: string }) {
  const lines = useMemo(() => parseDiffLines(raw), [raw]);
  if (lines.length === 0) return null;

  return (
    <div className="diff-section">
      <div className="diff-section-title">{title}</div>
      <div className="diff-lines">
        {lines.map((line, index) => (
          <div key={index} className={`diff-line diff-line-${line.kind}`}>
            {line.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Syntax-colored Git diff viewer for the right-hand Changes inspector. */
export function DiffViewer({
  staged,
  unstaged,
  emptyLabel = 'No uncommitted changes',
  stagedLabel = 'Staged Changes',
  unstagedLabel = 'Unstaged Changes',
}: DiffViewerProps) {
  const hasAny = staged.trim().length > 0 || unstaged.trim().length > 0;
  if (!hasAny) {
    return <div className="diff-empty">{emptyLabel}</div>;
  }

  return (
    <div className="diff-root">
      <DiffSection title={stagedLabel} raw={staged} />
      <DiffSection title={unstagedLabel} raw={unstaged} />
    </div>
  );
}
