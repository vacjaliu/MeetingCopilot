import { describe, expect, it } from 'vitest';
import {
  answerEventIsTerminal,
  applyAnswerEvent,
  sessionPersistDelay,
  sessionsSnapshot,
} from '../shared/answerStream';
import type { StoredSession } from '../shared/protocol';

function session(id: string, requestId: string): StoredSession {
  return {
    id,
    name: id,
    createdAt: 1,
    turns: [{ id: requestId, kind: 'free', label: 'question', text: '', status: 'streaming' }],
  };
}

describe('answer stream reducer', () => {
  it('appends ordered deltas only to the request owning conversation', () => {
    const initial = [session('origin', 'req-1'), session('visible', 'req-2')];
    const first = applyAnswerEvent(initial, { requestId: 'req-1', kind: 'delta', text: '先说' });
    const second = applyAnswerEvent(first, { requestId: 'req-1', kind: 'delta', text: '结论' });
    expect(second[0].turns[0]).toMatchObject({ text: '先说结论', status: 'streaming' });
    expect(second[1]).toBe(initial[1]);
  });

  it('keeps Codex progress separate from answer text', () => {
    const initial = [session('s', 'req')];
    const thinking = applyAnswerEvent(initial, { requestId: 'req', kind: 'progress', text: '正在核对资料' });
    const answered = applyAnswerEvent(thinking, { requestId: 'req', kind: 'delta', text: '最终回答' });
    expect(answered[0].turns[0]).toMatchObject({
      thinking: '正在核对资料',
      text: '最终回答',
      status: 'streaming',
    });
    expect(answerEventIsTerminal({ requestId: 'req', kind: 'progress', text: '继续检查' })).toBe(false);
  });

  it('reconciles done text without duplicating streamed content', () => {
    const streamed = applyAnswerEvent([session('s', 'req')], { requestId: 'req', kind: 'delta', text: '完整回答' });
    const done = applyAnswerEvent(streamed, { requestId: 'req', kind: 'done', text: '完整回答' });
    expect(done[0].turns[0]).toMatchObject({ text: '完整回答', status: 'done' });
  });

  it('preserves partial text on cancellation and isolates real errors', () => {
    const initial = [session('a', 'cancel-me'), session('b', 'fail-me')];
    const partial = applyAnswerEvent(initial, { requestId: 'cancel-me', kind: 'delta', text: '已经生成' });
    const cancelled = applyAnswerEvent(partial, { requestId: 'cancel-me', kind: 'cancelled' });
    const lateDone = applyAnswerEvent(cancelled, { requestId: 'cancel-me', kind: 'done', text: '不应覆盖的完整结果' });
    const failed = applyAnswerEvent(lateDone, { requestId: 'fail-me', kind: 'error', message: 'provider failed' });
    expect(failed[0].turns[0]).toMatchObject({ text: '已经生成', status: 'done', error: undefined });
    expect(failed[1].turns[0]).toMatchObject({ text: '', status: 'error', error: 'provider failed' });
  });

  it('identifies persistence flush events and builds a stable snapshot', () => {
    expect(answerEventIsTerminal({ requestId: 'x', kind: 'delta', text: 'x' })).toBe(false);
    expect(answerEventIsTerminal({ requestId: 'x', kind: 'cancelled' })).toBe(true);
    const sessions = [session('s', 'x')];
    expect(sessionsSnapshot(sessions, 's')).toEqual({ sessions, currentId: 's' });
    expect(sessionPersistDelay(1_050, 1_000)).toBe(0);
    expect(sessionPersistDelay(999, 1_000)).toBe(400);
  });
});
