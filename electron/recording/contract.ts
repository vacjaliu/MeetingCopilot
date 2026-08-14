import type {
  AsrEvent,
  AudioSourceRef,
  RecordingEvent,
  RecordingHookRequest,
  RecordingInfo,
  TranscriptAuditRequest,
} from '../../shared/protocol';
import type { RecordingHookAuditPatch, RecordingStart } from './archiveManager';

export type RecordingDataItem =
  | {
      kind: 'pcm';
      channel: 'them' | 'me';
      pcm: ArrayBuffer;
      captureTs: number;
      source?: AudioSourceRef;
      configuredInputId?: string;
    }
  | { kind: 'asr-event'; event: AsrEvent };

export type RecordingRequest =
  | { op: 'init'; defaultRootDir: string }
  | { op: 'start'; input: RecordingStart }
  | { op: 'pause' }
  | { op: 'resume' }
  | { op: 'stop'; error?: string }
  | { op: 'add-warning'; message: string }
  | { op: 'input-failed'; inputId: string; message: string }
  | { op: 'transcript-audit'; input: TranscriptAuditRequest }
  | { op: 'begin-hook'; runId: string; patch?: RecordingHookAuditPatch }
  | { op: 'finish-hook'; runId: string; patch: RecordingHookAuditPatch }
  | { op: 'recover'; rootDir: string };

export type RecordingWorkerInMessage =
  | { type: 'request'; requestId: string; request: RecordingRequest }
  | { type: 'data-batch'; batchId: string; items: RecordingDataItem[] }
  | { type: 'shutdown' };

export type RecordingWorkerOutMessage =
  | { type: 'response'; requestId: string; ok: true; result: unknown }
  | { type: 'response'; requestId: string; ok: false; error: string }
  | { type: 'batch-ack'; batchId: string }
  | { type: 'recording-event'; event: RecordingEvent }
  | { type: 'worker-error'; message: string };

export interface RecordingHookWorkerInput extends RecordingHookRequest {
  recording: RecordingInfo;
}
