/**
 * Unofficial Doubao Input Method ASR transport.
 *
 * This is deliberately separate from `doubaoRealtimeEngine.ts`, which uses
 * Volcengine's supported, paid SAUC API. This engine mirrors the input
 * method's cloud protocol through the community `@ziuchen/doubaoime-asr`
 * client: anonymous device registration, a short-lived token, protobuf over
 * WebSocket, and 20 ms Opus frames.
 *
 * It does not automate the installed Doubao Input Method application and it
 * is not an official public API. The protocol may stop working at any time.
 */
import { chmod, mkdir } from 'fs/promises';
import { dirname } from 'path';
import { Encoder } from '@evan/opus';
import type {
  ASRConfig as ASRConfigType,
  ASRResponse,
  DoubaoASR as DoubaoASRType,
  ResponseType as ResponseTypeEnum,
} from '@ziuchen/doubaoime-asr';
import type {
  AsrEngine,
  StreamingAsrEngine,
  StreamingSession,
  StreamingSessionCallbacks,
  StreamingWordTiming,
  TranscribeResult,
} from './engine';
import { f32ToPcm16 } from './aliyunRealtimeEngine';
import { formatDoubaoConnectivityError } from './connectivityDiagnostics';

const dynamicImport = new Function('s', 'return import(s)') as (specifier: string) => Promise<unknown>;
const FINISH_TIMEOUT_MS = 10_000;

type DoubaoImeSdk = typeof import('@ziuchen/doubaoime-asr');

export interface DoubaoImeConfig {
  credentialPath: string;
}

class PcmQueue implements AsyncIterable<Buffer> {
  private chunks: Buffer[] = [];
  private waiters: ((result: IteratorResult<Buffer>) => void)[] = [];
  private ended = false;

  push(chunk: Buffer): void {
    if (this.ended || chunk.length === 0) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: chunk, done: false });
    else this.chunks.push(chunk);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<Buffer> {
    return {
      next: () => {
        const chunk = this.chunks.shift();
        if (chunk) return Promise.resolve({ value: chunk, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<Buffer>>((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

/** The input-method result JSON reports seconds; MeetingCopilot uses ms. */
export function doubaoImeTimeMs(seconds: number): number {
  return Math.max(0, Math.round(seconds * 1_000));
}

export function doubaoImeWordTimings(response: ASRResponse): StreamingWordTiming[] | undefined {
  const words = response.results.flatMap((result) =>
    result.alternatives.flatMap((alternative) => alternative.words),
  );
  const valid = words.flatMap((word) =>
    word.word && Number.isFinite(word.startTime) && Number.isFinite(word.endTime)
      ? [{
          text: word.word,
          startMs: doubaoImeTimeMs(word.startTime),
          endMs: doubaoImeTimeMs(word.endTime),
        }]
      : [],
  );
  return valid.length ? valid : undefined;
}

export function doubaoImeResponseRange(
  response: ASRResponse,
  fallbackEndMs: number,
): { beginMs: number; endMs: number } {
  const results = response.results.filter(
    (result) => Number.isFinite(result.startTime) && Number.isFinite(result.endTime),
  );
  if (!results.length) return { beginMs: 0, endMs: fallbackEndMs };
  return {
    beginMs: doubaoImeTimeMs(Math.min(...results.map((result) => result.startTime))),
    endMs: doubaoImeTimeMs(Math.max(...results.map((result) => result.endTime))),
  };
}

async function hardenCredentialPath(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(dirname(path), 0o700);
  await chmod(path, 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

function createClient(sdk: DoubaoImeSdk, credentialPath: string): DoubaoASRType {
  const encoder = new Encoder({ sample_rate: 16_000, channels: 1, application: 'voip' });
  const config = new sdk.ASRConfig({
    credentialPath,
    opusEncoder: {
      encode: (pcm: Buffer) => Buffer.from(encoder.encode(pcm)),
    },
    sampleRate: 16_000,
    channels: 1,
    frameDurationMs: 20,
    enablePunctuation: true,
  });
  return new sdk.DoubaoASR(config);
}

class DoubaoImeSession implements StreamingSession {
  private readonly queue = new PcmQueue();
  private readonly iterator: AsyncGenerator<ASRResponse>;
  private readonly running: Promise<void>;
  private closing = false;
  private dead = false;
  private pushedSamples = 0;
  private errorSent = false;
  private emitted = new Set<string>();

  constructor(
    client: DoubaoASRType,
    private readonly responseType: typeof ResponseTypeEnum,
    private readonly credentialPath: string,
    private readonly cb: StreamingSessionCallbacks,
  ) {
    this.iterator = client.transcribeRealtime(this.queue);
    this.running = this.consume();
  }

  private fail(message: string): void {
    if (this.errorSent) return;
    this.errorSent = true;
    this.cb.onError(formatDoubaoConnectivityError(
      'doubao-ime',
      message,
      [this.credentialPath, dirname(this.credentialPath)],
    ));
  }

  private emitFinal(response: ASRResponse): void {
    const text = response.text.trim();
    if (!text) return;
    const range = doubaoImeResponseRange(response, Math.round(this.pushedSamples / 16));
    const key = `${range.beginMs}:${range.endMs}:${text}`;
    if (this.emitted.has(key)) return;
    this.emitted.add(key);
    this.cb.onSentence({ text, ...range, words: doubaoImeWordTimings(response) });
  }

  private async consume(): Promise<void> {
    try {
      for await (const response of this.iterator) {
        if (response.type === this.responseType.INTERIM_RESULT && response.text.trim()) {
          this.cb.onPartial(response.text.trim());
        } else if (response.type === this.responseType.FINAL_RESULT) {
          this.emitFinal(response);
        } else if (response.type === this.responseType.ERROR) {
          this.fail(`豆包输入法 ASR: ${response.errorMsg || '服务返回错误'}`);
        }
      }
    } catch (error) {
      this.fail(`豆包输入法 ASR: ${(error as Error).message}`);
    } finally {
      this.dead = true;
      await hardenCredentialPath(this.credentialPath).catch(() => undefined);
    }
  }

  push(pcm: Float32Array): void {
    if (this.closing || this.dead || pcm.length === 0) return;
    this.pushedSamples += pcm.length;
    this.queue.push(f32ToPcm16(pcm));
  }

  async close(): Promise<void> {
    if (this.closing || this.dead) return;
    this.closing = true;
    this.queue.end();
    let timedOut = false;
    await Promise.race([
      this.running,
      new Promise<void>((resolve) => setTimeout(() => {
        timedOut = true;
        resolve();
      }, FINISH_TIMEOUT_MS).unref?.()),
    ]);
    if (timedOut && !this.dead) {
      this.fail('豆包输入法 ASR: FINISH_TIMEOUT');
      await this.iterator.return(undefined).catch(() => undefined);
    }
  }
}

export class DoubaoImeEngine implements StreamingAsrEngine, AsrEngine {
  readonly ep = 'cloud-rt-doubao-ime-unofficial';
  readonly streaming = true as const;
  readonly loadMs = 0;
  warmMs = 0;
  readonly lidAvailable = false;

  private constructor(
    private readonly config: DoubaoImeConfig,
    private readonly sdk: DoubaoImeSdk,
  ) {}

  static async load(config: DoubaoImeConfig): Promise<DoubaoImeEngine> {
    if (!config.credentialPath) throw new Error('豆包输入法 ASR 凭据路径未配置');
    try {
      await hardenCredentialPath(config.credentialPath);
      const sdk = await dynamicImport('@ziuchen/doubaoime-asr') as DoubaoImeSdk;
      // Fail before reporting ready if anonymous registration/token retrieval is
      // unavailable. New sessions then reuse the credential cache.
      const probe = createClient(sdk, config.credentialPath);
      await (probe.config as ASRConfigType).ensureCredentials();
      await hardenCredentialPath(config.credentialPath);
      return new DoubaoImeEngine(config, sdk);
    } catch (error) {
      throw new Error(formatDoubaoConnectivityError(
        'doubao-ime',
        error,
        [config.credentialPath, dirname(config.credentialPath)],
      ));
    }
  }

  async warmup(): Promise<number> { return 0; }

  openSession(cb: StreamingSessionCallbacks): StreamingSession {
    return new DoubaoImeSession(
      createClient(this.sdk, this.config.credentialPath),
      this.sdk.ResponseType,
      this.config.credentialPath,
      cb,
    );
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
    for (let offset = 0; offset < pcm.length; offset += 3_200) {
      session.push(pcm.subarray(offset, Math.min(offset + 3_200, pcm.length)));
    }
    await session.close();
    if (error && parts.length === 0) throw new Error(error);
    return { text: parts.join(' ').trim(), inferMs: Date.now() - t0 };
  }
}
