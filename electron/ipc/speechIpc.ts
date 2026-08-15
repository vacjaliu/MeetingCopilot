import { ipcMain } from 'electron';
import { IPC, type SystemSpeechRequest } from '../../shared/protocol';
import { synthesizeSystemSpeech } from '../systemSpeech';

export function registerSpeechIpc(): void {
  ipcMain.handle(IPC.systemSpeechSynthesize, (_event, input: SystemSpeechRequest) => synthesizeSystemSpeech(input));
}
