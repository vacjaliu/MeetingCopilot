import { dialog, ipcMain, shell } from 'electron';
import { mkdirSync } from 'fs';
import type { AssistantMode, AudioSourceRef, PcmDestinations, RecordingEvent, RecordingInfo, TranscriptAuditRequest, TranscriptAuditResult } from '../../shared/protocol';
import { assistantCaptureInputs, assistantRecordingEnabled } from '../../shared/assistantInteraction';
import { IPC } from '../../shared/protocol';
import { AppAudioCaptureHost } from '../appAudioCaptureHost';
import type { AsrHost } from '../asrHost';
import type { RecordingArchiveHost } from '../recording/host';
import type { SettingsStore } from '../settings';

export interface CaptureIpcDependencies {
  asr: AsrHost;
  recorder: RecordingArchiveHost;
  settings: SettingsStore;
  defaultRecordingDir: string;
  audioHelperPath: string;
  appAudioLister: AppAudioCaptureHost;
  appAudioCaptures: Map<string, AppAudioCaptureHost>;
  sendRecordingEvent: (event: RecordingEvent) => void;
}

/** Audio capture and archive IPC share one boundary because every PCM frame is fanned out to both. */
export function registerCaptureIpc(deps: CaptureIpcDependencies): void {
  ipcMain.on(IPC.capturePcm, (_event, buffer: ArrayBuffer, captureTs: number, channel: 'them' | 'me', source?: AudioSourceRef, destinations?: PcmDestinations) => {
    const role = channel === 'me' ? 'me' : 'them';
    if (destinations?.recording !== false) deps.recorder.writePcm(role, buffer, captureTs, source, source?.inputId);
    if (destinations?.asr !== false) deps.asr.sendPcm(buffer, captureTs, role, source);
  });
  ipcMain.handle(IPC.audioAppsList, async () => deps.appAudioLister.listApps());
  ipcMain.handle(IPC.appAudioStart, async (_event, input: { inputId: string; bundleId: string; name: string; label: string; role: 'them' | 'me' }) => {
    const previous = deps.appAudioCaptures.get(input.inputId);
    if (previous) await previous.stop();
    const host = new AppAudioCaptureHost(deps.audioHelperPath, (buffer, captureTs, source) => {
      deps.recorder.writePcm(input.role, buffer, captureTs, source, input.inputId);
      deps.asr.sendPcm(buffer, captureTs, input.role, source);
    });
    deps.appAudioCaptures.set(input.inputId, host);
    try {
      return await host.start(input, { inputId: input.inputId, label: input.label });
    } catch (error) {
      deps.appAudioCaptures.delete(input.inputId);
      throw error;
    }
  });
  ipcMain.handle(IPC.appAudioStop, async (_event, inputId?: string) => {
    if (inputId) {
      const host = deps.appAudioCaptures.get(inputId);
      deps.appAudioCaptures.delete(inputId);
      await host?.stop();
      return;
    }
    await Promise.all([...deps.appAudioCaptures.values()].map((host) => host.stop()));
    deps.appAudioCaptures.clear();
  });
  ipcMain.handle(IPC.recordingStart, async (_event, input: { sessionId: string; sessionName: string; mode: AssistantMode }): Promise<RecordingInfo | null> => {
    const assistant = deps.settings.data.assistant;
    if (input.mode !== assistant.mode || !assistantRecordingEnabled(assistant, input.mode)) return null;
    const inputs = assistantCaptureInputs(assistant, deps.settings.data.audio.inputs ?? [], input.mode);
    try {
      const info = await deps.recorder.start({
        sessionId: input.sessionId,
        sessionName: input.sessionName,
        rootDir: deps.settings.data.recording.directory || deps.defaultRecordingDir,
        inputs,
        hookEnabled: deps.settings.data.recording.codexHook?.enabled === true,
      });
      deps.sendRecordingEvent({ kind: 'started', info });
      return info;
    } catch (error) {
      deps.sendRecordingEvent({ kind: 'error', message: (error as Error).message });
      throw error;
    }
  });
  ipcMain.handle(IPC.recordingPause, async (): Promise<RecordingInfo | null> => {
    const info = await deps.recorder.pause();
    if (info) deps.sendRecordingEvent({ kind: 'paused', info });
    return info;
  });
  ipcMain.handle(IPC.recordingResume, async (): Promise<RecordingInfo | null> => {
    const info = await deps.recorder.resume();
    if (info) deps.sendRecordingEvent({ kind: 'resumed', info });
    return info;
  });
  ipcMain.handle(IPC.recordingStop, async (_event, input?: { error?: string }): Promise<RecordingInfo | null> => {
    const info = await deps.recorder.stop(input?.error);
    if (info) deps.sendRecordingEvent(input?.error ? { kind: 'error', info, message: input.error } : { kind: 'stopped', info });
    return info;
  });
  ipcMain.handle(IPC.recordingTranscriptAudit, (_event, input: TranscriptAuditRequest): Promise<TranscriptAuditResult> => deps.recorder.appendTranscriptAudit(input));
  ipcMain.on(IPC.recordingWarn, (_event, message: string, inputId?: string) => {
    if (!message.trim()) return;
    if (inputId) deps.recorder.markInputFailed(inputId, message.trim());
    else void deps.recorder.addWarning(message.trim());
    deps.sendRecordingEvent({ kind: 'warning', message: message.trim(), info: deps.recorder.active ?? undefined });
  });
  ipcMain.handle(IPC.recordingPickDir, async () => {
    const result = await dialog.showOpenDialog({
      title: '选择录音与逐字稿存盘目录',
      defaultPath: deps.settings.data.recording.directory || deps.defaultRecordingDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle(IPC.recordingOpenDir, async (_event, directory?: string) => {
    const target = directory || deps.recorder.active?.dir || deps.settings.data.recording.directory || deps.defaultRecordingDir;
    mkdirSync(target, { recursive: true });
    return shell.openPath(target);
  });
}
