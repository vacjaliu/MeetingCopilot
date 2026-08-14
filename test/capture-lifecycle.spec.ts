import { describe, expect, it } from 'vitest';
import {
  INITIAL_CAPTURE_LIFECYCLE,
  captureLifecycleReducer,
  visibleCapturePhase,
  type CaptureLifecycleState,
} from '../src/captureLifecycle';

describe('capture lifecycle', () => {
  it('models inputs, ASR drain, and archive independently during a clean stop', () => {
    let state = captureLifecycleReducer(INITIAL_CAPTURE_LIFECYCLE, {
      type: 'start-begin',
      resuming: false,
      archiveEnabled: true,
    });
    state = captureLifecycleReducer(state, { type: 'inputs-started' });
    state = captureLifecycleReducer(state, { type: 'archive-active' });
    state = captureLifecycleReducer(state, { type: 'capture-active' });
    state = captureLifecycleReducer(state, { type: 'shutdown-begin', mode: 'stop' });
    state = captureLifecycleReducer(state, { type: 'inputs-settled' });
    state = captureLifecycleReducer(state, { type: 'drain-settled', result: 'drained' });
    state = captureLifecycleReducer(state, { type: 'archive-settled', result: 'stopped' });
    state = captureLifecycleReducer(state, { type: 'shutdown-complete', mode: 'stop' });

    expect(state).toMatchObject({
      phase: 'idle',
      inputs: { phase: 'stopped' },
      asrDrain: { phase: 'drained' },
      archive: { phase: 'stopped' },
    });
  });

  it('still converges to a recoverable paused state when drain and archive fail', () => {
    let state: CaptureLifecycleState = {
      ...INITIAL_CAPTURE_LIFECYCLE,
      phase: 'recording' as const,
      inputs: { phase: 'active' as const },
      archive: { phase: 'recording' as const },
    };
    state = captureLifecycleReducer(state, { type: 'shutdown-begin', mode: 'pause' });
    state = captureLifecycleReducer(state, { type: 'inputs-settled' });
    state = captureLifecycleReducer(state, {
      type: 'drain-settled',
      result: 'failed',
      error: 'drain failed',
    });
    state = captureLifecycleReducer(state, {
      type: 'archive-settled',
      result: 'failed',
      error: 'archive failed',
    });
    state = captureLifecycleReducer(state, {
      type: 'shutdown-complete',
      mode: 'pause',
      error: 'drain failed; archive failed',
    });

    expect(state.phase).toBe('paused');
    expect(state.asrDrain.phase).toBe('failed');
    expect(state.archive.phase).toBe('failed');
    expect(state.lastError).toContain('archive failed');
    expect(visibleCapturePhase('stopping')).toBe('recording');
  });
});
