import { dialog, ipcMain } from 'electron';
import { readFileSync } from 'fs';
import { basename } from 'path';
import { IPC } from '../../shared/protocol';
import { DOC_EXTENSIONS, extractDocText } from '../docparse';
import type { KnowledgeStore } from '../knowledge';
import type { SessionStore } from '../sessions';
import { mainStrings } from '../uiStrings';

export function registerWorkspaceIpc(options: {
  knowledge: KnowledgeStore;
  sessions: SessionStore;
  strings: () => ReturnType<typeof mainStrings>;
}): void {
  ipcMain.handle(IPC.knowledgeImport, async () => {
    const result = await dialog.showOpenDialog({
      title: options.strings().kbImportTitle,
      filters: [{ name: 'Markdown/Text', extensions: ['md', 'markdown', 'txt'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths[0]) {
      try {
        options.knowledge.setFromText(readFileSync(result.filePaths[0], 'utf8'));
      } catch (error) {
        console.error('[knowledge] import failed:', (error as Error).message);
      }
    }
    return { chars: options.knowledge.chars };
  });
  ipcMain.handle(IPC.knowledgeClear, () => {
    options.knowledge.clear();
    return { chars: options.knowledge.chars };
  });
  ipcMain.handle(IPC.knowledgePick, async (_event, slot: 'resume' | 'jd' = 'resume') => {
    const result = await dialog.showOpenDialog({
      title: slot === 'jd' ? options.strings().pickJdTitle : options.strings().pickResumeTitle,
      filters: [{ name: options.strings().docFilter, extensions: [...DOC_EXTENSIONS] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    try {
      const text = await extractDocText(result.filePaths[0]);
      return { name: basename(result.filePaths[0]), text, chars: text.length };
    } catch (error) {
      console.error('[knowledge] pick failed:', (error as Error).message);
      return null;
    }
  });
  ipcMain.handle(IPC.sessionsLoad, () => options.sessions.load());
  ipcMain.on(IPC.sessionsSave, (_event, data) => options.sessions.save(data));
}
