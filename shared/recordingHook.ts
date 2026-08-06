import { join } from 'path';

export const DEFAULT_RECORDING_HOOK_PROMPT =
  '请你使用会议纪要整理的Skill 整理 录音脚本对应的会议纪要：{{transcriptPath}}。 整理完成后调用学城 Skill 写到我的空间里面，然后将学城链接通过大象 skill 发送给我。';

export interface RecordingHookTemplateContext {
  sessionName: string;
  recordingDir: string;
  startedAt: number;
  endedAt: number;
}

export function recordingHookPaths(recordingDir: string): {
  transcriptPath: string;
  manifestPath: string;
} {
  return {
    transcriptPath: join(recordingDir, 'transcript.md'),
    manifestPath: join(recordingDir, 'manifest.json'),
  };
}

/** Literal template expansion only. The result is a Codex user message, never a shell command. */
export function expandRecordingHookPrompt(
  template: string,
  context: RecordingHookTemplateContext,
): string {
  const paths = recordingHookPaths(context.recordingDir);
  const values: Record<string, string> = {
    sessionName: context.sessionName,
    recordingDir: context.recordingDir,
    transcriptPath: paths.transcriptPath,
    manifestPath: paths.manifestPath,
    startedAt: new Date(context.startedAt).toISOString(),
    endedAt: new Date(context.endedAt).toISOString(),
  };
  return template.replace(/\{\{(sessionName|recordingDir|transcriptPath|manifestPath|startedAt|endedAt)\}\}/g, (_, key: string) => values[key]);
}
