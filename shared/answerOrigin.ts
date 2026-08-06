import type { AudioSourceRef, Speaker } from './protocol';
import { isLikelyQuestion } from './textHeuristics';

export interface AnswerOrigin {
  speaker?: Speaker;
  source?: AudioSourceRef;
}

/** Preserve the configured input label in answer cards, with a role fallback. */
export function answerOriginLabel(origin?: AnswerOrigin): string {
  return origin?.source?.label?.trim()
    || (origin?.speaker === 'me' ? '我' : origin?.speaker === 'them' ? '对方' : '');
}

export function answerTurnLabel(text: string, origin?: AnswerOrigin): string {
  const label = answerOriginLabel(origin);
  return label ? `${label}：${text}` : text;
}

/** Continuous answering is role-neutral; only the existing question gate decides. */
export function shouldAutoAnswer(text: string, _speaker?: Speaker): boolean {
  return isLikelyQuestion(text);
}
