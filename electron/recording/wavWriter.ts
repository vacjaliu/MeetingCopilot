import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  statSync,
  writeSync,
} from 'fs';

export const RECORDING_SAMPLE_RATE = 16_000;
const CHANNELS = 1;
const BYTES_PER_SAMPLE = 4;
const HEADER_BYTES = 44;
const MAX_INITIAL_SILENCE_MS = 60_000;

/** Standard mono IEEE-float WAV header. */
export function float32WavHeader(dataBytes: number): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20); // WAVE_FORMAT_IEEE_FLOAT
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(RECORDING_SAMPLE_RATE, 24);
  header.writeUInt32LE(RECORDING_SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(32, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

export interface WavWriterOptions {
  checkpointIntervalMs?: number;
  now?: () => number;
}

/**
 * Crash-tolerant Float32 WAV writer. The worklets already emit 16 kHz Float32
 * PCM, so recording is a zero-copy side branch of the ASR input.
 */
export class Float32WavWriter {
  private readonly fd: number;
  private dataBytes = 0;
  private timelineMs = 0;
  private lastCheckpointAt: number;
  private closed = false;
  private readonly checkpointIntervalMs: number;
  private readonly now: () => number;

  constructor(
    readonly filePath: string,
    private readonly archiveStartedAt: number,
    options: WavWriterOptions = {},
  ) {
    // Recording runs in its own utility process. A two-second checkpoint batches
    // many PCM frames per fsync while keeping crash recovery loss bounded.
    this.checkpointIntervalMs = options.checkpointIntervalMs ?? 2000;
    this.now = options.now ?? Date.now;
    this.lastCheckpointAt = this.now();
    this.fd = openSync(filePath, 'w+');
    writeSync(this.fd, float32WavHeader(0), 0, HEADER_BYTES, 0);
    fsyncSync(this.fd);
  }

  append(pcm: ArrayBuffer, captureTs: number): void {
    if (this.closed) throw new Error('WAV writer is closed');
    const payload = Buffer.from(pcm);
    if (payload.byteLength % BYTES_PER_SAMPLE !== 0) {
      throw new Error(`unaligned Float32 PCM: ${payload.byteLength} bytes`);
    }

    const frameMs = (payload.byteLength / BYTES_PER_SAMPLE / RECORDING_SAMPLE_RATE) * 1000;
    const frameStartMs = Math.max(0, captureTs - frameMs - this.archiveStartedAt);
    if (frameStartMs > this.timelineMs + 2) this.padToElapsed(frameStartMs);

    if (payload.byteLength > 0) {
      writeSync(this.fd, payload, 0, payload.byteLength, HEADER_BYTES + this.dataBytes);
      this.dataBytes += payload.byteLength;
      this.timelineMs += frameMs;
    }
    if (this.now() - this.lastCheckpointAt >= this.checkpointIntervalMs) this.checkpoint();
  }

  private writeSilence(samples: number): void {
    let remaining = samples * BYTES_PER_SAMPLE;
    const zero = Buffer.alloc(Math.min(64 * 1024, Math.max(remaining, 1)));
    while (remaining > 0) {
      const count = Math.min(remaining, zero.byteLength);
      writeSync(this.fd, zero, 0, count, HEADER_BYTES + this.dataBytes);
      this.dataBytes += count;
      remaining -= count;
    }
  }

  /** Extend the track with silence until it reaches an archive elapsed time. */
  padToElapsed(elapsedMs: number): void {
    if (this.closed) throw new Error('WAV writer is closed');
    const bounded = Math.max(0, Math.min(MAX_INITIAL_SILENCE_MS * 60, elapsedMs));
    const missing = bounded - this.timelineMs;
    if (missing <= 0) return;
    const samples = Math.round((missing / 1000) * RECORDING_SAMPLE_RATE);
    this.writeSilence(samples);
    this.timelineMs += (samples / RECORDING_SAMPLE_RATE) * 1000;
  }

  appendSilenceMs(durationMs: number): void {
    this.padToElapsed(this.timelineMs + Math.max(0, durationMs));
  }

  checkpoint(): void {
    if (this.closed) return;
    const header = float32WavHeader(this.dataBytes);
    writeSync(this.fd, header, 0, HEADER_BYTES, 0);
    fsyncSync(this.fd);
    this.lastCheckpointAt = this.now();
  }

  close(): void {
    if (this.closed) return;
    this.checkpoint();
    this.closed = true;
    closeSync(this.fd);
  }

  get bytesWritten(): number {
    return this.dataBytes;
  }
}

/** Repair stale or zero WAV lengths after an interrupted recording. */
export function repairFloat32Wav(filePath: string): number {
  if (!existsSync(filePath)) return 0;
  const size = statSync(filePath).size;
  if (size < HEADER_BYTES) throw new Error(`recording is shorter than a WAV header: ${filePath}`);
  const dataBytes = size - HEADER_BYTES;
  const fd = openSync(filePath, 'r+');
  try {
    writeSync(fd, float32WavHeader(dataBytes), 0, HEADER_BYTES, 0);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return dataBytes;
}

export function inspectFloat32Wav(filePath: string): { dataBytes: number; fileBytes: number } {
  const fd = openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    readSync(fd, header, 0, HEADER_BYTES, 0);
    const fileBytes = fstatSync(fd).size;
    return { dataBytes: header.readUInt32LE(40), fileBytes };
  } finally {
    closeSync(fd);
  }
}
