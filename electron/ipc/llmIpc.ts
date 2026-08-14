import { desktopCapturer, ipcMain, type BrowserWindow } from 'electron';
import { readFileSync } from 'fs';
import type {
  LlmAskPayload,
  LlmEvent,
  RecordingHookRequest,
  RecordingHookResult,
  VisionAskPayload,
} from '../../shared/protocol';
import {
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
  IPC,
} from '../../shared/protocol';
import { expandRecordingHookPrompt, recordingHookPaths } from '../../shared/recordingHook';
import { sceneAllowsInterviewMaterials } from '../../shared/sceneContext';
import { CodexAppServerClient, serializeCodexMessages } from '../codex/appServerClient';
import { KnowledgeStore } from '../knowledge';
import { chatOnce, chatStream, type ChatResult } from '../llm/adapter';
import {
  buildAnswerMessages,
  buildMemoUpdateMessages,
  buildTranslateMessages,
  buildVisionMessages,
  clampMemo,
} from '../llm/prompts';
import { visionChatStream } from '../llm/vision';
import { RecordingArchiveHost } from '../recording/host';
import { SettingsStore } from '../settings';
import { mainStrings } from '../uiStrings';

export interface LlmIpcDependencies {
  getWindow: () => BrowserWindow | null;
  settings: SettingsStore;
  knowledge: KnowledgeStore;
  recorder: RecordingArchiveHost;
  codex: CodexAppServerClient;
  strings: () => ReturnType<typeof mainStrings>;
  markPrefixActive: (resume?: string, jd?: string) => void;
}

/** Owns all answer/vision/Codex IPC state; main.ts only wires dependencies. */
export function registerLlmIpc(deps: LlmIpcDependencies): void {
  const controllers = new Map<string, { abort(): void }>();
  const cancelled = new Set<string>();
  const codexThreads = new Map<string, string>();
  const codexQueues = new Map<string, Promise<void>>();
  const send = (event: LlmEvent) => deps.getWindow()?.webContents.send(IPC.llmEvent, event);

  function runCodexAnswer(
    payload: Pick<VisionAskPayload, 'requestId' | 'sessionId' | 'sessionName' | 'codexThreadId'>,
    prompt: string,
    imageUrls?: string[],
  ): void {
    const reuseThread = deps.settings.data.llm.codex?.reuseThread ?? true;
    const sessionKey = payload.sessionId || payload.requestId;
    if (reuseThread && payload.codexThreadId) codexThreads.set(sessionKey, payload.codexThreadId);
    controllers.set(payload.requestId, { abort: () => void deps.codex.cancel(payload.requestId) });
    const previous = reuseThread ? codexQueues.get(sessionKey) ?? Promise.resolve() : Promise.resolve();
    const answer = previous.catch(() => undefined).then(() => deps.codex.answer({
      requestId: payload.requestId,
      cwd: deps.settings.data.llm.codex?.cwd ?? '',
      prompt,
      model: deps.settings.data.llm.codex?.model ?? DEFAULT_CODEX_MODEL,
      reasoningEffort: deps.settings.data.llm.codex?.reasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT,
      imageUrls,
      threadId: reuseThread ? codexThreads.get(sessionKey) : undefined,
      threadName: `MeetingCopilot · ${payload.sessionName?.trim() || 'Session'}`,
      onThread: (threadId) => {
        if (!reuseThread) return;
        codexThreads.set(sessionKey, threadId);
        send({ requestId: payload.requestId, kind: 'thread', threadId });
      },
      onProgress: (text) => send({ requestId: payload.requestId, kind: 'progress', text }),
      onDelta: (text) => send({ requestId: payload.requestId, kind: 'delta', text }),
    }));
    const tail = answer.then(() => undefined, () => undefined);
    if (reuseThread) {
      codexQueues.set(sessionKey, tail);
      void tail.finally(() => {
        if (codexQueues.get(sessionKey) === tail) codexQueues.delete(sessionKey);
      });
    }
    void answer.then((result) => {
      if (!cancelled.delete(payload.requestId)) send({ requestId: payload.requestId, kind: 'done', text: result.text });
    }).catch((error: Error) => {
      if (cancelled.delete(payload.requestId)) return;
      console.error('[codex] request failed:', error.message);
      send({ requestId: payload.requestId, kind: 'error', message: error.message || deps.strings().codexUnavailable });
    }).finally(() => {
      controllers.delete(payload.requestId);
      cancelled.delete(payload.requestId);
    });
  }

  ipcMain.handle(IPC.recordingHookRun, async (_event, payload: RecordingHookRequest): Promise<RecordingHookResult> => {
    const config = deps.settings.data.recording.codexHook;
    if (!config?.enabled) return { runId: payload.recording.runId, status: 'skipped' };
    const endedAt = payload.recording.endedAt ?? Date.now();
    const paths = recordingHookPaths(payload.recording.dir);
    const claimed = await deps.recorder.beginHook(payload.recording.runId, {
      startedAt: Date.now(),
      transcriptPath: paths.transcriptPath,
      manifestPath: paths.manifestPath,
    });
    if (!claimed) return { runId: payload.recording.runId, status: 'skipped' };
    const requestId = `recording-hook-${payload.recording.runId}`;
    try {
      const expanded = expandRecordingHookPrompt(config.prompt, {
        sessionName: payload.sessionName,
        recordingDir: payload.recording.dir,
        startedAt: payload.recording.startedAt,
        endedAt,
      });
      const material = sceneAllowsInterviewMaterials(deps.settings.data.llm.scene)
        ? [payload.resume?.trim() ? `【简历】\n${payload.resume.trim()}` : '', payload.jd?.trim() ? `【岗位 JD】\n${payload.jd.trim()}` : ''].filter(Boolean).join('\n\n')
        : '';
      const transcript = readFileSync(paths.transcriptPath, 'utf8').slice(-120_000);
      const prompt = [expanded, `【最终逐字稿】\n${transcript}`, material].filter(Boolean).join('\n\n');
      const result = await deps.codex.answer({
        requestId,
        cwd: deps.settings.data.llm.codex?.cwd ?? '',
        prompt,
        model: deps.settings.data.llm.codex?.model ?? DEFAULT_CODEX_MODEL,
        reasoningEffort: deps.settings.data.llm.codex?.reasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT,
        executionProfile: 'recording-hook',
        writableRoots: [payload.recording.dir],
        threadName: `MeetingCopilot · ${payload.sessionName.trim() || 'Session'} · 录音完成 · ${new Date(endedAt).toISOString()}`,
        onThread: () => undefined,
        onDelta: () => undefined,
      });
      await deps.recorder.finishHook(payload.recording.runId, { status: 'succeeded', threadId: result.threadId });
      return { runId: payload.recording.runId, status: 'succeeded', threadId: result.threadId, text: result.text };
    } catch (error) {
      const message = ((error as Error).message || deps.strings().codexUnavailable).slice(0, 1000);
      await deps.recorder.finishHook(payload.recording.runId, { status: 'failed', error: message }).catch(() => undefined);
      return { runId: payload.recording.runId, status: 'failed', error: message };
    }
  });

  ipcMain.on(IPC.llmAsk, (_event, payload: LlmAskPayload) => {
    const isTranslate = payload.mode === 'translate';
    const visionMode = !isTranslate;
    const visionProvider = deps.settings.data.vision.provider ?? 'api';
    const useVisionApi = visionMode && visionProvider === 'api';
    const useCodex = !isTranslate && (visionMode ? visionProvider === 'codex' : (deps.settings.data.llm.provider ?? 'api') === 'codex');
    const reuseCodexThread = deps.settings.data.llm.codex?.reuseThread ?? true;
    const hasMaterial = !!(payload.resume || payload.jd || payload.background);
    const messages = buildAnswerMessages({
      mode: payload.mode,
      question: payload.question,
      freeQuestion: payload.freeQuestion,
      recentTranscript: payload.recentTranscript,
      answerLang: payload.answerLang ?? deps.settings.data.llm.answerLang,
      history: useCodex && reuseCodexThread && payload.codexThreadId ? undefined : payload.history,
      resume: isTranslate ? undefined : payload.resume,
      jd: isTranslate ? undefined : payload.jd,
      memo: isTranslate ? undefined : payload.memo,
      background: isTranslate ? undefined : payload.background || (hasMaterial || !sceneAllowsInterviewMaterials(deps.settings.data.llm.scene) ? undefined : deps.knowledge.text),
      systemPrompt: isTranslate ? undefined : deps.settings.data.llm.systemPrompt,
      assistantMode: deps.settings.data.assistant.mode,
    });
    if (!useCodex && !isTranslate && !visionMode && payload.mode !== 'free') deps.markPrefixActive(payload.resume || payload.background, payload.jd);
    if (useCodex) {
      runCodexAnswer(payload, serializeCodexMessages(messages));
      return;
    }
    const apiKey = deps.settings.getLlmApiKey();
    if (useVisionApi && (!deps.settings.data.vision.baseUrl || !deps.settings.data.vision.model || !deps.settings.getVisionApiKey())) {
      send({ requestId: payload.requestId, kind: 'error', message: deps.strings().noVision });
      return;
    }
    if (!useVisionApi && !apiKey) {
      send({ requestId: payload.requestId, kind: 'error', message: deps.strings().noApiKey });
      return;
    }
    const controller = new AbortController();
    controllers.set(payload.requestId, controller);
    const work = useVisionApi
      ? visionChatStream({ baseUrl: deps.settings.data.vision.baseUrl!, model: deps.settings.data.vision.model!, apiKey: deps.settings.getVisionApiKey()!, proxyUrl: deps.settings.data.vision.proxyUrl }, messages, { onDelta: (text) => send({ requestId: payload.requestId, kind: 'delta', text }) }, controller.signal)
      : chatStream({ baseUrl: deps.settings.data.llm.baseUrl, model: deps.settings.data.llm.model, apiKey: apiKey! }, messages, { onDelta: (text) => send({ requestId: payload.requestId, kind: 'delta', text }) }, controller.signal);
    work.then((result) => {
      const usage = (result as ChatResult).usage;
      if (usage) console.log(`[llm] done mode=${payload.mode} cache_hit=${usage.prompt_cache_hit_tokens ?? '?'} cache_miss=${usage.prompt_cache_miss_tokens ?? '?'}`);
      send({ requestId: payload.requestId, kind: 'done', text: result.text });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) {
        console.error('[llm] request failed:', error.message);
        send({ requestId: payload.requestId, kind: 'error', message: error.message });
      }
    }).finally(() => {
      controllers.delete(payload.requestId);
      cancelled.delete(payload.requestId);
    });
  });

  ipcMain.on(IPC.llmCancel, (_event, requestId: string) => {
    if (!controllers.has(requestId)) return;
    cancelled.add(requestId);
    controllers.get(requestId)?.abort();
    controllers.delete(requestId);
    send({ requestId, kind: 'cancelled' });
  });

  ipcMain.handle(IPC.memoUpdate, async (_event, payload: { memo: string; question: string; answer: string }): Promise<string> => {
    const apiKey = deps.settings.getLlmApiKey();
    if ((deps.settings.data.vision.provider ?? 'api') === 'codex' || !apiKey) return '';
    try {
      const result = await chatOnce(
        { baseUrl: deps.settings.data.llm.baseUrl, model: deps.settings.data.llm.model, apiKey },
        buildMemoUpdateMessages(payload.memo ?? '', payload.question ?? '', payload.answer ?? ''),
        { maxTokens: 700, temperature: 0.2 },
      );
      return clampMemo(result.text);
    } catch (error) {
      console.warn('[memo] update failed:', (error as Error).message);
      return '';
    }
  });

  ipcMain.handle(IPC.translateText, async (_event, text: string) => {
    const apiKey = deps.settings.getLlmApiKey();
    if (!apiKey) throw new Error(deps.strings().noApiKeyShort);
    return (await chatStream(
      { baseUrl: deps.settings.data.llm.baseUrl, model: deps.settings.data.llm.model, apiKey },
      buildTranslateMessages(text),
      { onDelta: () => undefined },
    )).text;
  });

  ipcMain.on(IPC.shotAsk, (_event, payload: VisionAskPayload) => {
    const vision = deps.settings.data.vision;
    const useCodex = (vision.provider ?? 'api') === 'codex';
    const apiKey = deps.settings.getVisionApiKey();
    if (!useCodex && (!vision.baseUrl || !vision.model || !apiKey)) {
      send({ requestId: payload.requestId, kind: 'error', message: deps.strings().noVision });
      return;
    }
    const image = payload.imageDataUrl
      ? Promise.resolve(payload.imageDataUrl)
      : desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1600, height: 900 } }).then((sources) => sources[0].thumbnail.toDataURL());
    const messagesFor = (dataUrl: string) => buildVisionMessages(
      payload.question,
      dataUrl,
      payload.background || (sceneAllowsInterviewMaterials(deps.settings.data.llm.scene) ? deps.knowledge.text : ''),
      deps.settings.data.llm.systemPrompt,
    );
    if (useCodex) {
      void image.then((dataUrl) => runCodexAnswer(payload, serializeCodexMessages(messagesFor(dataUrl)), [dataUrl])).catch((error: Error) => {
        console.error('[vision] capture failed:', error.message);
        send({ requestId: payload.requestId, kind: 'error', message: error.message });
      });
      return;
    }
    const controller = new AbortController();
    controllers.set(payload.requestId, controller);
    image.then((dataUrl) => visionChatStream(
      { baseUrl: vision.baseUrl!, model: vision.model!, apiKey: apiKey!, proxyUrl: vision.proxyUrl },
      messagesFor(dataUrl),
      { onDelta: (text) => send({ requestId: payload.requestId, kind: 'delta', text }) },
      controller.signal,
    )).then((result) => send({ requestId: payload.requestId, kind: 'done', text: result.text })).catch((error: Error) => {
      if (!controller.signal.aborted) {
        console.error('[vision] request failed:', error.message);
        send({ requestId: payload.requestId, kind: 'error', message: error.message });
      }
    }).finally(() => {
      controllers.delete(payload.requestId);
      cancelled.delete(payload.requestId);
    });
  });
}
