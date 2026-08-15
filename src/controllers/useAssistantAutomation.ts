import { useCallback, useEffect, useRef } from 'react';
import type {
  AnswerLang,
  AsrEvent,
  AudioSourceRef,
  PublicSettings,
  Speaker,
  StoredSession,
  StoredTurn,
  VoiceDelivery,
} from '../../shared/protocol';
import {
  assistantAsrEventAction,
  decideAssistantTurn,
} from '../../shared/assistantInteraction';
import type { TranscriptSegment } from '../../shared/transcript';
import { useSpeechController } from './useSpeechController';

interface Ref<T> { current: T }

export function useAssistantAutomation(options: {
  settings: PublicSettings | null;
  sessionsRef: Ref<StoredSession[]>;
  currentId: string;
  lastSegment: TranscriptSegment | null;
  enabled: boolean;
  askLlm: (
    mode: 'continuous',
    text: string,
    origin: { speaker?: Speaker; source?: AudioSourceRef },
    delivery: VoiceDelivery,
  ) => string | undefined;
  answerLangRef: Ref<AnswerLang>;
  onNotice: (message: string) => void;
}) {
  const handledRef = useRef(new Set<string>());
  const interactionEpochRef = useRef(0);
  const requestEpochRef = useRef(new Map<string, number>());
  const speech = useSpeechController(options.settings?.assistant, options.onNotice);
  const speechRef = useRef(speech);
  const settingsRef = useRef(options.settings);
  speechRef.current = speech;
  settingsRef.current = options.settings;

  useEffect(() => {
    const segment = options.lastSegment;
    const assistant = options.settings?.assistant;
    if (!options.enabled || !segment || !assistant?.continuousAnswerEnabled) return;
    // Text matching protects every source. Timing overlap additionally guards
    // full-system and ordinary/virtual inputs that can contain our own TTS;
    // isolated application capture remains eligible for genuine barge-in.
    if (speechRef.current.isRecentEcho(segment.text)) return;
    if ((segment.source?.kind === 'system' || segment.source?.kind === 'input')
      && speechRef.current.overlapsRecentPlayback(segment.startTs, segment.endTs)) return;
    const key = `${options.currentId}:${segment.id}:${assistant.mode}`;
    if (handledRef.current.has(key)) return;
    const speaker = segment.speaker ?? 'them';
    const decision = decideAssistantTurn({
      mode: assistant.mode,
      text: segment.text,
      speaker,
      source: segment.source,
      names: assistant.names,
      voiceSilenceMs: assistant.voiceSilenceMs,
      mentionSilenceMs: assistant.mentionSilenceMs,
    });
    if (decision.action === 'ignore') return;
    const remainingWait = Math.max(0, decision.waitMs - (Date.now() - segment.endTs));
    const timer = window.setTimeout(() => {
      handledRef.current.add(key);
      if (handledRef.current.size > 500) handledRef.current = new Set([...handledRef.current].slice(-250));
      const requestId = options.askLlm('continuous', segment.text, { speaker, source: segment.source }, decision.delivery);
      if (requestId) requestEpochRef.current.set(requestId, interactionEpochRef.current);
    }, remainingWait);
    return () => window.clearTimeout(timer);
  }, [
    options.askLlm,
    options.currentId,
    options.enabled,
    options.lastSegment?.id,
    options.lastSegment?.endTs,
    options.settings?.assistant,
  ]);

  const handleAsrEvent = useCallback((event: AsrEvent) => {
    const text = event.kind === 'partial' || event.kind === 'segment' ? event.text : '';
    const action = assistantAsrEventAction(event, {
      playbackActive: !!speechRef.current.speakingTurnId,
      recentEcho: !!text && speechRef.current.isRecentEcho(text),
    });
    if (action.bargeIn) {
      if (speechRef.current.speakingTurnId) speechRef.current.stop();
    }
    if (action.invalidatePendingAnswer) {
      interactionEpochRef.current += 1;
    }
  }, []);

  const handleLlmDone = useCallback((requestId: string, text: string) => {
    const turn = options.sessionsRef.current
      .flatMap((session) => session.turns)
      .find((item) => item.id === requestId);
    const requestEpoch = requestEpochRef.current.get(requestId);
    requestEpochRef.current.delete(requestId);
    if (turn?.voiceDelivery !== 'auto' || !settingsRef.current?.assistant.voiceReplyEnabled) return;
    if (requestEpoch !== undefined && requestEpoch !== interactionEpochRef.current) return;
    speechRef.current.speak(requestId, text || turn.text, options.answerLangRef.current);
  }, [options.answerLangRef, options.sessionsRef]);

  const discardRequest = useCallback((requestId: string) => {
    requestEpochRef.current.delete(requestId);
  }, []);

  const speakTurn = useCallback((turn: StoredTurn) => {
    speechRef.current.speak(turn.id, turn.text, options.answerLangRef.current);
  }, [options.answerLangRef]);

  return {
    speakingTurnId: speech.speakingTurnId,
    stopSpeaking: speech.stop,
    speakTurn,
    handleAsrEvent,
    handleLlmDone,
    discardRequest,
  };
}
