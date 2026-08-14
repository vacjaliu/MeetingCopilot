const { app, utilityProcess } = require('electron');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join, resolve } = require('path');

const root = resolve(__dirname, '..');
const archiveRoot = mkdtempSync(join(tmpdir(), 'meeting-copilot-recording-worker-'));
let child;
let sequence = 0;
const pending = new Map();

function request(request) {
  const requestId = `smoke-${++sequence}`;
  return new Promise((resolveRequest, rejectRequest) => {
    pending.set(requestId, { resolve: resolveRequest, reject: rejectRequest });
    child.postMessage({ type: 'request', requestId, request });
  });
}

function batch(items) {
  const batchId = `smoke-batch-${++sequence}`;
  return new Promise((resolveBatch) => {
    pending.set(batchId, { resolve: resolveBatch, reject: resolveBatch });
    child.postMessage({ type: 'data-batch', batchId, items });
  });
}

app.whenReady().then(async () => {
  try {
    child = utilityProcess.fork(join(root, 'out/main/recordingWorker.js'), [], {
      serviceName: 'MeetingCopilot Recording Smoke',
      stdio: 'pipe',
    });
    child.on('message', (message) => {
      if (message.type === 'response') {
        const waiter = pending.get(message.requestId);
        pending.delete(message.requestId);
        if (!waiter) return;
        if (message.ok) waiter.resolve(message.result);
        else waiter.reject(new Error(message.error));
      } else if (message.type === 'batch-ack') {
        pending.get(message.batchId)?.resolve();
        pending.delete(message.batchId);
      }
    });
    await request({ op: 'init', defaultRootDir: archiveRoot });
    const startedAt = Date.now();
    const info = await request({
      op: 'start',
      input: {
        sessionId: 'recording-worker-smoke',
        sessionName: 'Recording Worker Smoke',
        startedAt,
        rootDir: archiveRoot,
        inputs: [{ id: 'mic', kind: 'microphone', role: 'me', label: '我', enabled: true }],
      },
    });
    const pcm = new Float32Array(1600).buffer;
    await batch([{
      kind: 'pcm',
      channel: 'me',
      pcm,
      captureTs: startedAt + 100,
      source: { kind: 'microphone', inputId: 'mic', label: '我' },
      configuredInputId: 'mic',
    }]);
    const stopped = await request({ op: 'stop' });
    const wav = join(info.dir, 'audio', 'mic.wav');
    const manifest = JSON.parse(readFileSync(join(info.dir, 'manifest.json'), 'utf8'));
    if (!stopped || stopped.status !== 'stopped' || manifest.status !== 'stopped' || !existsSync(wav)) {
      throw new Error('recording worker did not finalize the archive');
    }
    console.log('RECORDING_WORKER_SMOKE_OK');
  } catch (error) {
    console.error(`RECORDING_WORKER_SMOKE_FAIL: ${error.message}`);
    process.exitCode = 1;
  } finally {
    child?.postMessage({ type: 'shutdown' });
    setTimeout(() => {
      child?.kill();
      rmSync(archiveRoot, { recursive: true, force: true });
      app.quit();
    }, 100);
  }
});
