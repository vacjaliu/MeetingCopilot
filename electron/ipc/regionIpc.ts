import { app, BrowserWindow, desktopCapturer, ipcMain, screen, type Rectangle } from 'electron';
import { IPC } from '../../shared/protocol';
import type { SettingsStore } from '../settings';

const overlayHtml = (tip: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;cursor:crosshair;user-select:none}
#img{position:fixed;inset:0;width:100vw;height:100vh;object-fit:fill}
#dim{position:fixed;inset:0;background:rgba(0,0,0,0.35)}
#sel{position:fixed;display:none;border:2px solid #2a6df4;box-shadow:0 0 0 9999px rgba(0,0,0,0.35)}
#tip{position:fixed;top:14px;left:50%;transform:translateX(-50%);color:#fff;background:rgba(0,0,0,0.65);padding:6px 14px;border-radius:8px;font:13px sans-serif;z-index:9}
</style></head><body><img id="img"/><div id="dim"></div><div id="sel"></div><div id="tip">${tip}</div>
<script>
const api=window.regionSelection;(async()=>{try{const u=await api.image();if(u)document.getElementById('img').src=u;}catch{}})();
let sx,sy,drag=false;const sel=document.getElementById('sel'),dim=document.getElementById('dim');
function rect(e){return{x:Math.min(sx,e.clientX),y:Math.min(sy,e.clientY),width:Math.abs(e.clientX-sx),height:Math.abs(e.clientY-sy)}}
function update(e){const r=rect(e);sel.style.left=r.x+'px';sel.style.top=r.y+'px';sel.style.width=r.width+'px';sel.style.height=r.height+'px'}
addEventListener('mousedown',e=>{drag=true;sx=e.clientX;sy=e.clientY;dim.style.display='none';sel.style.display='block';update(e)});
addEventListener('mousemove',e=>{if(drag)update(e)});
addEventListener('mouseup',e=>{if(!drag)return;drag=false;const r=rect(e);if(r.width>4&&r.height>4)api.select(r);else api.cancel()});
addEventListener('keydown',e=>{if(e.key==='Escape')api.cancel()});
</script></body></html>`;

export function registerRegionIpc(options: {
  getWindow: () => BrowserWindow | null;
  settings: SettingsStore;
  preloadPath: string;
  tip: () => string;
}): void {
  let resolveSelection: ((rect: Rectangle | null) => void) | null = null;
  let pendingImage: string | null = null;
  let overlay: BrowserWindow | null = null;

  const finish = (rect: Rectangle | null) => {
    const resolve = resolveSelection;
    resolveSelection = null;
    overlay?.close();
    resolve?.(rect);
  };
  ipcMain.handle(IPC.regionImage, () => pendingImage);
  ipcMain.on(IPC.regionRect, (_event, rect: Rectangle) => finish(rect));
  ipcMain.on(IPC.regionCancel, () => finish(null));
  ipcMain.handle(IPC.regionPick, async () => {
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) },
    });
    const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
    if (!source) return null;
    const full = source.thumbnail;
    pendingImage = full.toDataURL();
    const selection = await new Promise<Rectangle | null>((resolve) => {
      resolveSelection = resolve;
      overlay = new BrowserWindow({
        ...display.bounds,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        hasShadow: false,
        resizable: false,
        movable: false,
        fullscreenable: false,
        enableLargerThanScreen: true,
        webPreferences: { preload: options.preloadPath, contextIsolation: true, nodeIntegration: false },
      });
      overlay.setContentProtection(true);
      overlay.setAlwaysOnTop(true, 'screen-saver');
      overlay.on('closed', () => {
        if (resolveSelection) {
          const pending = resolveSelection;
          resolveSelection = null;
          pending(null);
        }
        overlay = null;
      });
      void overlay.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml(options.tip()))}`);
    });
    pendingImage = null;
    if (!selection || selection.width < 4 || selection.height < 4) return null;
    try {
      return full.crop({
        x: Math.round(selection.x * scale),
        y: Math.round(selection.y * scale),
        width: Math.round(selection.width * scale),
        height: Math.round(selection.height * scale),
      }).toDataURL();
    } catch (error) {
      console.error('[region] crop failed:', (error as Error).message);
      return null;
    }
  });
  ipcMain.handle(IPC.stealthSet, (_event, enabled: boolean) => {
    options.settings.applyPatch({ ui: { stealth: enabled } });
    options.getWindow()?.setContentProtection(enabled);
    return enabled;
  });
  ipcMain.on(IPC.winHide, () => options.getWindow()?.hide());
  ipcMain.on(IPC.appQuit, () => app.quit());
}
