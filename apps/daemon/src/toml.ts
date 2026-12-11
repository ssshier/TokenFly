export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

const BARE_KEY_REGEX = /^[A-Za-z0-9_-]+$/;

function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitKeyPath(raw: string, lineNumber: number): string[] {
  const parts = raw.split('.').map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => !BARE_KEY_REGEX.test(part))) {
    throw new Error(`Invalid TOML key "${raw}" at line ${lineNumber}`);
  }
  return parts;
}

function ensureTable(root: TomlTable, path: string[], lineNumber: number): TomlTable {
  let current: TomlTable = root;
  for (const segment of path) {
    const existing = current[segment];
    if (existing === undefined) {
      const next: TomlTable = {};
      current[segment] = next;
      current = next;
    } else if (typeof existing === 'object' && existing !== null && !Array.isArray(existing)) {
      current = existing;
    } else {
      throw new Error(`TOML key "${path.join('.')}" conflicts with a non-table value at line ${lineNumber}`);
    }
  }
  return current;
}

function parseBasicString(raw: string, lineNumber: number): string {
  let out = '';
  for (let i = 1; i < raw.length - 1; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= raw.length - 1) throw new Error(`Unterminated escape sequence at line ${lineNumber}`);
    const esc = raw[i];
    if (esc === '"') out += '"';
    else if (esc === '\\') out += '\\';
    else if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === 'u') {
      const hex = raw.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error(`Invalid unicode escape at line ${lineNumber}`);
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 4;
    } else {
      throw new Error(`Unsupported escape sequence "\\${esc}" at line ${lineNumber}`);
    }
  }
  return out;
}

function splitTopLevelItems(inner: string, lineNumber: number): string[] {
  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let depth = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '[') {
      depth += 1;
      current += ch;
    } else if (ch === ']') {
      depth -= 1;
      if (depth < 0) throw new Error(`Unexpected "]" in array at line ${lineNumber}`);
      current += ch;
    } else if (ch === ',' && depth === 0) {
      const trimmed = current.trim();
      if (!trimmed) throw new Error(`Empty array element at line ${lineNumber}`);
      items.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote !== null || depth !== 0) {
    throw new Error(`Unterminated array or string at line ${lineNumber}`);
  }
  const trailing = current.trim();
  if (trailing) items.push(trailing);
  return items;
}

function parseValue(raw: string, lineNumber: number): TomlValue {
  const value = raw.trim();
  if (!value) throw new Error(`Missing value at line ${lineNumber}`);
  if (value.startsWith('"')) {
    if (value.length < 2 || !value.endsWith('"')) {
      throw new Error(`Unterminated string at line ${lineNumber}`);
    }
    return parseBasicString(value, lineNumber);
  }
  if (value.startsWith("'")) {
    if (value.length < 2 || !value.endsWith("'")) {
      throw new Error(`Unterminated literal string at line ${lineNumber}`);
    }
    return value.slice(1, -1);
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^[+-]?\d(?:_?\d)*$/.test(value)) {
    const parsed = Number.parseInt(value.replace(/_/g, ''), 10);
    if (!Number.isSafeInteger(parsed)) throw new Error(`Integer out of range at line ${lineNumber}`);
    return parsed;
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelItems(inner, lineNumber).map((item) => parseValue(item, lineNumber));
  }
  throw new Error(`Unsupported TOML value "${value}" at line ${lineNumber}`);
}

function countBracketDelta(text: string): number {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let delta = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') delta += 1;
    else if (ch === ']') delta -= 1;
  }
  return delta;
}

/**
 * Minimal, strict TOML parser covering TokenFly's `config.toml` needs:
 * tables, dotted keys, basic/literal strings, integers, booleans, and (multi-line) arrays.
 */
export function parseToml(source: string): TomlTable {
  const root: TomlTable = {};
  let activeTable: TomlTable = root;
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const cleaned = stripInlineComment(lines[index]).trim();
    if (!cleaned) continue;

    if (cleaned.startsWith('[')) {
      if (!cleaned.endsWith(']') || cleaned.startsWith('[[')) {
        throw new Error(`Invalid TOML table header at line ${lineNumber}`);
      }
      const header = cleaned.slice(1, -1).trim();
      activeTable = ensureTable(root, splitKeyPath(header, lineNumber), lineNumber);
      continue;
    }

    const eqIndex = cleaned.indexOf('=');
    if (eqIndex <= 0) {
      throw new Error(`Expected "key = value" at line ${lineNumber}`);
    }
    const keyPath = splitKeyPath(cleaned.slice(0, eqIndex).trim(), lineNumber);
    let valueExpr = cleaned.slice(eqIndex + 1).trim();

    // Support multi-line arrays by joining subsequent lines until brackets balance.
    let bracketDepth = countBracketDelta(valueExpr);
    while (bracketDepth > 0) {
      index += 1;
      if (index >= lines.length) {
        throw new Error(`Unterminated array starting at line ${lineNumber}`);
      }
      const nextPart = stripInlineComment(lines[index]).trim();
      if (!nextPart) continue;
      valueExpr = `${valueExpr} ${nextPart}`;
      bracketDepth += countBracketDelta(nextPart);
    }

    const targetTable = keyPath.length > 1
      ? ensureTable(activeTable, keyPath.slice(0, -1), lineNumber)
      : activeTable;
    const leafKey = keyPath[keyPath.length - 1];
    if (Object.hasOwn(targetTable, leafKey)) {
      throw new Error(`Duplicate TOML key "${keyPath.join('.')}" at line ${lineNumber}`);
    }
    targetTable[leafKey] = parseValue(valueExpr, lineNumber);
  }

  return root;
}
