/**
 * Volcengine Doubao big-model streaming ASR (SAUC v3).
 *
 * The service uses a provider-specific binary protocol inside WebSocket
 * frames: a 4-byte header, optional sequence/error fields, a big-endian
 * payload length, then gzip-compressed JSON or PCM16 audio.
 *
 * Endpoint (recommended optimized duplex mode):
 *   wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async
 * Auth (new console):
 *   X-Api-Key + X-Api-Resource-Id
 */
import { randomUUID } from 'crypto';
import { gzipSync, gunzipSync } from 'zlib';
import WebSocket, { type RawData } from 'ws';
import type {
  AsrEngine,
  StreamingAsrEngine,
  StreamingSession,
  StreamingSessionCallbacks,
  StreamingWordTiming,
  TranscribeResult,
} from './engine';
import type { CloudAsrConfig } from './cloudEngine';
import { f32ToPcm16 } from './aliyunRealtimeEngine';
import { formatDoubaoConnectivityError } from './connectivityDiagnostics';

const FULL_CLIENT_REQUEST = 0x1;
const AUDIO_ONLY_REQUEST = 0x2;
const FULL_SERVER_RESPONSE = 0x9;
const SERVER_ERROR = 0xf;
const FLAG_HAS_SEQUENCE = 0x1;
const FLAG_LAST_PACKET = 0x2;
const SERIALIZATION_JSON = 0x1;
const COMPRESSION_GZIP = 0x1;
const FINISH_TIMEOUT_MS = 5_000;
const CONNECT_TIMEOUT_MS = 15_000;
const RESULT_STALL_TIMEOUT_MS = 45_000;
const RECENT_AUDIO_MS = 5_000;

interface DoubaoWord {
  text?: string;
  start_time?: number;
  end_time?: number;
  confidence?: number;
}

interface DoubaoUtterance {
  text?: string;
  start_time?: number;
  end_time?: number;
  definite?: boolean;
  words?: DoubaoWord[];
}

interface DoubaoPayload {
  code?: number;
  message?: string;
  result?: {
    text?: string;
    utterances?: DoubaoUtterance[];
  };
}

export interface ParsedDoubaoFrame {
  messageType: number;
  flags: number;
  sequence?: number;
  payload?: DoubaoPayload;
  errorCode?: number;
  errorMessage?: string;
}

function wireFrame(messageType: number, flags: number, serialization: number, payload: Buffer): Buffer {
  const compressed = gzipSync(payload);
  const frame = Buffer.allocUnsafe(8 + compressed.length);
  frame[0] = 0x11; // protocol v1, 4-byte header
  frame[1] = (messageType << 4) | flags;
  frame[2] = (serialization << 4) | COMPRESSION_GZIP;
  frame[3] = 0;
  frame.writeUInt32BE(compressed.length, 4);
  compressed.copy(frame, 8);
  return frame;
}

/** Build the first, gzip-compressed JSON request frame. Exported for tests. */
export function buildDoubaoClientRequest(): Buffer {
  const payload = Buffer.from(JSON.stringify({
    user: { uid: `meeting-copilot-${randomUUID()}` },
    audio: { format: 'pcm', codec: 'raw', rate: 16_000, bits: 16, channel: 1 },
    request: {
      model_name: 'bigmodel',
      enable_itn: true,
      enable_punc: true,
      enable_ddc: false,
      show_utterances: true,
      result_type: 'full',
      // Optimized duplex + two-pass gives fast partials and definite finals.
      enable_nonstream: true,
      end_window_size: 800,
    },
  }), 'utf8');
  return wireFrame(FULL_CLIENT_REQUEST, 0, SERIALIZATION_JSON, payload);
}

/** Build one PCM16 audio frame; the last frame may contain an empty payload. */
export function buildDoubaoAudioRequest(pcm16: Buffer, last = false): Buffer {
  return wireFrame(AUDIO_ONLY_REQUEST, last ? FLAG_LAST_PACKET : 0, 0, pcm16);
}

function readPayload(frame: Buffer, offset: number, compressed: boolean): Buffer {
  if (offset + 4 > frame.length) throw new Error('truncated payload length');
  const size = frame.readUInt32BE(offset);
  const start = offset + 4;
  if (start + size > frame.length) throw new Error('truncated payload');
  const payload = frame.subarray(start, start + size);
  return compressed ? gunzipSync(payload) : payload;
}

/** Parse a server binary frame. Throws on malformed framing, never on vendor JSON fields. */
export function parseDoubaoServerFrame(frame: Buffer): ParsedDoubaoFrame {
  if (frame.length < 4) throw new Error('frame header is shorter than 4 bytes');
  const version = frame[0] >> 4;
  const headerBytes = (frame[0] & 0x0f) * 4;
  if (version !== 1 || headerBytes < 4 || frame.length < headerBytes) {
    throw new Error(`unsupported frame header (version=${version}, bytes=${headerBytes})`);
  }
  const messageType = frame[1] >> 4;
  const flags = frame[1] & 0x0f;
  const compressed = (frame[2] & 0x0f) === COMPRESSION_GZIP;
  let offset = headerBytes;

  if (messageType === SERVER_ERROR) {
    if (offset + 8 > frame.length) throw new Error('truncated server error frame');
    const errorCode = frame.readUInt32BE(offset);
    offset += 4;
    const raw = readPayload(frame, offset, compressed);
    return { messageType, flags, errorCode, errorMessage: raw.toString('utf8') };
  }

  let sequence: number | undefined;
  if ((flags & FLAG_HAS_SEQUENCE) !== 0) {
    if (offset + 4 > frame.length) throw new Error('truncated sequence');
    sequence = frame.readInt32BE(offset);
    offset += 4;
  }
  const raw = readPayload(frame, offset, compressed);
  let payload: DoubaoPayload | undefined;
  if (raw.length > 0) {
    try {
      payload = JSON.parse(raw.toString('utf8')) as DoubaoPayload;
    } catch {
      payload = { message: raw.toString('utf8') };
    }
  }
  return { messageType, flags, sequence, payload };
}

function rawDataBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data);
}

function wordTimings(words?: DoubaoWord[]): StreamingWordTiming[] | undefined {
  const valid = words?.flatMap((word) =>
    typeof word.text === 'string' && Number.isFinite(word.start_time) && Number.isFinite(word.end_time)
      ? [{
          text: word.text,
          startMs: Number(word.start_time),
          endMs: Number(word.end_time),
          ...(Number.isFinite(word.confidence) ? { confidence: Number(word.confidence) } : {}),
        }]
      : [],
  );
  return valid?.length ? valid : undefined;
}

export function isDoubaoRealtimeConfig(cfg: Pick<CloudAsrConfig, 'baseUrl' | 'model'>): boolean {
  return /^volc\.(?:bigasr|seedasr)\.sauc\.(?:duration|concurrent)$/.test(cfg.model)
    || /openspeech\.bytedance\.com\/api\/v3\/sauc\//i.test(cfg.baseUrl);
}

class DoubaoRtSession implements StreamingSession {
  private readonly ws: WebSocket;
  private dead = false;
  private closing = false;
  private openedAt = 0;
  private lastProgressAt = 0;
  private lastAudioAt = 0;
  private logId = '';
  private pending: Buffer[] = [];
  private emitted = new Set<string>();
  private finishResolve: (() => void) | null = null;
  private openResolve!: (opened: boolean) => void;
  private readonly openPromise: Promise<boolean>;
  private readonly watchdog: NodeJS.Timeout;
  private readonly apiKey: string;

  constructor(cfg: CloudAsrConfig, private readonly cb: StreamingSessionCallbacks) {
    this.apiKey = cfg.apiKey;
    this.openPromise = new Promise<boolean>((resolve) => { this.openResolve = resolve; });
    this.ws = new WebSocket(cfg.baseUrl, {
      headers: {
        'X-Api-Key': cfg.apiKey,
        'X-Api-Resource-Id': cfg.model,
        'X-Api-Connect-Id': randomUUID(),
      },
      handshakeTimeout: 10_000,
    });
    const connectingAt = Date.now();
    this.watchdog = setInterval(() => {
      const now = Date.now();
      if (!this.openedAt && now - connectingAt > CONNECT_TIMEOUT_MS) {
        this.fail('TASK_START_TIMEOUT: Doubao ASR WebSocket did not open');
      } else if (
        this.openedAt
        && this.lastAudioAt > 0
        && now - this.lastAudioAt < RECENT_AUDIO_MS
        && now - this.lastProgressAt > RESULT_STALL_TIMEOUT_MS
      ) {
        this.fail('RESULT_STALL_TIMEOUT: Doubao ASR stopped producing results');
      }
    }, 2_000);
    this.watchdog.unref?.();

    this.ws.on('upgrade', (response) => {
      this.logId = String(response.headers['x-tt-logid'] ?? '');
    });
    this.ws.on('unexpected-response', (_request, response) => {
      this.logId = String(response.headers['x-tt-logid'] ?? '');
      response.resume();
      this.fail(`WebSocket handshake rejected (HTTP ${response.statusCode ?? 'unknown'})${this.logSuffix()}`);
    });
    this.ws.on('open', () => {
      this.openResolve(true);
      this.openedAt = Date.now();
      this.lastProgressAt = this.openedAt;
      this.ws.send(buildDoubaoClientRequest());
      for (const frame of this.pending) this.ws.send(frame);
      this.pending = [];
    });
    this.ws.on('message', (data, isBinary) => {
      if (!isBinary || this.dead) return;
      let frame: ParsedDoubaoFrame;
      try {
        frame = parseDoubaoServerFrame(rawDataBuffer(data));
      } catch (error) {
        this.fail(`invalid Doubao ASR frame: ${(error as Error).message}`);
        return;
      }
      this.lastProgressAt = Date.now();
      if (frame.messageType === SERVER_ERROR) {
        this.fail(`Doubao ASR ${frame.errorCode ?? 'ERROR'}: ${frame.errorMessage ?? 'request failed'}${this.logSuffix()}`);
        return;
      }
      if (frame.messageType !== FULL_SERVER_RESPONSE) return;
      const payload = frame.payload;
      if (payload?.code && payload.code !== 20000000) {
        this.fail(`Doubao ASR ${payload.code}: ${payload.message ?? 'request failed'}${this.logSuffix()}`);
        return;
      }
      const result = payload?.result;
      const utterances = result?.utterances ?? [];
      for (const utterance of utterances) {
        const text = (utterance.text ?? '').trim();
        if (!utterance.definite || !text) continue;
        const beginMs = Number.isFinite(utterance.start_time) ? Number(utterance.start_time) : 0;
        const endMs = Number.isFinite(utterance.end_time) ? Number(utterance.end_time) : beginMs;
        const key = `${beginMs}:${endMs}:${text}`;
        if (this.emitted.has(key)) continue;
        this.emitted.add(key);
        this.cb.onSentence({ text, beginMs, endMs, words: wordTimings(utterance.words) });
      }
      const partial = utterances
        .filter((utterance) => !utterance.definite)
        .map((utterance) => (utterance.text ?? '').trim())
        .filter(Boolean)
        .join('');
      if (partial) this.cb.onPartial(partial);
      else if (utterances.length === 0 && result?.text?.trim()) this.cb.onPartial(result.text.trim());

      if ((frame.flags & FLAG_LAST_PACKET) !== 0 || (frame.sequence ?? 0) < 0) {
        this.dead = true;
        clearInterval(this.watchdog);
        this.settleFinish();
        this.ws.close();
      }
    });
    this.ws.on('error', (error) => this.fail(`ws error: ${error.message}${this.logSuffix()}`));
    this.ws.on('close', (code, reason) => {
      this.openResolve(false);
      clearInterval(this.watchdog);
      if (!this.dead && !this.closing) {
        const detail = reason.toString().trim();
        this.fail(`ws closed unexpectedly (${code}${detail ? `: ${detail}` : ''})${this.logSuffix()}`);
      } else {
        this.settleFinish();
      }
    });
  }

  private logSuffix(): string {
    return this.logId ? ` [logid=${this.logId}]` : '';
  }

  private fail(message: string): void {
    if (this.dead) return;
    this.dead = true;
    this.openResolve(false);
    clearInterval(this.watchdog);
    this.settleFinish();
    try { this.ws.terminate(); } catch { /* already closed */ }
    this.cb.onError(formatDoubaoConnectivityError('doubao-speech2', message, [this.apiKey]));
  }

  private settleFinish(): void {
    const resolve = this.finishResolve;
    this.finishResolve = null;
    resolve?.();
  }

  push(pcm: Float32Array): void {
    if (this.dead || this.closing || pcm.length === 0) return;
    this.lastAudioAt = Date.now();
    const frame = buildDoubaoAudioRequest(f32ToPcm16(pcm));
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(frame);
    else this.pending.push(frame);
  }

  async close(): Promise<void> {
    if (this.dead || this.closing) return;
    this.closing = true;
    if (this.ws.readyState === WebSocket.CONNECTING) {
      const opened = await Promise.race([
        this.openPromise,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000).unref?.()),
      ]);
      if (!opened) {
        this.dead = true;
        clearInterval(this.watchdog);
        try { this.ws.terminate(); } catch { /* noop */ }
        return;
      }
    }
    if (this.ws.readyState !== WebSocket.OPEN) {
      this.dead = true;
      clearInterval(this.watchdog);
      try { this.ws.terminate(); } catch { /* noop */ }
      return;
    }
    const finished = new Promise<void>((resolve) => { this.finishResolve = resolve; });
    this.ws.send(buildDoubaoAudioRequest(Buffer.alloc(0), true));
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, FINISH_TIMEOUT_MS).unref?.());
    await Promise.race([finished, timeout]);
    this.dead = true;
    clearInterval(this.watchdog);
    try { this.ws.terminate(); } catch { /* noop */ }
  }
}

export class DoubaoRealtimeEngine implements StreamingAsrEngine, AsrEngine {
  readonly ep = 'cloud-rt-doubao';
  readonly streaming = true as const;
  readonly loadMs = 0;
  warmMs = 0;
  readonly lidAvailable = false;

  private constructor(private readonly cfg: CloudAsrConfig) {}

  static async load(cfg: CloudAsrConfig): Promise<DoubaoRealtimeEngine> {
    if (!/^wss?:\/\//.test(cfg.baseUrl)) throw new Error('豆包流式 ASR 地址必须以 ws:// 或 wss:// 开头');
    if (!cfg.model) throw new Error('豆包流式 ASR 需要 Resource ID');
    if (!cfg.apiKey) throw new Error('豆包流式 ASR 需要 API Key');
    return new DoubaoRealtimeEngine(cfg);
  }

  async warmup(): Promise<number> { return 0; }

  openSession(cb: StreamingSessionCallbacks): StreamingSession {
    return new DoubaoRtSession(this.cfg, cb);
  }

  async transcribe(pcm: Float32Array, _language: 'auto' | string): Promise<TranscribeResult> {
    const t0 = Date.now();
    const parts: string[] = [];
    let error: string | null = null;
    const session = this.openSession({
      onPartial: () => undefined,
      onSentence: (sentence) => parts.push(sentence.text),
      onError: (message) => { error = message; },
    });
    const chunkSamples = 3_200; // provider recommendation: 200 ms per packet
    for (let offset = 0; offset < pcm.length; offset += chunkSamples) {
      session.push(pcm.subarray(offset, Math.min(offset + chunkSamples, pcm.length)));
    }
    await session.close();
    if (error && parts.length === 0) throw new Error(error);
    return { text: parts.join(' ').trim(), inferMs: Date.now() - t0 };
  }
}
