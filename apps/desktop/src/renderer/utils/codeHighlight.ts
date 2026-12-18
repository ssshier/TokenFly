import { codeToHtml, type ThemeRegistration } from 'shiki';
import { palettes, type Variant } from '../../../../../packages/theme/src/palette';

const MAX_HIGHLIGHT_CHARS = 150_000;
const MAX_CACHE_CHARS = 40_000;
const MAX_CACHE_ENTRIES = 300;
const highlightCache = new Map<string, string>();

// Align token roles with the Android Markdown renderer.
function codeTheme(mode: Variant): ThemeRegistration {
  const p = palettes[mode];
  return {
    name: 'tokenfly-codex-' + mode,
    type: mode,
    colors: { 'editor.background': p.codeSurface, 'editor.foreground': p.ink },
    tokenColors: [
      { scope: ['keyword', 'storage', 'constant.language'], settings: { foreground: p.skillText } },
      { scope: ['entity.name', 'support', 'variable.function'], settings: { foreground: p.accentText } },
      { scope: ['constant.numeric', 'entity.other.attribute-name'], settings: { foreground: p.codeNumber } },
      { scope: ['string', 'markup.inserted'], settings: { foreground: p.diffAddedText } },
      { scope: 'markup.deleted', settings: { foreground: p.diffRemovedText } },
      { scope: 'comment', settings: { foreground: p.muted, fontStyle: 'italic' } },
    ],
  };
}

const codeThemes = { light: codeTheme('light'), dark: codeTheme('dark') };

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  psm1: 'powershell',
  cmd: 'bat',
  yml: 'yaml',
  py: 'python',
  pyw: 'python',
  kt: 'kotlin',
  kts: 'kotlin',
  rs: 'rust',
  md: 'markdown',
  markdown: 'markdown',
  rb: 'ruby',
  gemspec: 'ruby',
  cs: 'csharp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  h: 'c',
  m: 'objective-c',
  mm: 'objective-cpp',
  objc: 'objective-c',
  htm: 'html',
  svg: 'xml',
  plist: 'xml',
  gradle: 'groovy',
  mysql: 'sql',
  pgsql: 'sql',
  postgres: 'sql',
  sqlite: 'sql',
  ddl: 'sql',
  dml: 'sql',
  pb: 'proto',
  tf: 'terraform',
  tfvars: 'terraform',
  mk: 'makefile',
  gql: 'graphql',
  ex: 'elixir',
  exs: 'elixir',
  erl: 'erlang',
  hrl: 'erlang',
  hs: 'haskell',
  clj: 'clojure',
  cljs: 'clojure',
  cljc: 'clojure',
  pl: 'perl',
  pm: 'perl',
  env: 'dotenv',
  conf: 'ini',
  cfg: 'ini',
  editorconfig: 'ini',
  npmrc: 'ini',
  patch: 'diff',
  sol: 'solidity',
  tex: 'latex',
  vim: 'viml',
  docker: 'dockerfile',
};

const EXACT_FILENAME_LANGUAGES: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  'cmakelists.txt': 'cmake',
  jenkinsfile: 'groovy',
  vagrantfile: 'ruby',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  brewfile: 'ruby',
  'cargo.lock': 'toml',
  'tsconfig.json': 'jsonc',
  'jsconfig.json': 'jsonc',
  '.env': 'dotenv',
  '.bashrc': 'bash',
  '.bash_profile': 'bash',
  '.zshrc': 'bash',
  '.zprofile': 'bash',
  '.profile': 'bash',
  '.editorconfig': 'ini',
  '.npmrc': 'ini',
  '.eslintrc': 'json',
  '.prettierrc': 'json',
  '.babelrc': 'json',
  'nginx.conf': 'nginx',
};

const SUPPORTED_EXTENSIONS = new Set([
  'typescript', 'tsx', 'javascript', 'jsx', 'json', 'jsonc', 'json5',
  'yaml', 'toml', 'ini', 'properties', 'xml', 'html', 'css', 'scss', 'sass', 'less',
  'markdown', 'mdx', 'sql', 'plsql', 'bash', 'powershell', 'bat',
  'python', 'go', 'rust', 'java', 'kotlin', 'scala', 'groovy',
  'c', 'cpp', 'csharp', 'objective-c', 'objective-cpp', 'swift', 'dart', 'php', 'ruby', 'perl', 'lua', 'r', 'zig', 'nix',
  'elixir', 'erlang', 'haskell', 'clojure',
  'vue', 'svelte', 'astro', 'graphql', 'prisma', 'proto', 'protobuf',
  'dockerfile', 'makefile', 'cmake', 'hcl', 'terraform', 'nginx',
  'diff', 'dotenv', 'solidity', 'glsl', 'wgsl', 'latex', 'viml', 'csv', 'awk', 'http',
]);

export function normalizeLanguage(rawLang: string): string {
  const lower = rawLang.trim().toLowerCase();
  if (!lower || lower === 'txt' || lower === 'plaintext') return 'text';
  return LANGUAGE_ALIASES[lower] ?? lower;
}

export function detectLanguageFromPath(filePath: string): string {
  const base = (filePath.split(/[\\/]/).at(-1) ?? '').trim().toLowerCase();
  if (!base) return 'text';
  if (base in EXACT_FILENAME_LANGUAGES) return EXACT_FILENAME_LANGUAGES[base]!;
  if (base.startsWith('dockerfile.') || base.endsWith('.dockerfile')) return 'dockerfile';
  if (base.startsWith('.env.')) return 'dotenv';
  if (base.startsWith('tsconfig.') && base.endsWith('.json')) return 'jsonc';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return 'text';
  const normalized = normalizeLanguage(base.slice(dot + 1));
  return SUPPORTED_EXTENSIONS.has(normalized) ? normalized : 'text';
}

export function getCachedHighlight(code: string, rawLang: string): string | null {
  if (code.length > MAX_CACHE_CHARS) return null;
  const lang = normalizeLanguage(rawLang);
  if (lang === 'text') return null;
  return highlightCache.get(`${lang}:${code}`) ?? null;
}

export async function highlightCode(code: string, rawLang: string): Promise<string | null> {
  if (!code || code.length > MAX_HIGHLIGHT_CHARS) return null;
  const lang = normalizeLanguage(rawLang);
  if (lang === 'text') return null;
  const cacheable = code.length <= MAX_CACHE_CHARS;
  const cacheKey = cacheable ? `${lang}:${code}` : '';
  if (cacheable) {
    const cached = highlightCache.get(cacheKey);
    if (cached) return cached;
  }
  try {
    const html = await codeToHtml(code, {
      lang,
      themes: codeThemes,
      defaultColor: false,
    });
    if (cacheable) {
      if (highlightCache.size >= MAX_CACHE_ENTRIES) {
        const first = highlightCache.keys().next().value;
        if (first) highlightCache.delete(first);
      }
      highlightCache.set(cacheKey, html);
    }
    return html;
  } catch {
    return null;
  }
}
