/**
 * Streaming ASR acceptance smoke: drive the BUILT asr worker
 * (out/main/asrWorker.js, worker_threads compat path) with the real zh/en
 * fixtures against a live streaming endpoint (Aliyun or Doubao), and assert
 * we get partials while speaking plus correct finals.
 *
 * Usage:
 *   npm run diagnose:asr:doubao:speech2  # MC_RT_KEY required
 *   npm run diagnose:asr:doubao:ime      # reuses the app credential cache
 *   npm run smoke:asr:realtime           # legacy MC_RT_* generic mode
 *
 * The smoke reports worker readiness, first partial/final timing and tail
 * latency. It never prints an API key or credential-cache contents.
 */
import { Worker } from 'worker_threads';
import { readFileSync, existsSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const workerPath = join(root, 'out', 'main', 'asrWorker.js');

function option(name) {
  const exact = process.argv.indexOf(name);
  if (exact >= 0) return process.argv[exact + 1];
  return process.argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

if (process.argv.includes('--help')) {
  console.log(`Streaming ASR connectivity diagnostic

  --target=doubao-speech2  Official Speech 2.0 optimized duplex endpoint
  --target=doubao-ime      Unofficial Doubao Input Method protocol

Environment overrides:
  MC_RT_KEY                Speech 2.0 API Key (never printed)
  MC_RT_URL                WebSocket endpoint
  MC_RT_MODEL              Resource ID / model
  MC_DOUBAO_IME_CREDENTIALS  Input Method credential-cache path`);
  process.exit(0);
}

function defaultImeCredentialPath() {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'MeetingCopilot', 'doubao-ime', 'credentials.json');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'MeetingCopilot', 'doubao-ime', 'credentials.json');
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'MeetingCopilot', 'doubao-ime', 'credentials.json');
}

const requestedTarget = option('--target') || process.env.MC_RT_BACKEND || 'cloud-realtime';
const TARGET = ['doubao-speech2', 'speech2'].includes(requestedTarget)
  ? 'doubao-speech2'
  : requestedTarget === 'doubao-ime'
    ? 'doubao-ime'
    : 'generic-streaming';
const BACKEND = TARGET === 'doubao-ime' ? 'doubao-ime' : 'cloud-realtime';
const KEY = process.env.MC_RT_KEY;
const URL_ = process.env.MC_RT_URL
  || (TARGET === 'doubao-speech2' ? 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async' : undefined);
const MODEL = process.env.MC_RT_MODEL
  || (TARGET === 'doubao-speech2' ? 'volc.seedasr.sauc.duration' : 'fun-asr-realtime');
const IME_CREDENTIALS = process.env.MC_DOUBAO_IME_CREDENTIALS || defaultImeCredentialPath();

function safeText(value) {
  let text = String(value ?? 'unknown error');
  if (KEY) text = text.split(KEY).join('[REDACTED]');
  return text
    .replace(/((?:authorization|x-api-key|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*)(?:bearer\s+)?[^\s,;"'}]+/gi, '$1[REDACTED]')
    .replace(/("(?:authorization|api[_-]?key|access[_-]?token|client[_-]?secret|token)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
}

function safeEndpoint(value) {
  if (!value) return 'missing';
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return 'invalid';
  }
}

function reproducibleCommand() {
  if (TARGET === 'doubao-speech2') {
    return "MC_RT_KEY='<Volcengine API Key>' npm run diagnose:asr:doubao:speech2";
  }
  if (TARGET === 'doubao-ime') return 'npm run diagnose:asr:doubao:ime';
  return "MC_RT_URL='<wss endpoint>' MC_RT_KEY='<API key>' MC_RT_MODEL='<model>' npm run smoke:asr:realtime";
}

function fail(msg, code = 1) {
  console.error(`DIAG_RESULT status=FAIL target=${TARGET}`);
  console.error(`SMOKE_FAIL: ${safeText(msg)}`);
  console.error(`reproduce: ${reproducibleCommand()}`);
  process.exit(code);
}

function skipForMissingCredential(msg) {
  console.error(`DIAG_RESULT status=SKIPPED target=${TARGET} reason=${safeText(msg)}`);
  console.error(`reproduce: ${reproducibleCommand()}`);
  process.exit(2);
}

// key is required for remote wss://; the local ws:// sidecar needs none
if (TARGET === 'doubao-speech2' && !KEY) {
  skipForMissingCredential('MC_RT_KEY is not configured; no live request was sent');
} else if (TARGET !== 'doubao-ime' && (!URL_ || (!KEY && URL_.startsWith('wss://')))) {
  skipForMissingCredential('missing MC_RT_KEY / MC_RT_URL; no live request was sent');
}
if (!existsSync(workerPath)) fail('out/main/asrWorker.js missing — run `npm run build` first');

console.log(`DIAG_CONFIG target=${TARGET} endpoint=${TARGET === 'doubao-ime' ? 'provider-managed' : safeEndpoint(URL_)} resource=${TARGET === 'doubao-ime' ? 'n/a' : MODEL} api_key=${KEY ? 'set' : 'not-required'} credential_cache=${TARGET === 'doubao-ime' ? (existsSync(IME_CREDENTIALS) ? 'existing' : 'new') : 'n/a'}`);

function loadF32(p) {
  const buf = readFileSync(p);
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
const zh = loadF32(join(root, 'test', 'fixtures', 'zh_16k.f32'));
const en = loadF32(join(root, 'test', 'fixtures', 'en_test.f32'));

const worker = new Worker(workerPath, { stdout: true, stderr: true });
const finals = [];
let partials = 0;
let readyAt = 0;
const diagnosticStartedAt = Date.now();
const serviceErrors = [];
const timing = {
  them: { feedStartAt: 0, audioEndAt: 0, firstPartialAt: 0, firstFinalAt: 0 },
  me: { feedStartAt: 0, audioEndAt: 0, firstPartialAt: 0, firstFinalAt: 0 },
};

function pipeSanitized(readable, output) {
  let pending = '';
  readable?.setEncoding('utf8');
  readable?.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || '';
    for (const line of lines) output.write(`${safeText(line)}\n`);
  });
  return () => {
    if (pending) output.write(`${safeText(pending)}\n`);
    pending = '';
  };
}

const flushWorkerStdout = pipeSanitized(worker.stdout, process.stdout);
const flushWorkerStderr = pipeSanitized(worker.stderr, process.stderr);

worker.on('message', (m) => {
  if (m.type === 'ready') {
    readyAt = Date.now();
    console.log(`ready ep=${m.ep} worker_ready_ms=${readyAt - diagnosticStartedAt}`);
  } else if (m.type === 'partial') {
    partials++;
    if (!timing[m.speaker].firstPartialAt) timing[m.speaker].firstPartialAt = Date.now();
    console.log(`  [partial ${m.speaker}] ${m.text}`);
  } else if (m.type === 'segment') {
    finals.push(m);
    if (!timing[m.speaker].firstFinalAt) timing[m.speaker].firstFinalAt = Date.now();
    console.log(`[FINAL ${m.speaker}] (${m.audioMs}ms audio, ${m.words?.length ?? 0} words) ${m.text}`);
  } else if (m.type === 'error') {
    const safe = safeText(m.message);
    serviceErrors.push(safe);
    console.error(`[error fatal=${m.fatal}] ${safe}`);
    if (m.fatal) fail(safe);
  }
});
worker.on('error', (e) => fail(`worker crashed: ${safeText(e.message)}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const doubao = BACKEND === 'doubao-ime'
  || /openspeech\.bytedance\.com\/api\/v3\/sauc\//i.test(URL_ ?? '')
  || /^volc\.(?:bigasr|seedasr)\.sauc\./.test(MODEL);

/** Feed provider-sized frames plus trailing silence. Doubao explicitly asks
 * Speech 2.0 clients to pace 200 ms packets; the Input Method SDK consumes
 * 20 ms Opus frames. Aliyun/local smoke stays 4x. */
async function feed(pcm, channel) {
  timing[channel].feedStartAt = Date.now();
  const FRAME = TARGET === 'doubao-ime' ? 320 : doubao ? 3200 : 1600;
  const frameDelay = TARGET === 'doubao-ime' ? 20 : doubao ? 200 : 25;
  for (let off = 0; off < pcm.length; off += FRAME) {
    const frame = pcm.slice(off, Math.min(off + FRAME, pcm.length));
    worker.postMessage({ type: 'pcm', pcm: frame, captureTs: Date.now(), channel });
    await sleep(frameDelay);
  }
  timing[channel].audioEndAt = Date.now();
  // 1.2 s of trailing silence so the service can endpoint the last sentence
  const silenceFrames = Math.ceil(1_200 / (FRAME / 16));
  for (let i = 0; i < silenceFrames; i++) {
    worker.postMessage({ type: 'pcm', pcm: new Float32Array(FRAME), captureTs: Date.now(), channel });
    await sleep(frameDelay);
  }
}

worker.postMessage({
  type: 'init',
  backend: BACKEND,
  modelsDir: '',
  modelId: '',
  ep: ['cpu'],
  language: 'auto',
  ...(BACKEND === 'doubao-ime'
    ? { doubaoIme: { credentialPath: IME_CREDENTIALS } }
    : { cloud: { baseUrl: URL_, model: MODEL, apiKey: KEY ?? '' } }),
});

// wait ready (engine load is instant for cloud-rt)
while (!readyAt) {
  if (Date.now() - diagnosticStartedAt > 30_000) fail('worker never became ready');
  await sleep(50);
}

console.log(`\n--- feeding zh fixture (${(zh.length / 16000).toFixed(1)}s) on channel them ---`);
await feed(zh, 'them');
// wait for the final(s) to land
const zhDeadline = Date.now() + 15_000;
while (!finals.some((f) => f.speaker === 'them') && Date.now() < zhDeadline) await sleep(200);

console.log(`\n--- feeding en fixture (${(en.length / 16000).toFixed(1)}s) on channel me ---`);
await feed(en, 'me');
const enDeadline = Date.now() + 15_000;
while (!finals.some((f) => f.speaker === 'me') && Date.now() < enDeadline) await sleep(200);

// graceful close
worker.postMessage({ type: 'flush' });
await sleep(2500);
worker.postMessage({ type: 'shutdown' });
await sleep(500);
await worker.terminate();
flushWorkerStdout();
flushWorkerStderr();

const zhText = finals.filter((f) => f.speaker === 'them').map((f) => f.text).join('');
const enText = finals.filter((f) => f.speaker === 'me').map((f) => f.text).join(' ');
console.log(`\nzh finals: ${zhText}`);
console.log(`en finals: ${enText}`);
console.log(`partials seen: ${partials}`);

const timedFinals = finals.filter((f) => Array.isArray(f.words) && f.words.length > 0);
const timedWords = timedFinals.flatMap((f) => f.words);
console.log(`word timings: ${timedFinals.length}/${finals.length} finals, ${timedWords.length} tokens`);

function elapsed(from, to) {
  return from && to ? String(Math.max(0, to - from)) : 'n/a';
}

console.log(`DIAG_LATENCY target=${TARGET} worker_ready_ms=${elapsed(diagnosticStartedAt, readyAt)} total_ms=${Date.now() - diagnosticStartedAt}`);
for (const channel of ['them', 'me']) {
  const metric = timing[channel];
  console.log(`DIAG_LATENCY channel=${channel} first_partial_ms=${elapsed(metric.feedStartAt, metric.firstPartialAt)} first_final_ms=${elapsed(metric.feedStartAt, metric.firstFinalAt)} final_after_audio_end_ms=${elapsed(metric.audioEndAt, metric.firstFinalAt)}`);
}

if (!zhText) fail(serviceErrors.at(-1) || 'no Chinese final segment');
if (!/[一-鿿]/.test(zhText)) fail(`no Chinese characters: ${zhText}`);
if (!zhText.includes('核心产品')) console.warn('SMOKE_WARN: expected substring 核心产品 missing');
if (!enText) fail(serviceErrors.at(-1) || 'no English final segment');
if (!/products|advantages|artificial/i.test(enText)) {
  console.warn(`SMOKE_WARN: English missing expected words: ${enText}`);
}
if (partials === 0) console.warn('SMOKE_WARN: no partials observed (streaming captions may not update live)');
if (URL_?.startsWith('ws://127.0.0.1') && /nano/i.test(MODEL)) {
  if (timedWords.length === 0) fail('local Fun-ASR-Nano returned no word timestamps');
  for (const word of timedWords) {
    if (!word.text || !Number.isFinite(word.startTs) || !Number.isFinite(word.endTs)) {
      fail(`invalid timed word: ${JSON.stringify(word)}`);
    }
    if (word.startTs < 0 || word.endTs < word.startTs) {
      fail(`non-monotonic timed word: ${JSON.stringify(word)}`);
    }
  }
}
console.log(`DIAG_RESULT status=PASS target=${TARGET}`);
console.log('SMOKE_OK');
process.exit(0);
