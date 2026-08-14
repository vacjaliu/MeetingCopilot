import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { RecordingArchiveManager, formatElapsed } from '../electron/recording/archiveManager';
import {
  Float32WavWriter,
  inspectFloat32Wav,
  repairFloat32Wav,
} from '../electron/recording/wavWriter';
import type { AsrSegmentEvent } from '../shared/protocol';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-recording-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function pcm(samples = 160): ArrayBuffer {
  return new Float32Array(Array.from({ length: samples }, (_, i) => (i % 2 ? -0.25 : 0.25))).buffer;
}

function segment(
  text: string,
  speaker: 'them' | 'me',
  start: number,
  end: number,
  label: string,
): AsrSegmentEvent {
  return {
    kind: 'segment',
    id: 1,
    text,
    speaker,
    source: { kind: speaker === 'me' ? 'microphone' : 'application', inputId: speaker, label },
    audioMs: end - start,
    timings: {
      speechStartTs: start,
      speechEndTs: end,
      vadCloseTs: end + 300,
      inferStartTs: end + 300,
      inferEndTs: end + 500,
    },
  };
}

describe('Float32WavWriter', () => {
  it('checkpoints a playable header and aligns the first frame to archive time', () => {
    let now = 1000;
    const path = join(dir, 'aligned.wav');
    const writer = new Float32WavWriter(path, 1000, { checkpointIntervalMs: 50, now: () => now });
    now = 1100;
    writer.append(pcm(160), 1100); // 10 ms frame -> about 90 ms initial silence
    writer.close();
    const info = inspectFloat32Wav(path);
    expect(info.dataBytes).toBe(160 * 4 + 1440 * 4);
    expect(info.fileBytes).toBe(44 + info.dataBytes);
  });

  it('repairs stale lengths from the actual file size', () => {
    const path = join(dir, 'repair.wav');
    const writer = new Float32WavWriter(path, 1000);
    writer.append(pcm(320), 1020);
    writer.close();
    const fd = openSync(path, 'r+');
    writeSync(fd, Buffer.alloc(4), 0, 4, 4);
    writeSync(fd, Buffer.alloc(4), 0, 4, 40);
    closeSync(fd);
    expect(inspectFloat32Wav(path).dataBytes).toBe(0);
    const repaired = repairFloat32Wav(path);
    expect(inspectFloat32Wav(path).dataBytes).toBe(repaired);
    expect(repaired).toBeGreaterThan(0);
  });

  it('batches crash-safe header checkpoints at the two-second default interval', () => {
    let now = 1000;
    const path = join(dir, 'batched-checkpoint.wav');
    const writer = new Float32WavWriter(path, 1000, { now: () => now });
    writer.append(pcm(160), 1010);
    expect(inspectFloat32Wav(path).dataBytes).toBe(0);
    now = 3000;
    writer.append(pcm(160), 1020);
    expect(inspectFloat32Wav(path).dataBytes).toBeGreaterThan(0);
    writer.close();
  });
});

describe('RecordingArchiveManager', () => {
  it('writes two WAV tracks, partial checkpoint, and timecoded final scripts', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({
      sessionId: 's1', sessionName: '面试', startedAt: 10_000,
      inputs: [
        { id: 'chrome', kind: 'application', label: 'Chrome', role: 'them', enabled: true },
        { id: 'local-mic', kind: 'microphone', label: '我', role: 'me', enabled: true },
      ],
    });
    manager.writePcm('them', pcm(), 10_020, { kind: 'application', inputId: 'chrome', id: 'chrome', label: 'Chrome' });
    manager.writePcm('me', pcm(), 10_040, { kind: 'microphone', inputId: 'local-mic', label: '我' });
    manager.handleAsrEvent({ kind: 'partial', speaker: 'them', text: '你好', source: { kind: 'application', inputId: 'chrome', label: 'Chrome' } });
    expect(readFileSync(join(run.dir, 'live.json'), 'utf8')).toContain('你好');
    manager.handleAsrEvent({
      ...segment('请介绍一下自己', 'them', 10_500, 11_200, 'Chrome'),
      source: { kind: 'application', inputId: 'chrome', label: 'Chrome' },
      speakerIdentity: { clusterId: 'speaker-1', displayName: '面试官', status: 'manual' },
      utteranceId: 'utterance-1',
      streamEpoch: 'epoch-1',
      words: [
        { text: '请', startTs: 10_500, endTs: 10_600 },
        { text: '介绍一下', startTs: 10_620, endTs: 10_850 },
        { text: '自己', startTs: 10_900, endTs: 11_100 },
      ],
    });
    manager.handleAsrEvent({ ...segment('我有五年经验', 'me', 11_500, 12_100, '我'), source: { kind: 'microphone', inputId: 'local-mic', label: '我' } });
    manager.stop(13_000);
    manager.handleAsrEvent({
      kind: 'speaker-attribution',
      utteranceId: 'utterance-1',
      streamEpoch: 'epoch-1',
      identity: { clusterId: 'speaker-1', clusterOrdinal: 1, status: 'unknown' },
      parts: [
        { startTs: 10_450, endTs: 10_880, identity: { clusterId: 'speaker-1', clusterOrdinal: 1, status: 'unknown' } },
        { startTs: 10_890, endTs: 11_200, identity: { clusterId: 'speaker-2', clusterOrdinal: 2, status: 'unknown' } },
      ],
    });

    expect(inspectFloat32Wav(join(run.dir, 'audio/chrome.wav')).dataBytes).toBeGreaterThan(0);
    expect(inspectFloat32Wav(join(run.dir, 'audio/local-mic.wav')).dataBytes).toBeGreaterThan(0);
    const markdown = readFileSync(join(run.dir, 'transcript.md'), 'utf8');
    expect(markdown).toContain('[00:00:00.500 - 00:00:01.200] Chrome：请介绍一下自己');
    expect(markdown).toContain('[00:00:01.500 - 00:00:02.100] 我：我有五年经验');
    expect(markdown).toContain('[说话人分轨修正]');
    expect(markdown).toContain('说话人 1：请介绍一下');
    expect(markdown).toContain('说话人 2：自己');
    const records = readFileSync(join(run.dir, 'transcript.jsonl'), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line));
    expect(records[0]).toMatchObject({
      speakerIdentity: { clusterId: 'speaker-1', displayName: '面试官', status: 'manual' },
      utteranceId: 'utterance-1',
      streamEpoch: 'epoch-1',
    });
    expect(records[2]).toMatchObject({
      kind: 'speaker_attribution',
      utteranceId: 'utterance-1',
      streamEpoch: 'epoch-1',
      identity: { clusterId: 'speaker-1', clusterOrdinal: 1, status: 'unknown' },
    });
    expect(JSON.parse(readFileSync(join(run.dir, 'live.json'), 'utf8')).partials.chrome).toBeUndefined();
  });

  it('routes late finals to the stopped run instead of the next meeting', () => {
    const manager = new RecordingArchiveManager(dir);
    const first = manager.start({ sessionId: 's1', sessionName: '第一场', startedAt: 1000 });
    manager.stop(5000);
    const second = manager.start({ sessionId: 's2', sessionName: '第二场', startedAt: 10_000 });
    manager.handleAsrEvent(segment('迟到结果', 'them', 4000, 4500, 'Chrome'));
    manager.handleAsrEvent(segment('第二场结果', 'them', 11_000, 11_500, 'QQ'));
    manager.stop(12_000);
    expect(readFileSync(join(first.dir, 'transcript.md'), 'utf8')).toContain('迟到结果');
    expect(readFileSync(join(first.dir, 'transcript.md'), 'utf8')).not.toContain('第二场结果');
    expect(readFileSync(join(second.dir, 'transcript.md'), 'utf8')).toContain('第二场结果');
  });

  it('repairs recording manifests and WAV headers after an interrupted run', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({ sessionId: 's1', sessionName: '崩溃恢复', startedAt: 1000 });
    manager.writePcm('them', pcm(320), 1020, { kind: 'system', inputId: 'them' });
    // Simulate a process crash: a second manager sees status=recording.
    const recovered = new RecordingArchiveManager(dir).recoverIncomplete();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].status).toBe('recovered');
    expect(JSON.parse(readFileSync(join(run.dir, 'manifest.json'), 'utf8')).status).toBe('recovered');
    manager.stop(2000);
  });

  it('marks the archive failed and stops recording when PCM cannot be written', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({ sessionId: 's1', sessionName: '写入故障', startedAt: 1000 });
    const failed = manager.writePcm('them', new Uint8Array([1, 2, 3]).buffer, 1010, { kind: 'system', inputId: 'them' });
    expect(failed?.status).toBe('failed');
    expect(failed?.warnings.join('')).toContain('unaligned Float32 PCM');
    expect(manager.active).toBeNull();
    expect(JSON.parse(readFileSync(join(run.dir, 'manifest.json'), 'utf8')).status).toBe('failed');
  });

  it('formats elapsed time beyond one hour', () => {
    expect(formatElapsed(3_723_045)).toBe('01:02:03.045');
  });

  it('keeps one archive and aligned independent tracks across pause and resume', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({
      sessionId: 's1', sessionName: '暂停', startedAt: 1000,
      inputs: [
        { id: 'system', kind: 'system', label: '对方', role: 'them', enabled: true },
        { id: 'mic', kind: 'microphone', label: '我', role: 'me', enabled: true },
      ],
    });
    manager.writePcm('them', pcm(160), 1010, { kind: 'system', inputId: 'system', label: '对方' });
    manager.writePcm('me', pcm(160), 1010, { kind: 'microphone', inputId: 'mic', label: '我' });
    expect(manager.pause(2000)?.status).toBe('paused');
    expect(manager.resume(5000)?.status).toBe('recording');
    manager.writePcm('them', pcm(160), 5010, { kind: 'system', inputId: 'system', label: '对方' });
    manager.stop(6000);
    const manifest = JSON.parse(readFileSync(join(run.dir, 'manifest.json'), 'utf8'));
    expect(manifest.pauses).toEqual([{ startedAt: 2000, endedAt: 5000 }]);
    expect(inspectFloat32Wav(join(run.dir, 'audio/system.wav')).dataBytes).toBeGreaterThanOrEqual(5 * 16000 * 4);
    expect(inspectFloat32Wav(join(run.dir, 'audio/mic.wav')).dataBytes).toBeGreaterThanOrEqual(5 * 16000 * 4);
  });

  it('claims an enabled post-recording hook exactly once without changing recording status', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({
      sessionId: 's1', sessionName: 'Hook', startedAt: 1000, hookEnabled: true,
    });
    manager.stop(2000);
    expect(manager.beginHook(run.runId, { transcriptPath: join(run.dir, 'transcript.md') })).toBe(true);
    expect(manager.beginHook(run.runId)).toBe(false);
    manager.finishHook(run.runId, { status: 'succeeded', threadId: 'thread-1', endedAt: 2500 });
    const manifest = JSON.parse(readFileSync(join(run.dir, 'manifest.json'), 'utf8'));
    expect(manifest.status).toBe('stopped');
    expect(manifest.hook).toMatchObject({
      enabled: true,
      status: 'succeeded',
      threadId: 'thread-1',
      transcriptPath: join(run.dir, 'transcript.md'),
    });
  });

  it('never starts a disabled hook', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({ sessionId: 's1', sessionName: 'No Hook', startedAt: 1000 });
    manager.stop(2000);
    expect(manager.beginHook(run.runId)).toBe(false);
  });

  it('appends human revisions and annotations after restart without accepting a renderer path', () => {
    const manager = new RecordingArchiveManager(dir);
    const run = manager.start({ sessionId: 's1', sessionName: '人工记录', startedAt: 10_000 });
    manager.handleAsrEvent(segment('识别原文', 'them', 10_500, 11_000, 'Chrome'));
    manager.stop(12_000);

    // A fresh manager proves that the run index survives an app restart.
    const restarted = new RecordingArchiveManager(dir);
    const common = {
      archive: { runId: run.runId, sessionId: 's1' },
      segment: {
        id: 7,
        wallStartTs: 10_500,
        wallEndTs: 11_000,
        speaker: 'them' as const,
        source: { kind: 'application' as const, label: 'Chrome' },
        originalText: '识别原文',
      },
    };
    expect(restarted.appendTranscriptAudit({
      ...common,
      occurredAt: 13_000,
      action: { kind: 'revision', previousText: '识别原文', revisedText: '人工修订文本' },
    })).toEqual({ appended: true });
    expect(restarted.appendTranscriptAudit({
      ...common,
      occurredAt: 14_000,
      action: { kind: 'annotation', annotationId: 'note-1', text: '这是重点' },
    })).toEqual({ appended: true });
    expect(restarted.appendTranscriptAudit({
      ...common,
      occurredAt: 14_500,
      action: {
        kind: 'speaker_assignment',
        identity: { clusterId: 'speaker-1', displayName: '张三', status: 'manual' },
      },
    })).toEqual({ appended: true });

    const records = readFileSync(join(run.dir, 'transcript.jsonl'), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line));
    expect(records.map((record) => record.eventType)).toEqual([
      undefined,
      'revision',
      'annotation',
      'speaker_assignment',
    ]);
    expect(records[0].text).toBe('识别原文');
    expect(records[1]).toMatchObject({ originalText: '识别原文', revisedText: '人工修订文本' });
    expect(records[2]).toMatchObject({ originalText: '识别原文', text: '这是重点' });
    expect(records[3]).toMatchObject({
      originalText: '识别原文',
      identity: { clusterId: 'speaker-1', displayName: '张三', status: 'manual' },
    });
    const markdown = readFileSync(join(run.dir, 'transcript.md'), 'utf8');
    expect(markdown).toContain('Chrome：识别原文');
    expect(markdown).toContain('[人工修订 @');
    expect(markdown).toContain('人工修订文本');
    expect(markdown).toContain('> 原识别：识别原文');
    expect(markdown).toContain('[人工批注 @');
    expect(markdown).toContain('这是重点');
    expect(markdown).toContain('[说话人标注 @');
    expect(markdown).toContain('Chrome → 张三');

    expect(restarted.appendTranscriptAudit({
      ...common,
      archive: { runId: run.runId, sessionId: 'another-session' },
      occurredAt: 15_000,
      action: { kind: 'annotation', annotationId: 'note-2', text: '不能写入' },
    })).toMatchObject({ appended: false });
  });
});
