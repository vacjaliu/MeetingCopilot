import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'fs';
import { basename, join } from 'path';
import type {
  AudioInputConfig,
  AsrEvent,
  AsrSegmentEvent,
  AudioSourceRef,
  RecordingInfo,
  Speaker,
} from '../../shared/protocol';
import { Float32WavWriter, repairFloat32Wav } from './wavWriter';

export interface RecordingStart {
  sessionId: string;
  sessionName: string;
  startedAt?: number;
  rootDir?: string;
  inputs?: AudioInputConfig[];
  hookEnabled?: boolean;
}

export interface RecordingHookAuditPatch {
  status?: 'disabled' | 'pending' | 'running' | 'succeeded' | 'failed';
  startedAt?: number;
  endedAt?: number;
  threadId?: string;
  transcriptPath?: string;
  manifestPath?: string;
  error?: string;
}

interface RecordingManifest extends RecordingInfo {
  version: 2;
  sessionId: string;
  sessionName: string;
  files: {
    audioDir: 'audio';
    jsonl: 'transcript.jsonl';
    markdown: 'transcript.md';
    live: 'live.json';
  };
  inputs: Record<string, {
    file: string;
    label: string;
    role: Speaker;
    kind: AudioInputConfig['kind'];
    deviceId?: string;
    appBundleId?: string;
    source?: AudioSourceRef;
    status: 'pending' | 'active' | 'failed' | 'stopped';
    error?: string;
  }>;
  pauses: { startedAt: number; endedAt?: number }[];
  hook: {
    enabled: boolean;
    status: 'disabled' | 'pending' | 'running' | 'succeeded' | 'failed';
    startedAt?: number;
    endedAt?: number;
    threadId?: string;
    transcriptPath?: string;
    manifestPath?: string;
    error?: string;
  };
  updatedAt: number;
}

interface Run {
  manifest: RecordingManifest;
  writers: Map<string, Float32WavWriter>;
  partials: Record<string, { text: string; speaker: Speaker; source?: AudioSourceRef; updatedAt: number }>;
  pausedAt?: number;
}

const LATE_SEGMENT_TOLERANCE_MS = 3000;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

export function formatElapsed(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(safe % 1000, 3)}`;
}

function dateParts(ts: number): { day: string; clock: string } {
  const d = new Date(ts);
  return {
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    clock: `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`,
  };
}

function safeName(value: string): string {
  const cleaned = value.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ');
  return (cleaned || '未命名会话').slice(0, 60);
}

function safeInputId(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'audio';
}

function writeJsonAtomic(path: string, value: unknown): void {
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  renameSync(temp, path);
}

function appendAndSync(path: string, text: string): void {
  const fd = openSync(path, 'a');
  try {
    writeSync(fd, text, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function displaySpeaker(speaker: Speaker, source?: AudioSourceRef): string {
  if (source?.label?.trim()) return source.label.trim();
  if (speaker === 'me') return '我';
  if (source?.kind === 'system') return '系统音频';
  return '对方';
}

export class RecordingArchiveManager {
  private current: Run | null = null;
  private readonly runs: Run[] = [];

  constructor(private readonly defaultRootDir: string) {}

  start(input: RecordingStart): RecordingInfo {
    if (this.current) throw new Error('a recording is already active');
    const startedAt = input.startedAt ?? Date.now();
    const root = input.rootDir || this.defaultRootDir;
    const { day, clock } = dateParts(startedAt);
    const base = join(root, day);
    mkdirSync(base, { recursive: true });
    let dir = join(base, `${clock}_${safeName(input.sessionName)}`);
    let suffix = 2;
    while (existsSync(dir)) dir = join(base, `${clock}_${safeName(input.sessionName)}_${suffix++}`);
    mkdirSync(dir, { recursive: false });

    const runId = `${startedAt}-${basename(dir)}`;
    const configuredInputs = (input.inputs?.filter((item) => item.enabled) ?? [
      { id: 'them', kind: 'system', label: '对方', role: 'them', enabled: true },
      { id: 'me', kind: 'microphone', label: '我', role: 'me', enabled: true },
    ]) as AudioInputConfig[];
    mkdirSync(join(dir, 'audio'), { recursive: false });
    const manifestInputs: RecordingManifest['inputs'] = {};
    const writers = new Map<string, Float32WavWriter>();
    for (const item of configuredInputs) {
      const file = `audio/${safeInputId(item.id)}.wav`;
      manifestInputs[item.id] = {
        file,
        label: item.label,
        role: item.role,
        kind: item.kind,
        ...(item.deviceId ? { deviceId: item.deviceId } : {}),
        ...(item.appBundleId ? { appBundleId: item.appBundleId } : {}),
        status: 'pending',
      };
      writers.set(item.id, new Float32WavWriter(join(dir, file), startedAt));
    }
    const manifest: RecordingManifest = {
      version: 2,
      runId,
      dir,
      sessionId: input.sessionId,
      sessionName: input.sessionName,
      startedAt,
      status: 'recording',
      warnings: [],
      files: {
        audioDir: 'audio',
        jsonl: 'transcript.jsonl',
        markdown: 'transcript.md',
        live: 'live.json',
      },
      inputs: manifestInputs,
      pauses: [],
      hook: {
        enabled: input.hookEnabled === true,
        status: input.hookEnabled === true ? 'pending' : 'disabled',
      },
      updatedAt: Date.now(),
    };
    writeFileSync(
      join(dir, manifest.files.markdown),
      `# ${input.sessionName}\n\n开始时间：${new Date(startedAt).toISOString()}\n\n`,
      'utf8',
    );
    writeFileSync(join(dir, manifest.files.jsonl), '', 'utf8');
    writeJsonAtomic(join(dir, manifest.files.live), { updatedAt: startedAt, partials: {} });
    const run: Run = {
      manifest,
      writers,
      partials: {},
    };
    this.writeManifest(run);
    this.current = run;
    this.runs.push(run);
    return this.info(run);
  }

  /** Returns a failed archive when a write error ended the active run. */
  writePcm(
    channel: Speaker,
    pcm: ArrayBuffer,
    captureTs: number,
    source?: AudioSourceRef,
    configuredInputId?: string,
  ): RecordingInfo | null {
    const run = this.current;
    if (!run || run.pausedAt) return null;
    try {
      const inputId = configuredInputId || source?.inputId || channel;
      const writer = run.writers.get(inputId);
      if (!writer) throw new Error(`unknown recording input: ${inputId}`);
      writer.append(pcm, captureTs);
      const entry = run.manifest.inputs[inputId];
      if (entry && (entry.status !== 'active' || (source && !entry.source))) {
        entry.status = 'active';
        if (source) entry.source = { ...source, inputId };
        this.writeManifest(run);
      }
      return null;
    } catch (error) {
      const message = `录音写入失败：${(error as Error).message}`;
      try {
        return this.fail(message, captureTs);
      } catch (finalizeError) {
        // A full disk may also reject the final checkpoint/manifest. Keep the
        // in-memory state truthful so the UI never reports an active/complete
        // archive even when no further bytes can be persisted.
        run.manifest.warnings.push(`${message}；结束存盘失败：${(finalizeError as Error).message}`);
        run.manifest.status = 'failed';
        run.manifest.endedAt = Date.now();
        run.writers.clear();
        this.current = null;
        return this.info(run);
      }
    }
  }

  handleAsrEvent(event: AsrEvent): void {
    if (event.kind === 'partial') {
      const run = this.current;
      if (!run) return;
      const key = event.source?.inputId || event.speaker;
      run.partials[key] = {
        text: event.text,
        speaker: event.speaker,
        source: event.source,
        updatedAt: Date.now(),
      };
      this.writeLive(run);
      return;
    }
    if (event.kind !== 'segment' || !event.text.trim()) return;
    const run = this.findRunForSegment(event);
    if (!run) return;
    delete run.partials[event.source?.inputId || event.speaker];
    this.writeLive(run);
    this.appendSegment(run, event);
  }

  addWarning(message: string): void {
    const run = this.current;
    if (!run || run.manifest.warnings.includes(message)) return;
    run.manifest.warnings.push(message);
    this.writeManifest(run);
  }

  markInputFailed(inputId: string, message: string): void {
    const run = this.current;
    const input = run?.manifest.inputs[inputId];
    if (!run || !input) return;
    input.status = 'failed';
    input.error = message;
    if (!run.manifest.warnings.includes(message)) run.manifest.warnings.push(message);
    this.writeManifest(run);
  }

  pause(at = Date.now()): RecordingInfo | null {
    const run = this.current;
    if (!run || run.pausedAt) return run ? this.info(run) : null;
    for (const writer of run.writers.values()) {
      writer.padToElapsed(at - run.manifest.startedAt);
      writer.checkpoint();
    }
    run.pausedAt = at;
    run.manifest.pauses.push({ startedAt: at });
    run.manifest.status = 'paused';
    this.writeManifest(run);
    return this.info(run);
  }

  resume(at = Date.now()): RecordingInfo | null {
    const run = this.current;
    if (!run || !run.pausedAt) return run ? this.info(run) : null;
    const pause = run.manifest.pauses.at(-1);
    if (pause && pause.endedAt === undefined) pause.endedAt = at;
    const duration = Math.max(0, at - run.pausedAt);
    for (const writer of run.writers.values()) writer.appendSilenceMs(duration);
    run.pausedAt = undefined;
    run.manifest.status = 'recording';
    this.writeManifest(run);
    return this.info(run);
  }

  stop(endedAt = Date.now()): RecordingInfo | null {
    const run = this.current;
    if (!run) return null;
    if (run.pausedAt) {
      const pause = run.manifest.pauses.at(-1);
      if (pause && pause.endedAt === undefined) pause.endedAt = endedAt;
      const duration = Math.max(0, endedAt - run.pausedAt);
      for (const writer of run.writers.values()) writer.appendSilenceMs(duration);
      run.pausedAt = undefined;
    }
    for (const writer of run.writers.values()) {
      writer.padToElapsed(endedAt - run.manifest.startedAt);
      writer.close();
    }
    run.writers.clear();
    for (const input of Object.values(run.manifest.inputs)) {
      if (input.status !== 'failed') input.status = 'stopped';
    }
    run.manifest.endedAt = endedAt;
    run.manifest.status = 'stopped';
    this.writeManifest(run);
    this.current = null;
    return this.info(run);
  }

  fail(message: string, endedAt = Date.now()): RecordingInfo | null {
    const run = this.current;
    if (!run) return null;
    run.manifest.warnings.push(message);
    const info = this.stop(endedAt);
    run.manifest.status = 'failed';
    this.writeManifest(run);
    return info ? { ...info, status: 'failed', warnings: [...run.manifest.warnings] } : null;
  }

  /** Atomic exactly-once claim. Only a normally stopped, enabled run may start. */
  beginHook(runId: string, patch: RecordingHookAuditPatch = {}): boolean {
    const run = this.runs.find((item) => item.manifest.runId === runId);
    if (!run || run.manifest.status !== 'stopped' || !run.manifest.hook?.enabled) return false;
    if (run.manifest.hook.status !== 'pending') return false;
    run.manifest.hook = {
      ...run.manifest.hook,
      ...patch,
      status: 'running',
      startedAt: patch.startedAt ?? Date.now(),
    };
    this.writeManifest(run);
    return true;
  }

  finishHook(runId: string, patch: RecordingHookAuditPatch): void {
    const run = this.runs.find((item) => item.manifest.runId === runId);
    if (!run?.manifest.hook || run.manifest.hook.status !== 'running') return;
    run.manifest.hook = {
      ...run.manifest.hook,
      ...patch,
      endedAt: patch.endedAt ?? Date.now(),
    };
    this.writeManifest(run);
  }

  recoverIncomplete(rootDir = this.defaultRootDir): RecordingInfo[] {
    if (!existsSync(rootDir)) return [];
    const recovered: RecordingInfo[] = [];
    for (const manifestPath of findManifests(rootDir)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RecordingManifest;
        if (manifest.status !== 'recording') continue;
        if (manifest.version === 2 && manifest.inputs) {
          for (const input of Object.values(manifest.inputs)) repairFloat32Wav(join(manifest.dir, input.file));
        } else {
          const legacy = manifest as unknown as { dir: string; files: { them: string; me: string } };
          repairFloat32Wav(join(legacy.dir, legacy.files.them));
          repairFloat32Wav(join(legacy.dir, legacy.files.me));
        }
        manifest.status = 'recovered';
        manifest.endedAt = statSync(manifestPath).mtimeMs;
        manifest.updatedAt = Date.now();
        manifest.warnings = [...manifest.warnings, '应用异常退出后已按文件长度修复 WAV'];
        writeJsonAtomic(manifestPath, manifest);
        recovered.push({
          runId: manifest.runId,
          dir: manifest.dir,
          startedAt: manifest.startedAt,
          endedAt: manifest.endedAt,
          status: manifest.status,
          warnings: [...manifest.warnings],
        });
      } catch (error) {
        console.warn('[recording] recovery skipped:', (error as Error).message);
      }
    }
    return recovered;
  }

  get active(): RecordingInfo | null {
    return this.current ? this.info(this.current) : null;
  }

  private findRunForSegment(event: AsrSegmentEvent): Run | undefined {
    const ts = event.timings.speechStartTs;
    return [...this.runs]
      .reverse()
      .find((run) =>
        ts >= run.manifest.startedAt &&
        ts <= (run.manifest.endedAt ?? Number.POSITIVE_INFINITY) + LATE_SEGMENT_TOLERANCE_MS
      );
  }

  private appendSegment(run: Run, event: AsrSegmentEvent): void {
    const start = Math.max(0, event.timings.speechStartTs - run.manifest.startedAt);
    const end = Math.max(start, event.timings.speechEndTs - run.manifest.startedAt);
    const record = {
      recordedAt: Date.now(),
      wallStartTs: event.timings.speechStartTs,
      wallEndTs: event.timings.speechEndTs,
      elapsedStartMs: start,
      elapsedEndMs: end,
      speaker: event.speaker,
      inputId: event.source?.inputId,
      source: event.source,
      lang: event.lang,
      text: event.text.trim(),
    };
    appendAndSync(join(run.manifest.dir, run.manifest.files.jsonl), `${JSON.stringify(record)}\n`);
    appendAndSync(
      join(run.manifest.dir, run.manifest.files.markdown),
      `[${formatElapsed(start)} - ${formatElapsed(end)}] ${displaySpeaker(event.speaker, event.source)}：${record.text}\n\n`,
    );
  }

  private writeLive(run: Run): void {
    writeJsonAtomic(join(run.manifest.dir, run.manifest.files.live), {
      updatedAt: Date.now(),
      partials: run.partials,
    });
  }

  private writeManifest(run: Run): void {
    run.manifest.updatedAt = Date.now();
    writeJsonAtomic(join(run.manifest.dir, 'manifest.json'), run.manifest);
  }

  private info(run: Run): RecordingInfo {
    const { runId, dir, startedAt, endedAt, status, warnings } = run.manifest;
    return { runId, dir, startedAt, endedAt, status, warnings: [...warnings] };
  }
}

function findManifests(root: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...findManifests(path));
    else if (entry.isFile() && entry.name === 'manifest.json') result.push(path);
  }
  return result;
}
