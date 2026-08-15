import { describe, expect, it } from 'vitest';
import {
  assistantAsrEventAction,
  assistantCaptureInputs,
  assistantDefaults,
  assistantRecordingEnabled,
  decideAssistantTurn,
  isAssistantAddressed,
  isSafeBargeInSource,
  isLikelySpeechEcho,
  sanitizeAssistantNames,
  spokenText,
} from '../shared/assistantInteraction';

const base = {
  names: ['小会', '助手', 'MeetingCopilot'],
  voiceSilenceMs: 900,
  mentionSilenceMs: 700,
};

describe('assistant interaction policy', () => {
  it('requires an explicit vocative instead of a mid-sentence mention', () => {
    expect(isAssistantAddressed('小会，你总结一下', base.names)).toBe(true);
    expect(isAssistantAddressed('你怎么看，助手？', base.names)).toBe(true);
    expect(isAssistantAddressed('请问 MeetingCopilot：刚才的结论是什么？', base.names)).toBe(true);
    expect(isAssistantAddressed('这个助手的总结不太准确', base.names)).toBe(false);
    expect(isAssistantAddressed('我们要不要问问助手', base.names)).toBe(false);
  });

  it('answers only microphone speech automatically in voice mode', () => {
    expect(decideAssistantTurn({
      ...base,
      mode: 'voice',
      text: '帮我安排今天的工作',
      speaker: 'me',
      source: { kind: 'microphone' },
    })).toMatchObject({ action: 'answer', delivery: 'auto', waitMs: 900, reason: 'voice-user' });
    expect(decideAssistantTurn({
      ...base,
      mode: 'voice',
      text: '会议里的其他人正在说话',
      speaker: 'them',
      source: { kind: 'application' },
    })).toMatchObject({ action: 'ignore', reason: 'not-directed' });
  });

  it('separates voice and meeting capture/archive policy', () => {
    const assistant = { ...assistantDefaults(), voiceMicrophoneInputId: 'mic-headset' };
    expect(assistant.continuousAnswerEnabled).toBe(false);
    const inputs = [
      { id: 'system', kind: 'system' as const, label: '系统', role: 'them' as const, enabled: true },
      { id: 'mic-default', kind: 'microphone' as const, label: '内建麦克风', role: 'me' as const, enabled: true },
      { id: 'mic-headset', kind: 'microphone' as const, label: '耳机', role: 'me' as const, enabled: true },
      { id: 'disabled', kind: 'application' as const, label: '浏览器', role: 'them' as const, enabled: false },
    ];

    expect(assistantRecordingEnabled(assistant, 'voice')).toBe(false);
    expect(assistantRecordingEnabled(assistant, 'meeting')).toBe(true);
    expect(assistantCaptureInputs(assistant, inputs, 'voice').map((input) => input.id)).toEqual(['mic-headset']);
    expect(assistantCaptureInputs(assistant, inputs, 'meeting').map((input) => input.id)).toEqual(['system', 'mic-default', 'mic-headset']);
    expect(assistantCaptureInputs(assistantDefaults(), inputs.slice(0, 1), 'voice')).toMatchObject([
      { id: 'voice-microphone-default', kind: 'microphone', enabled: true },
    ]);
  });

  it('speaks explicit meeting addresses and keeps general questions as cards', () => {
    expect(decideAssistantTurn({
      ...base,
      mode: 'meeting',
      text: '助手，你怎么看？',
      speaker: 'them',
    })).toMatchObject({ action: 'answer', delivery: 'auto', waitMs: 700 });
    expect(decideAssistantTurn({
      ...base,
      mode: 'meeting',
      text: '大家觉得哪个方案更合适？',
      speaker: 'them',
    })).toMatchObject({ action: 'answer', delivery: 'suggestion', reason: 'meeting-suggestion' });
    expect(decideAssistantTurn({
      ...base,
      mode: 'meeting',
      text: '我们先继续讨论第一个方案',
      speaker: 'them',
    })).toMatchObject({ action: 'ignore' });
  });

  it('allows safe barge-in sources without treating all-system TTS as human speech', () => {
    expect(isSafeBargeInSource('me', { kind: 'microphone' })).toBe(true);
    expect(isSafeBargeInSource('them', { kind: 'application' })).toBe(true);
    expect(isSafeBargeInSource('them', { kind: 'system' })).toBe(false);
    expect(isSafeBargeInSource('me', { kind: 'system' })).toBe(false);
    expect(assistantAsrEventAction({
      kind: 'speech-start', speaker: 'me', source: { kind: 'microphone' }, startedAt: 1,
    }, { playbackActive: true })).toEqual({ bargeIn: false, invalidatePendingAnswer: false });
    expect(assistantAsrEventAction({
      kind: 'partial', speaker: 'me', source: { kind: 'microphone' }, text: '这是新的插话',
    }, { playbackActive: true, recentEcho: false })).toEqual({ bargeIn: true, invalidatePendingAnswer: false });
    expect(assistantAsrEventAction({
      kind: 'partial', speaker: 'me', source: { kind: 'microphone' }, text: '正在播报的内容',
    }, { playbackActive: true, recentEcho: true })).toEqual({ bargeIn: false, invalidatePendingAnswer: false });
    expect(assistantAsrEventAction({
      kind: 'segment', id: 1, text: '真实的新问题', speaker: 'me', source: { kind: 'microphone' },
      audioMs: 500, timings: { speechStartTs: 1, speechEndTs: 2, vadCloseTs: 3, inferStartTs: 4, inferEndTs: 5 },
    }, { playbackActive: true, recentEcho: false })).toEqual({ bargeIn: true, invalidatePendingAnswer: true });
  });

  it('sanitizes names and markdown before speech', () => {
    expect(sanitizeAssistantNames([' 小会 ', '小会', '', 'AI'])).toEqual(['小会', 'AI']);
    expect(spokenText('## 结论\n- **使用** [方案 A](https://example.com)\n```ts\nconst x = 1\n```'))
      .toBe('结论 使用 方案 A 代码内容已显示在屏幕上。');
    expect(isLikelySpeechEcho('我们建议先验证第一个方案', '结论：我们建议先验证第一个方案，再处理迁移。')).toBe(true);
    expect(isLikelySpeechEcho('张三你怎么看这个风险', '结论：我们建议先验证第一个方案，再处理迁移。')).toBe(false);
  });
});
