import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AgentSkill } from '../agent-skills.ts';

const exec = promisify(execFile);

export async function checkBinaryVersion(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string | null> {
  try {
    const isWin = process.platform === 'win32';
    const { stdout } = await exec(command, args, {
      timeout: 5_000,
      env: env ?? process.env,
      shell: isWin && !command.toLowerCase().endsWith('.exe'),
      windowsHide: isWin,
    });
    return stdout.trim().split(/\r?\n/)[0] || 'available';
  } catch {
    return null;
  }
}

export function checkPackageResolvable(specifier: string): string | null {
  try {
    return fileURLToPath(import.meta.resolve(specifier));
  } catch {
    return null;
  }
}

export function extractPrefixedAcpSkills(
  commands: unknown,
  options: { prefix: string; invocationPrefix: string },
): AgentSkill[] {
  const skills = new Map<string, AgentSkill>();
  if (!Array.isArray(commands)) return [];
  for (const command of commands) {
    if (typeof command?.name !== 'string') continue;
    const raw = command.name.replace(/^\//, '');
    if (!raw.startsWith(options.prefix)) continue;
    const name = raw.slice(options.prefix.length);
    if (!name || name.length > 160 || /[\s\p{C}]/u.test(name) || skills.has(name)) continue;
    const description = typeof command.description === 'string'
      ? command.description.replace(/\s+/g, ' ').trim().slice(0, 500)
      : '';
    skills.set(name, {
      name,
      invocation: `${options.invocationPrefix}${raw}`,
      description,
    });
    if (skills.size >= 512) break;
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function extractMarkdownDescription(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('---')) {
    const endIdx = trimmed.indexOf('\n---', 3);
    if (endIdx > 0) {
      const frontmatter = trimmed.slice(3, endIdx);
      const descMatch = /^description\s*:\s*(.+)$/im.exec(frontmatter);
      if (descMatch) {
        return descMatch[1].trim().replace(/^(['"])(.*)\1$/, '$2').slice(0, 500);
      }
    }
  }
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === '---' || line.startsWith('#')) continue;
    return line.replace(/\s+/g, ' ').slice(0, 500);
  }
  return '';
}

// Scans .claude/commands/*.md and .claude/skills/<name>/SKILL.md directories for slash commands.
export function scanClaudeSkillDirs(dirs: readonly string[]): AgentSkill[] {
  const skills = new Map<string, AgentSkill>();
  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (skills.size >= 512) break;
      const fullPath = join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const name = entry.name.slice(0, -3).trim();
        if (!name || name.length > 160 || /[\s\p{C}]/u.test(name) || skills.has(name)) continue;
        let description = '';
        try {
          if (statSync(fullPath).size <= 64 * 1024) {
            description = extractMarkdownDescription(readFileSync(fullPath, 'utf8'));
          }
        } catch {
          // Ignore unreadable skill file.
        }
        skills.set(name, { name, invocation: `/${name}`, description });
      } else if (entry.isDirectory()) {
        const skillMd = join(fullPath, 'SKILL.md');
        if (!existsSync(skillMd)) continue;
        const name = entry.name.trim();
        if (!name || name.length > 160 || /[\s\p{C}]/u.test(name) || skills.has(name)) continue;
        let description = '';
        try {
          if (statSync(skillMd).size <= 64 * 1024) {
            description = extractMarkdownDescription(readFileSync(skillMd, 'utf8'));
          }
        } catch {
          // Ignore unreadable skill file.
        }
        skills.set(name, { name, invocation: `/${name}`, description });
      }
    }
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}
