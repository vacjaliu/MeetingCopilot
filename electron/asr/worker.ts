/**
 * ASR worker: VAD segmentation + Whisper turbo transcription.
 * Never blocks the Electron main thread (PLAN §3.1 hard rule).
 *
 * MUST run as an Electron utilityProcess (own OS process), NOT worker_threads:
 * DML inference inside the Electron main process hangs on real segments once
 * Chromium's GPU work is active (warmup passes, first real pipe() never
 * returns — the Natively "0 transcript segments" symptom, root-caused
 * 2026-07-09). A separate process matches the validated plain-node harness.
 * worker_threads support is kept only as a compat path for tests.
 */
import { parentPort as threadPort } from 'worker_threads';
import { randomUUID } from 'crypto';
import { VadSegmenter } from './vad';
import {
  WhisperEngine,
  isJunkTranscript,
  isStreamingEngine,
  type AsrEngine,
  type StreamingSession,
} from './engine';
import { CloudAsrEngine } from './cloudEngine';
import { AliyunRealtimeEngine } from './aliyunRealtimeEngine';
import { DoubaoRealtimeEngine, isDoubaoRealtimeConfig } from './doubaoRealtimeEngine';
import { DoubaoImeEngine } from './doubaoImeEngine';
import { LanguageRouter, type LidResult } from './langRouter';
import type { WorkerInit, WorkerInMessage, WorkerOutMessage } from './contract';
import type { AudioSourceRef } from '../../shared/protocol';

// Electron utilityProcess exposes process.parentPort (MessageEvent-style).
interface UtilPort {
  on(ev: 'message', cb: (e: { data: unknown }) => void): void;
  postMessage(m: unknown): void;
}
const utilPort = (process as NodeJS.Process & { parentPort?: UtilPort }).parentPort;

if (!utilPort && !threadPort) throw new Error('asr worker must run in utilityProcess or worker_threads');

function post(msg: WorkerOutMessage): void {
  if (utilPort) utilPort.postMessage(msg);
  else threadPort!.postMessage(msg);
}

function listen(cb: (msg: WorkerInMessage) => void): void {
  if (utilPort) utilPort.on('message', (e) => cb(e.data as WorkerInMessage));
  else threadPort!.on('message', (m) => cb(m as WorkerInMessage));
}

type Channel = 'them' | 'me';

interface PendingSegment {
  pcm: Float32Array;
  startTs: number;
  endTs: number;
  vadCloseTs: number;
  speaker: Channel;
  inputKey: string;
  source?: AudioSourceRef;
}

const MAX_QUEUE = 10;
/** idle keep-warm: re-touch DML after this much silence so the first real
 * sentence after a lull doesn't pay a cold-GPU tail (~3.5 s measured) */
const KEEPWARM_IDLE_MS = 45_000;
const KEEPWARM_CHECK_MS = 15_000;

let engine: AsrEngine | null = null;
interface InputState {
  key: string;
  speaker: Channel;
  source?: AudioSourceRef;
  vad: VadSegmenter;
  router: LanguageRouter;
  stream: StreamingSession | null;
  streamSource?: AudioSourceRef;
  streamEpoch: number;
  lastSpeechAt: number;
  ring: { pcm: Float32Array; ms: number }[];
  streamAudio?: StreamAudioBuffer;
}
interface StreamAudioBuffer {
  chunks: { startSample: number; pcm: Float32Array }[];
  totalSamples: number;
}
const inputStates = new Map<string, InputState>();
let localPartials = false;

function inputKey(speaker: Channel, source?: AudioSourceRef): string {
  return source?.inputId || `${speaker}:${source?.kind ?? 'legacy'}:${source?.id ?? ''}`;
}

function stateFor(speaker: Channel, source?: AudioSourceRef): InputState {
  const key = inputKey(speaker, source);
  let state = inputStates.get(key);
  if (!state) {
    const vad = new VadSegmenter();
    if (localPartials) vad.setPartialInterval(PARTIAL_INTERVAL_MS);
    state = {
      key,
      speaker,
      source,
      vad,
      router: new LanguageRouter(),
      stream: null,
      streamEpoch: 0,
      lastSpeechAt: 0,
      ring: [],
      streamAudio: undefined,
    };
    inputStates.set(key, state);
  } else if (source) {
    state.source = source;
  }
  return state;
}
let language: 'auto' | string = 'auto';
let queue: PendingSegment[] = [];
let transcribing = false;
let segCounter = 0;
let shuttingDown = false;
let lastInferTs = Date.now();
let partialBusy = false;
/** Stable identity for finalized segments produced by this worker lifetime. */
const workerStreamEpoch = randomUUID();
/** live partials: on for local (GPU idle), off for cloud (per-call cost) */
const PARTIAL_INTERVAL_MS = 1400;

// ---- true-streaming backend state (backend === 'cloud-realtime') ----
/** ~300 ms pre-roll so the first syllable isn't clipped at session open */
const RING_MS = 300;
/** close the WS after this much silence (cost gate; service dies at ~23 s idle anyway) */
const STREAM_IDLE_CLOSE_MS = 10_000;

setInterval(() => {
  if (!engine || transcribing || shuttingDown || queue.length > 0) return;
  if (engine.ep.startsWith('cloud')) return; // cloud is stateless — nothing to keep warm
  if (Date.now() - lastInferTs < KEEPWARM_IDLE_MS) return;
  transcribing = true;
  const tiny = new Float32Array(4800); // 0.3 s silence
  engine
    .transcribe(tiny, 'english')
    .catch(() => undefined)
    .finally(() => {
      lastInferTs = Date.now();
      transcribing = false;
      void pump();
    });
}, KEEPWARM_CHECK_MS).unref?.();

async function handleInit(init: WorkerInit): Promise<void> {
  try {
    language = init.language;
    if (init.backend === 'doubao-ime') {
      if (!init.doubaoIme) throw new Error('豆包输入法 ASR 未配置');
      engine = await DoubaoImeEngine.load(init.doubaoIme);
      post({ type: 'ready', loadMs: 0, warmMs: 0, ep: engine.ep, gpuSuspect: false });
    } else if (init.backend === 'cloud-realtime') {
      if (!init.cloud) throw new Error('云端流式 ASR 未配置');
      engine = isDoubaoRealtimeConfig(init.cloud)
        ? await DoubaoRealtimeEngine.load(init.cloud)
        : await AliyunRealtimeEngine.load(init.cloud);
      post({ type: 'ready', loadMs: 0, warmMs: 0, ep: engine.ep, gpuSuspect: false });
    } else if (init.backend === 'cloud') {
      if (!init.cloud) throw new Error('云端 ASR 未配置');
      engine = await CloudAsrEngine.load(init.cloud);
      post({ type: 'ready', loadMs: 0, warmMs: 0, ep: 'cloud', gpuSuspect: false });
    } else {
      const eng = await WhisperEngine.load({ modelsDir: init.modelsDir, modelId: init.modelId, ep: init.ep });
      engine = eng;
      const warmMs = await eng.warmup();
      // GPU encoder warm pass is ~120 ms; multi-second warm means CPU fallback.
      const gpuSuspect = init.ep.includes('dml') && warmMs > 4000;
      post({ type: 'ready', loadMs: eng.loadMs, warmMs, ep: eng.ep, gpuSuspect });
      // live partials only for the local GPU engine (cloud = per-call cost)
      localPartials = true;
      for (const state of inputStates.values()) state.vad.setPartialInterval(PARTIAL_INTERVAL_MS);
    }
    post({ type: 'status', state: 'listening', queuedSegments: 0 });
  } catch (e) {
    post({ type: 'error', message: `engine load failed: ${(e as Error).message}`, fatal: true });
  }
}

function handleVadEvents(
  events: ReturnType<VadSegmenter['push']>,
  state: InputState,
): void {
  const channel = state.speaker;
  const source = state.source;
  for (const ev of events) {
    if (ev.type === 'speech-start') {
      post({ type: 'status', state: 'speech', queuedSegments: queue.length });
    } else if (ev.type === 'partial') {
      void doPartial(ev.pcm, state);
    } else if (ev.type === 'segment') {
      if (queue.length >= MAX_QUEUE) {
        queue.shift();
        post({ type: 'error', message: 'transcribe queue overflow, dropped oldest segment', fatal: false });
      }
      queue.push({
        pcm: ev.pcm,
        startTs: ev.startTs,
        endTs: ev.endTs,
        vadCloseTs: Date.now(),
        speaker: channel,
        inputKey: state.key,
        source,
      });
      void pump();
    }
  }
}

// ---- true-streaming path: VAD is only the session gate; the service does
// sentence endpointing and pushes partial/final text itself ----

function ensureStream(state: InputState): void {
  if (state.stream || !engine || !isStreamingEngine(engine)) return;
  const ringDur = state.ring.reduce((a, c) => a + c.ms, 0);
  state.streamEpoch = Date.now() - ringDur;
  const epoch = state.streamEpoch;
  const streamEpoch = randomUUID();
  const audioBuffer: StreamAudioBuffer = { chunks: [], totalSamples: 0 };
  state.streamAudio = audioBuffer;
  state.streamSource = state.source;
  const streamSource = state.source;
  const ch = state.speaker;
  const session = engine.openSession(
    {
      onPartial: (text) => {
        if (!shuttingDown && !isJunkTranscript(text)) {
          post({ type: 'partial', speaker: ch, text, source: streamSource });
        }
      },
      onSentence: (s) => {
        if (shuttingDown || isJunkTranscript(s.text)) return;
        const now = Date.now();
        const id = ++segCounter;
        const utteranceId = s.utteranceId ?? `${state.key}:${streamEpoch}:${id}`;
        const effectiveStreamEpoch = s.streamEpoch ?? streamEpoch;
        const audioMs = Math.max(0, s.endMs - s.beginMs);
        const words = s.words?.map((word) => ({
          text: word.text,
          startTs: epoch + word.startMs,
          endTs: epoch + word.endMs,
          ...(word.confidence === undefined ? {} : { confidence: word.confidence }),
        }));
        post({
          type: 'segment',
          id,
          text: s.text,
          lang: undefined,
          speaker: ch,
          source: streamSource,
          speakerIdentity: s.speakerIdentity,
          utteranceId,
          streamEpoch: effectiveStreamEpoch,
          audioMs,
          words,
          speechStartTs: epoch + s.beginMs,
          speechEndTs: epoch + s.endMs,
          vadCloseTs: epoch + s.endMs,
          inferStartTs: epoch + s.endMs,
          inferEndTs: now,
        });
        const pcm = sliceStreamAudio(audioBuffer, s.beginMs, s.endMs);
        if (pcm.length >= 16_000) {
          post({
            type: 'speaker-sample',
            speaker: ch,
            source: streamSource,
            utteranceId,
            streamEpoch: effectiveStreamEpoch,
            speechMs: audioMs,
            speechStartTs: epoch + s.beginMs,
            pcm,
          });
        }
      },
      onError: (message) => {
        // Ignore a late error from an older socket after a replacement stream
        // has already opened. Otherwise it can tear down the healthy session.
        if (state.stream === session) {
          state.stream = null;
          state.streamAudio = undefined;
        }
        if (!shuttingDown) post({ type: 'error', message: `streaming ASR (${state.key}): ${message}`, fatal: false });
      },
    },
    { language },
  );
  // flush pre-roll first so the first syllable survives, then live frames follow
  for (const c of state.ring) {
    appendStreamAudio(audioBuffer, c.pcm);
    session.push(c.pcm);
  }
  state.ring = [];
  state.stream = session;
  console.log(`[worker] stream open input=${state.key}`);
}

function closeStream(state: InputState): Promise<void> {
  const s = state.stream;
  if (!s) return Promise.resolve();
  state.stream = null;
  state.streamSource = undefined;
  const audioBuffer = state.streamAudio;
  console.log(`[worker] stream close input=${state.key}`);
  return s.close().catch(() => undefined).finally(() => {
    if (state.streamAudio === audioBuffer) state.streamAudio = undefined;
  });
}

const MAX_STREAM_AUDIO_SAMPLES = 16000 * 120;

function appendStreamAudio(buffer: StreamAudioBuffer, pcm: Float32Array): void {
  const copy = pcm.slice();
  buffer.chunks.push({ startSample: buffer.totalSamples, pcm: copy });
  buffer.totalSamples += copy.length;
  const keepAfter = buffer.totalSamples - MAX_STREAM_AUDIO_SAMPLES;
  while (
    buffer.chunks.length > 1 &&
    buffer.chunks[0].startSample + buffer.chunks[0].pcm.length <= keepAfter
  ) {
    buffer.chunks.shift();
  }
}

function sliceStreamAudio(buffer: StreamAudioBuffer, beginMs: number, endMs: number): Float32Array {
  const begin = Math.max(0, Math.floor(beginMs * 16));
  const end = Math.min(buffer.totalSamples, Math.ceil(endMs * 16));
  if (end <= begin) return new Float32Array();
  const pieces: Float32Array[] = [];
  let length = 0;
  for (const chunk of buffer.chunks) {
    const chunkEnd = chunk.startSample + chunk.pcm.length;
    const from = Math.max(begin, chunk.startSample);
    const to = Math.min(end, chunkEnd);
    if (to <= from) continue;
    const piece = chunk.pcm.subarray(from - chunk.startSample, to - chunk.startSample);
    pieces.push(piece);
    length += piece.length;
  }
  const out = new Float32Array(length);
  let offset = 0;
  for (const piece of pieces) {
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}

async function flushAndDrain(requestId?: string): Promise<void> {
  if (engine && isStreamingEngine(engine)) {
    const closing: Promise<void>[] = [];
    for (const state of inputStates.values()) {
      state.vad.flush();
      closing.push(closeStream(state));
    }
    await Promise.all(closing);
  } else {
    for (const state of inputStates.values()) handleVadEvents(state.vad.flush(), state);
    while (transcribing || partialBusy || queue.length > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
  }
  post({ type: 'status', state: 'listening', queuedSegments: 0 });
  if (requestId) post({ type: 'drained', requestId });
}

function handleStreamingPcm(
  pcm: Float32Array,
  state: InputState,
  captureTs: number,
): void {
  const events = state.vad.push(pcm, captureTs);
  for (const ev of events) {
    if (ev.type === 'speech-start') {
      state.lastSpeechAt = Date.now();
      post({ type: 'status', state: 'speech', queuedSegments: 0 });
      ensureStream(state);
    } else if (ev.type === 'segment') {
      // local VAD closed the utterance; keep the WS open for the service's own
      // finalization + possible follow-up sentence (idle timer reaps it)
      post({ type: 'status', state: 'listening', queuedSegments: 0 });
    }
    // 'partial' VAD events are meaningless here (service streams its own)
  }
  if (state.vad.state === 'speech') {
    state.lastSpeechAt = Date.now();
    // A socket/model failure can happen in the middle of a long utterance.
    // Reopen on the next PCM frame instead of waiting for a new speech-start.
    if (!state.stream) ensureStream(state);
  }

  const frameMs = (pcm.length / 16000) * 1000;
  if (state.stream) {
    // stream every frame (speech AND trailing silence) so the service's
    // sentence timing stays continuous; cost is bounded by the idle close
    if (state.streamAudio) appendStreamAudio(state.streamAudio, pcm);
    state.stream.push(pcm);
  } else {
    state.ring.push({ pcm, ms: frameMs });
    let held = state.ring.reduce((a, c) => a + c.ms, 0);
    while (held > RING_MS && state.ring.length > 1) {
      held -= state.ring[0].ms;
      state.ring.shift();
    }
  }
}

/** reap idle streaming sessions (nobody spoke for STREAM_IDLE_CLOSE_MS) */
setInterval(() => {
  if (!engine || !isStreamingEngine(engine) || shuttingDown) return;
  for (const state of inputStates.values()) {
    if (state.stream && state.vad.state !== 'speech' && Date.now() - state.lastSpeechAt > STREAM_IDLE_CLOSE_MS) {
      closeStream(state);
    }
  }
}, 2000).unref?.();

/**
 * Live partial: transcribe the open segment so far and emit a transient text.
 * Never delays a final (skips when the queue is busy) and drops if one is
 * already in flight (latest-wins). Uses the channel's sticky language to avoid
 * paying for LID on every partial.
 */
async function doPartial(pcm: Float32Array, state: InputState): Promise<void> {
  if (!engine || transcribing || partialBusy || queue.length > 0 || shuttingDown) return;
  partialBusy = true;
  try {
    const lang = language === 'auto' ? state.router.currentLang : language;
    const r = await engine.transcribe(pcm, lang);
    if (!isJunkTranscript(r.text) && !transcribing) {
      post({ type: 'partial', speaker: state.speaker, text: r.text, source: state.source });
    }
  } catch {
    /* partials are best-effort */
  } finally {
    partialBusy = false;
    void pump(); // a final may have queued while the partial was running
  }
}

async function pump(): Promise<void> {
  if (transcribing || partialBusy || !engine || shuttingDown) return;
  const seg = queue.shift();
  if (!seg) {
    const speaking = [...inputStates.values()].some((state) => state.vad.state === 'speech');
    post({ type: 'status', state: speaking ? 'speech' : 'listening', queuedSegments: 0 });
    return;
  }
  transcribing = true;
  post({ type: 'status', state: 'transcribing', queuedSegments: queue.length });
  const inferStartTs = Date.now();
  const audioMs = Math.round(seg.pcm.length / 16);

  // 'auto' = real zh/en LID (one decoder step) + sticky routing; an explicit
  // setting bypasses detection entirely.
  const router = inputStates.get(seg.inputKey)?.router ?? new LanguageRouter();
  let effLang: string = language;
  if (language === 'auto' && engine.detectZhEn) {
    let lid: LidResult | null = null;
    if (router.shouldRunLid(audioMs)) {
      try {
        const r = await engine.detectZhEn(seg.pcm);
        if (r) {
          lid = { lang: r.lang, margin: r.margin };
          console.log(`[worker] lid ${r.lang} margin=${r.margin.toFixed(2)} ${r.lidMs}ms`);
        }
      } catch (e) {
        console.warn(`[worker] lid failed: ${(e as Error).message}`);
      }
    }
    effLang = router.decide(audioMs, lid);
  }

  console.log(`[worker] transcribe start speaker=${seg.speaker} audio=${audioMs}ms lang=${effLang}`);
  try {
    const r = await engine.transcribe(seg.pcm, effLang);
    const inferEndTs = Date.now();
    console.log(
      `[worker] seg audio=${audioMs}ms lang=${effLang} infer=${inferEndTs - inferStartTs}ms raw=${JSON.stringify(r.text.slice(0, 80))}`,
    );
    if (process.env.MC_DEBUG_DUMP === '1') {
      const { writeFileSync } = await import('fs');
      writeFileSync(`${process.env.TEMP}/mc-seg-${Date.now()}.f32`, Buffer.from(seg.pcm.buffer, seg.pcm.byteOffset, seg.pcm.byteLength));
    }
    if (!isJunkTranscript(r.text)) {
      const id = ++segCounter;
      const utteranceId = `${seg.inputKey}:${workerStreamEpoch}:${id}`;
      post({
        type: 'segment',
        id,
        text: r.text,
        lang: r.lang ?? (effLang === 'auto' ? undefined : effLang),
        speaker: seg.speaker,
        source: seg.source,
        utteranceId,
        streamEpoch: workerStreamEpoch,
        audioMs,
        words: r.words?.map((word) => ({
          text: word.text,
          startTs: seg.startTs + word.startMs,
          endTs: seg.startTs + word.endMs,
          ...(word.confidence === undefined ? {} : { confidence: word.confidence }),
        })),
        speechStartTs: seg.startTs,
        speechEndTs: seg.endTs,
        vadCloseTs: seg.vadCloseTs,
        inferStartTs,
        inferEndTs,
      });
      post({
        type: 'speaker-sample',
        speaker: seg.speaker,
        source: seg.source,
        utteranceId,
        streamEpoch: workerStreamEpoch,
        speechMs: audioMs,
        speechStartTs: seg.startTs,
        pcm: seg.pcm,
      });
    }
  } catch (e) {
    post({ type: 'error', message: `transcribe failed: ${(e as Error).message}`, fatal: false });
  } finally {
    lastInferTs = Date.now();
    transcribing = false;
    void pump();
  }
}

listen((msg: WorkerInMessage) => {
  switch (msg.type) {
    case 'init':
      void handleInit(msg);
      break;
    case 'pcm': {
      if (!engine) break;
      // serializers may deliver the payload as ArrayBuffer/Uint8Array
      const pcm =
        msg.pcm instanceof Float32Array
          ? msg.pcm
          : new Float32Array(
              (msg.pcm as unknown as ArrayBufferView).buffer ?? (msg.pcm as unknown as ArrayBuffer),
            );
      const ch: Channel = msg.channel === 'me' ? 'me' : 'them';
      const state = stateFor(ch, msg.source);
      if (isStreamingEngine(engine)) handleStreamingPcm(pcm, state, msg.captureTs);
      else handleVadEvents(state.vad.push(pcm, msg.captureTs), state);
      break;
    }
    case 'config':
      if (msg.language) language = msg.language;
      break;
    case 'flush':
      void flushAndDrain(msg.requestId);
      break;
    case 'shutdown':
      shuttingDown = true;
      queue = [];
      for (const state of inputStates.values()) closeStream(state);
      setImmediate(() => process.exit(0));
      break;
  }
});
