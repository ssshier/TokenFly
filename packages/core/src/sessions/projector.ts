import { createHash } from 'node:crypto';
import { rasterMime, type MediaAttachment } from '../media.ts';
import { HISTORY_PAGE_VISIBLE_LIMIT, isVisibleHistoryItem } from '../../../protocol/src/history.ts';
import type { HistoryPageOptions, SessionConfigOption, SessionConfigOptionChoice, SessionView, TimelineItem } from './types.ts';

export const MAX_SYNC_PAGE_BYTES = 256 * 1024;
export const DEFAULT_SYNC_PAGE_SIZE = 50;
export const DEFAULT_HISTORY_PAGE_SIZE = HISTORY_PAGE_VISIBLE_LIMIT;
export const MAX_HISTORY_PAGE_RAW_ITEMS = 500;
export const REPLAY_PENDING_TEXT_LIMIT = 32 * 1024 * 1024;

export { isVisibleHistoryItem };

export function estimateTimelineItemBytes(item: Pick<TimelineItem, 'text'>): number {
  return Buffer.byteLength(item.text, 'utf8') + 128;
}

const INLINE_DATA_IMAGE_RE = /!?\[[^\]]*\]\(data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)\)/gi;
const ATTACHMENT_LABEL_SUFFIX_RE = /(?:^|\n\n)\[附件: [^\n]*\]$/;

export type ExtractedInlineImage = {
  mimeType: string;
  bytes: Buffer;
  sha256: string;
};

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function normalizeImageMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  return lower === 'image/jpg' ? 'image/jpeg' : lower;
}

export function extractInlineDataImages(text: string): { text: string; images: ExtractedInlineImage[] } {
  if (!text.includes('data:image/')) return { text, images: [] };
  const images: ExtractedInlineImage[] = [];
  INLINE_DATA_IMAGE_RE.lastIndex = 0;
  const stripped = text.replace(INLINE_DATA_IMAGE_RE, (full, rawMime: string, rawBase64: string) => {
    const mimeType = normalizeImageMime(rawMime);
    const compact = rawBase64.replace(/\s+/g, '');
    if (!compact || compact.length > 12 * 1024 * 1024) return full;
    const bytes = Buffer.from(compact, 'base64');
    if (bytes.length === 0 || bytes.length > 8 * 1024 * 1024 || rasterMime(bytes) !== mimeType) return full;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    images.push({ mimeType, bytes, sha256 });
    return '';
  });
  if (images.length === 0) return { text, images };
  return { text: stripped.replace(/\n{3,}/g, '\n\n').trim(), images };
}

export function formatTextWithAttachments(text: string, attachments: MediaAttachment[]): string {
  const trimmed = text.trim();
  if (attachments.length === 0) return trimmed;
  if (ATTACHMENT_LABEL_SUFFIX_RE.test(trimmed)) return trimmed;
  const label = `[附件: ${attachments.map((file) => file.name).join(', ')}]`;
  return trimmed ? `${trimmed}\n\n${label}` : label;
}

export function dedupeAttachments(attachments: MediaAttachment[]): MediaAttachment[] {
  const seen = new Set<string>();
  const result: MediaAttachment[] = [];
  for (const file of attachments) {
    if (seen.has(file.sha256)) continue;
    seen.add(file.sha256);
    result.push(file);
  }
  return result;
}

export function turnRange(timeline: TimelineItem[], promptSequence: number, endSequence: number) {
  let answerSequence = endSequence;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const item = timeline[i];
    if (item.sequence <= promptSequence || item.kind === 'user') break;
    if (item.kind === 'assistant') answerSequence = item.sequence;
    else if (answerSequence !== endSequence) break;
  }
  return { promptSequence: String(promptSequence), answerSequence: String(answerSequence) };
}

export function matchesTimedHistory(view: SessionView, replay: SessionView): boolean {
  if (
    view.historyTruncated ||
    replay.historyTruncated ||
    !view.timeline.some((item) => item.code === 'turn.end' && item.params?.durationMs)
  ) {
    return false;
  }
  const message = (item: TimelineItem) => item.kind === 'user' || item.kind === 'assistant';
  const replayText = (item: TimelineItem) => (item.kind === 'tool' && item.params?.status
    ? item.text.slice(0, -` · ${item.params.status}`.length)
    : item.text);
  const hashes = (item: TimelineItem) => item.attachments?.map((file) => file.sha256).join();
  let cursor = 0;
  for (const incoming of replay.timeline) {
    const matches = (item: TimelineItem) => item.kind === incoming.kind &&
      replayText(item) === incoming.text && hashes(item) === hashes(incoming);
    while (cursor < view.timeline.length && !matches(view.timeline[cursor])) {
      if (message(view.timeline[cursor])) return false;
      cursor++;
    }
    if (cursor === view.timeline.length) return false;
    cursor++;
  }
  return replay.timeline.some(message) && !view.timeline.slice(cursor).some(message);
}

function flattenConfigChoices(rawOptions: unknown): SessionConfigOptionChoice[] {
  if (!Array.isArray(rawOptions)) return [];
  const choices: SessionConfigOptionChoice[] = [];
  for (const entry of rawOptions) {
    const obj = asObject(entry);
    if (!obj) continue;
    if (typeof obj.value === 'string' && typeof obj.name === 'string') {
      choices.push({
        value: obj.value,
        name: obj.name,
        ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
      });
    } else if (Array.isArray(obj.options)) {
      choices.push(...flattenConfigChoices(obj.options));
    }
  }
  return choices;
}

export function parseConfigOptions(payload: Record<string, unknown> | undefined): SessionConfigOption[] {
  if (!payload) return [];
  const raw = payload.configOptions;
  if (Array.isArray(raw)) {
    const parsed: SessionConfigOption[] = [];
    for (const item of raw) {
      const obj = asObject(item);
      if (!obj || typeof obj.id !== 'string' || typeof obj.name !== 'string' || typeof obj.currentValue !== 'string') continue;
      const options = flattenConfigChoices(obj.options);
      if (options.length === 0) continue;
      parsed.push({
        id: obj.id,
        name: obj.name,
        ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
        ...(typeof obj.category === 'string' ? { category: obj.category } : {}),
        type: 'select',
        currentValue: obj.currentValue,
        options,
      });
    }
    if (parsed.length > 0) return parsed;
  }

  const synthesized: SessionConfigOption[] = [];
  const models = asObject(payload.models);
  if (models && Array.isArray(models.availableModels) && typeof models.currentModelId === 'string') {
    const options: SessionConfigOptionChoice[] = [];
    for (const m of models.availableModels) {
      const obj = asObject(m);
      if (obj && typeof obj.modelId === 'string' && typeof obj.name === 'string') {
        options.push({
          value: obj.modelId,
          name: obj.name,
          ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
        });
      }
    }
    if (options.length > 0) {
      synthesized.push({
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: models.currentModelId,
        options,
      });
    }
  }
  const modes = asObject(payload.modes);
  if (modes && Array.isArray(modes.availableModes) && typeof modes.currentModeId === 'string') {
    const options: SessionConfigOptionChoice[] = [];
    for (const m of modes.availableModes) {
      const obj = asObject(m);
      if (obj && typeof obj.id === 'string' && typeof obj.name === 'string') {
        options.push({
          value: obj.id,
          name: obj.name,
          ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
        });
      }
    }
    if (options.length > 0) {
      synthesized.push({
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: modes.currentModeId,
        options,
      });
    }
  }
  return synthesized;
}

export function sliceTailWindow(
  items: TimelineItem[],
  maxCount: number,
  maxBytes = MAX_SYNC_PAGE_BYTES,
  options?: HistoryPageOptions,
): { items: TimelineItem[]; hasMoreOlder: boolean; oldestSequence: number } {
  if (items.length === 0) return { items: [], hasMoreOlder: false, oldestSequence: 0 };
  const safeMaxCount = Math.max(maxCount, 1);
  const countVisibleOnly = options?.countVisibleOnly === true;
  const maxRawItems = countVisibleOnly
    ? Math.max(options?.maxRawItems ?? MAX_HISTORY_PAGE_RAW_ITEMS, safeMaxCount)
    : safeMaxCount;
  let bytes = 0;
  let rawCount = 0;
  let counted = 0;
  let start = items.length;
  for (let i = items.length - 1; i >= 0; i--) {
    if (rawCount >= maxRawItems) break;
    const item = items[i];
    const itemBytes = estimateTimelineItemBytes(item);
    if (start < items.length && bytes + itemBytes > maxBytes) break;
    bytes += itemBytes;
    rawCount += 1;
    start = i;
    if (!countVisibleOnly || isVisibleHistoryItem(item)) {
      counted += 1;
      if (counted >= safeMaxCount) break;
    }
  }
  const sliced = items.slice(start);
  return {
    items: sliced,
    hasMoreOlder: start > 0,
    oldestSequence: sliced[0]?.sequence ?? 0,
  };
}
