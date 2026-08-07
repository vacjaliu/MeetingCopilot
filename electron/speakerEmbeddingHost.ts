import { utilityProcess } from 'electron';
import { join } from 'path';
import { randomUUID } from 'crypto';
import type {
  SpeakerDiarizationTurn,
  SpeakerDiarizationVoice,
  SpeakerEmbeddingInMessage,
  SpeakerEmbeddingOutMessage,
} from './speakerEmbeddingContract';

export interface SpeakerEmbeddingResult {
  embedding: number[];
  modelId: string;
  modelVersion: string;
  turns: SpeakerDiarizationTurn[];
  voices: SpeakerDiarizationVoice[];
  diarizationComplete: boolean;
}

interface Pending {
  resolve(result: SpeakerEmbeddingResult): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class SpeakerEmbeddingHost {
  private child: Electron.UtilityProcess | null = null;
  private readonly pending = new Map<string, Pending>();

  start(cacheDir: string): void {
    if (this.child) return;
    const child = utilityProcess.fork(join(__dirname, 'speakerEmbeddingWorker.js'), [], {
      serviceName: 'MeetingCopilot Speaker Embedding',
      stdio: 'pipe',
    });
    this.child = child;
    child.stdout?.on('data', (data: Buffer) => process.stdout.write(data));
    child.stderr?.on('data', (data: Buffer) => process.stderr.write(data));
    child.on('message', (message: SpeakerEmbeddingOutMessage) => {
      if (message.type === 'result') {
        const pending = this.pending.get(message.requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(message.requestId);
        pending.resolve(message);
      } else if (message.type === 'error') {
        if (message.requestId) {
          const pending = this.pending.get(message.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(message.requestId);
            pending.reject(new Error(message.message));
          }
        }
        if (message.fatal) console.error('[speaker-embedding] fatal:', message.message);
      }
    });
    child.on('exit', (code) => {
      this.child = null;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`speaker embedding process exited with code ${code}`));
      }
      this.pending.clear();
    });
    this.send({ type: 'init', cacheDir });
  }

  embed(pcm: Float32Array, timeoutMs = 5 * 60_000): Promise<SpeakerEmbeddingResult> {
    if (!this.child) return Promise.reject(new Error('speaker embedding process is not running'));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('speaker embedding timed out'));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send({ type: 'embed', requestId, pcm });
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    child.postMessage({ type: 'shutdown' } satisfies SpeakerEmbeddingInMessage);
    await Promise.race([
      new Promise<void>((resolve) => child.once('exit', () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
    ]);
    child.kill();
  }

  private send(message: SpeakerEmbeddingInMessage): void {
    this.child?.postMessage(message);
  }
}
