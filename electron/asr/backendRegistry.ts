import { AliyunRealtimeEngine } from './aliyunRealtimeEngine';
import { CloudAsrEngine } from './cloudEngine';
import type { WorkerInit, WorkerReady } from './contract';
import { DoubaoImeEngine } from './doubaoImeEngine';
import { DoubaoRealtimeEngine, isDoubaoRealtimeConfig } from './doubaoRealtimeEngine';
import { WhisperEngine, type AsrEngine } from './engine';

export interface LoadedAsrBackend {
  engine: AsrEngine;
  ready: Omit<WorkerReady, 'type'>;
  localPartials?: boolean;
}

export interface AsrBackendLoader {
  readonly id: string;
  supports(init: WorkerInit): boolean;
  load(init: WorkerInit): Promise<LoadedAsrBackend>;
}

/** Ordered registry: plugins can prepend a specialized loader without editing worker orchestration. */
export class AsrBackendRegistry {
  private readonly loaders: AsrBackendLoader[];

  constructor(loaders: AsrBackendLoader[] = []) {
    this.loaders = [...loaders];
  }

  register(loader: AsrBackendLoader, options: { prepend?: boolean } = {}): void {
    if (this.loaders.some((item) => item.id === loader.id)) throw new Error(`ASR backend loader already registered: ${loader.id}`);
    if (options.prepend) this.loaders.unshift(loader);
    else this.loaders.push(loader);
  }

  async load(init: WorkerInit): Promise<LoadedAsrBackend> {
    const loader = this.loaders.find((item) => item.supports(init));
    if (!loader) throw new Error(`unsupported ASR backend: ${init.backend}`);
    return loader.load(init);
  }
}

export function createDefaultAsrBackendRegistry(): AsrBackendRegistry {
  return new AsrBackendRegistry([
    {
      id: 'doubao-ime',
      supports: (init) => init.backend === 'doubao-ime',
      load: async (init) => {
        if (!init.doubaoIme) throw new Error('豆包输入法 ASR 未配置');
        const engine = await DoubaoImeEngine.load(init.doubaoIme);
        return { engine, ready: { loadMs: 0, warmMs: 0, ep: engine.ep, gpuSuspect: false } };
      },
    },
    {
      id: 'doubao-realtime',
      supports: (init) => init.backend === 'cloud-realtime' && !!init.cloud && isDoubaoRealtimeConfig(init.cloud),
      load: async (init) => {
        if (!init.cloud) throw new Error('云端流式 ASR 未配置');
        const engine = await DoubaoRealtimeEngine.load(init.cloud);
        return { engine, ready: { loadMs: 0, warmMs: 0, ep: engine.ep, gpuSuspect: false } };
      },
    },
    {
      id: 'aliyun-realtime',
      supports: (init) => init.backend === 'cloud-realtime',
      load: async (init) => {
        if (!init.cloud) throw new Error('云端流式 ASR 未配置');
        const engine = await AliyunRealtimeEngine.load(init.cloud);
        return { engine, ready: { loadMs: 0, warmMs: 0, ep: engine.ep, gpuSuspect: false } };
      },
    },
    {
      id: 'cloud-segment',
      supports: (init) => init.backend === 'cloud',
      load: async (init) => {
        if (!init.cloud) throw new Error('云端 ASR 未配置');
        const engine = await CloudAsrEngine.load(init.cloud);
        return { engine, ready: { loadMs: 0, warmMs: 0, ep: 'cloud', gpuSuspect: false } };
      },
    },
    {
      id: 'local-whisper',
      supports: (init) => init.backend === 'local',
      load: async (init) => {
        const engine = await WhisperEngine.load({ modelsDir: init.modelsDir, modelId: init.modelId, ep: init.ep });
        const warmMs = await engine.warmup();
        return {
          engine,
          ready: { loadMs: engine.loadMs, warmMs, ep: engine.ep, gpuSuspect: init.ep.includes('dml') && warmMs > 4000 },
          localPartials: true,
        };
      },
    },
  ]);
}
