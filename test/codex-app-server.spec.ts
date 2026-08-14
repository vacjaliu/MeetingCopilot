import { EventEmitter } from 'events';
import { describe, expect, it } from 'vitest';
import {
  CodexAppServerClient,
  serializeCodexMessages,
  type CodexTransport,
} from '../electron/codex/appServerClient';

const codexSelection = {
  model: 'gpt-5.6-luna' as const,
  reasoningEffort: 'medium' as const,
};

class FakeTransport implements CodexTransport {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly events = new EventEmitter();
  readonly requests: Array<Record<string, unknown>> = [];
  private turnNumber = 0;
  holdTurns = false;
  failMethod?: string;

  readonly stdin = {
    write: (chunk: string): boolean => {
      const request = JSON.parse(chunk.trim()) as Record<string, unknown>;
      this.requests.push(request);
      if (typeof request.method !== 'string' || typeof request.id !== 'number') return true;
      queueMicrotask(() => this.respond(request));
      return true;
    },
  };

  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'exit' | 'error', listener: (...args: any[]) => void): this {
    this.events.on(event, listener);
    return this;
  }

  kill(): boolean {
    return true;
  }

  exitWith(code = 1): void {
    this.events.emit('exit', code, null);
  }

  private respond(request: Record<string, unknown>): void {
    const id = request.id as number;
    const params = request.params as Record<string, unknown>;
    if (request.method === this.failMethod) {
      this.line({ id, error: { code: -32000, message: `failed ${request.method}` } });
      return;
    }
    if (request.method === 'thread/start') {
      this.line({ id, result: { thread: { id: 'thread-1' } } });
      return;
    }
    if (request.method === 'thread/resume') {
      this.line({ id, result: { thread: { id: params.threadId } } });
      return;
    }
    if (request.method === 'turn/start') {
      const turnId = `turn-${++this.turnNumber}`;
      this.line({ id, result: { turn: { id: turnId } } });
      if (this.holdTurns) return;
      // Deliberately emit notifications synchronously with the response. This
      // reproduces one real JSONL chunk containing response + initial deltas.
      const base = { threadId: params.threadId, turnId };
      this.notify('item/started', {
        ...base,
        item: { id: `commentary-${turnId}`, type: 'agentMessage', phase: 'commentary' },
      });
      this.notify('item/agentMessage/delta', {
        ...base,
        itemId: `commentary-${turnId}`,
        delta: 'checking workspace',
      });
      this.notify('item/reasoning/summaryTextDelta', {
        ...base,
        itemId: `reasoning-${turnId}`,
        summaryIndex: 0,
        delta: 'evaluating evidence',
      });
      this.notify('item/started', {
        ...base,
        item: { id: `answer-${turnId}`, type: 'agentMessage', phase: 'final_answer' },
      });
      this.notify('item/agentMessage/delta', {
        ...base,
        itemId: `answer-${turnId}`,
        delta: 'answer ',
      });
      this.notify('item/agentMessage/delta', {
        ...base,
        itemId: `answer-${turnId}`,
        delta: String(this.turnNumber),
      });
      this.notify('item/completed', {
        ...base,
        item: { id: `answer-${turnId}`, type: 'agentMessage', phase: 'final_answer', text: `answer ${this.turnNumber}` },
      });
      this.notify('turn/completed', {
        threadId: params.threadId,
        turn: { id: turnId, status: 'completed' },
      });
      return;
    }
    if (request.method === 'turn/interrupt') {
      this.line({ id, result: {} });
      this.notify('turn/completed', {
        threadId: params.threadId,
        turn: { id: params.turnId, status: 'interrupted' },
      });
      return;
    }
    this.line({ id, result: {} });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.line({ method, params });
  }

  private line(value: Record<string, unknown>): void {
    this.stdout.emit('data', `${JSON.stringify(value)}\n`);
  }
}

describe('CodexAppServerClient', () => {
  it('creates a persistent named thread, streams progress separately from final answers, and resumes it', async () => {
    const transport = new FakeTransport();
    const client = new CodexAppServerClient(() => transport);
    const deltas: string[] = [];
    const progress: string[] = [];
    const threadIds: string[] = [];

    const first = await client.answer({
      ...codexSelection,
      requestId: 'request-1',
      cwd: '/tmp/project',
      prompt: 'first question',
      imageUrls: ['data:image/png;base64,abc'],
      threadName: 'MeetingCopilot · Interview',
      onThread: (id) => threadIds.push(id),
      onProgress: (text) => progress.push(text),
      onDelta: (text) => deltas.push(text),
    });
    const second = await client.answer({
      ...codexSelection,
      requestId: 'request-2',
      cwd: '/tmp/project',
      prompt: 'second question',
      threadId: first.threadId,
      threadName: 'MeetingCopilot · Renamed interview',
      onThread: (id) => threadIds.push(id),
      onProgress: (text) => progress.push(text),
      onDelta: (text) => deltas.push(text),
    });

    expect(first).toEqual({ threadId: 'thread-1', text: 'answer 1' });
    expect(second).toEqual({ threadId: 'thread-1', text: 'answer 2' });
    expect(threadIds).toEqual(['thread-1', 'thread-1']);
    expect(deltas).toEqual(['answer ', '1', 'answer ', '2']);
    expect(progress).toEqual([
      'checking workspace',
      '\n\nevaluating evidence',
      'checking workspace',
      '\n\nevaluating evidence',
    ]);

    const methods = transport.requests.map((request) => request.method);
    expect(methods).toEqual([
      'initialize',
      'thread/start',
      'thread/name/set',
      'turn/start',
      'thread/resume',
      'thread/name/set',
      'turn/start',
    ]);
    const start = transport.requests.find((request) => request.method === 'thread/start');
    expect(start?.params).toMatchObject({
      model: 'gpt-5.6-luna',
      config: { model_reasoning_effort: 'medium' },
      cwd: '/tmp/project',
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
      ephemeral: false,
    });
    expect((start?.params as Record<string, unknown>).developerInstructions).toContain(
      'run the project Router',
    );
    expect((start?.params as Record<string, unknown>).developerInstructions).toContain(
      'load and use the selected skills',
    );
    expect((start?.params as Record<string, unknown>).developerInstructions).toContain(
      'concise commentary updates',
    );
    const resume = transport.requests.find((request) => request.method === 'thread/resume');
    expect(resume?.params).toMatchObject({
      threadId: 'thread-1',
      model: 'gpt-5.6-luna',
      config: { model_reasoning_effort: 'medium' },
    });
    const initialize = transport.requests.find((request) => request.method === 'initialize');
    expect(
      ((initialize?.params as Record<string, unknown>).capabilities as Record<string, unknown>)
        .optOutNotificationMethods,
    ).not.toContain('item/reasoning/summaryTextDelta');
    const firstTurn = transport.requests.find((request) => request.method === 'turn/start');
    expect(firstTurn?.params).toMatchObject({
      input: [
        { type: 'text', text: 'first question' },
        { type: 'image', url: 'data:image/png;base64,abc' },
      ],
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: ['/tmp/project'],
        networkAccess: true,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    });
    const names = transport.requests
      .filter((request) => request.method === 'thread/name/set')
      .map((request) => (request.params as Record<string, unknown>).name);
    expect(names).toEqual(['MeetingCopilot · Interview', 'MeetingCopilot · Renamed interview']);
    client.stop();
  });

  it('gives recording hooks a separate bounded agent profile with tools and network access', async () => {
    const transport = new FakeTransport();
    const client = new CodexAppServerClient(() => transport);

    await client.answer({
      ...codexSelection,
      requestId: 'recording-hook-1',
      cwd: '/tmp/project',
      prompt: 'create the meeting note and notify me',
      executionProfile: 'recording-hook',
      writableRoots: ['/tmp/recording'],
      threadName: 'MeetingCopilot · Recording hook',
      onThread: () => {},
      onDelta: () => {},
    });

    const start = transport.requests.find((request) => request.method === 'thread/start');
    expect(start?.params).toMatchObject({
      cwd: '/tmp/project',
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
    });
    expect((start?.params as Record<string, unknown>).developerInstructions).toContain(
      'route to and use the relevant skills',
    );
    const turn = transport.requests.find((request) => request.method === 'turn/start');
    expect(turn?.params).toMatchObject({
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: ['/tmp/project', '/tmp/recording'],
        networkAccess: true,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    });
    client.stop();
  });

  it('serializes the existing prompt messages into a single Codex turn', () => {
    expect(
      serializeCodexMessages([
        { role: 'system', content: 'Answer briefly.' },
        { role: 'user', content: 'What changed?' },
      ]),
    ).toBe('【SYSTEM】\nAnswer briefly.\n\n【USER】\nWhat changed?');
  });

  it('maps cancellation to turn/interrupt and rejects the active answer', async () => {
    const transport = new FakeTransport();
    transport.holdTurns = true;
    const client = new CodexAppServerClient(() => transport);
    const answer = client.answer({
      ...codexSelection,
      requestId: 'cancel-me',
      cwd: '/tmp/project',
      prompt: 'long answer',
      threadName: 'MeetingCopilot · Cancel',
      onThread: () => {},
      onDelta: () => {},
    });
    await waitForMethod(transport, 'turn/start');
    await client.cancel('cancel-me');
    await expect(answer).rejects.toThrow('interrupted');
    expect(transport.requests.some((request) => request.method === 'turn/interrupt')).toBe(true);
    client.stop();
  });

  it('rejects active work when app-server exits', async () => {
    const transport = new FakeTransport();
    transport.holdTurns = true;
    const client = new CodexAppServerClient(() => transport);
    const answer = client.answer({
      ...codexSelection,
      requestId: 'crash-me',
      cwd: '/tmp/project',
      prompt: 'question',
      threadName: 'MeetingCopilot · Crash',
      onThread: () => {},
      onDelta: () => {},
    });
    await waitForMethod(transport, 'turn/start');
    transport.exitWith(9);
    await expect(answer).rejects.toThrow('exited (9)');
  });

  it('surfaces JSON-RPC errors without falling back', async () => {
    const transport = new FakeTransport();
    transport.failMethod = 'thread/start';
    const client = new CodexAppServerClient(() => transport);
    await expect(
      client.answer({
        ...codexSelection,
        requestId: 'bad-rpc',
        cwd: '/tmp/project',
        prompt: 'question',
        threadName: 'MeetingCopilot · Error',
        onThread: () => {},
        onDelta: () => {},
      }),
    ).rejects.toThrow('failed thread/start');
    expect(transport.requests.some((request) => request.method === 'turn/start')).toBe(false);
    client.stop();
  });
});

async function waitForMethod(transport: FakeTransport, method: string): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (transport.requests.some((request) => request.method === method)) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`timed out waiting for ${method}`);
}
