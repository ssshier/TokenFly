// TokenFly's Codex light (45) and dark (60) palettes. Keep semantic colors
// intact for icons and markers, with separate shades for small text.
export const light = {
  surface: '#ffffff', ink: '#1a1c1f', accent: '#3a83f7',
  diffAdded: '#00a240', diffRemoved: '#ba2623', skill: '#924ff7',
  sidebar: '#fbfbfb', sidebarText: '#47484b', divider: '#ededed',
  raisedSurface: '#ffffff', dialogSurface: '#ffffff',
  activitySurface: '#f7f7f8', codeSurface: '#f7f7f8', subtle: '#f1f1f2',
  hover: '#ececee', active: '#e6e6e8', border: '#e6e6e7', borderStrong: '#d1d2d4',
  inkSoft: '#393b3f', muted: '#65676b', faint: '#8a8c91',
  accentText: '#195fbf', accentSoft: '#eaf2ff', skillText: '#7331cb', skillSoft: '#f2ebff',
  userBubble: '#e8f3fe', userBubbleText: '#0c264a',
  statusWarning: '#995300', warningSurface: '#fff6e6', warningBorder: '#f4d49b',
  errorSurface: '#fff0ef', errorBorder: '#efc5c2', errorText: '#ac211e',
  diffAddedBg: '#e8f8ee', diffAddedText: '#087133', diffRemovedBg: '#fceeed', diffRemovedText: '#ba2623',
  codeNumber: '#995300',
};

export const dark: typeof light = {
  surface: '#181818', ink: '#ffffff', accent: '#3a83f7',
  diffAdded: '#40c977', diffRemoved: '#fa423e', skill: '#ad7bf9',
  sidebar: '#1e1e1e', sidebarText: '#d2d2d2', divider: '#2b2b2b',
  raisedSurface: '#242424', dialogSurface: '#282828',
  activitySurface: '#212121', codeSurface: '#202020', subtle: '#303030',
  hover: '#353535', active: '#3b3b3b', border: '#393939', borderStrong: '#505050',
  inkSoft: '#e0e0e0', muted: '#b0b0b0', faint: '#929292',
  accentText: '#8bbaff', accentSoft: '#203454', skillText: '#c59aff', skillSoft: '#36284d',
  userBubble: '#183e76', userBubbleText: '#f6fafe',
  statusWarning: '#ffbf69', warningSurface: '#392b1a', warningBorder: '#765226',
  errorSurface: '#3c2020', errorBorder: '#783736', errorText: '#ff9693',
  diffAddedBg: '#162f20', diffAddedText: '#65d994', diffRemovedBg: '#3c2020', diffRemovedText: '#ff9693',
  codeNumber: '#ffbf69',
};

export const palettes = { light, dark };
export type Variant = keyof typeof palettes;

export const themeCss = Object.entries(palettes).map(([mode, colors]) => {
  const rules = Object.entries(colors).map(([name, value]) =>
    '  --' + name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()) + ': ' + value + ';');
  const selector = mode === 'light' ? ':root' : ':root[data-theme="dark"]';
  return [selector + ' {', '  color-scheme: ' + mode + ';', ...rules, '}'].join('\n');
}).join('\n');
