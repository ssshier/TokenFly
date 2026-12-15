import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { palettes } from '../../packages/theme/src/palette.ts';
import { iconSvg } from '../../packages/theme/src/icon.ts';

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const mode of ['light', 'dark'] as const) {
  const colors = palettes[mode];
  test(mode + ' theme keeps small text legible on its intended surfaces', () => {
    for (const [foreground, background] of [
      ['ink', 'surface'], ['userBubbleText', 'userBubble'], ['sidebarText', 'sidebar'], ['muted', 'sidebar'], ['muted', 'codeSurface'],
      ['accentText', 'accentSoft'], ['skillText', 'skillSoft'], ['diffAddedText', 'diffAddedBg'],
      ['diffRemovedText', 'diffRemovedBg'], ['errorText', 'errorSurface'], ['statusWarning', 'warningSurface'],
    ] as const) {
      const a = luminance(colors[foreground]);
      const b = luminance(colors[background]);
      const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(contrast >= 4.5, foreground + ' on ' + background + ': ' + contrast);
    }
  });

  test(mode + ' desktop, Android and relay colors stay aligned', () => {
    const read = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
    const name = 'tokenfly-icon' + (mode === 'dark' ? '-dark' : '') + '.svg';
    assert.equal(read('assets/' + name), iconSvg(mode));
    assert.equal(read('apps/desktop/src/renderer/assets/' + name), iconSvg(mode));
    const res = 'android/app/src/main/res/values' + (mode === 'dark' ? '-night' : '');
    const icon = read(res + '/icon_colors.xml');
    assert.ok(icon.includes(`<color name="window_background">${colors.surface}</color>`));
    assert.ok(icon.includes(`<color name="launcher_background">${palettes.light.surface}</color>`));
    assert.ok(icon.includes(`<color name="launcher_accent">${palettes.light.accent}</color>`));
    assert.ok(icon.includes(`<color name="launcher_skill">${palettes.light.skill}</color>`));
    const kotlin = read('android/app/src/main/java/com/tokenfly/app/TokenFlyPalette.kt')
      .split('isDark = ' + (mode === 'dark') + ',')[1].split('\n)')[0];
    for (const color of [colors.ink, colors.surface, colors.accent, colors.diffAdded, colors.diffRemoved, colors.skill, colors.userBubble, colors.userBubbleText]) {
      assert.ok(kotlin.includes('0xFF' + color.slice(1).toUpperCase()), 'Run npm run theme:generate');
    }
  });
}
