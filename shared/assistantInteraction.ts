import type {
  AssistantMode,
  AssistantSettings,
  AudioSourceRef,
  Speaker,
  VoiceDelivery,
} from './protocol';
import { isLikelyQuestion } from './textHeuristics';

export const DEFAULT_ASSISTANT_NAMES = ['小会', '助手', 'MeetingCopilot'];

export interface AssistantTurnDecision {
  action: 'ignore' | 'answer';
  delivery: VoiceDelivery;
  waitMs: number;
  reason: 'voice-user' | 'explicit-address' | 'meeting-suggestion' | 'not-directed' | 'empty';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizeAssistantNames(names: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of names ?? DEFAULT_ASSISTANT_NAMES) {
    const name = raw.trim().slice(0, 40);
    if (!name || out.some((item) => item.toLocaleLowerCase() === name.toLocaleLowerCase())) continue;
    out.push(name);
    if (out.length >= 8) break;
  }
  return out.length ? out : [...DEFAULT_ASSISTANT_NAMES];
}

/**
 * Deliberately narrow: an alias must be a vocative at the start or end. Merely
 * mentioning "the assistant" in the middle of a sentence never grants floor.
 */
export function isAssistantAddressed(text: string, names: readonly string[]): boolean {
  const value = text.trim();
  if (!value) return false;
  return sanitizeAssistantNames(names).some((name) => {
    const alias = escapeRegExp(name).replace(/\s+/g, '\\s*');
    const atStart = new RegExp(`^(?:请问[，,：:\\s]*)?${alias}(?:[，,：:\\s]|$)`, 'iu');
    const atEnd = new RegExp(`(?:[，,：:\\s])${alias}[。.!！?？\\s]*$`, 'iu');
    return atStart.test(value) || atEnd.test(value);
  });
}

function isVoiceUser(speaker: Speaker, source?: AudioSourceRef): boolean {
  return speaker === 'me' || source?.kind === 'microphone';
}

export function decideAssistantTurn(input: {
  mode: AssistantMode;
  text: string;
  speaker: Speaker;
  source?: AudioSourceRef;
  names: readonly string[];
  voiceSilenceMs: number;
  mentionSilenceMs: number;
}): AssistantTurnDecision {
  const text = input.text.trim();
  if (text.length < 2) return { action: 'ignore', delivery: 'silent', waitMs: 0, reason: 'empty' };

  if (input.mode === 'voice') {
    if (!isVoiceUser(input.speaker, input.source)) {
      return { action: 'ignore', delivery: 'silent', waitMs: 0, reason: 'not-directed' };
    }
    return {
      action: 'answer',
      delivery: 'auto',
      waitMs: input.voiceSilenceMs,
      reason: 'voice-user',
    };
  }

  if (isAssistantAddressed(text, input.names)) {
    return {
      action: 'answer',
      delivery: 'auto',
      waitMs: input.mentionSilenceMs,
      reason: 'explicit-address',
    };
  }
  if (isLikelyQuestion(text)) {
    return {
      action: 'answer',
      delivery: 'suggestion',
      waitMs: 1_100,
      reason: 'meeting-suggestion',
    };
  }
  return { action: 'ignore', delivery: 'silent', waitMs: 0, reason: 'not-directed' };
}

/** System-wide capture also hears our TTS, so it cannot safely trigger barge-in. */
export function isSafeBargeInSource(speaker: Speaker, source?: AudioSourceRef): boolean {
  return speaker === 'me' || source?.kind === 'microphone' || source?.kind === 'application';
}

export function spokenText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' 代码内容已显示在屏幕上。 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function echoComparable(text: string): string {
  return text.toLocaleLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

/** Fuzzy enough for ASR punctuation/minor-error drift, strict enough for unrelated meeting speech. */
export function isLikelySpeechEcho(candidate: string, spoken: string): boolean {
  const left = echoComparable(candidate);
  const right = echoComparable(spoken);
  if (left.length < 4 || right.length < 4) return false;
  if (left.includes(right) || right.includes(left)) return true;
  const grams = (value: string) => new Set(Array.from({ length: value.length - 1 }, (_, index) => value.slice(index, index + 2)));
  const a = grams(left), b = grams(right);
  let overlap = 0;
  for (const gram of a) if (b.has(gram)) overlap += 1;
  return (2 * overlap) / (a.size + b.size) >= 0.62;
}

export function assistantDefaults(): AssistantSettings {
  return {
    mode: 'meeting',
    voiceReplyEnabled: true,
    names: [...DEFAULT_ASSISTANT_NAMES],
    voiceSilenceMs: 900,
    mentionSilenceMs: 700,
    voiceRate: 1,
    voicePitch: 1,
    voiceVolume: 1,
  };
}
