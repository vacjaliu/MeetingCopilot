import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import type { ChatMessage } from '../llm/adapter';

type JsonRecord = Record<string, unknown>;

export interface CodexTransport {
  stdin: { write(chunk: string): boolean };
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown };
  stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown };
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export type CodexTransportFactory = () => CodexTransport;

export interface CodexAnswerOptions {
  requestId: string;
  cwd: string;
  prompt: string;
  /** data URL or remote URL inputs understood by Codex app-server */
  imageUrls?: string[];
  threadId?: string;
  threadName: string;
  onThread(threadId: string): void;
  onDelta(text: string): void;
}

export interface CodexAnswerResult {
  threadId: string;
  text: string;
}

interface PendingRpc {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

interface ActiveTurn {
  requestId: string;
  threadId: string;
  turnId: string;
  text: string;
  finalText?: string;
  itemPhases: Map<string, 'commentary' | 'final_answer' | null>;
  onDelta(text: string): void;
  resolve(value: CodexAnswerResult): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

interface BufferedNotification {
  method: string;
  params: JsonRecord;
}

const REQUEST_TIMEOUT_MS = 20_000;
const TURN_TIMEOUT_MS = 3 * 60_000;

const DEFAULT_DEVELOPER_INSTRUCTIONS = [
  'You are the answer engine embedded in MeetingCopilot.',
  'Respond to the supplied meeting/interview prompt directly and concisely.',
  'Do not run commands, inspect files, call tools, modify files, or ask follow-up questions.',
  'Return only the answer that the user can read aloud.',
].join(' ');

/**
 * Minimal JSONL client for Codex App Server. It deliberately owns the unstable
 * protocol boundary so the rest of MeetingCopilot only sees LlmEvent-shaped
 * deltas. The process uses stdio: no daemon and no listening network port.
 */
export class CodexAppServerClient {
  private transport: CodexTransport | null = null;
  private starting: Promise<void> | null = null;
  private stdoutBuffer = '';
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private activeTurns = new Map<string, ActiveTurn>();
  private activeByRequest = new Map<string, ActiveTurn>();
  private earlyTurnNotifications = new Map<string, BufferedNotification[]>();
  private cancelled = new Set<string>();
  private queues = new Map<string, Promise<void>>();
  private stopping = false;

  constructor(private readonly transportFactory: CodexTransportFactory = defaultTransportFactory) {}

  answer(options: CodexAnswerOptions): Promise<CodexAnswerResult> {
    // Existing threads must serialize turns. New-thread requests can run in
    // parallel because their queue key is unique.
    const queueKey = options.threadId ?? `new:${options.requestId}`;
    const previous = this.queues.get(queueKey) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.answerNow(options));
    const tail = run.then(() => undefined, () => undefined);
    this.queues.set(queueKey, tail);
    void tail.finally(() => {
      if (this.queues.get(queueKey) === tail) this.queues.delete(queueKey);
    });
    return run;
  }

  async cancel(requestId: string): Promise<void> {
    this.cancelled.add(requestId);
    const active = this.activeByRequest.get(requestId);
    if (!active) return;
    await this.request('turn/interrupt', { threadId: active.threadId, turnId: active.turnId }).catch(() => undefined);
  }

  stop(): void {
    this.stopping = true;
    this.transport?.kill('SIGTERM');
    this.rejectAll(new Error('Codex app-server stopped'));
    this.transport = null;
    this.starting = null;
  }

  private async answerNow(options: CodexAnswerOptions): Promise<CodexAnswerResult> {
    if (this.cancelled.delete(options.requestId)) throw new Error('Codex request cancelled');
    await this.ensureStarted();

    const thread = options.threadId
      ? await this.request('thread/resume', {
          threadId: options.threadId,
          cwd: options.cwd,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          developerInstructions: DEFAULT_DEVELOPER_INSTRUCTIONS,
        })
      : await this.request('thread/start', {
          cwd: options.cwd,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          developerInstructions: DEFAULT_DEVELOPER_INSTRUCTIONS,
          serviceName: 'MeetingCopilot',
          threadSource: 'meeting-copilot',
          ephemeral: false,
        });
    const threadId = readThreadId(thread);
    if (!threadId) throw new Error('Codex app-server did not return a thread id');
    options.onThread(threadId);

    // Keep the Codex sidebar name aligned when the MeetingCopilot session is
    // renamed, not only when the thread is first created.
    await this.request('thread/name/set', {
      threadId,
      name: options.threadName.slice(0, 96),
    });
    if (this.cancelled.delete(options.requestId)) throw new Error('Codex request cancelled');

    const started = (await this.request('turn/start', {
      threadId,
      input: [
        { type: 'text', text: options.prompt, text_elements: [] },
        ...(options.imageUrls ?? []).map((url) => ({ type: 'image', url })),
      ],
      cwd: options.cwd,
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    })) as JsonRecord;
    const turn = started.turn as JsonRecord | undefined;
    const turnId = typeof turn?.id === 'string' ? turn.id : '';
    if (!turnId) throw new Error('Codex app-server did not return a turn id');

    return new Promise<CodexAnswerResult>((resolve, reject) => {
      const key = turnKey(threadId, turnId);
      const active: ActiveTurn = {
        requestId: options.requestId,
        threadId,
        turnId,
        text: '',
        itemPhases: new Map(),
        onDelta: options.onDelta,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.finishTurn(key, new Error('Codex response timed out'));
          void this.request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
        }, TURN_TIMEOUT_MS),
      };
      this.activeTurns.set(key, active);
      this.activeByRequest.set(options.requestId, active);
      // stdout is chunked arbitrarily. A turn response and its first deltas can
      // arrive in one chunk, before the Promise continuation above runs.
      const early = this.earlyTurnNotifications.get(key);
      if (early) {
        this.earlyTurnNotifications.delete(key);
        for (const notification of early) {
          this.handleNotification(notification.method, notification.params, false);
        }
      }
    });
  }

  private async ensureStarted(): Promise<void> {
    if (this.transport) return;
    if (this.starting) return this.starting;
    this.stopping = false;
    this.starting = new Promise<void>((resolve, reject) => {
      try {
        const transport = this.transportFactory();
        this.transport = transport;
        transport.stdout.on('data', (chunk) => this.onStdout(String(chunk)));
        transport.stderr.on('data', (chunk) => {
          const line = String(chunk).trim();
          if (line) console.warn('[codex app-server]', line.slice(0, 1000));
        });
        transport.on('error', (error) => {
          if (!this.transport) reject(error);
          this.handleExit(error);
        });
        transport.on('exit', (code, signal) => {
          if (this.stopping) return;
          this.handleExit(new Error(`Codex app-server exited (${code ?? signal ?? 'unknown'})`));
        });
        this.request('initialize', {
          clientInfo: { name: 'meeting-copilot', title: 'MeetingCopilot', version: '0.1.0' },
          capabilities: {
            experimentalApi: false,
            requestAttestation: false,
            optOutNotificationMethods: [
              'item/reasoning/summaryTextDelta',
              'item/reasoning/textDelta',
              'item/commandExecution/outputDelta',
            ],
          },
        })
          .then(() => resolve())
          .catch(reject);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    }).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const transport = this.transport;
    if (!transport) return Promise.reject(new Error('Codex app-server is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      transport.stdin.write(`${JSON.stringify({ method, id, params })}\n`);
    });
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf('\n');
      if (newline < 0) return;
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      try {
        this.onMessage(JSON.parse(line) as JsonRecord);
      } catch (e) {
        console.warn('[codex app-server] invalid JSONL:', (e as Error).message);
      }
    }
  }

  private onMessage(message: JsonRecord): void {
    if (typeof message.id === 'number' && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(readRpcError(message.error)));
      else pending.resolve(message.result);
      return;
    }

    if (typeof message.method !== 'string') return;
    const params = (message.params ?? {}) as JsonRecord;
    if (typeof message.id === 'number') {
      // MeetingCopilot never auto-approves tools, permissions or elicitation.
      this.transport?.stdin.write(`${JSON.stringify({
        id: message.id,
        error: { code: -32000, message: 'Interactive Codex requests are disabled in MeetingCopilot' },
      })}\n`);
      return;
    }

    this.handleNotification(message.method, params, true);
  }

  private handleNotification(method: string, params: JsonRecord, bufferIfEarly: boolean): void {
    const notificationTurnId =
      method === 'turn/completed'
        ? String((params.turn as JsonRecord | undefined)?.id ?? '')
        : String(params.turnId ?? '');
    const key = turnKey(String(params.threadId ?? ''), notificationTurnId);
    const active = this.activeTurns.get(key);
    if (!active && bufferIfEarly && notificationTurnId && isTurnNotification(method)) {
      const buffered = this.earlyTurnNotifications.get(key) ?? [];
      if (buffered.length < 64) buffered.push({ method, params });
      this.earlyTurnNotifications.set(key, buffered);
      while (this.earlyTurnNotifications.size > 32) {
        const oldest = this.earlyTurnNotifications.keys().next().value as string | undefined;
        if (!oldest) break;
        this.earlyTurnNotifications.delete(oldest);
      }
      return;
    }

    if (method === 'item/started') {
      const item = params.item as JsonRecord | undefined;
      if (item?.type !== 'agentMessage' || typeof item.id !== 'string') return;
      if (active) active.itemPhases.set(item.id, readPhase(item.phase));
      return;
    }

    if (method === 'item/agentMessage/delta') {
      if (!active || typeof params.delta !== 'string') return;
      const phase = active.itemPhases.get(String(params.itemId));
      if (phase === 'commentary') return;
      active.text += params.delta;
      active.onDelta(params.delta);
      return;
    }

    if (method === 'item/completed') {
      const item = params.item as JsonRecord | undefined;
      if (item?.type !== 'agentMessage' || typeof item.text !== 'string') return;
      const phase = readPhase(item.phase);
      if (active && phase !== 'commentary') active.finalText = item.text;
      return;
    }

    if (method === 'turn/completed') {
      const turn = params.turn as JsonRecord | undefined;
      const status = String(turn?.status ?? 'failed');
      const error = turn?.error ? new Error(readRpcError(turn.error)) : undefined;
      this.finishTurn(key, status === 'completed' ? undefined : error ?? new Error(`Codex turn ${status}`));
    }
  }

  private finishTurn(key: string, error?: Error): void {
    const active = this.activeTurns.get(key);
    if (!active) return;
    this.activeTurns.delete(key);
    this.activeByRequest.delete(active.requestId);
    this.cancelled.delete(active.requestId);
    clearTimeout(active.timer);
    if (error) active.reject(error);
    else active.resolve({ threadId: active.threadId, text: active.finalText ?? active.text });
  }

  private handleExit(error: Error): void {
    this.transport = null;
    this.starting = null;
    this.rejectAll(error);
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.earlyTurnNotifications.clear();
    for (const [key, active] of this.activeTurns) {
      clearTimeout(active.timer);
      active.reject(error);
      this.activeTurns.delete(key);
    }
    this.activeByRequest.clear();
  }
}

function defaultTransportFactory(): CodexTransport {
  const bin = process.env.MC_CODEX_BIN?.trim() || 'codex';
  return spawn(bin, ['app-server', '--stdio'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  }) as ChildProcessWithoutNullStreams;
}

function turnKey(threadId: string, turnId: string): string {
  return `${threadId}:${turnId}`;
}

function readThreadId(result: unknown): string {
  const thread = (result as JsonRecord | undefined)?.thread as JsonRecord | undefined;
  return typeof thread?.id === 'string' ? thread.id : '';
}

function readPhase(value: unknown): 'commentary' | 'final_answer' | null {
  return value === 'commentary' || value === 'final_answer' ? value : null;
}

function readRpcError(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const obj = value as JsonRecord;
    if (typeof obj.message === 'string') return obj.message;
    if (obj.error) return readRpcError(obj.error);
  }
  return JSON.stringify(value);
}

function isTurnNotification(method: string): boolean {
  return (
    method === 'item/started' ||
    method === 'item/agentMessage/delta' ||
    method === 'item/completed' ||
    method === 'turn/completed'
  );
}

/** Flatten the existing, well-tested prompt messages into one Codex turn. */
export function serializeCodexMessages(messages: ChatMessage[]): string {
  return messages
    .map((message) => {
      const body =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part) => part.type === 'text')
              .map((part) => (part.type === 'text' ? part.text : ''))
              .join('\n');
      return `【${message.role.toUpperCase()}】\n${body}`;
    })
    .join('\n\n');
}
