import { useId } from 'react';
import { Check, ChevronDown, Layers } from 'lucide-react';
import { AGENT_IDS } from '../../../../../packages/protocol/src/agents';
import { agentDisplayName, t, type ResolvedLocale } from '../i18n';
import type { AgentKind } from '../types';
import { AgentIcon } from './StatusGlyphs';

export function AgentFilter({ locale, value, onChange }: {
  locale: ResolvedLocale;
  value: AgentKind[];
  onChange: (next: AgentKind[]) => void;
}) {
  const id = useId();
  const label = value.length === 0 ? t(locale, 'filterAll') : value.map(agentDisplayName).join(', ');
  return (
    <>
      <button className="agent-filter" popoverTarget={id} title={label}>
        {value.length === 1 && <AgentIcon agent={value[0]} size={14} />}
        <span>{value.length > 1 ? t(locale, 'filterCount', { count: value.length }) : label}</span><ChevronDown size={13} />
      </button>
      <div className="agent-filter-menu" popover="auto" id={id} role="group" aria-label={t(locale, 'agentLabel')}>
        <button aria-pressed={!value.length} onClick={() => onChange([])}>
          <Layers size={15} className="agent-glyph" />
          <span className="agent-filter-label">{t(locale, 'filterAll')}</span>
          {!value.length && <Check size={14} className="menu-check" />}
        </button>
        {AGENT_IDS.map((agent) => (
          <button key={agent} aria-pressed={value.includes(agent)} onClick={() => {
            const next = value.includes(agent) ? value.filter((item) => item !== agent) : [...value, agent];
            onChange(next.length === AGENT_IDS.length ? [] : next);
          }}>
            <AgentIcon agent={agent} size={15} />
            <span className="agent-filter-label">{agentDisplayName(agent)}</span>
            {value.includes(agent) && <Check size={14} className="menu-check" />}
          </button>
        ))}
      </div>
    </>
  );
}
