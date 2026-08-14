import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { statSync } from 'fs';
import { isAbsolute } from 'path';
import type { PublicSettings, SettingsPatch, SpeakerProfileSaveRequest } from '../../shared/protocol';
import { IPC } from '../../shared/protocol';
import type { AsrHost } from '../asrHost';
import type { RecordingArchiveHost } from '../recording/host';
import type { SettingsStore } from '../settings';
import type { SpeakerAttributionService } from '../speakerAttribution';
import type { SpeakerProfileStore } from '../speakerProfiles';
import { mainStrings } from '../uiStrings';

export function registerSettingsIpc(options: {
  settings: SettingsStore;
  recorder: RecordingArchiveHost;
  asr: AsrHost;
  speakerProfiles: SpeakerProfileStore;
  speakerAttribution: SpeakerAttributionService;
  getWindow: () => BrowserWindow | null;
  publicSettings: () => PublicSettings;
  strings: () => ReturnType<typeof mainStrings>;
  asrRuntimeFingerprint: () => string;
  restartAsr: () => Promise<void>;
  registerHotkeys: () => void;
}): void {
  ipcMain.handle(IPC.settingsGet, options.publicSettings);
  ipcMain.handle(IPC.speakerProfilesList, () => options.speakerProfiles.list());
  ipcMain.handle(IPC.speakerProfilesSave, (_event, input: SpeakerProfileSaveRequest) => {
    const profile = options.speakerProfiles.saveName(input);
    if (input.clusterId) options.speakerAttribution.enrollCluster(profile.id, input.clusterId);
    return profile;
  });
  ipcMain.handle(IPC.speakerProfilesDelete, (_event, profileId: string) => options.speakerProfiles.delete(profileId));
  ipcMain.handle(IPC.asrReplay, () => ({ ready: options.asr.lastReady, status: options.asr.lastStatus }));
  ipcMain.handle(IPC.settingsSet, (_event, patch: SettingsPatch) => {
    if (patch.audio?.inputs && options.recorder.active) throw new Error('录音进行中，音频输入设置将在停止录音后才可修改');
    if (patch.recording?.codexHook && options.recorder.active) throw new Error('录音进行中，停止后才能修改录音完成 Hook');
    const provider = patch.llm?.provider ?? options.settings.data.llm.provider ?? 'api';
    const visionProvider = patch.vision?.provider ?? options.settings.data.vision.provider ?? 'api';
    const codexCwd = patch.llm?.codex?.cwd ?? options.settings.data.llm.codex?.cwd ?? '';
    const hook = {
      enabled: options.settings.data.recording.codexHook?.enabled ?? false,
      prompt: options.settings.data.recording.codexHook?.prompt ?? '',
      ...patch.recording?.codexHook,
    };
    if (hook.enabled && !hook.prompt.trim()) throw new Error('启用录音完成 Hook 时必须填写 Prompt');
    if (provider === 'codex' || visionProvider === 'codex' || hook.enabled) validateDirectory(codexCwd, options.strings());
    if (patch.recording?.directory) validateRecordingDirectory(patch.recording.directory);
    const previousRuntime = options.asrRuntimeFingerprint();
    const previousLanguage = options.settings.data.asr.language;
    options.settings.applyPatch(patch);
    if (patch.ui?.hotkeyToggle !== undefined || patch.ui?.hotkeyShot !== undefined) options.registerHotkeys();
    if (patch.ui?.stealth !== undefined) options.getWindow()?.setContentProtection(patch.ui.stealth);
    if (patch.asr && previousRuntime !== options.asrRuntimeFingerprint()) {
      void options.asr.stop().then(options.restartAsr);
    } else if (patch.asr?.language && previousLanguage !== options.settings.data.asr.language) {
      options.asr.setLanguage(patch.asr.language);
    }
    return options.publicSettings();
  });
  ipcMain.handle(IPC.codexPickCwd, async () => {
    const result = await dialog.showOpenDialog({
      title: options.strings().codexPickCwdTitle,
      defaultPath: options.settings.data.llm.codex?.cwd || app.getPath('home'),
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
}

function validateDirectory(path: string, strings: ReturnType<typeof mainStrings>): void {
  if (!isAbsolute(path)) throw new Error(strings.codexCwdAbsolute);
  try {
    if (!statSync(path).isDirectory()) throw new Error(strings.codexCwdDirectory);
  } catch (error) {
    if ((error as Error).message === strings.codexCwdDirectory) throw error;
    throw new Error(strings.codexCwdMissing);
  }
}

function validateRecordingDirectory(path: string): void {
  if (!isAbsolute(path)) throw new Error('存盘目录必须是绝对路径');
  try {
    if (!statSync(path).isDirectory()) throw new Error('存盘路径不是目录');
  } catch (error) {
    if ((error as Error).message === '存盘路径不是目录') throw error;
    throw new Error('存盘目录不存在');
  }
}
