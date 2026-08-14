import { contextBridge, ipcRenderer } from 'electron';

// Keep the region preload self-contained. Sharing the main preload's channel
// module makes Rollup emit a common chunk, which Electron's sandboxed preload
// loader cannot resolve. These are the overlay's complete, deliberately small
// capability surface.
const REGION_IPC = {
  image: 'region:image',
  rect: 'region:rect',
  cancel: 'region:cancel',
} as const;

contextBridge.exposeInMainWorld('regionSelection', {
  image: () => ipcRenderer.invoke(REGION_IPC.image) as Promise<string | null>,
  select: (rect: { x: number; y: number; width: number; height: number }) => ipcRenderer.send(REGION_IPC.rect, rect),
  cancel: () => ipcRenderer.send(REGION_IPC.cancel),
});
