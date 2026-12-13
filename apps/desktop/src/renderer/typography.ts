import { useLayoutEffect, useState } from 'react';

const key = 'tokenfly.desktop.typography';
export const defaultFonts = { ui: '', code: '', uiSize: 13.5, codeSize: 12 };
export type Typography = typeof defaultFonts;
export const sizes = [11, 12, 13, 13.5, 14, 15, 16, 17, 18, 19, 20];

function loadFonts(): Typography {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    return {
      ui: typeof saved.ui === 'string' ? saved.ui.slice(0, 80) : '',
      code: typeof saved.code === 'string' ? saved.code.slice(0, 80) : '',
      uiSize: sizes.includes(saved.uiSize) ? saved.uiSize : defaultFonts.uiSize,
      codeSize: sizes.includes(saved.codeSize) ? saved.codeSize : defaultFonts.codeSize,
    };
  } catch {
    return defaultFonts;
  }
}

function stack(name: string, fallback: string) {
  return name.trim() ? JSON.stringify(name.trim()) + ', ' + fallback : fallback;
}

export function useTypography() {
  const [fonts, setFonts] = useState(loadFonts);
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    style.setProperty('--font-sans', stack(fonts.ui, 'system-ui, sans-serif'));
    style.setProperty('--font-mono', stack(fonts.code, 'ui-monospace, monospace'));
    style.setProperty('--ui-size', fonts.uiSize + 'px');
    style.setProperty('--code-size', fonts.codeSize + 'px');
    try {
      localStorage.setItem(key, JSON.stringify(fonts));
    } catch {
      // Preferences still apply for this window when storage is unavailable.
    }
  }, [fonts]);
  return [fonts, setFonts] as const;
}
