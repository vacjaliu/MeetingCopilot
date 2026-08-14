import { useCallback, useRef } from 'react';
import type { AnswerLang, AudioSourceRef, LlmAskPayload, Speaker, StoredSession, VoiceDelivery } from '../../shared/protocol';
import { answerTurnLabel } from '../../shared/answerOrigin';
import { deriveConversationTitle } from '../../shared/sessionPresentation';
import type { AnswerTurn } from '../components/AnswerSession';
import type { Dict } from '../i18n';
import { nextUiId } from './appIds';

const MAX_TURNS = 200;
const HISTORY_TURNS = 8;

interface Ref<T> { current: T }

export interface AnswerControllerOptions {
  sessionsRef: Ref<StoredSession[]>;
  currentIdRef: Ref<string>;
  answerLangRef: Ref<AnswerLang>;
  tRef: Ref<Dict>;
  patchSession: (id: string, patch: (session: StoredSession) => StoredSession) => void;
  currentMaterial: () => { resume?: string; jd?: string; memo?: string };
  cancelAnswerState: (requestId: string) => void;
}

export function useAnswerController(options: AnswerControllerOptions) {
  const requestSessionRef = useRef(new Map<string, string>());
  const memoChain = useRef(new Map<string, Promise<void>>());

  const appendTurn = useCallback((sessionId: string, turn: AnswerTurn) => {
    options.patchSession(sessionId, (session) => {
      const turns = [...session.turns, turn];
      return { ...session, turns: turns.length > MAX_TURNS ? turns.slice(-MAX_TURNS) : turns };
    });
  }, [options.patchSession]);

  const buildHistory = useCallback((): { role: 'user' | 'assistant'; content: string }[] => {
    const session = options.sessionsRef.current.find((item) => item.id === options.currentIdRef.current);
    if (!session) return [];
    return session.turns
      .filter((turn) => turn.status === 'done' && turn.kind !== 'translate')
      .slice(-HISTORY_TURNS)
      .flatMap((turn) => [
        { role: 'user' as const, content: turn.label },
        { role: 'assistant' as const, content: turn.text },
      ]);
  }, []);

  const enqueueMemoUpdate = useCallback((sessionId: string, question: string, answer: string) => {
    if (!question.trim() || !answer.trim()) return;
    const previous = memoChain.current.get(sessionId) ?? Promise.resolve();
    const next = previous.then(async () => {
      const old = options.sessionsRef.current.find((item) => item.id === sessionId)?.memo ?? '';
      const memo = await window.mc.memoUpdate({ memo: old, question, answer });
      if (memo) options.patchSession(sessionId, (session) => ({ ...session, memo }));
    }).catch(() => undefined);
    memoChain.current.set(sessionId, next);
  }, [options.patchSession]);

  const maybeTitle = useCallback((sessionId: string, text?: string) => {
    if (!text?.trim()) return;
    options.patchSession(sessionId, (session) => session.titled ? session : {
      ...session,
      name: deriveConversationTitle(text, options.tRef.current.app.newSession),
      titled: true,
    });
  }, [options.patchSession]);

  const askLlm = useCallback((
    mode: 'segment' | 'continuous' | 'free' | 'translate',
    text?: string,
    origin?: { speaker?: Speaker; source?: AudioSourceRef },
    voiceDelivery: VoiceDelivery = 'silent',
  ) => {
    const sessionId = options.currentIdRef.current;
    if (!sessionId) return undefined;
    const requestId = nextUiId('req');
    const session = options.sessionsRef.current.find((item) => item.id === sessionId);
    const segments = session?.segments ?? [];
    let question = text;
    let resolvedOrigin = origin;
    if (mode === 'continuous') {
      const latest = segments.at(-1);
      if (!question && latest) {
        question = latest.text;
        resolvedOrigin = { speaker: latest.speaker, source: latest.source };
      }
    }
    const rawLabel = question ?? (mode === 'continuous' ? options.tRef.current.app.latestRemark : '');
    const label = mode === 'segment' || mode === 'continuous'
      ? answerTurnLabel(rawLabel, resolvedOrigin)
      : rawLabel;
    appendTurn(sessionId, {
      id: requestId,
      kind: mode,
      label,
      text: '',
      status: 'streaming',
      speaker: resolvedOrigin?.speaker,
      source: resolvedOrigin?.source,
      voiceDelivery,
    });
    requestSessionRef.current.set(requestId, sessionId);
    if (mode !== 'translate') maybeTitle(sessionId, text);
    const payload: LlmAskPayload = {
      requestId,
      sessionId,
      sessionName: session?.titled || mode === 'translate'
        ? session?.name
        : deriveConversationTitle(text ?? '', session?.name ?? options.tRef.current.app.newSession),
      codexThreadId: session?.codexThreadId,
      mode,
      question: mode === 'free' ? undefined : question,
      freeQuestion: mode === 'free' ? text : undefined,
      recentTranscript: segments.slice(-30).map((segment) => segment.text),
      answerLang: options.answerLangRef.current,
      history: mode === 'translate' ? undefined : buildHistory(),
      ...(mode === 'translate' ? {} : options.currentMaterial()),
    };
    window.mc.llmAsk(payload);
    return requestId;
  }, [appendTurn, buildHistory, maybeTitle, options.currentMaterial]);

  const askShot = useCallback((question: string, imageDataUrl?: string) => {
    const sessionId = options.currentIdRef.current;
    if (!sessionId) return;
    const requestId = nextUiId('shot');
    appendTurn(sessionId, { id: requestId, kind: 'vision', label: question || options.tRef.current.app.readShot, text: '', status: 'streaming' });
    requestSessionRef.current.set(requestId, sessionId);
    maybeTitle(sessionId, question || options.tRef.current.app.shotQuestion);
    const material = options.currentMaterial();
    const session = options.sessionsRef.current.find((item) => item.id === sessionId);
    window.mc.shotAsk({
      requestId,
      sessionId,
      sessionName: session?.name,
      codexThreadId: session?.codexThreadId,
      question,
      background: [material.resume, material.jd].filter(Boolean).join('\n\n') || undefined,
      imageDataUrl,
    });
  }, [appendTurn, maybeTitle, options.currentMaterial]);

  const doRegionShot = useCallback(async () => {
    const image = await window.mc.pickRegion();
    if (image) askShot('', image);
  }, [askShot]);

  const cancelTurn = useCallback((requestId: string) => {
    window.mc.llmCancel(requestId);
    requestSessionRef.current.delete(requestId);
    options.cancelAnswerState(requestId);
  }, [options.cancelAnswerState]);

  return { requestSessionRef, appendTurn, enqueueMemoUpdate, askLlm, askShot, doRegionShot, cancelTurn };
}
