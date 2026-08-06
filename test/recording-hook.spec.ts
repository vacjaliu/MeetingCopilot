import { describe, expect, it } from 'vitest';
import { expandRecordingHookPrompt, recordingHookPaths } from '../shared/recordingHook';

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
});
