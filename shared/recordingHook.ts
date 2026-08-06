import { join } from 'path';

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
