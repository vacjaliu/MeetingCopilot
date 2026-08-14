import { describe, expect, it } from 'vitest';
import { conversationListLabel, deriveConversationTitle } from '../shared/sessionPresentation';
import {
  RECORDING_CONTROL_TEXT,
  capturePrimaryLabel,
  recordingNoticeForPhase,
  recordingPrimaryLabel,
} from '../shared/recordingPresentation';
import { ANSWER_FONT_SIZE_PX, answerFontSize } from '../shared/typography';

describe('conversation presentation', () => {
  it('shows date and time before the persisted title', () => {
    const label = conversationListLabel({ createdAt: new Date(2026, 7, 6, 14, 32).getTime(), name: '系统音频采集方案' }, 'zh-CN');
    expect(label).toMatch(/08[\/-]06.*14:32.*· 系统音频采集方案/);
  });

  it('derives a compact title locally from the first substantive question', () => {
    expect(deriveConversationTitle('  请   介绍一下你的系统音频采集方案  ', '新会话')).toBe('请 介绍一下你的系统音频采集…');
    expect(deriveConversationTitle('   ', '新会话')).toBe('新会话');
  });

  it('maps every recording state and the exact pause/stop tooltips', () => {
    expect((['idle', 'starting', 'recording', 'paused'] as const).map((state) => recordingPrimaryLabel(state, 'zh'))).toEqual([
      '开始录制', '启动中', '录制中', '继续录制',
    ]);
    expect(RECORDING_CONTROL_TEXT.zh.pauseTitle).toBe('暂停录制不会触发结束后的自定义动作。');
    expect(RECORDING_CONTROL_TEXT.zh.stopTitle).toBe('停止录制，触发结束后的自定义动作。');
    expect(capturePrimaryLabel('idle', 'zh', false)).toBe('开始监听');
    expect(capturePrimaryLabel('recording', 'en', false)).toBe('Listening');
  });

  it('clears the draining notice after pause/stop finalization settles', () => {
    expect(recordingNoticeForPhase('draining')).toBe('等待最终转写…');
    expect(recordingNoticeForPhase('settled')).toBeNull();
    expect(recordingNoticeForPhase('hook')).toBe('Codex 处理中…');
  });

  it('keeps the default answer body aligned with the 13px transcript body', () => {
    expect(ANSWER_FONT_SIZE_PX).toEqual({ small: 12, medium: 13, large: 15 });
    expect(answerFontSize(undefined)).toBe('13px');
    expect(answerFontSize('small')).toBe('12px');
    expect(answerFontSize('large')).toBe('15px');
  });
});
