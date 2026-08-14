import { utilityProcess } from 'electron';
import { join } from 'path';
import type {
  AsrEvent,
  AudioSourceRef,
  RecordingEvent,
  RecordingInfo,
  TranscriptAuditRequest,
  TranscriptAuditResult,
} from '../../shared/protocol';
import type { RecordingHookAuditPatch, RecordingStart } from './archiveManager';
import type {
  RecordingDataItem,
  RecordingRequest,
  RecordingWorkerInMessage,
  RecordingWorkerOutMessage,
} from './contract';
import { BoundedBatchQueue } from './queue';

const DATA_QUEUE_CAPACITY = 256;
const DATA_BATCH_SIZE = 16;

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class RecordingArchiveHost {
  private child: Electron.UtilityProcess | null = null;
  private readonly dataQueue = new BoundedBatchQueue<RecordingDataItem>(DATA_QUEUE_CAPACITY);
  private readonly controlQueue: {
    message: RecordingWorkerInMessage;
    pending: PendingRequest;
    dataBeforeRequest: number;
  }[] = [];
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly listeners = new Set<(event: RecordingEvent) => void>();
  private sequence = 0;
  private inFlight = false;
  private activeInfo: RecordingInfo | null = null;
  private overflowWarningPending = false;

  onEvent(listener: (event: RecordingEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: RecordingEvent): void {
    if ('info' in event && event.info) {
      this.activeInfo = ['stopped', 'recovered', 'error'].includes(event.kind)
        ? null
        : event.info;
    }
    for (const listener of this.listeners) listener(event);
  }

  async startWorker(defaultRootDir: string): Promise<void> {
    if (this.child) return;
    const child = utilityProcess.fork(join(__dirname, 'recordingWorker.js'), [], {
      serviceName: 'MeetingCopilot Recording',
      stdio: 'pipe',
    });
    this.child = child;
    child.stdout?.on('data', (data: Buffer) => process.stdout.write(data));
    child.stderr?.on('data', (data: Buffer) => process.stderr.write(data));
    child.on('message', (message: RecordingWorkerOutMessage) => this.handleWorkerMessage(message));
    child.on('exit', (code) => {
      if (this.child === child) this.child = null;
      this.inFlight = false;
      this.dataQueue.clear();
      const error = new Error(`recording process exited with code ${code ?? 'unknown'}`);
      for (const pending of this.pendingRequests.values()) pending.reject(error);
      this.pendingRequests.clear();
      for (const queued of this.controlQueue.splice(0)) queued.pending.reject(error);
      if (code !== 0) this.emit({ kind: 'error', message: error.message });
    });
    await this.request({ op: 'init', defaultRootDir });
  }

  private handleWorkerMessage(message: RecordingWorkerOutMessage): void {
    if (message.type === 'recording-event') {
      this.emit(message.event);
      return;
    }
    if (message.type === 'worker-error') {
      this.emit({ kind: 'error', message: message.message, info: this.activeInfo ?? undefined });
      return;
    }
    this.inFlight = false;
    if (message.type === 'response') {
      const pending = this.pendingRequests.get(message.requestId);
      this.pendingRequests.delete(message.requestId);
      if (pending) {
        if (message.ok) pending.resolve(message.result);
        else pending.reject(new Error(message.error));
      }
    }
    this.pump();
  }

  private request<T>(request: RecordingRequest): Promise<T> {
    if (!this.child) return Promise.reject(new Error('recording process is not running'));
    const requestId = `recording-${++this.sequence}-${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      const pending: PendingRequest = { resolve: (value) => resolve(value as T), reject };
      this.controlQueue.push({
        message: { type: 'request', requestId, request },
        pending,
        // Pause/stop/audit requests must observe every data item that was
        // already accepted. New data may continue to queue behind this barrier.
        dataBeforeRequest: this.dataQueue.length,
      });
      this.pump();
    });
  }

  private enqueue(item: RecordingDataItem): void {
    if (!this.child) return;
    const dropped = this.dataQueue.push(item);
    if (dropped && !this.overflowWarningPending) {
      this.overflowWarningPending = true;
      const message = '录音写入队列已满，已丢弃最旧音频帧；请检查存盘磁盘性能';
      this.emit({ kind: 'warning', message, info: this.activeInfo ?? undefined });
      void this.addWarning(message).finally(() => {
        this.overflowWarningPending = false;
      });
    }
    this.pump();
  }

  private pump(): void {
    if (this.inFlight || !this.child) return;
    const control = this.controlQueue[0];
    if (control?.dataBeforeRequest) {
      const items = this.dataQueue.take(Math.min(DATA_BATCH_SIZE, control.dataBeforeRequest));
      if (items.length) {
        control.dataBeforeRequest -= items.length;
        const batchId = `recording-batch-${++this.sequence}`;
        this.inFlight = true;
        this.child.postMessage({ type: 'data-batch', batchId, items } satisfies RecordingWorkerInMessage);
        return;
      }
      control.dataBeforeRequest = 0;
    }
    if (control) {
      this.controlQueue.shift();
      const requestId = control.message.type === 'request' ? control.message.requestId : '';
      this.pendingRequests.set(requestId, control.pending);
      this.inFlight = true;
      this.child.postMessage(control.message);
      return;
    }
    const items = this.dataQueue.take(DATA_BATCH_SIZE);
    if (!items.length) return;
    const batchId = `recording-batch-${++this.sequence}`;
    this.inFlight = true;
    this.child.postMessage({ type: 'data-batch', batchId, items } satisfies RecordingWorkerInMessage);
  }

  writePcm(
    channel: 'them' | 'me',
    pcm: ArrayBuffer,
    captureTs: number,
    source?: AudioSourceRef,
    configuredInputId?: string,
  ): void {
    this.enqueue({ kind: 'pcm', channel, pcm, captureTs, source, configuredInputId });
  }

  handleAsrEvent(event: AsrEvent): void {
    this.enqueue({ kind: 'asr-event', event });
  }

  addWarning(message: string): Promise<void> {
    return this.request({ op: 'add-warning', message });
  }

  markInputFailed(inputId: string, message: string): void {
    void this.request({ op: 'input-failed', inputId, message }).catch((error) => {
      this.emit({ kind: 'error', message: error.message, info: this.activeInfo ?? undefined });
    });
  }

  async start(input: RecordingStart): Promise<RecordingInfo> {
    const info = await this.request<RecordingInfo>({ op: 'start', input });
    this.activeInfo = info;
    return info;
  }

  async pause(): Promise<RecordingInfo | null> {
    const info = await this.request<RecordingInfo | null>({ op: 'pause' });
    this.activeInfo = info;
    return info;
  }

  async resume(): Promise<RecordingInfo | null> {
    const info = await this.request<RecordingInfo | null>({ op: 'resume' });
    this.activeInfo = info;
    return info;
  }

  async stop(error?: string): Promise<RecordingInfo | null> {
    const info = await this.request<RecordingInfo | null>({ op: 'stop', error });
    this.activeInfo = null;
    return info;
  }

  appendTranscriptAudit(input: TranscriptAuditRequest): Promise<TranscriptAuditResult> {
    return this.request({ op: 'transcript-audit', input });
  }

  beginHook(runId: string, patch?: RecordingHookAuditPatch): Promise<boolean> {
    return this.request({ op: 'begin-hook', runId, patch });
  }

  finishHook(runId: string, patch: RecordingHookAuditPatch): Promise<void> {
    return this.request({ op: 'finish-hook', runId, patch });
  }

  recoverIncomplete(rootDir: string): Promise<RecordingInfo[]> {
    return this.request({ op: 'recover', rootDir });
  }

  get active(): RecordingInfo | null {
    return this.activeInfo;
  }

  async shutdown(): Promise<void> {
    const child = this.child;
    if (!child) return;
    try {
      await this.stop();
    } catch {
      // Best effort: the worker also finalizes its active recording on shutdown.
    }
    this.child = null;
    child.postMessage({ type: 'shutdown' } satisfies RecordingWorkerInMessage);
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 2000))]);
    child.kill();
  }
}
