/**
 * MeetingCopilot main process: overlay window, stealth, hotkeys,
 * settings, IPC hub, ASR worker host. PLAN.en.md §5.
 */
import {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  safeStorage,
  session,
} from 'electron';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  captureKindForPlatform,
  whisperExecutionProvidersForPlatform,
} from '../shared/platform';
import { AsrHost } from './asrHost';
import { FunasrSidecar, parseLocalWsPort } from './funasrSidecar';
import { SettingsStore, plainCipher, type SecretCipher } from './settings';
import { SpeakerProfileStore } from './speakerProfiles';
import { SpeakerEmbeddingHost } from './speakerEmbeddingHost';
import { SpeakerAttributionService } from './speakerAttribution';
import { KnowledgeStore } from './knowledge';
import { SessionStore } from './sessions';
import { CodexAppServerClient } from './codex/appServerClient';
import { AppAudioCaptureHost } from './appAudioCaptureHost';
import { RecordingArchiveHost } from './recording/host';
import type { PublicSettings, UiLang } from '../shared/protocol';
import {
  IPC,
  type AsrEvent,
  type RecordingEvent,
} from '../shared/protocol';
import { mainStrings } from './uiStrings';
import { registerLlmIpc } from './ipc/llmIpc';
import { registerRegionIpc } from './ipc/regionIpc';
import { registerCaptureIpc } from './ipc/captureIpc';
import { registerPrewarmController } from './llm/prewarmController';
import { registerSettingsIpc } from './ipc/settingsIpc';
import { registerWorkspaceIpc } from './ipc/workspaceIpc';
import { registerSpeechIpc } from './ipc/speechIpc';

const MODEL_ID = 'onnx-community/whisper-large-v3-turbo-ONNX';

app.setName('MeetingCopilot');

// E2E/demo hook: run against an isolated profile — must precede the
// single-instance lock so a test instance never collides with a real one
if (process.env.MC_USERDATA) app.setPath('userData', process.env.MC_USERDATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  bootstrap();
}

function bootstrap(): void {
  let win: BrowserWindow | null = null;
  let settings: SettingsStore;
  let knowledge: KnowledgeStore;
  let sessionStore: SessionStore;
  let recorder: RecordingArchiveHost;
  let speakerProfiles: SpeakerProfileStore;
  const speakerEmbeddings = new SpeakerEmbeddingHost();
  let speakerAttribution: SpeakerAttributionService;
  let osLang: UiLang = 'zh';
  const asr = new AsrHost();
  const audioHelperPath = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked/out/native/meetingcopilot-audio-capture')
    : join(__dirname, '../native/meetingcopilot-audio-capture');
  const appAudioLister = new AppAudioCaptureHost(audioHelperPath, () => undefined);
  const appAudioCaptures = new Map<string, AppAudioCaptureHost>();
  const sidecar = new FunasrSidecar();
  process.once('exit', () => sidecar.stopNow());
  const codex = new CodexAppServerClient();
  let quitting = false;
  let shutdownPromise: Promise<void> | null = null;
  let localAsrRecovery: Promise<void> | null = null;

  /** main-process strings in the current UI language */
  const T = () => mainStrings(settings.data.ui.lang, osLang);

  /** getPublic() + real knowledge char count (KB lives outside settings.json) */
  function publicSettings(): PublicSettings {
    const pub = settings.getPublic();
    pub.knowledge = { chars: knowledge.chars };
    pub.recording.defaultDirectory = join(app.getPath('documents'), 'MeetingCopilot Recordings');
    return pub;
  }

  function sendRecordingEvent(event: RecordingEvent): void {
    win?.webContents.send(IPC.recordingEvent, event);
  }

  function buildAsrOptions() {
    const a = settings.data.asr;
    const backend = a.backend ?? 'local';
    // each backend has its own config slot so switching never clobbers the others
    let cloud: { baseUrl: string; model: string; apiKey: string } | undefined;
    if (backend === 'local-realtime') {
      // fixed localhost sidecar (auto-spawned); only the model is a choice
      cloud = {
        baseUrl: process.env.MC_LOCAL_ASR_URL?.trim() || 'ws://127.0.0.1:10097',
        model: a.localRealtime?.model ?? 'fun-asr-nano',
        apiKey: '',
      };
    } else if (backend === 'cloud-realtime') {
      const rtKey = settings.getRealtimeAsrApiKey() ?? '';
      if (a.realtime?.baseUrl && a.realtime?.model && rtKey) {
        cloud = { baseUrl: a.realtime.baseUrl, model: a.realtime.model, apiKey: rtKey };
      }
    } else if (a.cloud?.baseUrl && a.cloud?.model && settings.getCloudAsrApiKey()) {
      cloud = { baseUrl: a.cloud.baseUrl, model: a.cloud.model, apiKey: settings.getCloudAsrApiKey()! };
    }
    return {
      // the worker treats both realtime flavors identically (same WS engine)
      backend: (backend === 'local-realtime' ? 'cloud-realtime' : backend) as
        | 'local'
        | 'cloud'
        | 'cloud-realtime'
        | 'doubao-ime',
      modelsDir: a.modelsDir ?? join(app.getPath('userData'), 'models'),
      modelId: MODEL_ID,
      ep: whisperExecutionProvidersForPlatform(process.platform),
      language: a.language,
      cloud,
      doubaoIme: backend === 'doubao-ime'
        ? { credentialPath: join(app.getPath('userData'), 'doubao-ime', 'credentials.json') }
        : undefined,
    };
  }

  /** Only restart ASR when its effective engine configuration changed. The
   * settings dialog submits a complete form, so checking patch field presence
   * alone would restart (and briefly break) transcription after saving a
   * purely visual setting such as opacity. */
  function asrRuntimeFingerprint(): string {
    const a = settings.data.asr;
    return JSON.stringify({
      backend: a.backend,
      cloud: { ...a.cloud, apiKey: settings.getCloudAsrApiKey() ?? '' },
      realtime: { ...a.realtime, apiKey: settings.getRealtimeAsrApiKey() ?? '' },
      localRealtime: a.localRealtime,
    });
  }

  /** start the ASR worker; a local ws:// realtime backend auto-spawns the
   * python sidecar first (selecting the preset is all the user does) */
  async function startAsr(): Promise<void> {
    const opts = buildAsrOptions();
    const port = opts.backend === 'cloud-realtime' ? parseLocalWsPort(opts.cloud?.baseUrl) : null;
    if (port) {
      try {
        const sidecarRoot = app.isPackaged ? process.resourcesPath : app.getAppPath();
        await sidecar.ensureRunning(port, sidecarRoot, opts.cloud?.model);
        console.log(`[sidecar] local funasr ready on :${port}`);
      } catch (e) {
        const message = T().sidecarFail((e as Error).message);
        console.error(`[sidecar] ${message}`);
        win?.webContents.send(IPC.asrEvent, { kind: 'error', message, fatal: true });
        return;
      }
    } else {
      await sidecar.stop(); // switched away from local — reclaim its RAM/VRAM
    }
    asr.start(opts);
  }

  /** A stuck local model cannot be cancelled safely inside its torch thread.
   * Restart the worker + owned sidecar when either watchdog reports a stall. */
  function recoverLocalAsr(message: string): void {
    if (
      quitting ||
      settings.data.asr.backend !== 'local-realtime' ||
      !/(INFERENCE_TIMEOUT|RESULT_STALL_TIMEOUT|TASK_START_TIMEOUT)/.test(message) ||
      localAsrRecovery
    ) {
      return;
    }
    console.warn(`[asr] recovering local realtime engine after: ${message}`);
    localAsrRecovery = (async () => {
      await asr.stop();
      await sidecar.stop();
      if (!quitting) await startAsr();
    })()
      .catch((error) => console.error(`[asr] local recovery failed: ${(error as Error).message}`))
      .finally(() => {
        localAsrRecovery = null;
      });
  }

  const safeCipher: SecretCipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  };

  function cipher(): SecretCipher {
    if (safeCipher.available()) return safeCipher;
    console.warn('[security] OS secret storage unavailable; API keys will only be obfuscated');
    return plainCipher;
  }

  function registerHotkeys(): void {
    globalShortcut.unregisterAll();
    const toggle = settings.data.ui.hotkeyToggle;
    const shot = settings.data.ui.hotkeyShot;
    try {
      if (toggle) {
        const ok = globalShortcut.register(toggle, () => {
          if (!win) return;
          if (win.isVisible()) win.hide();
          else {
            win.show();
            win.focus();
          }
        });
        if (!ok) console.warn(`[main] hotkey ${toggle} registration failed (in use?)`);
      }
      if (shot) {
        const ok = globalShortcut.register(shot, () => win?.webContents.send(IPC.shotHotkey));
        if (!ok) console.warn(`[main] shot hotkey ${shot} registration failed (in use?)`);
      }
    } catch (e) {
      console.warn('[main] hotkey register error:', (e as Error).message);
    }
  }

  function createWindow(): void {
    win = new BrowserWindow({
      width: 940,
      height: 560,
      minWidth: 640,
      minHeight: 380,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      resizable: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setContentProtection(settings.data.ui.stealth);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());

    win.webContents.on('did-finish-load', () => {
      // replay cached ASR state for late-attaching renderer
      if (asr.lastReady) win?.webContents.send(IPC.asrEvent, asr.lastReady);
      if (asr.lastStatus) win?.webContents.send(IPC.asrEvent, asr.lastStatus);
      if (process.env.MC_AUTOSTART === '1') {
        // executeJavaScript(code, true) supplies the user gesture that
        // getDisplayMedia needs — used by the E2E smoke test.
        void win?.webContents.executeJavaScript(
          'window.__mcAutoStart && window.__mcAutoStart()',
          true,
        );
      }
      // E2E: exercise the FULL renderer->IPC->main->LLM->stream->renderer path.
      if (process.env.MC_E2E_LLM) {
        const q = process.env.MC_E2E_LLM;
        const js = `(async()=>{const d=[],at=[],started=performance.now();const done=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{if(e.kind==='delta'){d.push(e.text);at.push(Math.round(performance.now()-started));}else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join(''),deltas:d,deltaAtMs:at});}else if(e.kind==='cancelled'){off();r({ok:false,cancelled:true,deltas:d,deltaAtMs:at});}else if(e.kind==='error'){off();r({ok:false,error:e.message,deltas:d,deltaAtMs:at});}});});window.mc.llmAsk({requestId:'e2e-llm',mode:'free',freeQuestion:${JSON.stringify(q)},recentTranscript:[]});return await done;})()`;
        void win?.webContents
          .executeJavaScript(js, true)
          .then((r) => console.log('[e2e-llm]', JSON.stringify(r)))
          .catch((e) => console.log('[e2e-llm] threw', (e as Error).message));
      }
      if (process.env.MC_E2E_SHOT) {
        const q = process.env.MC_E2E_SHOT;
        const imagePath = process.env.MC_E2E_SHOT_IMAGE;
        let imageDataUrl: string | undefined;
        if (imagePath) {
          const mime = /\.jpe?g$/i.test(imagePath) ? 'image/jpeg' : 'image/png';
          imageDataUrl = `data:${mime};base64,${readFileSync(imagePath).toString('base64')}`;
        }
        const js = `(async()=>{const d=[];const done=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{if(e.kind==='delta')d.push(e.text);else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join('')});}else if(e.kind==='error'){off();r({ok:false,error:e.message});}});});window.mc.shotAsk({requestId:'e2e-shot',question:${JSON.stringify(q)},imageDataUrl:${JSON.stringify(imageDataUrl)}});return await done;})()`;
        void win?.webContents
          .executeJavaScript(js, true)
          .then((r) => console.log('[e2e-shot]', JSON.stringify(r)))
          .catch((e) => console.log('[e2e-shot] threw', (e as Error).message));
      }
    });

    win.on('closed', () => {
      win = null;
    });

    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'));
    }
  }

  app.whenReady().then(async () => {
    // users who never chose a UI language get their OS language (zh → zh, else en)
    osLang = app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
    settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'), cipher(), osLang);
    // Voiceprints are biometric data: unlike API keys, never fall back to the
    // obfuscating plainCipher when OS-backed encryption is unavailable.
    speakerProfiles = new SpeakerProfileStore(
      join(app.getPath('userData'), 'speaker-profiles.json'),
      safeCipher,
    );
    speakerEmbeddings.start(join(app.getPath('userData'), 'models', 'speaker-diarization'));
    speakerAttribution = new SpeakerAttributionService(
      speakerEmbeddings,
      speakerProfiles,
      (result) => {
        const event: AsrEvent = { kind: 'speaker-attribution', ...result };
        recorder.handleAsrEvent(event);
        win?.webContents.send(IPC.asrEvent, event);
      },
    );
    knowledge = new KnowledgeStore(join(app.getPath('userData'), 'knowledge.md'));
    sessionStore = new SessionStore(join(app.getPath('userData'), 'sessions.json'));
    const defaultRecordingDir = join(app.getPath('documents'), 'MeetingCopilot Recordings');
    recorder = new RecordingArchiveHost();
    recorder.onEvent(sendRecordingEvent);
    await recorder.startWorker(defaultRecordingDir);
    const recoveryRoots = new Set(
      [defaultRecordingDir, settings.data.recording.directory]
        .filter((root): root is string => Boolean(root)),
    );
    // Recovery is isolated in the recording utility process and deliberately
    // kept off the window-creation critical path. The legacy directory scan is
    // still supported, but it can no longer block Electron's main event loop.
    void Promise.all([...recoveryRoots].map(async (root) => {
      try {
        for (const info of await recorder.recoverIncomplete(root)) {
          sendRecordingEvent({ kind: 'recovered', info });
        }
      } catch (error) {
        console.warn(`[recording] recovery skipped for ${root}: ${(error as Error).message}`);
      }
    }));

    // Grant the first display and system loopback directly. Electron 41's
    // experimental macOS system picker can leave getDisplayMedia pending
    // forever on current macOS; the direct CoreAudio loopback path is both
    // observable and cancellable. App-specific capture is handled separately
    // rather than pretending the whole-system mix belongs to a picked window.
    if (captureKindForPlatform(process.platform) === 'loopback') {
      session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
        desktopCapturer
          .getSources({ types: ['screen'] })
          .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
          .catch((e) => {
            console.error('[main] display media handler failed:', e);
            callback({});
          });
      });
    }

    registerCaptureIpc({
      asr,
      recorder,
      settings,
      defaultRecordingDir,
      audioHelperPath,
      appAudioLister,
      appAudioCaptures,
      sendRecordingEvent,
    });
    const prewarm = registerPrewarmController({
      settings,
      knowledge,
      asr,
      recorder,
      speakerAttribution,
    });
    registerSettingsIpc({
      settings,
      recorder,
      asr,
      speakerProfiles,
      speakerAttribution,
      getWindow: () => win,
      publicSettings,
      strings: T,
      asrRuntimeFingerprint,
      restartAsr: startAsr,
      registerHotkeys,
    });
    registerWorkspaceIpc({ knowledge, sessions: sessionStore, strings: T });
    registerSpeechIpc();
    registerRegionIpc({
      getWindow: () => win,
      settings,
      preloadPath: join(__dirname, '../preload/region.js'),
      tip: () => T().regionTip,
    });
    registerLlmIpc({
      getWindow: () => win,
      settings,
      knowledge,
      recorder,
      codex,
      strings: T,
      markPrefixActive: prewarm.markPrefixActive,
    });
    // ---- ASR: warm the worker at launch (PLAN §6.3) ----
    asr.onEvent((ev: AsrEvent) => {
      recorder.handleAsrEvent(ev);
      if (ev.kind === 'segment') {
        const e2e = ev.timings.inferEndTs - ev.timings.speechEndTs;
        console.log(`[asr] #${ev.id} (${ev.lang ?? '?'}, ${ev.audioMs}ms audio, e2e ${e2e}ms) ${ev.text}`);
      } else if (ev.kind === 'ready') {
        console.log(`[asr] ready ep=${ev.ep} load=${ev.loadMs}ms warm=${ev.warmMs}ms gpuSuspect=${ev.gpuSuspect}`);
        if (process.env.MC_E2E_QUIT_ON_ASR_READY === '1') {
          setTimeout(() => app.quit(), 250);
        }
      } else if (ev.kind === 'error') {
        console.error(`[asr] error (fatal=${ev.fatal}): ${ev.message}`);
        recoverLocalAsr(ev.message);
      } else if (ev.kind === 'status') {
        console.log(`[asr] status=${ev.state} queued=${ev.queuedSegments}`);
      }
      win?.webContents.send(IPC.asrEvent, ev);
    });
    asr.onSpeakerSample((sample) => speakerAttribution.process(sample));
    void startAsr();

    registerHotkeys();
    createWindow();
  });

  app.on('second-instance', () => {
    win?.show();
    win?.focus();
  });

  app.on('before-quit', (event) => {
    // Electron does not await async before-quit handlers. Hold the first quit
    // until owned workers and the detached sidecar have actually exited.
    if (shutdownPromise) return;
    event.preventDefault();
    quitting = true;
    globalShortcut.unregisterAll();
    codex.stop();
    shutdownPromise = Promise.allSettled([
      recorder?.shutdown(),
      asr.stop(),
      speakerEmbeddings.stop(),
      sidecar.stop(),
      ...[...appAudioCaptures.values()].map((host) => host.stop()),
    ]).then(() => {
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
