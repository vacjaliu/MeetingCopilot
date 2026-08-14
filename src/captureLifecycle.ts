export type CapturePhase = 'idle' | 'starting' | 'recording' | 'pausing' | 'paused' | 'stopping';
export type InputCapturePhase = 'idle' | 'starting' | 'active' | 'stopping' | 'stopped' | 'failed';
export type AsrDrainPhase = 'idle' | 'draining' | 'drained' | 'timed-out' | 'failed';
export type ArchivePhase = 'disabled' | 'starting' | 'recording' | 'pausing' | 'paused' | 'stopping' | 'stopped' | 'failed';

export interface CaptureLifecycleState {
  phase: CapturePhase;
  inputs: { phase: InputCapturePhase; error?: string };
  asrDrain: { phase: AsrDrainPhase; error?: string };
  archive: { phase: ArchivePhase; error?: string };
  lastError?: string;
}

export const INITIAL_CAPTURE_LIFECYCLE: CaptureLifecycleState = {
  phase: 'idle',
  inputs: { phase: 'idle' },
  asrDrain: { phase: 'idle' },
  archive: { phase: 'disabled' },
};

export type CaptureLifecycleAction =
  | { type: 'start-begin'; resuming: boolean; archiveEnabled: boolean }
  | { type: 'inputs-started' }
  | { type: 'archive-active' }
  | { type: 'capture-active' }
  | { type: 'start-failed'; previous: 'idle' | 'paused'; error: string; archiveFailed: boolean }
  | { type: 'shutdown-begin'; mode: 'pause' | 'stop' }
  | { type: 'inputs-settled'; error?: string }
  | { type: 'drain-settled'; result: 'drained' | 'timed-out' | 'failed'; error?: string }
  | { type: 'archive-settled'; result: 'paused' | 'stopped' | 'failed'; error?: string }
  | { type: 'shutdown-complete'; mode: 'pause' | 'stop'; error?: string }
  | { type: 'archive-event'; status: 'recording' | 'paused' | 'stopped' | 'failed' };

export function captureLifecycleReducer(
  state: CaptureLifecycleState,
  action: CaptureLifecycleAction,
): CaptureLifecycleState {
  switch (action.type) {
    case 'start-begin':
      return {
        phase: 'starting',
        inputs: { phase: 'starting' },
        asrDrain: { phase: 'idle' },
        archive: {
          phase: action.resuming
            ? 'paused'
            : action.archiveEnabled
              ? 'starting'
              : 'disabled',
        },
      };
    case 'inputs-started':
      return { ...state, inputs: { phase: 'active' } };
    case 'archive-active':
      return { ...state, archive: { phase: 'recording' } };
    case 'capture-active':
      return { ...state, phase: 'recording', lastError: undefined };
    case 'start-failed':
      return {
        ...state,
        phase: action.previous,
        inputs: { phase: 'failed', error: action.error },
        archive: action.archiveFailed
          ? { phase: 'failed', error: action.error }
          : state.archive,
        lastError: action.error,
      };
    case 'shutdown-begin':
      return {
        ...state,
        phase: action.mode === 'pause' ? 'pausing' : 'stopping',
        inputs: { phase: 'stopping' },
        asrDrain: { phase: 'draining' },
        archive: state.archive.phase === 'disabled'
          ? state.archive
          : { phase: action.mode === 'pause' ? 'pausing' : 'stopping' },
        lastError: undefined,
      };
    case 'inputs-settled':
      return {
        ...state,
        inputs: action.error ? { phase: 'failed', error: action.error } : { phase: 'stopped' },
      };
    case 'drain-settled':
      return {
        ...state,
        asrDrain: { phase: action.result, ...(action.error ? { error: action.error } : {}) },
      };
    case 'archive-settled':
      return {
        ...state,
        archive: { phase: action.result, ...(action.error ? { error: action.error } : {}) },
      };
    case 'shutdown-complete':
      return {
        ...state,
        phase: action.mode === 'pause' ? 'paused' : 'idle',
        lastError: action.error,
      };
    case 'archive-event':
      return { ...state, archive: { phase: action.status } };
  }
}

export function visibleCapturePhase(
  phase: CapturePhase,
): 'idle' | 'starting' | 'recording' | 'paused' {
  if (phase === 'pausing' || phase === 'stopping') return 'recording';
  return phase;
}
