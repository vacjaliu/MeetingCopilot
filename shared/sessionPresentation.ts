import type { StoredSession } from './protocol';

/** Deterministic first-question title; deliberately makes no model/API call. */
export function deriveConversationTitle(text: string, fallback: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return fallback;
  return normalized.length > 14 ? `${normalized.slice(0, 14)}…` : normalized;
}

/** Stable, compact label used by the custom conversation list. */
export function conversationListLabel(session: Pick<StoredSession, 'createdAt' | 'name'>, locale: string): string {
  const stamp = new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(session.createdAt));
  return `${stamp} · ${session.name}`;
}
