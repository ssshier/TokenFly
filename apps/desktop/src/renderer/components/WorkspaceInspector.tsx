import { FileCode2, Folder, MessageSquareQuote } from 'lucide-react';
import { DiffViewer } from './DiffViewer';
import { MediaFile } from './MediaFile';
import { ShikiCodeBlock } from './ShikiCodeBlock';
import { t, type ResolvedLocale } from '../i18n';
import { detectLanguageFromPath } from '../utils/codeHighlight';
import type { TokenFlyApiClient } from '../api';
import type { WorkspaceEntry } from '../types';

export interface WorkspaceInspectorProps {
  locale: ResolvedLocale;
  client: TokenFlyApiClient | null;
  activeWorkspace: string;
  inspectorTab: 'changes' | 'files';
  onTabChange: (tab: 'changes' | 'files') => void;
  diffData: { staged: string; unstaged: string } | null;
  filePath: string;
  fileEntries: WorkspaceEntry[];
  previewFile: { path: string; content: string } | null;
  onBackToDir: () => void;
  onNavigateDir: (nextPath: string) => void;
  onOpenFile: (targetPath: string) => void;
  onQuotePath: (reference: string) => void;
}

export function WorkspaceInspector({
  locale,
  client,
  activeWorkspace,
  inspectorTab,
  onTabChange,
  diffData,
  filePath,
  fileEntries,
  previewFile,
  onBackToDir,
  onNavigateDir,
  onOpenFile,
  onQuotePath,
}: WorkspaceInspectorProps) {
  return (
    <aside className="inspector">
      <div className="inspector-tabs">
        <button
          className={`tab-btn ${inspectorTab === 'changes' ? 'active' : ''}`}
          onClick={() => onTabChange('changes')}
        >
          {t(locale, 'tabChanges')}
        </button>
        <button
          className={`tab-btn ${inspectorTab === 'files' ? 'active' : ''}`}
          onClick={() => onTabChange('files')}
        >
          {t(locale, 'tabFiles')}
        </button>
      </div>
      <div className="inspector-body">
        {inspectorTab === 'changes' ? (
          <DiffViewer
            staged={diffData?.staged ?? ''}
            unstaged={diffData?.unstaged ?? ''}
            emptyLabel={t(locale, 'noChanges')}
            stagedLabel={t(locale, 'stagedChanges')}
            unstagedLabel={t(locale, 'unstagedChanges')}
            quoteLabel={t(locale, 'quoteInChat')}
            onQuotePath={onQuotePath}
          />
        ) : previewFile ? (
          <div className="file-preview">
            <div className="file-preview-actions">
              <button className="btn-secondary" onClick={onBackToDir}>
                {t(locale, 'backToDir')}
              </button>
              <button
                className="btn-subtle"
                onClick={() => onQuotePath(`@${previewFile.path}`)}
              >
                <MessageSquareQuote size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
                {t(locale, 'quoteInChat')}
              </button>
            </div>
            <div className="file-preview-path">{previewFile.path}</div>
            {client && (
              <MediaFile
                key={previewFile.path}
                inspector
                client={client}
                workspace={activeWorkspace}
                path={previewFile.path}
                locale={locale}
              />
            )}
            {previewFile.content && (
              <ShikiCodeBlock
                key={previewFile.path}
                className="file-preview-code"
                language={detectLanguageFromPath(previewFile.path)}
                code={previewFile.content}
                copyLabel={t(locale, 'copyCode')}
                copiedLabel={t(locale, 'copiedCode')}
              />
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {filePath && (
              <button
                className="nav-item"
                onClick={() => onNavigateDir(filePath.split('/').slice(0, -1).join('/'))}
              >
                ..
              </button>
            )}
            {fileEntries.map((entry) => (
              <button
                key={entry.path}
                className="nav-item"
                onClick={() => {
                  if (entry.kind === 'directory') {
                    onNavigateDir(entry.path);
                  } else {
                    onOpenFile(entry.path);
                  }
                }}
              >
                {entry.kind === 'directory' ? <Folder size={14} /> : <FileCode2 size={14} />}
                <span>{entry.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
