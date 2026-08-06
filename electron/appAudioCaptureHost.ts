import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { promisify } from 'util';
import type { AudioSourceRef, CaptureAppInfo } from '../shared/protocol';
import { normalizeApplicationName } from '../shared/audioSource';

const execFileAsync = promisify(execFile);
const READY_TIMEOUT_MS = 12_000;
const MAX_FRAME_BYTES = 1024 * 1024;

export class AppAudioCaptureHost {
  private child: ChildProcessWithoutNullStreams | null = null;

  constructor(
    private readonly helperPath: string,
    private readonly onPcm: (buf: ArrayBuffer, captureTs: number, source: AudioSourceRef) => void,
  ) {}

  async listApps(): Promise<CaptureAppInfo[]> {
    if (process.platform !== 'darwin') return [];
    const { stdout } = await execFileAsync(this.helperPath, ['list'], {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
    const raw = JSON.parse(stdout) as CaptureAppInfo[];
    const unique = new Map<string, CaptureAppInfo>();
    for (const app of raw) {
      if (!app.bundleId || !app.name || app.bundleId === 'com.github.Electron') continue;
      if (!unique.has(app.bundleId)) {
        unique.set(app.bundleId, {
          ...app,
          name: normalizeApplicationName(app.name) ?? app.name,
        });
      }
    }
    return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async start(
    app: Pick<CaptureAppInfo, 'bundleId' | 'name'>,
    configured?: { inputId: string; label: string },
  ): Promise<AudioSourceRef> {
    if (process.platform !== 'darwin') throw new Error('application audio capture is only available on macOS');
    await this.stop();

    const source: AudioSourceRef = {
      kind: 'application',
      ...(configured?.inputId ? { inputId: configured.inputId } : {}),
      id: app.bundleId,
      label: configured?.label || normalizeApplicationName(app.name) || app.name,
    };
    const child = spawn(this.helperPath, ['capture', app.bundleId], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end();
    this.child = child;
    let pending = Buffer.alloc(0);
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= 4) {
        const size = pending.readUInt32LE(0);
        if (size === 0 || size > MAX_FRAME_BYTES) {
          console.error(`[app-audio] invalid frame size ${size}`);
          child.kill();
          return;
        }
        if (pending.length < 4 + size) return;
        const payload = pending.subarray(4, 4 + size);
        pending = pending.subarray(4 + size);
        if (payload.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
          console.error(`[app-audio] unaligned Float32 frame ${payload.byteLength}`);
          continue;
        }
        const copy = Uint8Array.from(payload).buffer;
        this.onPcm(copy, Date.now(), source);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      process.stderr.write(`[app-audio] ${text}`);
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null;
      if (code && code !== 0) console.error(`[app-audio] helper exited code=${code} signal=${signal}`);
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`application audio start timed out${stderr ? `: ${stderr.trim()}` : ''}`)), READY_TIMEOUT_MS);
      const onData = () => {
        // stderr is an arbitrary byte stream: CAPTURE_READY may be split across
        // multiple data events. Inspect the accumulated buffer instead of the
        // latest chunk so a healthy capture cannot be reported as timed out.
        if (stderr.includes('CAPTURE_READY')) {
          clearTimeout(timer);
          child.stderr.off('data', onData);
          resolve();
        } else if (stderr.includes('CAPTURE_ERROR')) {
          clearTimeout(timer);
          child.stderr.off('data', onData);
          reject(new Error(stderr.trim()));
        }
      };
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`application audio helper exited before ready (${code ?? 'signal'})${stderr ? `: ${stderr.trim()}` : ''}`));
      });
    }).catch(async (error) => {
      await this.stop();
      throw error;
    });

    return source;
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    child.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => child.once('exit', () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
