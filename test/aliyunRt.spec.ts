import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  AliyunRealtimeEngine,
  f32ToPcm16,
  languageHints,
  parseServerEvent,
  streamWatchdogReason,
} from '../electron/asr/aliyunRealtimeEngine';

describe('f32ToPcm16', () => {
  it('converts and clamps float32 to int16 LE', () => {
    const buf = f32ToPcm16(new Float32Array([0, 1, -1, 0.5, 2, -2]));
    expect(buf.length).toBe(12);
    expect(buf.readInt16LE(0)).toBe(0);
    expect(buf.readInt16LE(2)).toBe(0x7fff);
    expect(buf.readInt16LE(4)).toBe(-0x8000);
    expect(buf.readInt16LE(6)).toBe(Math.floor(0.5 * 0x7fff));
    expect(buf.readInt16LE(8)).toBe(0x7fff); // clamped
    expect(buf.readInt16LE(10)).toBe(-0x8000); // clamped
  });

  it('handles empty input', () => {
    expect(f32ToPcm16(new Float32Array(0)).length).toBe(0);
  });
});

describe('languageHints', () => {
  it('maps explicit languages and omits for auto', () => {
    expect(languageHints('chinese')).toEqual(['zh']);
    expect(languageHints('english')).toEqual(['en']);
    expect(languageHints('auto')).toBeUndefined();
    expect(languageHints(undefined)).toBeUndefined();
  });
});

describe('parseServerEvent', () => {
  it('parses a result-generated payload', () => {
    const ev = parseServerEvent(
      JSON.stringify({
        header: { event: 'result-generated', task_id: 't1' },
        payload: {
          output: {
            sentence: { begin_time: 170, end_time: 920, text: '好，我知道了', sentence_end: true },
          },
        },
      }),
    );
    expect(ev?.header?.event).toBe('result-generated');
    expect(ev?.payload?.output?.sentence?.sentence_end).toBe(true);
    expect(ev?.payload?.output?.sentence?.text).toBe('好，我知道了');
  });

  it('parses task-failed error fields', () => {
    const ev = parseServerEvent(
      JSON.stringify({
        header: { event: 'task-failed', error_code: 'CLIENT_ERROR', error_message: 'request timeout' },
        payload: {},
      }),
    );
    expect(ev?.header?.error_code).toBe('CLIENT_ERROR');
  });

  it('returns null on garbage', () => {
    expect(parseServerEvent('not json')).toBeNull();
    expect(parseServerEvent('42')).toBeNull();
  });
});

describe('streamWatchdogReason', () => {
  it('detects a task that never starts', () => {
    expect(
      streamWatchdogReason(
        { taskSentAt: 1_000, started: false, lastProgressAt: 0, lastAudioAt: 0 },
        17_001,
      ),
    ).toContain('TASK_START_TIMEOUT');
  });

  it('detects a result stall only while audio is still arriving', () => {
    const stalled = { taskSentAt: 1_000, started: true, lastProgressAt: 2_000, lastAudioAt: 49_000 };
    expect(streamWatchdogReason(stalled, 50_000)).toContain('RESULT_STALL_TIMEOUT');
    expect(streamWatchdogReason({ ...stalled, lastAudioAt: 40_000 }, 50_000)).toBeNull();
  });

  it('surfaces an unexpected socket close so the worker can reconnect', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (typeof address === 'string' || !address) throw new Error('missing test server address');

    server.on('connection', (socket) => {
      socket.once('message', (raw) => {
        const request = JSON.parse(raw.toString());
        socket.send(JSON.stringify({ header: { event: 'task-started', task_id: request.header.task_id } }));
        socket.close(1011, 'test disconnect');
      });
    });

    const engine = await AliyunRealtimeEngine.load({
      baseUrl: `ws://127.0.0.1:${address.port}`,
      model: 'test',
      apiKey: '',
    });
    const error = new Promise<string>((resolve) => {
      const session = engine.openSession({
        onPartial: () => undefined,
        onSentence: () => undefined,
        onError: resolve,
      });
      session.push(new Float32Array(1600));
    });

    await expect(error).resolves.toContain('ws closed unexpectedly (1011: test disconnect)');
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('propagates final word timestamps from the local sidecar contract', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (typeof address === 'string' || !address) throw new Error('missing test server address');
    server.on('connection', (socket) => {
      socket.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const request = JSON.parse(raw.toString());
        if (request.header.action === 'finish-task') {
          socket.send(JSON.stringify({ header: { event: 'task-finished', task_id: request.header.task_id } }));
          return;
        }
        socket.send(JSON.stringify({ header: { event: 'task-started', task_id: request.header.task_id } }));
        socket.send(JSON.stringify({
          header: { event: 'result-generated', task_id: request.header.task_id },
          payload: { output: { sentence: {
            begin_time: 100,
            end_time: 500,
            text: '你好',
            sentence_end: true,
            words: [
              { text: '你', start_ms: 120, end_ms: 200, confidence: 0.9 },
              { text: '好', start_ms: 260, end_ms: 340, confidence: 0.8 },
            ],
          } } },
        }));
      });
    });
    const engine = await AliyunRealtimeEngine.load({
      baseUrl: `ws://127.0.0.1:${address.port}`,
      model: 'test',
      apiKey: '',
    });
    let live: ReturnType<typeof engine.openSession> | undefined;
    const sentence = new Promise<Parameters<Parameters<typeof engine.openSession>[0]['onSentence']>[0]>((resolve) => {
      live = engine.openSession({
        onPartial: () => undefined,
        onSentence: resolve,
        onError: () => undefined,
      });
      live.push(new Float32Array(1_600));
    });
    await expect(sentence).resolves.toMatchObject({
      text: '你好',
      words: [
        { text: '你', startMs: 120, endMs: 200, confidence: 0.9 },
        { text: '好', startMs: 260, endMs: 340, confidence: 0.8 },
      ],
    });
    await live?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
