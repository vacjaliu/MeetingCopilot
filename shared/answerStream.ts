import type { LlmEvent, SessionsFile, StoredSession } from './protocol';

export type AnswerContentEvent = Exclude<LlmEvent, { kind: 'thread' }>;

/** Pure renderer reducer: a request id owns one turn, regardless of the visible conversation. */
export function applyAnswerEvent(
  sessions: StoredSession[],
  event: AnswerContentEvent,
): StoredSession[] {
  let changed = false;
  const next = sessions.map((session) => {
    let sessionChanged = false;
    const turns = session.turns.map((turn) => {
      if (turn.id !== event.requestId || turn.status !== 'streaming') return turn;
      sessionChanged = true;
      changed = true;
      if (event.kind === 'progress') return { ...turn, thinking: (turn.thinking ?? '') + event.text };
      if (event.kind === 'delta') return { ...turn, text: turn.text + event.text };
      if (event.kind === 'done') {
        return { ...turn, text: event.text || turn.text, status: 'done' as const, error: undefined };
      }
      if (event.kind === 'cancelled') {
        return { ...turn, status: 'done' as const, error: undefined };
      }
      if (event.kind === 'error') {
        return { ...turn, status: 'error' as const, error: event.message };
      }
      return turn;
    });
    return sessionChanged ? { ...session, turns } : session;
  });
  return changed ? next : sessions;
}

export function answerEventIsTerminal(event: LlmEvent): boolean {
  return event.kind === 'done' || event.kind === 'cancelled' || event.kind === 'error';
}

export function sessionsSnapshot(sessions: StoredSession[], currentId: string): SessionsFile {
  return { sessions, currentId };
}

/** Coalesce live deltas; terminal events set a short force window for immediate disk flush. */
export function sessionPersistDelay(forceUntil: number, now = Date.now()): number {
  return now <= forceUntil ? 0 : 400;
}
