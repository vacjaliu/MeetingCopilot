import { describe, expect, it } from 'vitest';
import { answerTurnLabel, shouldAutoAnswer } from '../shared/answerOrigin';

describe('answer origin', () => {
  it('preserves configured labels for both me and them answer cards', () => {
    expect(answerTurnLabel('你怎么看？', {
      speaker: 'me',
      source: { kind: 'microphone', inputId: 'local', label: '我' },
    })).toBe('我：你怎么看？');
    expect(answerTurnLabel('请介绍项目', {
      speaker: 'them',
      source: { kind: 'application', inputId: 'chrome', label: 'Chrome' },
    })).toBe('Chrome：请介绍项目');
  });

  it('uses the same question gate for both roles and keeps statements quiet', () => {
    expect(shouldAutoAnswer('你觉得这个方案怎么样？', 'me')).toBe(true);
    expect(shouldAutoAnswer('你觉得这个方案怎么样？', 'them')).toBe(true);
    expect(shouldAutoAnswer('我已经完成这个方案', 'me')).toBe(false);
    expect(shouldAutoAnswer('我们已经完成这个方案', 'them')).toBe(false);
  });
});
