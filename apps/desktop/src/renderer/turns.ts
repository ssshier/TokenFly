import { t, type MessageKey, type ResolvedLocale } from './i18n';
import type { SessionDetail, TimelineItem } from './types';

type TimelineBlock =
  | { type: 'item'; item: TimelineItem }
  | { type: 'tools'; id: string; items: TimelineItem[]; durationMs?: number };

export function groupTimeline(items: TimelineItem[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let cursor = 0;
  const appendUntil = (end: number) => {
    for (; cursor < end; cursor++) {
      const item = items[cursor];
      if (item.kind !== 'tool' && item.kind !== 'thought') {
        blocks.push({ type: 'item', item });
        continue;
      }
      const prev = blocks.at(-1);
      if (prev?.type === 'tools' && prev.durationMs === undefined) prev.items.push(item);
      else blocks.push({ type: 'tools', id: item.id, items: [item] });
    }
  };
  items.forEach((end, index) => {
    if (end.code !== 'turn.end') return;
    const durationMs = Number(end.params?.durationMs);
    const prompt = Number(end.params?.promptSequence);
    const answer = Number(end.params?.answerSequence);
    if (!(Number.isSafeInteger(durationMs) && durationMs >= 0 && prompt > 0 && prompt < answer && answer <= end.sequence)) return;
    // The prompt or the first steps may be outside the loaded history page.
    let start = index;
    while (start > cursor && items[start - 1].sequence > prompt && items[start - 1].kind !== 'user') start--;
    appendUntil(start);
    while (cursor < index && items[cursor].sequence < answer) cursor++;
    blocks.push({ type: 'tools', id: end.id, items: items.slice(start, cursor), durationMs });
    appendUntil(index);
    cursor++; // The duration replaces the success notice.
  });
  appendUntil(items.length);
  return blocks;
}

export function turnLabel(locale: ResolvedLocale, ms: number) {
  if (ms < 1000) return t(locale, 'turnUnderSecond');
  const seconds = Math.floor(ms / 1000);
  const duration = [
    seconds >= 3600 && t(locale, 'turnHour', { n: Math.floor(seconds / 3600) }),
    seconds >= 60 && t(locale, 'turnMinute', { n: Math.floor(seconds / 60) % 60 }),
    t(locale, 'turnSecond', { n: seconds % 60 }),
  ].filter(Boolean).join(' ');
  return t(locale, 'turnDuration', { duration });
}

export function turnActivity(session: SessionDetail): MessageKey | null {
  switch (session.status) {
    case 'dispatching': return 'statusDispatching';
    case 'waiting_approval': return 'statusWaitingApproval';
    case 'cancelling': return 'statusCancelling';
    case 'running': {
      const last = session.timeline.at(-1);
      if (last?.kind === 'thought') return 'turnThinking';
      if (last?.kind === 'tool' && !['completed', 'failed', 'cancelled'].includes(last.params?.status ?? '')) return 'turnTool';
      return 'turnWorking';
    }
    default: return null;
  }
}

const stopLabels: Record<string, MessageKey> = {
  'turn.cancelled': 'turnCancelled',
  'turn.max_tokens': 'turnMaxTokens',
  'turn.max_turn_requests': 'turnMaxRequests',
  'turn.refusal': 'turnRefusal',
  'turn.error': 'turnError',
};

export function noticeText(locale: ResolvedLocale, item: TimelineItem) {
  const key = item.code && stopLabels[item.code];
  return key ? t(locale, key) : item.text;
}
