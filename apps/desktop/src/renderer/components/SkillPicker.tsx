import { useEffect, useRef, useState, type RefObject } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { TokenFlyApiClient } from '../api';
import { agentDisplayName, t, type ResolvedLocale } from '../i18n';
import type { AgentKind } from '../types';
import { AgentIcon } from './StatusGlyphs';

type Skill = Awaited<ReturnType<TokenFlyApiClient['listSkills']>>['skills'][number];

export function SkillPicker({ client, agent, workspace, sessionId, locale, query, textarea, onSelect, onDismiss }: {
  client: TokenFlyApiClient;
  agent: AgentKind;
  workspace: string;
  sessionId: string | null;
  locale: ResolvedLocale;
  query?: string;
  textarea: RefObject<HTMLTextAreaElement | null>;
  onSelect: (invocation: string) => void;
  onDismiss: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const [skills, setSkills] = useState<Skill[]>([]);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [refresh, setRefresh] = useState(0);
  const [index, setIndex] = useState(0);
  const filter = (query ?? search).trim().toLowerCase();
  const matches = skills.filter((s) => (s.name + ' ' + s.description).toLowerCase().includes(filter));
  if (filter) matches.sort((a, b) => Number(b.name.toLowerCase().startsWith(filter)) - Number(a.name.toLowerCase().startsWith(filter)));

  useEffect(() => {
    let stale = false;
    setStatus('loading');
    setSkills([]);
    client.listSkills(agent, workspace, sessionId, refresh > 0).then((res) => {
      if (stale) return;
      setSkills(res.skills);
      setStatus('loaded');
    }).catch(() => { if (!stale) setStatus('failed'); });
    return () => { stale = true; };
  }, [client, agent, workspace, sessionId, refresh]);

  useEffect(() => { setIndex(0); }, [filter, skills]);
  useEffect(() => {
    panel.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [index, skills]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && (query === undefined || event.target !== textarea.current)) onDismiss();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing || event.shiftKey) return;
      const key = event.key;
      if (key === 'Escape') {
        onDismiss();
        textarea.current?.focus();
      } else if (event.target !== textarea.current && !(event.target instanceof HTMLInputElement && panel.current?.contains(event.target))) {
        return;
      } else if (matches.length && (key === 'ArrowUp' || key === 'ArrowDown')) {
        setIndex((index + (key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
      } else if (key === 'Enter' || key === 'Tab') {
        if (matches[index]) onSelect(matches[index].invocation);
        else if (key === 'Tab' || status !== 'loading') return;
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', keyboard, true);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', keyboard, true);
    };
  });

  return (
    <div ref={panel} className="composer-autocomplete skill-picker">
      <div className="skill-heading">
        <AgentIcon agent={agent} size={15} />
        {agentDisplayName(agent)} · {t(locale, agent === 'opencode' ? 'skillsAndCommands' : 'skillsTitle')}
        <button type="button" className="icon-btn small" disabled={status === 'loading'} title={t(locale, 'refresh')} onClick={() => setRefresh((v) => v + 1)}>
          <RefreshCw size={13} className={status === 'loading' ? 'spin' : ''} />
        </button>
      </div>
      {query === undefined && (
        <label className="skill-search">
          <Search size={14} />
          <input autoFocus value={search} placeholder={t(locale, 'searchSkills')} onChange={(event) => setSearch(event.target.value)} />
        </label>
      )}
      <div className="skill-results" role="listbox" aria-label={t(locale, 'skillsTitle')}>
        {matches.map((item, i) => (
          <button key={item.invocation} type="button" role="option" aria-selected={index === i}
            className="composer-autocomplete-item" title={item.description} onClick={() => onSelect(item.invocation)}>
            <span className="composer-autocomplete-key">{item.invocation}</span>
            <span className="composer-autocomplete-desc">{item.description}</span>
          </button>
        ))}
        {matches.length === 0 && <div className="skill-status" role="status">
          {t(locale, status === 'loading' ? 'loadingSkills' : status === 'failed' ? 'skillsError' : skills.length ? 'noSkillMatch' : 'emptySkills')}
        </div>}
      </div>
    </div>
  );
}
