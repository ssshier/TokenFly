export interface MinimapEntry {
  id: string;
  kind: 'user' | 'assistant' | 'tools' | 'notice';
  preview: string;
}

interface TimelineMinimapProps {
  entries: MinimapEntry[];
  activeId?: string | null;
  onJump: (id: string) => void;
}

/** Subtle Codex-style vertical tick minimap along the left edge of the chat canvas. */
export function TimelineMinimap({ entries, activeId, onJump }: TimelineMinimapProps) {
  if (entries.length < 3) return null;

  return (
    <nav className="timeline-minimap" aria-label="对话进度导航">
      {entries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          className={`minimap-tick ${entry.kind} ${activeId === entry.id ? 'active' : ''}`}
          title={entry.preview}
          onClick={() => onJump(entry.id)}
        />
      ))}
    </nav>
  );
}
