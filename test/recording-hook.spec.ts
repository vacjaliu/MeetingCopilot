import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECORDING_HOOK_PROMPT,
  expandRecordingHookPrompt,
  recordingHookPaths,
} from '../shared/recordingHook';

describe('recording hook prompt', () => {
  it('expands only the documented literal variables', () => {
    const context = {
      sessionName: '产品会议',
      recordingDir: '/tmp/archive',
      startedAt: Date.parse('2026-08-06T01:00:00.000Z'),
      endedAt: Date.parse('2026-08-06T02:00:00.000Z'),
    };
    const result = expandRecordingHookPrompt(
      '{{sessionName}}|{{recordingDir}}|{{transcriptPath}}|{{manifestPath}}|{{startedAt}}|{{endedAt}}|{{unknown}}',
      context,
    );
    expect(result).toContain('产品会议|/tmp/archive|/tmp/archive/transcript.md|/tmp/archive/manifest.json');
    expect(result).toContain('2026-08-06T01:00:00.000Z|2026-08-06T02:00:00.000Z|{{unknown}}');
  });

  it('derives final archive paths deterministically', () => {
    expect(recordingHookPaths('/tmp/run')).toEqual({
      transcriptPath: '/tmp/run/transcript.md',
      manifestPath: '/tmp/run/manifest.json',
    });
  });

  it('expands the default meeting-minutes prompt to the final transcript path', () => {
    const result = expandRecordingHookPrompt(DEFAULT_RECORDING_HOOK_PROMPT, {
      sessionName: '周会',
      recordingDir: '/tmp/default-hook-run',
      startedAt: 1,
      endedAt: 2,
    });
    expect(result).toBe(
      '请你使用会议纪要整理的Skill 整理 录音脚本对应的会议纪要：/tmp/default-hook-run/transcript.md。 整理完成后调用学城 Skill 写到我的空间里面，然后将学城链接通过大象 skill 发送给我。',
    );
    expect(result).not.toContain('{{transcriptPath}}');
  });
});
