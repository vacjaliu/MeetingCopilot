import { gunzipSync, gzipSync } from 'zlib';
import { createServer } from 'http';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  buildDoubaoAudioRequest,
  buildDoubaoClientRequest,
  DoubaoRealtimeEngine,
  isDoubaoRealtimeConfig,
  parseDoubaoServerFrame,
} from '../electron/asr/doubaoRealtimeEngine';

function payloadFromClientFrame(frame: Buffer): Buffer {
  const size = frame.readUInt32BE(4);
  return gunzipSync(frame.subarray(8, 8 + size));
}

function serverResponse(payload: object, flags = 1, sequence = 1): Buffer {
  const zipped = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const hasSequence = (flags & 1) !== 0;
  const frame = Buffer.alloc(8 + (hasSequence ? 4 : 0) + zipped.length);
  frame[0] = 0x11;
  frame[1] = (0x9 << 4) | flags;
  frame[2] = 0x11;
  let offset = 4;
  if (hasSequence) {
    frame.writeInt32BE(sequence, offset);
    offset += 4;
  }
  frame.writeUInt32BE(zipped.length, offset);
  zipped.copy(frame, offset + 4);
  return frame;
}

describe('Doubao SAUC binary protocol', () => {
  it('builds the documented gzip JSON request and PCM audio frames', () => {
    const request = buildDoubaoClientRequest();
    expect([...request.subarray(0, 4)]).toEqual([0x11, 0x10, 0x11, 0]);
    const body = JSON.parse(payloadFromClientFrame(request).toString('utf8'));
    expect(body.audio).toMatchObject({ format: 'pcm', rate: 16000, bits: 16, channel: 1 });
    expect(body.request).toMatchObject({
      model_name: 'bigmodel',
      show_utterances: true,
      enable_nonstream: true,
    });

    const audio = buildDoubaoAudioRequest(Buffer.from([1, 2, 3]));
    expect([...audio.subarray(0, 4)]).toEqual([0x11, 0x20, 0x01, 0]);
    expect([...payloadFromClientFrame(audio)]).toEqual([1, 2, 3]);
    expect(buildDoubaoAudioRequest(Buffer.alloc(0), true)[1]).toBe(0x22);
  });

  it('parses gzip responses, signed final sequences, and result fields', () => {
    const frame = serverResponse({
      result: { text: '你好', utterances: [{ text: '你好', start_time: 100, end_time: 500, definite: true }] },
    }, 3, -3);
    const parsed = parseDoubaoServerFrame(frame);
    expect(parsed.messageType).toBe(9);
    expect(parsed.flags).toBe(3);
    expect(parsed.sequence).toBe(-3);
    expect(parsed.payload?.result?.utterances?.[0]).toMatchObject({ text: '你好', definite: true });
  });

  it('selects Doubao by official endpoint or Resource ID', () => {
    expect(isDoubaoRealtimeConfig({
      baseUrl: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async',
      model: 'volc.seedasr.sauc.duration',
    })).toBe(true);
    expect(isDoubaoRealtimeConfig({
      baseUrl: 'wss://proxy.example/asr',
      model: 'volc.bigasr.sauc.concurrent',
    })).toBe(true);
    expect(isDoubaoRealtimeConfig({
      baseUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      model: 'fun-asr-realtime',
    })).toBe(false);
  });

  it('sends auth headers and converts partial/final responses into the common stream contract', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (typeof address === 'string' || !address) throw new Error('missing test server address');

    let apiKey = '';
    let resourceId = '';
    server.on('connection', (socket, request) => {
      apiKey = String(request.headers['x-api-key'] ?? '');
      resourceId = String(request.headers['x-api-resource-id'] ?? '');
      let messageIndex = 0;
      socket.on('message', (raw) => {
        messageIndex++;
        if (messageIndex === 1) {
          socket.send(serverResponse({ result: { text: '', utterances: [] } }));
        } else if (messageIndex === 2) {
          socket.send(serverResponse({
            result: {
              text: '你好',
              utterances: [{ text: '你好', start_time: 0, end_time: 300, definite: false }],
            },
          }, 1, 2));
        } else {
          socket.send(serverResponse({
            result: {
              text: '你好。',
              utterances: [{
                text: '你好。',
                start_time: 0,
                end_time: 480,
                definite: true,
                words: [{ text: '你', start_time: 20, end_time: 180, confidence: 0.9 }],
              }],
            },
          }, 3, -3));
        }
      });
    });

    const engine = await DoubaoRealtimeEngine.load({
      baseUrl: `ws://127.0.0.1:${address.port}`,
      model: 'volc.seedasr.sauc.duration',
      apiKey: 'doubao-test-key',
    });
    let resolvePartial!: (text: string) => void;
    let resolveFinal!: (sentence: Parameters<Parameters<typeof engine.openSession>[0]['onSentence']>[0]) => void;
    let rejectStream!: (error: Error) => void;
    const partial = new Promise<string>((resolve, reject) => {
      resolvePartial = resolve;
      rejectStream = reject;
    });
    const final = new Promise<Parameters<Parameters<typeof engine.openSession>[0]['onSentence']>[0]>((resolve, reject) => {
      resolveFinal = resolve;
      rejectStream = reject;
    });
    const session = engine.openSession({
      onPartial: resolvePartial,
      onSentence: resolveFinal,
      onError: (message) => rejectStream(new Error(message)),
    });
    session.push(new Float32Array(3_200));
    await expect(partial).resolves.toBe('你好');
    const closed = session.close();
    await expect(final).resolves.toMatchObject({
      text: '你好。',
      beginMs: 0,
      endMs: 480,
      words: [{ text: '你', startMs: 20, endMs: 180, confidence: 0.9 }],
    });
    await closed;
    expect(apiKey).toBe('doubao-test-key');
    expect(resourceId).toBe('volc.seedasr.sauc.duration');
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('turns a rejected handshake into a redacted, actionable diagnostic with logid', async () => {
    const server = createServer();
    server.on('upgrade', (_request, socket) => {
      socket.end([
        'HTTP/1.1 403 Forbidden',
        'Connection: close',
        'Content-Length: 0',
        'X-Tt-Logid: rejected-trace-id',
        '',
        '',
      ].join('\r\n'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (typeof address === 'string' || !address) throw new Error('missing test server address');

    const engine = await DoubaoRealtimeEngine.load({
      baseUrl: `ws://127.0.0.1:${address.port}`,
      model: 'volc.seedasr.sauc.duration',
      apiKey: 'must-not-leak',
    });
    const diagnostic = new Promise<string>((resolve) => {
      engine.openSession({
        onPartial: () => undefined,
        onSentence: () => undefined,
        onError: resolve,
      });
    });

    await expect(diagnostic).resolves.toMatch(/DOUBAO_SPEECH2_AUTH_OR_ENTITLEMENT.*rejected-trace-id/);
    await expect(diagnostic).resolves.not.toContain('must-not-leak');
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
