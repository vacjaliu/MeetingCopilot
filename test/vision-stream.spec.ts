import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMocks = vi.hoisted(() => ({
  request: vi.fn(),
  defaultSession: {},
  proxySession: { setProxy: vi.fn(async () => undefined) },
}));

vi.mock('electron', () => ({
  net: { request: electronMocks.request },
  session: {
    defaultSession: electronMocks.defaultSession,
    fromPartition: vi.fn(() => electronMocks.proxySession),
  },
}));

import { visionChatStream } from '../electron/llm/vision';

class FakeRequest extends EventEmitter {
  body = '';
  headers = new Map<string, string>();
  aborted = false;
  setHeader(name: string, value: string): void { this.headers.set(name, value); }
  write(value: string): void { this.body += value; }
  end(): void {}
  abort(): void { this.aborted = true; this.emit('error', new Error('aborted')); }
}

class FakeResponse extends EventEmitter {
  constructor(readonly statusCode: number) { super(); }
}

const config = { baseUrl: 'https://vision.example/v1', model: 'vision-model', apiKey: 'secret' };
const messages = [{ role: 'user' as const, content: 'question' }];

beforeEach(() => electronMocks.request.mockReset());

describe('visionChatStream', () => {
  it('requests stream=true and emits ordered SSE deltas split across network chunks', async () => {
    const req = new FakeRequest();
    const res = new FakeResponse(200);
    electronMocks.request.mockReturnValue(req);
    const deltas: string[] = [];
    const resultPromise = visionChatStream(config, messages, { onDelta: (text) => deltas.push(text) });

    await vi.waitFor(() => expect(electronMocks.request).toHaveBeenCalledOnce());
    req.emit('response', res);
    res.emit('data', Buffer.from('data: {"choices":[{"delta":{"content":"先'));
    res.emit('data', Buffer.from('说"}}]}\n\ndata: {"choices":[{"delta":{"content":"结论"}}]}\n\n'));
    res.emit('data', Buffer.from('data: {"usage":{"completion_tokens":4}}\n\ndata: [DONE]\n\n'));
    res.emit('end');

    await expect(resultPromise).resolves.toEqual({ text: '先说结论', usage: { completion_tokens: 4 } });
    expect(deltas).toEqual(['先说', '结论']);
    expect(JSON.parse(req.body)).toMatchObject({ model: 'vision-model', stream: true });
    expect(req.headers.get('Authorization')).toBe('Bearer secret');
  });

  it('accepts a provider JSON fallback once without timer-splitting it', async () => {
    const req = new FakeRequest();
    const res = new FakeResponse(200);
    electronMocks.request.mockReturnValue(req);
    const deltas: string[] = [];
    const resultPromise = visionChatStream(config, messages, { onDelta: (text) => deltas.push(text) });
    await vi.waitFor(() => expect(electronMocks.request).toHaveBeenCalledOnce());
    req.emit('response', res);
    res.emit('data', Buffer.from('{"choices":[{"message":{"content":"整包兼容"}}]}'));
    res.emit('end');
    await expect(resultPromise).resolves.toEqual({ text: '整包兼容' });
    expect(deltas).toEqual(['整包兼容']);
  });

  it('keeps streaming on the dedicated configured proxy session', async () => {
    const req = new FakeRequest();
    const res = new FakeResponse(200);
    electronMocks.request.mockReturnValue(req);
    const resultPromise = visionChatStream(
      { ...config, proxyUrl: '127.0.0.1:7897' },
      messages,
      { onDelta: () => undefined },
    );
    await vi.waitFor(() => expect(electronMocks.request).toHaveBeenCalledOnce());
    req.emit('response', res);
    res.emit('data', Buffer.from('data: {"choices":[{"delta":{"content":"代理流式"}}]}\n\ndata: [DONE]\n\n'));
    res.emit('end');
    await expect(resultPromise).resolves.toEqual({ text: '代理流式', usage: undefined });
    expect(electronMocks.proxySession.setProxy).toHaveBeenCalledWith({
      proxyRules: 'http=127.0.0.1:7897;https=127.0.0.1:7897',
    });
    expect(electronMocks.request).toHaveBeenCalledWith(expect.objectContaining({
      session: electronMocks.proxySession,
    }));
  });

  it('aborts the Electron request through AbortSignal', async () => {
    const req = new FakeRequest();
    electronMocks.request.mockReturnValue(req);
    const controller = new AbortController();
    const resultPromise = visionChatStream(config, messages, { onDelta: () => undefined }, controller.signal);
    await vi.waitFor(() => expect(electronMocks.request).toHaveBeenCalledOnce());
    controller.abort();
    expect(req.aborted).toBe(true);
    await expect(resultPromise).rejects.toThrow('aborted');
  });
});
