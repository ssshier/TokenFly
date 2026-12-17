export const HISTORY_PAGE_VISIBLE_LIMIT = 5;
export const MAX_HISTORY_CONTINUATION_PAGES = 8;
export const MAX_HISTORY_TOOL_ONLY_PAGES = 40;
export const MAX_HISTORY_CONTINUATION_BYTES = 2 * 1024 * 1024;
export const MAX_HISTORY_TOOL_ONLY_BYTES = 16 * 1024 * 1024;

export interface HistoryTimelineItem {
  id: string;
  sequence: number;
  kind: 'user' | 'assistant' | 'thought' | 'tool' | 'notice';
  text: string;
  code?: string;
}

export interface HistoryPageSlice<T extends HistoryTimelineItem> {
  items: T[];
  hasMoreOlder: boolean;
  oldestSequence: number;
}

export interface HistoryBatchResult<T extends HistoryTimelineItem> {
  items: T[];
  hasMoreOlder: boolean;
  oldestSequence: number;
  visibleCount: number;
  pagesFetched: number;
  aborted: boolean;
}

const utf8Encoder = new TextEncoder();

export function isVisibleHistoryItem(item: Pick<HistoryTimelineItem, 'kind' | 'code'>): boolean {
  return item.kind !== 'tool' && item.kind !== 'thought' && item.code !== 'turn.end';
}

export async function loadEarlierHistoryBatch<T extends HistoryTimelineItem>(params: {
  beforeSequence: number;
  targetVisible?: number;
  maxPages?: number;
  maxToolOnlyPages?: number;
  maxBytes?: number;
  maxToolOnlyBytes?: number;
  fetchPage: (beforeSequence: number, limit: number) => Promise<HistoryPageSlice<T>>;
  shouldContinue?: () => boolean;
  onPage?: (page: { items: T[]; hasMoreOlder: boolean; oldestSequence: number; visibleCount: number }) => void;
}): Promise<HistoryBatchResult<T>> {
  const targetVisible = Math.max(1, params.targetVisible ?? HISTORY_PAGE_VISIBLE_LIMIT);
  const maxPages = Math.max(1, params.maxPages ?? MAX_HISTORY_CONTINUATION_PAGES);
  const maxToolOnlyPages = Math.max(maxPages, params.maxToolOnlyPages ?? MAX_HISTORY_TOOL_ONLY_PAGES);
  const maxBytes = Math.max(1, params.maxBytes ?? MAX_HISTORY_CONTINUATION_BYTES);
  const maxToolOnlyBytes = Math.max(maxBytes, params.maxToolOnlyBytes ?? MAX_HISTORY_TOOL_ONLY_BYTES);

  const chunks: T[][] = [];
  const seenIds = new Set<string>();
  let cursor = params.beforeSequence;
  let oldestSequence = 0;
  let hasMoreOlder = true;
  let visibleCount = 0;
  let totalBytes = 0;
  let pagesFetched = 0;

  while (hasMoreOlder && cursor > 0) {
    if (params.shouldContinue && !params.shouldContinue()) {
      return {
        items: chunks.reverse().flat(),
        hasMoreOlder,
        oldestSequence,
        visibleCount,
        pagesFetched,
        aborted: true,
      };
    }

    const remainingVisible = Math.max(1, targetVisible - visibleCount);
    const page = await params.fetchPage(cursor, remainingVisible);
    pagesFetched += 1;

    if (params.shouldContinue && !params.shouldContinue()) {
      return {
        items: chunks.reverse().flat(),
        hasMoreOlder,
        oldestSequence,
        visibleCount,
        pagesFetched,
        aborted: true,
      };
    }

    const uniqueItems: T[] = [];
    for (const item of page.items) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      uniqueItems.push(item);
      totalBytes += utf8Encoder.encode(item.text).byteLength + 128;
      if (isVisibleHistoryItem(item)) visibleCount += 1;
    }

    const rawNextCursor = page.oldestSequence > 0 ? page.oldestSequence : (uniqueItems[0]?.sequence ?? 0);
    const advanced = rawNextCursor > 0 && rawNextCursor < cursor;

    if (uniqueItems.length > 0 && advanced) {
      chunks.push(uniqueItems);
      oldestSequence = rawNextCursor;
      cursor = rawNextCursor;
      hasMoreOlder = Boolean(page.hasMoreOlder);
      params.onPage?.({
        items: uniqueItems,
        hasMoreOlder,
        oldestSequence,
        visibleCount,
      });
    } else if (uniqueItems.length > 0) {
      chunks.push(uniqueItems);
      if (oldestSequence === 0 && rawNextCursor > 0) oldestSequence = rawNextCursor;
      hasMoreOlder = false;
      params.onPage?.({
        items: uniqueItems,
        hasMoreOlder,
        oldestSequence,
        visibleCount,
      });
      break;
    } else if (advanced && page.hasMoreOlder) {
      cursor = rawNextCursor;
      hasMoreOlder = true;
    } else {
      hasMoreOlder = false;
      break;
    }

    if (!hasMoreOlder || visibleCount >= targetVisible) break;
    const pageCap = visibleCount === 0 ? maxToolOnlyPages : maxPages;
    const byteCap = visibleCount === 0 ? maxToolOnlyBytes : maxBytes;
    if (pagesFetched >= pageCap || totalBytes >= byteCap) break;
  }

  return {
    items: chunks.reverse().flat(),
    hasMoreOlder,
    oldestSequence,
    visibleCount,
    pagesFetched,
    aborted: false,
  };
}
