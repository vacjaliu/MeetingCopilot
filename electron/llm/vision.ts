/**
 * Vision (R5) transport — MAIN PROCESS ONLY (imports electron).
 *
 * DeepSeek has no image input (verified: official API rejects image_url on
 * all models), so screenshot Q&A needs a separate vision provider. Gemini is
 * multimodal but blocked in China, so this path routes through a proxied
 * Electron session (net.request) while the latency-critical DeepSeek answer
 * path stays on direct global fetch. The response is consumed as OpenAI-
 * compatible SSE so screenshot and multimodal answers remain visibly live.
 */
import { net, session, type Session } from 'electron';
import {
  extractDelta,
  extractUsage,
  SseParser,
  toProxyRules,
  type ChatMessage,
  type ChatResult,
  type ChatStreamCallbacks,
} from './adapter';

/** message.content, falling back to reasoning_content (MiMo/thinking models). */
function extractVisionText(jsonBody: string): string {
  try {
    const j = JSON.parse(jsonBody);
    const m = j?.choices?.[0]?.message ?? {};
    return (m.content ?? '').trim() || (m.reasoning_content ?? '').trim();
  } catch {
    return '';
  }
}

export interface VisionConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** e.g. '127.0.0.1:7897'; empty => direct */
  proxyUrl?: string;
}

let proxiedSession: Session | null = null;

/**
 * Direct calls (MiMo etc.) use the proven defaultSession. Only when a proxy is
 * configured (Gemini) do we use a dedicated partitioned session with proxy
 * rules — keeping the proxy off every other network call.
 */
async function pickSession(rules: string): Promise<Session> {
  if (!rules) return session.defaultSession;
  if (!proxiedSession) proxiedSession = session.fromPartition('vision-proxy');
  await proxiedSession.setProxy({ proxyRules: rules });
  return proxiedSession;
}

export async function visionChatStream(
  config: VisionConfig,
  messages: ChatMessage[],
  callbacks: ChatStreamCallbacks,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = JSON.stringify({ model: config.model, messages, stream: true });
  const rules = toProxyRules(config.proxyUrl);
  const ses = await pickSession(rules);
  if (signal?.aborted) throw new Error('Vision request aborted');

  return new Promise<ChatResult>((resolve, reject) => {
    const req = net.request({ method: 'POST', url, session: ses });
    req.setHeader('Content-Type', 'application/json');
    req.setHeader('Authorization', `Bearer ${config.apiKey}`);
    const onAbort = () => req.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('response', (res) => {
      const status = res.statusCode ?? 0;
      const parser = new SseParser();
      const decoder = new TextDecoder();
      let raw = '';
      let full = '';
      let usage: ChatResult['usage'];
      let sawPayload = false;
      const consume = (chunk: string) => {
        raw += chunk;
        if (status < 200 || status >= 300) return;
        for (const payload of parser.push(chunk)) {
          sawPayload = true;
          const delta = extractDelta(payload);
          if (delta) {
            full += delta;
            callbacks.onDelta(delta);
          }
          usage = extractUsage(payload) ?? usage;
        }
      };
      res.on('data', (chunk: Buffer) => consume(decoder.decode(chunk, { stream: true })));
      res.on('end', () => {
        signal?.removeEventListener('abort', onAbort);
        consume(`${decoder.decode()}\n`);
        if (status < 200 || status >= 300) {
          reject(new Error(`Vision HTTP ${status}: ${raw.slice(0, 300)}`));
          return;
        }
        if (sawPayload) {
          if (!full) {
            reject(new Error(`视觉模型返回空结果：${raw.slice(0, 200)}`));
            return;
          }
          resolve({ text: full, usage });
          return;
        }
        // Compatibility only: some OpenAI-compatible providers ignore
        // stream=true and return a normal JSON body. Display it once instead
        // of faking a token stream with timers.
        const text = extractVisionText(raw);
        if (!text) {
          reject(new Error(`视觉模型返回空结果：${raw.slice(0, 200)}`));
          return;
        }
        callbacks.onDelta(text);
        resolve({ text });
      });
    });
    req.on('error', (e) => {
      signal?.removeEventListener('abort', onAbort);
      reject(e);
    });
    req.write(body);
    req.end();
  });
}
