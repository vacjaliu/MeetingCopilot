import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../../shared/protocol';

contextBridge.exposeInMainWorld('regionSelection', {
  image: () => ipcRenderer.invoke(IPC.regionImage) as Promise<string | null>,
  select: (rect: { x: number; y: number; width: number; height: number }) => ipcRenderer.send(IPC.regionRect, rect),
  cancel: () => ipcRenderer.send(IPC.regionCancel),
});
