import type {
  RecordingDataItem,
  RecordingRequest,
  RecordingWorkerInMessage,
  RecordingWorkerOutMessage,
} from './contract';
import { RecordingArchiveManager } from './archiveManager';

interface UtilPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const port = (process as NodeJS.Process & { parentPort?: UtilPort }).parentPort;
if (!port) throw new Error('recording worker must run in an Electron utilityProcess');

let manager: RecordingArchiveManager | null = null;

function post(message: RecordingWorkerOutMessage): void {
  port!.postMessage(message);
}

function activeManager(): RecordingArchiveManager {
  if (!manager) throw new Error('recording worker is not initialized');
  return manager;
}

function emitFailure(info: ReturnType<RecordingArchiveManager['writePcm']>): void {
  if (!info) return;
  post({
    type: 'recording-event',
    event: {
      kind: 'error',
      info,
      message: info.warnings.at(-1) ?? '录音写入失败',
    },
  });
}

function handleData(item: RecordingDataItem): void {
  const recorder = activeManager();
  if (item.kind === 'pcm') {
    emitFailure(recorder.writePcm(
      item.channel,
      item.pcm,
      item.captureTs,
      item.source,
      item.configuredInputId,
    ));
  } else if (item.kind === 'asr-event') {
    recorder.handleAsrEvent(item.event);
  }
}

function handleRequest(request: RecordingRequest): unknown {
  if (request.op === 'init') {
    manager = new RecordingArchiveManager(request.defaultRootDir);
    return null;
  }
  const recorder = activeManager();
  switch (request.op) {
    case 'start':
      return recorder.start(request.input);
    case 'pause':
      return recorder.pause();
    case 'resume':
      return recorder.resume();
    case 'stop':
      return request.error ? recorder.fail(request.error) : recorder.stop();
    case 'add-warning':
      recorder.addWarning(request.message);
      return null;
    case 'input-failed':
      recorder.markInputFailed(request.inputId, request.message);
      return null;
    case 'transcript-audit':
      return recorder.appendTranscriptAudit(request.input);
    case 'begin-hook':
      return recorder.beginHook(request.runId, request.patch);
    case 'finish-hook':
      recorder.finishHook(request.runId, request.patch);
      return null;
    case 'recover':
      return recorder.recoverIncomplete(request.rootDir);
  }
}

port.on('message', (event) => {
  const message = event.data as RecordingWorkerInMessage;
  if (message.type === 'shutdown') {
    try {
      manager?.stop();
    } catch (error) {
      post({ type: 'worker-error', message: (error as Error).message });
    }
    setImmediate(() => process.exit(0));
    return;
  }
  if (message.type === 'data-batch') {
    try {
      for (const item of message.items) handleData(item);
    } catch (error) {
      post({ type: 'worker-error', message: (error as Error).message });
    } finally {
      post({ type: 'batch-ack', batchId: message.batchId });
    }
    return;
  }
  try {
    const result = handleRequest(message.request);
    post({ type: 'response', requestId: message.requestId, ok: true, result });
  } catch (error) {
    post({
      type: 'response',
      requestId: message.requestId,
      ok: false,
      error: (error as Error).message,
    });
  }
});
