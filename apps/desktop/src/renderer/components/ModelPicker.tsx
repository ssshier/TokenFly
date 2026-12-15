import { useId, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, RefreshCw, RotateCcw, Zap } from 'lucide-react';
import { t, type ResolvedLocale } from '../i18n';
import type { SessionConfigOption } from '../types';

export function splitConfigOptions(options: SessionConfigOption[]) {
  const choices = options.filter((opt) => opt.options.length);
  const model = choices.find((opt) => opt.category === 'model') ?? choices.find((opt) => /^model$/i.test(opt.id));
  const effort = choices.find((opt) => opt !== model && opt.category === 'thought_level')
    ?? choices.find((opt) => opt !== model && /reason|effort|thought|thinking/i.test(opt.id + ' ' + opt.name));
  const speed = choices.find((opt) => opt !== model && opt !== effort
    && (opt.category === 'speed' || /^(fast([_-]?mode)?|speed|service_tier)$/i.test(opt.id))
    && opt.options.length === 2 && opt.options.some(({ value }) => /^(on|true|fast|priority)$/i.test(value)));
  return { model, effort, speed, other: choices.filter((opt) => opt !== model && opt !== effort && opt !== speed) };
}

function selection(option?: SessionConfigOption) {
  return option?.options.find((choice) => choice.value === option.currentValue);
}

export function ModelPicker({ model, effort, speed, locale, disabled, onChange, onRefresh, refreshing = false }: {
  model?: SessionConfigOption;
  effort?: SessionConfigOption;
  speed?: SessionConfigOption;
  locale: ResolvedLocale;
  disabled: boolean;
  onChange: (id: string, value: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [showModels, setShowModels] = useState(false);
  const [query, setQuery] = useState('');
  const [original, setOriginal] = useState('');
  const levels = effort?.options ?? [];
  const index = preview ?? levels.findIndex((choice) => choice.value === effort?.currentValue);
  const modelName = selection(model)?.name ?? model?.currentValue;
  const levelName = levels[index]?.name ?? effort?.currentValue;
  const list = showModels || (!effort && !speed);
  const fast = /^(on|true|fast|priority)$/i.test(speed?.currentValue ?? '');
  const search = query.trim().toLowerCase();
  const models = open && list && model
    ? model.options.filter(({ name, value }) => (name + ' ' + value).toLowerCase().includes(search))
    : [];
  const progress = levels.length > 1 ? Math.max(index, 0) / (levels.length - 1) : 0;
  const commit = (position: number) => {
    const choice = levels[position];
    if (!disabled && effort && choice && choice.value !== effort.currentValue) onChange(effort.id, choice.value);
    setPreview(null);
  };

  return (
    <>
      <button className="tf-pill-control model-pill" popoverTarget={id} disabled={disabled}
        title={[modelName, levelName, selection(speed)?.name].filter(Boolean).join(' · ')}>
        {fast && <Zap size={13} fill="currentColor" />}
        {modelName && <span>{modelName}</span>}
        {levelName && <span className="model-effort">{levelName}</span>}
        {!model && !effort && selection(speed)?.name}
      </button>
      <div className="model-menu" role="group" aria-label={t(locale, 'modelsAndConfigs')}
        id={id} ref={menu} popover="auto"
        onKeyDown={(event) => {
          if (!list || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.model-choice')];
          if (!items.length) return;
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'ArrowDown' ? current + 1 : (current < 1 ? items.length - 1 : current - 1);
          items[next % items.length]?.focus();
        }}
        onToggle={(event) => {
          const visible = event.currentTarget.matches(':popover-open');
          setOpen(visible);
          if (visible) setOriginal(effort?.currentValue ?? '');
          else {
            setShowModels(false);
            setQuery('');
            setPreview(null);
            dragging.current = false;
          }
        }}>
        {open && (list && model ? (
          <>
            <div className="model-list-header">
              {showModels && <button className="icon-btn" title={t(locale, 'back')} onClick={() => { setShowModels(false); setQuery(''); }}>
                <ChevronLeft size={16} />
              </button>}
              <strong>{t(locale, 'modelLabel')}</strong>
              {onRefresh && <button type="button" className="icon-btn model-refresh" title={t(locale, 'refresh')}
                disabled={disabled || refreshing} onClick={onRefresh}>
                <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
              </button>}
            </div>
            {model.options.length > 6 && <input className="model-search" autoFocus placeholder={t(locale, 'searchModels')}
              value={query} onChange={(event) => setQuery(event.target.value)} />}
            {models.map((choice) => (
              <button key={choice.value} className="model-choice" disabled={disabled} aria-pressed={choice.value === model.currentValue}
                title={choice.description || choice.name} onClick={() => {
                  if (choice.value !== model.currentValue) onChange(model.id, choice.value);
                  if (showModels) { setShowModels(false); setQuery(''); }
                  else menu.current?.hidePopover();
                }}>
                <span>{choice.name}</span>{choice.value === model.currentValue && <Check size={15} />}
              </button>
            ))}
            {!models.length && <div className="permission-question">{t(locale, 'noModelsFound')}</div>}
          </>
        ) : (
          <>
            <div className="model-overview">
              {speed && <button className="icon-btn speed-toggle" disabled={disabled} aria-pressed={fast}
                title={speed.name + ' · ' + selection(speed)?.name} onClick={() => {
                  const next = speed.options.find((choice) => choice.value !== speed.currentValue);
                  if (next) onChange(speed.id, next.value);
                }}><Zap size={16} fill={fast ? 'currentColor' : 'none'} /></button>}
              <strong title={levels[index]?.description}>{levelName || selection(speed)?.name}</strong>
              {effort && <button className="icon-btn effort-reset" title={t(locale, 'undoEffort')}
                disabled={disabled || original === effort.currentValue || !levels.some((level) => level.value === original)}
                onClick={() => onChange(effort.id, original)}><RotateCcw size={15} /></button>}
            </div>
            {model && <button className="model-name" title={modelName} onClick={() => setShowModels(true)}>
              <span>{modelName}</span><ChevronRight size={13} />
            </button>}
            {effort && levels.length > 1 && (
              <div className="effort-track">
                <div className="effort-fill" style={{ width: 'calc(24px + (100% - 24px) * ' + progress + ')' }} />
                <div className="effort-ticks">{levels.map(({ value }, i) =>
                  <i key={value} className={i <= index ? 'filled' : ''} />)}</div>
                <input type="range" aria-label={effort.name} aria-valuetext={levelName} disabled={disabled}
                  min={0} max={levels.length - 1} step={1} value={Math.max(index, 0)}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    dragging.current = true;
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerCancel={() => { dragging.current = false; setPreview(null); }}
                  onPointerUp={(event) => {
                    if (dragging.current) commit(event.currentTarget.valueAsNumber);
                    dragging.current = false;
                  }}
                  onChange={(event) => {
                    if (dragging.current) setPreview(event.target.valueAsNumber);
                    else commit(event.target.valueAsNumber);
                  }} />
              </div>
            )}
          </>
        ))}
      </div>
    </>
  );
}
