/** Real-model acceptance smoke for speaker embedding and diarization. */
import { Worker } from 'worker_threads';
import { existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerPath = join(root, 'out', 'main', 'speakerEmbeddingWorker.js');
const cacheDir = process.env.MC_SPEAKER_MODEL_CACHE || join(tmpdir(), 'mc-speaker-model-smoke');

function fail(message) {
  throw new Error(`SPEAKER_SMOKE_FAIL: ${message}`);
}

if (!existsSync(workerPath)) fail('built speaker worker missing; run `npm run build` first');

function loadF32(name) {
  const buffer = readFileSync(join(root, 'test', 'fixtures', name));
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4).slice();
}

function concat(...clips) {
  const length = clips.reduce((sum, clip) => sum + clip.length, 0);
  const result = new Float32Array(length);
  let offset = 0;
  for (const clip of clips) {
    result.set(clip, offset);
    offset += clip.length;
  }
  return result;
}

function mix(a, b) {
  const result = new Float32Array(Math.max(a.length, b.length));
  for (let i = 0; i < result.length; i++) {
    const sample = (a[i] ?? 0) + (b[i] ?? 0);
    result[i] = Math.max(-1, Math.min(1, sample * 0.5));
  }
  return result;
}

function cosine(a, b) {
  if (a.length !== b.length || a.length === 0) return Number.NaN;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / Math.sqrt(normA * normB);
}

const zh = loadF32('zh_16k.f32');
const en = loadF32('en_test.f32');
const worker = new Worker(workerPath);
const pending = new Map();
let readyResolve;
let readyReject;
const ready = new Promise((resolveReady, rejectReady) => {
  readyResolve = resolveReady;
  readyReject = rejectReady;
});

worker.on('message', (message) => {
  if (message.type === 'ready') readyResolve(message);
  if (message.type === 'result') {
    const entry = pending.get(message.requestId);
    pending.delete(message.requestId);
    entry?.resolve(message);
  }
  if (message.type === 'error') {
    const entry = message.requestId ? pending.get(message.requestId) : undefined;
    if (message.requestId) pending.delete(message.requestId);
    (entry?.reject ?? readyReject)(new Error(message.message));
  }
});
worker.on('error', (error) => {
  readyReject(error);
  for (const entry of pending.values()) entry.reject(error);
  pending.clear();
});

function embed(requestId, pcm) {
  return new Promise((resolveResult, rejectResult) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      rejectResult(new Error(`${requestId} timed out`));
    }, 180_000);
    pending.set(requestId, {
      resolve: (result) => {
        clearTimeout(timer);
        resolveResult(result);
      },
      reject: (error) => {
        clearTimeout(timer);
        rejectResult(error);
      },
    });
    worker.postMessage({ type: 'embed', requestId, pcm });
  });
}

function inspect(name, result) {
  const speakers = [...new Set(result.turns.map((turn) => turn.localSpeaker))];
  const overlaps = result.turns.filter((turn) => turn.overlap).length;
  console.log(
    `${name}: embedding=${result.embedding.length}, speakers=${speakers.length}, ` +
      `turns=${result.turns.length}, voices=${result.voices.length}, overlaps=${overlaps}, ` +
      `complete=${result.diarizationComplete}`,
  );
  return { speakers, overlaps };
}

try {
  worker.postMessage({ type: 'init', cacheDir });
  await ready;

  const single = await embed('single-zh', zh);
  const singleInfo = inspect('single', single);
  if (single.embedding.length !== 256) fail(`expected 256-d embedding, got ${single.embedding.length}`);
  if (singleInfo.speakers.length !== 1) fail(`single fixture produced ${singleInfo.speakers.length} speakers`);
  if (singleInfo.overlaps !== 0) fail('single fixture was marked as overlap');
  if (single.voices.length !== 1 || single.voices[0].embedding.length !== 256) {
    fail('single fixture did not produce one valid local voice embedding');
  }

  const zhFirst = await embed('zh-first-half', zh.slice(0, 96_000));
  const zhLast = await embed('zh-last-half', zh.slice(-96_000));
  const enOnly = await embed('en-only', en);
  const sameVoiceScore = cosine(zhFirst.embedding, zhLast.embedding);
  const differentVoiceScore = cosine(zhFirst.embedding, enOnly.embedding);
  console.log(
    `voice scores: same=${sameVoiceScore.toFixed(4)}, different=${differentVoiceScore.toFixed(4)}, ` +
      `gap=${(sameVoiceScore - differentVoiceScore).toFixed(4)}`,
  );
  if (sameVoiceScore < 0.78) fail('same fixture voice did not pass the configured match threshold');
  if (differentVoiceScore >= 0.78 || sameVoiceScore - differentVoiceScore < 0.08) {
    console.warn('SPEAKER_SMOKE_WARN: fixture voices do not satisfy the configured open-set separation');
  }

  const switched = await embed('speaker-switch', concat(zh, new Float32Array(8_000), en));
  const switchedInfo = inspect('switch', switched);
  if (switchedInfo.speakers.length < 2 || switched.voices.length < 2) {
    fail('two-speaker fixture was not separated into two voices');
  }

  const overlapped = await embed('synthetic-overlap', mix(zh, en));
  const overlapInfo = inspect('overlap', overlapped);
  if (overlapInfo.overlaps === 0) {
    fail('synthetic overlap was not detected by the real model');
  }

  const long = await embed('long-audio', concat(zh, en, zh, en));
  inspect('long', long);
  if (long.diarizationComplete !== false) fail('audio over 30 seconds was not marked incomplete');

  console.log('SPEAKER_SMOKE_OK');
} finally {
  worker.postMessage({ type: 'shutdown' });
  await worker.terminate();
}
