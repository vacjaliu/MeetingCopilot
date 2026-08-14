import { describe, expect, it } from 'vitest';
import { AsrBackendRegistry, type AsrBackendLoader } from '../electron/asr/backendRegistry';
import type { WorkerInit } from '../electron/asr/contract';
import type { AsrEngine } from '../electron/asr/engine';

const init: WorkerInit = {
  type: 'init',
  backend: 'local',
  modelsDir: '/models',
  modelId: 'model',
  ep: ['cpu'],
  language: 'auto',
};

const engine: AsrEngine = {
  ep: 'plugin',
  loadMs: 0,
  warmMs: 0,
  lidAvailable: false,
  warmup: async () => 0,
  transcribe: async () => ({ text: 'ok', inferMs: 1 }),
};

describe('AsrBackendRegistry', () => {
  it('loads a registered backend without coupling worker orchestration to its class', async () => {
    const loader: AsrBackendLoader = {
      id: 'plugin',
      supports: () => true,
      load: async () => ({ engine, ready: { loadMs: 1, warmMs: 2, ep: 'plugin', gpuSuspect: false } }),
    };
    const registry = new AsrBackendRegistry([loader]);
    expect((await registry.load(init)).engine).toBe(engine);
  });

  it('supports prepending an override and rejects duplicate ids', async () => {
    const fallback: AsrBackendLoader = { id: 'fallback', supports: () => true, load: async () => ({ engine, ready: { loadMs: 0, warmMs: 0, ep: 'fallback', gpuSuspect: false } }) };
    const override: AsrBackendLoader = { id: 'override', supports: () => true, load: async () => ({ engine, ready: { loadMs: 0, warmMs: 0, ep: 'override', gpuSuspect: false } }) };
    const registry = new AsrBackendRegistry([fallback]);
    registry.register(override, { prepend: true });
    expect((await registry.load(init)).ready.ep).toBe('override');
    expect(() => registry.register(override)).toThrow(/already registered/);
  });
});
