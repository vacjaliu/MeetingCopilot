import { ipcMain } from 'electron';
import { IPC } from '../../shared/protocol';
import { sceneAllowsInterviewMaterials } from '../../shared/sceneContext';
import type { AsrHost } from '../asrHost';
import type { KnowledgeStore } from '../knowledge';
import { chatOnce } from './adapter';
import { buildPrewarmMessages, buildStablePrefix } from './prompts';
import type { RecordingArchiveHost } from '../recording/host';
import type { SettingsStore } from '../settings';
import type { SpeakerAttributionService } from '../speakerAttribution';

const PREWARM_IDLE_MS = 4 * 60_000;

export interface PrewarmController {
  markPrefixActive(resume?: string, jd?: string): void;
}

export function registerPrewarmController(deps: {
  settings: SettingsStore;
  knowledge: KnowledgeStore;
  asr: AsrHost;
  recorder: RecordingArchiveHost;
  speakerAttribution: SpeakerAttributionService;
}): PrewarmController {
  let lastPrefix: string | null = null;
  let lastActivity = 0;
  let capturing = false;
  let keepWarmTimer: NodeJS.Timeout | null = null;

  const stablePrefix = (resume?: string, jd?: string): string => {
    const hasMaterial = !!(resume || jd);
    const effectiveResume = resume || (hasMaterial || !sceneAllowsInterviewMaterials(deps.settings.data.llm.scene) ? '' : deps.knowledge.text);
    return buildStablePrefix(
      effectiveResume,
      jd ?? '',
      deps.settings.data.llm.answerLang,
      deps.settings.data.llm.systemPrompt,
    );
  };

  const prewarm = async (prefix: string, reason: string): Promise<void> => {
    if ((deps.settings.data.llm.provider ?? 'api') === 'codex') return;
    const apiKey = deps.settings.getLlmApiKey();
    if (!apiKey) return;
    lastPrefix = prefix;
    lastActivity = Date.now();
    try {
      const result = await chatOnce(
        { baseUrl: deps.settings.data.llm.baseUrl, model: deps.settings.data.llm.model, apiKey },
        buildPrewarmMessages(prefix),
        { maxTokens: 1 },
      );
      console.log(`[prewarm] ${reason}: cache_hit=${result.usage?.prompt_cache_hit_tokens ?? '?'} cache_miss=${result.usage?.prompt_cache_miss_tokens ?? '?'} prompt=${result.usage?.prompt_tokens ?? '?'}`);
    } catch (error) {
      console.warn('[prewarm] failed:', (error as Error).message);
    }
  };

  ipcMain.on(IPC.llmPrewarm, (_event, payload: { resume?: string; jd?: string; immediate?: boolean } = {}) => {
    const prefix = stablePrefix(payload.resume, payload.jd);
    const dirty = prefix !== lastPrefix;
    const cold = Date.now() - lastActivity >= PREWARM_IDLE_MS;
    if (!dirty && !cold) return;
    if (payload.immediate || capturing) void prewarm(prefix, dirty ? 'dirty' : 'refresh');
    else lastPrefix = null;
  });

  ipcMain.on(IPC.captureStarted, () => {
    console.log('[main] capture started');
    deps.speakerAttribution.reset();
    capturing = true;
    if (!keepWarmTimer) {
      keepWarmTimer = setInterval(() => {
        if (capturing && lastPrefix && Date.now() - lastActivity >= PREWARM_IDLE_MS) void prewarm(lastPrefix, 'keep-warm');
      }, 60_000);
    }
  });
  ipcMain.handle(IPC.captureStopped, async () => {
    console.log('[main] capture stopped');
    capturing = false;
    if (keepWarmTimer) clearInterval(keepWarmTimer);
    keepWarmTimer = null;
    const drained = await deps.asr.flushAndWait();
    if (!drained) void deps.recorder.addWarning('等待最终转写超时；将使用当前已落盘脚本继续');
    return drained;
  });

  return {
    markPrefixActive(resume?: string, jd?: string) {
      lastPrefix = stablePrefix(resume, jd);
      lastActivity = Date.now();
    },
  };
}
