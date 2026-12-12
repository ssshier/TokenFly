import { useId, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { t, type ResolvedLocale } from '../i18n';
import type { PermissionMode } from '../types';
import { PermissionModeIcon } from './StatusGlyphs';

const modes = {
  default: ['permDefault', 'permDefaultHelp'],
  auto_approve: ['permAutoApprove', 'permAutoHelp'],
  read_only: ['permReadOnly', 'permReadOnlyHelp'],
  full_access: ['permFullAccess', 'permFullHelp'],
} as const;

export function PermissionPicker({ value, compact, locale, onChange }: {
  value: PermissionMode;
  compact: boolean;
  locale: ResolvedLocale;
  onChange: (mode: PermissionMode) => void;
}) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = t(locale, modes[value][0]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`tf-pill-control permission-trigger ${compact ? 'compact' : ''} ${value === 'full_access' ? 'danger-mode' : ''}`}
        popoverTarget={menuId}
        aria-haspopup="menu"
        aria-label={t(locale, 'permissionLabel') + ' · ' + label}
        title={label}
      >
        <PermissionModeIcon mode={value} size={15} />
        {!compact && <>{label}<ChevronDown size={12} className="pill-chevron" /></>}
      </button>
      <div
        id={menuId}
        ref={menu}
        popover="auto"
        role="menu"
        aria-label={t(locale, 'permissionQuestion')}
        className="permission-menu"
        onToggle={(event) => {
          if (event.currentTarget.matches(':popover-open')) {
            event.currentTarget.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus({ preventScroll: true });
          }
        }}
        onKeyDown={(event) => {
          const items = [...event.currentTarget.querySelectorAll('button')];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
          } else if (event.key === 'Tab') {
            menu.current?.hidePopover();
          }
        }}
      >
        <div className="permission-question">{t(locale, 'permissionQuestion')}</div>
        {(Object.keys(modes) as PermissionMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            role="menuitemradio"
            aria-checked={mode === value}
            className={mode === 'full_access' ? 'permission-choice danger' : 'permission-choice'}
            onClick={() => {
              menu.current?.hidePopover();
              trigger.current?.focus();
              if (mode !== value) onChange(mode);
            }}
          >
            <PermissionModeIcon mode={mode} size={16} />
            <span>{t(locale, modes[mode][0])}<small>{t(locale, modes[mode][1])}</small></span>
            {mode === value && <Check size={15} />}
          </button>
        ))}
      </div>
    </>
  );
}
